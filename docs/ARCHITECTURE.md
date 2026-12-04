# Architecture

PlayMyDeck is a single-host system. One VMware Workstation VM is the deck; the
host server owns the queue, relays the VM's video and authorizes input.

```
Browser (React, Chromium)
  │  HTTPS  GET /api/*, SPA
  │  WSS    JSON control + binary H.264
  ▼
Host server (Bun/Node, one process)
  ├── DeckState     queue, turn, claim, inactivity, chat, settings (JSON document)
  ├── Hub           WebSocket clients, snapshots, ticks, chat, video fan-out
  ├── InputGateway  authorization, validation, rate limiting, held-input tracking
  ├── AgentLink     TCP listener, token handshake, frame parser, GOP cache
  ├── StreamRelay   frame/bitrate statistics for the real stream
  ├── VmController  VMware Workstation via vmrun, or the dev simulator
  └── HTTP API      public status/session + protected admin endpoints
  ▲
  │ TCP JSON lines + 16-byte framed H.264 (agent connects out)
  ▼
Bazzite VM
  └── guest agent   ffmpeg capture → libx264; /dev/uinput pad, keyboard, mouse
```

## Processes and trust boundaries

| Component | Trust | Responsibility |
| --- | --- | --- |
| Browser | untrusted | renders video, sends intended input, chat and queue messages |
| Host server | trusted | every timer, authorization decision, state mutation and secret |
| Guest agent | trusted, token-authenticated | capture and input injection inside the VM |
| VMware Workstation | host infrastructure | powers the VM; controlled with `vmrun` |

The browser never talks to the guest. It cannot choose who receives input, extend
a turn, or inject video; it can only ask, and the host decides.

## Turn state machine

`DeckState` (backend/src/queue/deckState.ts) is the authority:

```
idle ──join──> claim window (claimed=false)
                  │ claim                 │ deadline (20 s)
                  ▼                       ▼
              playing (endsAt)         skipped → next
                  │ endsAt / inactive / disconnect grace / admin skip / left
                  ▼
                ended → chat system message, release-all → next waiting player
```

- Timers are absolute epoch milliseconds persisted in `state.json`. A refresh,
  reconnect or server restart cannot reset them; `recoverAfterRestart` marks an
  active session as disconnected and the grace period applies.
- `Hub` advances `deck.tick()` every 250 ms even with no viewers. This is what
  makes a turn end when everyone closes their tab.
- A claim window prevents a queue from stalling if the next player is away.
- Session end emits a `release` event; `InputGateway` sends `release-all` to the
  agent, so a button can never remain held.
- Queue entries are reaped after five minutes without a live socket; duplicate
  joins are idempotent per viewer.
- Settings changes are clamped server-side (15–3600 s turns, 5–120 s claim
  windows, 5–300 s grace, 1–200 queue slots).

## Persistence

One process, one deck: a single-writer workload. `JsonStore` keeps the entire
state in memory and writes an atomic JSON document (temp file + rename, mode
`0600`) with:

- structural transitions written synchronously (join, claim, turn end, settings,
  moderation) so an abrupt kill does not lose the queue or a pause;
- high-frequency data (presence, last-input timestamps, chat) debounced.

This avoids an external database without risking split-brain. It would not fit a
multi-host or multi-deck deployment; that would need a database with row locking
and a real job/timer mechanism.

## Video path

1. The agent captures with ffmpeg (`kmsgrab` on Wayland, `x11grab` on X11) and
   encodes **once** with libx264 (`ultrafast`, `zerolatency`, 1 s GOP).
2. It parses Annex-B NAL units into access units and sends each as a binary frame:
   `"PMD1" | flags | 3 reserved | ptsMs | length | Annex-B AU`.
3. `AgentLink` validates framing, checks the token, marks keyframes, keeps a GOP
   cache (up to 240 frames / 6 MB) and emits frames.
