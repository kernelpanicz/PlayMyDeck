# PlayMyDeck guest agent

Runs inside the Bazzite VM. It is the only component that can capture the real
compositor and create real Linux input devices, so it is what makes the live
mode live rather than simulated.

- **Video:** captures the DRM/KMS scanout (Wayland) or the X11 screen with
  ffmpeg, encodes H.264 with libx264 and sends Annex-B access units over TCP.
- **Input:** creates a virtual Xbox-style gamepad, keyboard and mouse through
  `/dev/uinput`, and applies only the events the host authorizes.
- **Control:** status every 2 s, keyframe requests, live quality changes, session
  switching, liveness pings and safe release of every held input.

The wire protocol is specified in [../docs/agent-protocol.md](../docs/agent-protocol.md).

> **Not yet verified on the target VM.** The agent compiles and mirrors the
> tested protocol, but this repository was built on a Windows machine without the
> Bazzite guest. Treat the first install as a bring-up: follow the checklist in
> [../docs/TESTING.md](../docs/TESTING.md) and read the log.

## Requirements

- Bazzite / Fedora atomic with KDE Plasma (Wayland or X11).
- `ffmpeg` (Bazzite ships it; the installer can layer it).
- `python3-evdev` for `/dev/uinput` access.
- Root inside the VM (needed for `/dev/uinput` and for kmsgrab's
  `CAP_SYS_ADMIN`). The VM is a disposable gaming guest; the agent only makes
  one outbound connection to your host.
- Network route from the guest to the host's agent port (VMware NAT gateway,
  host-only network or bridged).

## Install

Bazzite boots into Gaming Mode, which has no terminal. Switch to **Desktop Mode**
(Steam → Power → Switch to Desktop) and open **Konsole** first. Copy this
directory into the guest (VMware shared folder, `scp`, or `git clone`), then:

```bash
sudo ./install.sh
sudo nano /etc/playmydeck/agent.json
sudo systemctl restart playmydeck-agent
journalctl -u playmydeck-agent -f
```

`install.sh` installs the service, copies the agent to
`/opt/playmydeck/playmydeck_agent.py`, creates the config from
`agent.json.example` and loads the `uinput` module. On Bazzite, packages are
layered with `rpm-ostree`; the script tells you when a reboot is needed.

Get the token from **Admin → Agent token** on the host, and set `host` to the
**host's VMware adapter**, normally the `.1` address of the VM's subnet. It is
**not** the guest's default gateway: on VMware NAT the gateway (usually `.2`) is
the NAT device, not the host. On Windows, `ipconfig` shows it as
`VMware Network Adapter VMnet8`:

```bash
ip -4 addr show                # note your subnet, e.g. 192.168.165.139/24
nc -vz 192.168.165.1 8790      # the host adapter, should say succeeded
```

## Configuration

`/etc/playmydeck/agent.json` (mode `0600`):

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | — | Host address of the PlayMyDeck server |
| `port` | `8790` | Agent listener port on the host |
| `token` | — | Shared secret from the admin dashboard |
| `mouseScale` | `1.0` | Multiplier for relative mouse movement |
| `video.backend` | `auto` | `auto`, `kmsgrab`, `x11grab` or `test` |
| `video.display` | `:0` | X display for `x11grab` |
| `video.width` / `height` | `1280` / `800` | Capture size |
| `video.fps` | `60` | Target frame rate |
| `video.bitrateKbps` | `5000` | Initial bitrate (admin can change it live) |
| `video.keyframeIntervalMs` | `1000` | GOP length; also replayed to new viewers |
| `sessionSwitch.gaming` | — | Command to switch to Gaming Mode |
| `sessionSwitch.desktop` | — | Command to switch to Desktop Mode |

`auto` tries kmsgrab when `/dev/dri/card0` exists, then x11grab. `test` is the
synthetic ffmpeg pattern and is never chosen automatically.

## Capture backends

| Backend | Use when | Notes |
| --- | --- | --- |
| `kmsgrab` | Wayland/KWin (the normal Bazzite session) | Needs `/dev/dri/card0` and `CAP_SYS_ADMIN`; works without a portal. Virtual GPUs vary; if it fails the agent falls back to x11grab. |
| `x11grab` | X11 session, or as a fallback | Finds the active session's `XAUTHORITY`, asks `xrandr` for the real screen size and scales it to the configured output. |
| `test` | Checking the link before installing the VM | A test pattern, never a claim of real capture. |

The encoder is **software libx264** (`ultrafast`, `zerolatency`). There is no
hardware-encoding claim; a GPU encode path can be added once it is verified on
the VM's virtual GPU.

## Input

The agent creates a gamepad with Xbox 360 IDs so Steam recognises it
(`045e:028e`), plus a keyboard and a mouse. The browser sends validated,
authorized events only; the agent clamps them again.

- Sticks and triggers are analog. L2/R2 update both the analog axis and the
  digital trigger button.
- `STEAM` sends `BTN_MODE`.
- `QUICK` sends **F13**, because Linux has no standard Quick Access key. Bind F13
  in Steam Input or Plasma if you want it to open a menu. This is deliberate and
  documented rather than pretending a Steam Deck QAM key exists on a generic pad.
- Keyboard mode and mouse mode are selected in the browser's controller panel.
  Relative mouse movement and wheel are forwarded; wheel direction is inverted
  correctly for Linux.
- `release-all` (turn end, disconnect, admin action) releases every held button
  and key and centres sticks/triggers. It is idempotent.

`steam -gamepadui` starts Big Picture inside a Plasma desktop session. Bazzite's
native Gaming Mode (gamescope) may not get DRM master inside a VM; if it does not
start, use the desktop session with Big Picture and do not present it as the
native Deck gaming session.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `bad-token` in the log | Copy the token again from **Admin → Agent token**; the host regenerates only if `data/agent-token.txt` is removed |
| `Connection refused` | Host firewall, wrong `host`, agent listener not running, or `AGENT_BIND=127.0.0.1` in dev mode |
| No video, capture error | `journalctl -u playmydeck-agent`; the agent falls back to `x11grab` after 10s without frames; confirm `/dev/dri/card0` and that ffmpeg exists |
| `x11grab` shows a black desktop | XWayland does not composite native Wayland windows; log out and pick Plasma (X11) at the login screen, or use `kmsgrab` |
| Gamepad missing in Steam | `ls /dev/uinput`, `modprobe uinput`, check the service is root, then restart Steam |
| Video plays but input does nothing | The viewer must claim the turn; check the host log for rejected input; verify the game window has focus |
| Stuck button | The host sends `release-all` on every turn end; restarting the agent also releases everything |
| Agent restarts every few seconds | It cannot connect; it retries with backoff and logs the reason |

## Security

- The agent is a **client**: it opens one outbound TCP connection and never
  listens on the network.
- The token is compared by the host in constant time; the agent reconnects with
  backoff and backs off harder after a rejection.
- Keep `agent.json` root-owned and `0600`; never commit it.
- Input is only applied after the host handshake, and the host only sends input
  for the authorized active player.
