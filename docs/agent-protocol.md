# PlayMyDeck guest agent protocol (v1)

This document is the **single source of truth** for the link between:

- the **PlayMyDeck host server** (`backend/`, running on the Windows machine that hosts VMware Workstation), and
- the **PlayMyDeck guest agent** (`guest-agent/`, running inside the Bazzite KDE Plasma VM).

Why an in-guest agent: VMware Workstation has no API for injecting input into a guest, and
the guest display cannot be captured cheaply from the host. The agent is the only component
that can create a real Linux virtual gamepad/keyboard/mouse (`/dev/uinput`) and capture the
actual Bazzite compositor output. The host never fakes either one.

---

## 1. Transport

- The **host listens** on `PMD_AGENT_PORT` (default `8790`) on `PMD_AGENT_BIND` (default `0.0.0.0`).
- The **agent connects out** to the host (`tcp://<host-ip>:8790`). This works through VMware NAT,
  host-only and bridged networking without port forwarding into the guest.
- One agent connection at a time. A new authenticated connection replaces the previous one and
  the displaced connection is closed with reason `"replaced"`.
- The link carries two kinds of traffic:
  - **Text frames**: one JSON object per line (`\n` terminated, UTF-8). Used for handshake,
    status, control and input.
  - **Binary frames**: raw H.264 access units, used for video. See §4.
- Any non-JSON text line, malformed JSON, or oversized JSON line (> 64 KiB) closes the link.
- JSON messages are addressed with an `op` field.

### Security

- The first message **must** be `hello` with the shared `token`. The host compares it in constant
  time and rejects with `reject` + close on mismatch. The host also enforces a small per-IP
  connection rate limit and a 5 second handshake deadline.
- The token lives in `data/agent-token.txt` on the host (generated on first boot, shown in the
  admin dashboard) and in `/etc/playmydeck/agent.json` on the guest (mode `0600`, root only).
- Control messages are only accepted after a successful handshake.

---

## 2. Handshake

Agent → host:

```json
{
  "op": "hello",
  "token": "<shared token>",
  "agentVersion": "1.0.0",
  "os": "bazzite",
  "hostname": "bazzite-deck",
  "capabilities": {
    "capture": ["pipewire", "x11"],
    "input": "uinput",
    "sessionSwitch": true,
    "encoder": ["vaapi", "x264"]
  }
}
```

Host → agent (accepted):

```json
{
  "op": "welcome",
  "hostVersion": "1.0.0",
  "serverTime": 1735000000000,
  "video": {
    "codec": "h264",
    "streamFormat": "annexb",
    "width": 1280,
    "height": 800,
    "fps": 60,
    "bitrateKbps": 5000,
    "keyframeIntervalMs": 1000,
    "captureBackend": "auto"
  },
  "input": {
    "mouseScale": 1.0,
    "createGamepad": true,
    "createKeyboardMouse": true
  }
}
```

Host → agent (rejected), then the host closes the connection:

```json
{ "op": "reject", "reason": "bad-token" }
```

Reasons: `bad-token`, `handshake-timeout`, `protocol-version`, `busy`, `disabled`.

If the host configuration changes (bitrate, fps, capture backend), it sends a new
`video-config` message rather than reconnecting. The agent applies what it can without
dropping the stream; if the capture backend changes it restarts the pipeline.

---

## 3. Host → agent control messages

All are single-line JSON objects.

| `op` | Payload | Meaning |
| --- | --- | --- |
| `input` | `{ events: InputEvent[] }` | Apply input events. Only sent for the authorized active player. |
| `release-all` | `{ reason?: string }` | Release every held button, key, mouse button, and reset sticks/triggers to neutral. **Must be idempotent.** |
| `request-keyframe` | `{}` | Force an IDR frame as soon as possible (new viewer, decode error). |
| `video-config` | `{ bitrateKbps?, fps?, width?, height?, captureBackend? }` | Live reconfiguration. |
| `mode` | `{ mode: "gaming" \| "desktop" }` | Switch Bazzite session. Agent replies with `mode-result`. |
| `ping` | `{ id: number }` | Liveness probe. Agent replies `pong`. |
| `devices` | `{}` | Ask for current input device info. Agent replies `devices`. |
| `shutdown-agent` | `{}` | Graceful agent stop (admin action). |

### InputEvent

```ts
type InputEvent =
  | { t: "btn"; c: PadButton; v: boolean }          // gamepad button
  | { t: "ax"; s: "l" | "r"; x: number; y: number } // stick, -1..1, deadzone NOT applied server-side
  | { t: "tr"; s: "l" | "r"; v: number }            // analog trigger, 0..1
  | { t: "key"; c: string; v: boolean }             // KeyboardEvent.code, e.g. "KeyW", "Space"
  | { t: "mouse"; dx: number; dy: number }          // relative movement, raw pixels
  | { t: "mousebtn"; b: 0 | 1 | 2; v: boolean }     // left, middle, right
  | { t: "wheel"; dy: number };                     // wheel ticks, positive = down
```