4. `Hub` wraps each payload in an 8-byte browser header and broadcasts it to
   subscribed sockets. Slow clients are skipped for delta frames and always sent
   keyframes; the GOP cache is replayed on subscribe so a new viewer starts
   decoding immediately.
5. The browser decodes with `VideoDecoder` and paints to a canvas. It reports
   decoded fps, drops and decode time, which the admin dashboard aggregates.

No per-viewer transcoding, no SFU, no TURN. The trade-off is that every viewer
must support WebCodecs/H.264 and the stream is one quality for everyone, which
the admin can change globally. H.264 is a deliberate choice over WebRTC: one
shared deck does not need per-peer connections, and a WebSocket relay is simpler
to operate behind a normal HTTPS reverse proxy.

Keyframe requests restart the encoder only when the last keyframe is older than
1.5 s, so opening a new viewer tab does not disturb an existing stream.

## Input path

1. The browser batches input at ~60 Hz and sends `{type:"input", events:[...]}`.
2. `InputGateway` checks: the viewer owns the current **claimed** turn and the
   turn has not ended, the batch is ≤64 events, and the rate is under 6000
   events/s. It validates every event against the shared protocol, clamps values
   and drops unknown keys/buttons.
3. `AgentLink.sendInput` writes one JSON line to the agent.
4. The agent clamps again and writes evdev events to `/dev/uinput`, then syncs.
5. Pressed buttons/keys are tracked per viewer; on turn end, disconnect, expiry,
   admin action or a client `input.release`, everything is released.

Keyboard and mouse are separate virtual devices, so the VM sees a real keyboard
and mouse rather than synthetic X events. Gamepad, keyboard and mouse modes are a
browser-side choice; the host does not care which produced the events.

## WebSocket protocol

- On connect the host sends a snapshot and then a 1 s tick with server time,
  deadlines and the viewer's queue/session.
- All timers in the UI are derived from server `endsAt`/`claimDeadline` plus a
  server-time offset; chat is rate-limited per viewer; input messages are capped.
- Binary frames are only sent to clients that sent `stream.subscribe`.
- The admin socket is authenticated by the same signed cookie as the API and
  receives admin-only fields in its snapshot.

See `shared/protocol.ts` for the full contract.

## Security

- Viewer identity is a signed, HttpOnly cookie (`v` + nickname), not a
  client-supplied ID. Admin identity is a separate signed cookie with an expiry.
- Admin writes require the cookie, a same-origin `Origin` (configured public
  origins or the request's own host) and `Content-Type: application/json`; login
  is throttled per IP.
- The guest agent authenticates with a 32-byte random token read from `data/` and
  compared in constant time. It connects out, so no inbound guest port is needed.
- The static server sets a strict CSP, `nosniff`, frame denial and a referrer
  policy; the app has no third-party scripts.
- Secrets are generated at first boot, stored `0600`, never sent to browsers
  (the agent token is shown only in the authenticated admin dashboard).

## Failure behaviour

| Failure | Result |
| --- | --- |
| Agent disconnects | stream marked unavailable, video overlay explains it, input disabled; agent reconnects with backoff |
| Browser disconnects | after the grace period the turn ends and input is released; reconnect within grace restores the same turn |
| Server restarts | queue, settings, chat and the active turn resume from disk; active session gets the disconnect grace |
| ffmpeg capture fails | agent reports `capture.state=error`, input still works, encoder restarts with fallback backend |
| VM stopped | live mode reports unavailable; admin can start it; no simulated video is shown in live mode |
| WebSocket backpressure | delta frames are skipped for the slow viewer; keyframes always go through |

## Deliberate simplifications

- One deck, one host, one state file. No horizontal scaling.
- No accounts, no per-user history beyond the nickname and moderation list.
- No audio path, so the UI does not offer volume.
- Development mode simulates the VM and preview (clearly labelled); live mode
  never falls back to simulation.
- No claim of GPU encoding or native SteamOS Gaming Mode; both are documented as
  unverified/host-dependent instead.
