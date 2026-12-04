# PlayMyDeck

A shared **virtual Steam Deck**. One real Bazzite VM runs on a VMware Workstation
host; anyone can join the queue from the browser, take control for a few minutes,
and everyone else watches the same live screen and chats. No app install, no
account, no physical Deck.

**Official origin:** https://deck.playmy.net/

> **Honest status.** The application, queue, chat, admin dashboard, input
> authorization and H.264 relay are implemented and verified by an automated
> end-to-end suite (51 checks) against a guest-agent simulator. The guest agent
> for Bazzite is implemented but **has not been run against the target VM from
> this development machine**, and the production domain/TLS/VMware path has not
> been verified here. See [What is verified](#what-is-verified) before trusting
> the live path.

---

## What it does

- **One deck, one player, unlimited spectators.** Watching is not gated by a queue; server capacity is bounded by `MAX_VIEWERS` (250 by default). A server-authoritative queue
  gives one viewer control at a time; everyone else watches and chats.
- **Five-minute turns** (configurable), a **20-second claim window** so a queue
  cannot stall, a 30-second inactivity warning and automatic release on
  disconnect, expiry, skip or admin action.
- **Remote controller.** On-screen Steam Deck layout (sticks, D-pad, ABXY,
  L1/R1/L2/R2, L3/R3, Steam, Quick Access), multitouch, keyboard/mouse
  remapping, sensitivity, deadzones and presets. Gamepads connected to the
  browser are forwarded too.
- **Real video from the VM.** The guest encodes H.264 once; the host fans the
  same access units out over WebSocket and the browser decodes with WebCodecs.
  No per-viewer re-encode and no SFU.
- **Live chat** with rate limits, moderation, mutes and a system feed.
- **Admin dashboard** for the VM, agent, stream, queue, settings, chat and logs.
- **Durable state.** Queue, active turn, settings, chat and history survive a
  server restart (atomic JSON document; one deck is a single-writer workload).

Pages: Home, How It Works, FAQ, About, Server Status and Admin. Original
branding and a dark Steam-blue theme.

---

## How it works

```
 Browser ── HTTPS/WSS ──> Host server (Windows + VMware Workstation)
   │  ▲                     │  ▲
   │  └─ H.264 binary ──────┘  │ TCP agent link (token)
   │                           │
   └── input/chat/queue ───────┤
                               ▼
                    Bazzite VM (guest agent)
                    • kmsgrab / x11grab → libx264
                    • /dev/uinput gamepad, keyboard, mouse
                    • Steam / Desktop session
```

The host **never** fakes input or video in live mode. Input is accepted only from
the viewer who currently owns a claimed turn, is rate-limited, validated and
forwarded to the agent; `release-all` is sent on every turn end. The browser only
ever sees encoded frames from the guest.

Why H.264 over WebSocket instead of WebRTC: one shared deck means one encode and
many viewers. A WebSocket fan-out needs no SFU, no TURN, no per-viewer encoder and
no UDP negotiation, while WebCodecs gives hardware decoding and low latency in
Chromium. Recovery is handled with a keyframe-group replay on subscribe and
keyframe requests. There is no audio capture in this version, so volume controls
are disabled rather than faked.

---

## Quick start (development mode)

Requirements: **Bun 1.4+** (Node 20 + tsx also works), ffmpeg only if you want to
run the video simulator test.

```bash
bun install
bun run dev
```

Open http://localhost:5173. The deck shows a clearly labelled canvas:
`SIMULATED PREVIEW · NOT A VM STREAM`, plus an amber strip. This is the only mode
that simulates anything, and it cannot be mistaken for a live VM.

- Admin: http://localhost:5173/admin — the first boot prints a generated password
  to the console; it is also in `data/admin-password.txt`.
- The guest-agent token is in `data/agent-token.txt`.
- Run the full end-to-end suite: `bun run test`.
- Stream a real H.264 test pattern into the browser without the VM:
  `PMD_AGENT_TOKEN=$(cat data/agent-token.txt) bun scripts/agent-sim.mjs`
  (the simulator prints `INPUT ...` for every authorized event, which is useful
  for checking the controller pipeline).

The dev server is Vite on `5173` proxying `/api` and `/ws` to `127.0.0.1:8787`.
`bun run build` produces `frontend/dist`; the backend then serves it directly.

---

## Live setup

1. **VMware VM** — a Bazzite KDE Plasma guest with 4+ vCPUs, 8 GB RAM, 3D
   acceleration and a 1280×800 display. Follow
   [docs/SETUP-VMWARE.md](docs/SETUP-VMWARE.md).
2. **Guest agent** — copy `guest-agent/` into the VM, run `sudo ./install.sh`, add
   the host address and token to `/etc/playmydeck/agent.json`, then start
   `playmydeck-agent`. See [guest-agent/README.md](guest-agent/README.md).
3. **Host** — copy `.env.example` to `.env` and set at minimum:

   ```ini
   PMD_MODE=live
   PUBLIC_ORIGIN=https://deck.playmy.net
   VMX_PATH=C:\Users\you\Documents\Virtual Machines\Bazzite\Bazzite.vmx
   AGENT_BIND=0.0.0.0
   ```

   `bun run build && bun run start`. The dashboard's VM card should find the VMX
   and the agent should report `connected`.
4. **HTTPS** — put the site behind a TLS-terminating reverse proxy or a
   Cloudflare Tunnel. WSS is required for the stream outside localhost. See
   [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

The admin dashboard exposes VM start/stop/reset/snapshot-aware controls, stream
quality and keyframes, queue skip/end/pause/clear, chat moderation, settings,
agent details and logs. Admin endpoints require a signed HttpOnly cookie plus a
same-origin JSON request; the login is rate-limited.

---

## Configuration

All settings are environment variables (see `.env.example`). The most important:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PMD_MODE` | `dev` | `dev` = labelled simulation; `live` = VMware + agent only |
| `PUBLIC_ORIGIN` | `http://localhost:5173` | Canonical origin, cookie security and CSP |
| `DATA_DIR` | `./data` | Queue/settings/chat state, generated secrets |
| `SESSION_SECONDS` | `300` | Turn length (15–3600, editable in admin) |
| `CLAIM_SECONDS` | `20` | Window to claim a turn before it is skipped |
| `AGENT_BIND` / `AGENT_PORT` | `0.0.0.0` (live) / `8790` | Guest-agent listener |
| `VMX_PATH` / `VM_DIR` | auto-detect | VMware VM to control |
| `STREAM_BITRATE_KBPS` / `STREAM_FPS` | `5000` / `60` | Initial stream quality |
| `MAX_VIEWERS` | `250` | WebSocket capacity |

The queue, session and chat state live in `data/state.json`; secrets are
generated on first boot into `data/` (mode `0600`) and never committed. Initial
settings come from the environment, then from the dashboard.

---

## What is verified

Checked on this development machine (Windows, Bun 1.4.5):

- Backend and frontend TypeScript typecheck; production Vite build (63 modules).
- Production server boots, serves the SPA, `/api/health`, `/api/status`.
- `scripts/e2e.mjs` — **51/51**: auth and cross-origin refusal, viewer cookies,
  queue order, claim window, spectator and unclaimed input rejection, authorized
  input delivery to the agent, analog values, H.264 frames and keyframes,
  real relay fps/bitrate, chat broadcast and rate limiting, server-side expiry,
  release-all, automatic turn handover, admin skip/pause/settings/quality,
  restart persistence of queue, paused state and chat, agent reconnection.
- The simulator's stream is real H.264 parsed from ffmpeg. Chromium decoded it
  through the production WebCodecs player (794 frames, 1280×800, no overlay).

**Not verified here:** VMware VM start/stop/reset and VMX discovery on a real
installation, kmsgrab/x11grab capture inside Bazzite, `/dev/uinput` injection
into Steam, session switching, the production domain/TLS/Tunnel, and GPU
acceleration. The code reports those paths honestly rather than simulating them;
see [docs/TESTING.md](docs/TESTING.md) for the checklist to verify them on your
host.

Known limitations are deliberate and documented: no audio, Quick Access maps to
`F13` (bind it in Steam Input; there is no standard evdev Quick Access key),
Steam Gaming Mode may not obtain DRM master in a VM, and software H.264 encoding
is the baseline.

---

## Repository layout

```
backend/       Bun/Node HTTP + WebSocket server, queue, relay, API, VMware control
frontend/      React + Vite UI, WebCodecs player, on-screen controller
shared/        Shared protocol types (no runtime dependencies)
guest-agent/   Python agent for Bazzite: capture, uinput input, status, reconnect
scripts/       dev/build, end-to-end suite, ffmpeg H.264 agent simulator
docs/          Architecture, VMware setup, deployment, testing, agent protocol
deployment/    Cloudflare Tunnel, Caddy and systemd examples
virtualization/VMware/Bazzite notes and limitations
```

Further reading: [Architecture](docs/ARCHITECTURE.md) ·
[VMware setup](docs/SETUP-VMWARE.md) ·
[Deployment](docs/DEPLOYMENT.md) ·
[Testing](docs/TESTING.md) ·
[Agent protocol](docs/agent-protocol.md)