`PadButton` is exactly:
`A`, `B`, `X`, `Y`, `DPAD_UP`, `DPAD_DOWN`, `DPAD_LEFT`, `DPAD_RIGHT`, `L1`, `R1`, `L2`, `R2`,
`L3`, `R3`, `STEAM`, `QUICK`, `START`, `SELECT`.

The host sends **batched** events (at most every ~16 ms, at most 32 events per batch) and only
while the viewer is the authorized active player. The agent must still be defensive: clamp
values, ignore unknown buttons/keys, and never crash on bad input.

### Session switching

The agent switches sessions with a configurable command pair in `/etc/playmydeck/agent.json`:

```json
{
  "sessionSwitch": {
    "gaming": "steamos-session-select gamescope",
    "desktop": "steamos-session-select plasma"
  }
}
```

If unset, the agent tries, in order: `steamos-session-select <target>`, `bazzite-session-select <target>`,
then reports failure. It replies:

```json
{ "op": "mode-result", "mode": "desktop", "ok": true, "detail": "steamos-session-select plasma" }
```

---

## 4. Agent → host messages

| `op` | Payload |
| --- | --- |
| `video-config` | `{ codec: "h264", codecString: "avc1.64001f", width, height, fps, captureBackend }` — sent before the first video frame and whenever it changes. |
| `status` | See below. Sent every 2 s, and after any state change. |
| `mode-result` | See above. |
| `pong` | `{ id: number }` |
| `devices` | `{ gamepad: string \| null, keyboard: boolean, mouse: boolean, backend: "uinput" }` |
| `error` | `{ code: string, message: string, fatal: boolean }` |
| `log` | `{ level: "info" \| "warn" \| "error", message: string }` (rate limited, at most 2/s) |

### `status`

```json
{
  "op": "status",
  "capture": { "backend": "pipewire", "state": "streaming", "lastFrameAt": 1735000000000 },
  "video": { "width": 1280, "height": 800, "fps": 59.8, "bitrateKbps": 4810, "encoder": "vah264enc" },
  "display": { "mode": "gaming", "resolution": "1280x800", "refreshHz": 60 },
  "system": { "cpuPercent": 31.2, "memUsedMb": 5310, "memTotalMb": 16384, "load1": 1.42, "uptimeSeconds": 90210 },
  "input": { "gamepad": "PlayMyDeck Virtual Gamepad", "keyboard": true, "mouse": true },
  "currentGame": { "name": "Hades II", "appId": "1145350" },
  "agent": { "version": "1.0.0", "pid": 1234 }
}
```

`currentGame` may be `null`. It must be best-effort only (never fabricated). The host labels it
as reported by the agent.

---

## 5. Video framing

Video is sent as **binary frames**, never base64. Each frame is:

```
offset  size  field
0       4     magic  "PMD1"  (0x50 0x4D 0x44 0x31)
4       1     flags: bit0 = keyframe (IDR), bit1 = config changed
5       3     reserved (zero)
8       4     ptsMs, uint32 big-endian, milliseconds on the guest's monotonic clock
12      4     payloadLength, uint32 big-endian
16      n     Annex-B H.264 access unit (start codes 00 00 00 01 / 00 00 01)
```

- One access unit per frame (GStreamer: `h264parse` with `alignment=au`, `stream-format=byte-stream`).
- Keyframes **must** carry SPS and PPS in-band (`h264parse config-interval=1`, or prepend them).
- The agent sends at most ~120 frames/s and applies backpressure: if the socket write buffer is
  full it drops non-key frames rather than buffering unboundedly.
- The host relays the payload (with an 8-byte header: flags, 3 reserved, ptsMs) to browsers over
  WebSocket binary messages. Browsers decode with WebCodecs.

Host → browser frame header (8 bytes): `flags(1)`, `reserved(3)`, `ptsMs(4, uint32 BE)`.

---

## 6. Reconnect and failure behaviour

- The agent reconnects with exponential backoff (1 s → 30 s, jitter) forever, unless it was
  rejected with `bad-token` — then it logs a clear error and retries slowly (60 s).
- On disconnect the host immediately releases all held inputs (it also sends `release-all` to any
  remaining link) and marks the stream unavailable. It never leaves a button stuck.
- The agent never blocks input on video: if capture fails, input still works, and the agent
  reports `capture.state = "error"` with an `error` message.
- If the host restarts, the agent reconnects and resumes.
