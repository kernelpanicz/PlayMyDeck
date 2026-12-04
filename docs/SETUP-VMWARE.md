# VMware Workstation + Bazzite setup

This is the live path: a real Bazzite KDE Plasma VM, controlled by `vmrun`, with
the PlayMyDeck agent inside it. Do the dev quick start first to confirm the app
works before touching the VM.

> The commands below are the intended path. They have not been executed against
> the target VM from this machine. Follow the verification checklist and read the
> logs; the app reports failures instead of simulating the VM.

## 1. Host prerequisites

- VMware Workstation Pro (or Player) with `vmrun.exe` installed. The server
  auto-detects it in the standard locations, or set `VMRUN_PATH`.
- Bun 1.4+ on the host. `bun run build` once, then run the server.
- The Bazzite VM already created and able to boot to the Plasma desktop.
- A 1280×800 display inside the guest (the Deck's aspect ratio). Other sizes
  work but the browser expects 16:10.

## 2. VM settings

| Setting | Recommendation | Why |
| --- | --- | --- |
| vCPUs | 4–8 | software H.264 plus the game |
| RAM | 8 GB (16 GB host) | Bazzite + Steam + game |
| Graphics | Accelerate 3D graphics ON, 1 GB graphics memory | Plasma needs it; not a GPU-encoding claim |
| Display | 1280×800, single monitor | matches the Deck layout and capture size |
| Network | NAT (VMnet8) or Host-only | the guest must reach the host's agent port |
| Audio | default | not streamed; the agent does not capture audio |
| Snapshots | create one named `playmydeck-clean` (or set `PMD_VM_SNAPSHOT`) | the admin "Reset to snapshot" action needs it |

VMware Tools should be installed in the guest (Bazzite usually includes
`open-vm-tools`); it improves input and display behaviour, but the PlayMyDeck
agent does not depend on it.

Find the VMX path on the host, or point the server at the folder:

```ini
VMX_PATH=C:\Users\you\Documents\Virtual Machines\Bazzite\Bazzite.vmx
# or
VM_DIR=C:\Users\you\Documents\Virtual Machines
```

`vmrun` is used to start, stop, reset and list the VM. The server never injects
input through VMware: that API does not exist. Input goes through the in-guest
agent and `/dev/uinput`.

## 3. Guest network and the agent

Inside the VM, switch from Gaming Mode to **Desktop Mode** (Steam → Power →
Switch to Desktop) and open Konsole; Gaming Mode has no terminal.

```bash
ip -4 addr show                  # note your subnet, e.g. 192.168.165.139/24
ping -c1 192.168.165.1           # the host's VMnet8 adapter, not the gateway
```

The agent's `host` is the **host's VMware adapter** (normally the `.1` address of
the guest's subnet; on Windows, `ipconfig` → `VMware Network Adapter VMnet8`).
It is not the guest's default gateway: on VMware NAT that gateway (usually `.2`)
is the NAT device, not the host.

Install the agent (copy the `guest-agent` folder into the VM first):

```bash
cd guest-agent
sudo ./install.sh
```

Edit `/etc/playmydeck/agent.json`:

```json
{
  "host": "192.168.237.1",
  "port": 8790,
  "token": "<from Admin → Agent token>",
  "video": { "backend": "auto", "width": 1280, "height": 800, "fps": 60, "bitrateKbps": 5000 }
}
```

Then:

```bash
sudo systemctl restart playmydeck-agent
journalctl -u playmydeck-agent -f
```

Host-side shortcut: build a pre-filled bundle (host, port and token included)
with `PMD_AGENT_HOST=192.168.165.1 bun run agent:bundle`, copy
`data/playmydeck-agent.tar.gz` into the guest, extract it and run
`sudo ./install.sh`. After the agent connects, delete the host copy:
`rm -rf data/agent-bundle data/playmydeck-agent.tar.gz`.

You should see `Virtual input devices ready` and `Connected to host`. On the
host's admin dashboard the agent card should report connected, with the capture
backend and input devices.

If `rpm-ostree` layered `ffmpeg`/`python3-evdev`, reboot the VM and start the
service again.

## 4. Steam and Gaming Mode

Bazzite defaults to a Wayland Plasma session. Start Steam Big Picture inside it:

```bash
steam -gamepadui
```

Bazzite's native Gaming Mode is a gamescope session that expects to own the DRM
output. Inside a VMware guest it may fail to become DRM master; do not present a
Plasma+Big Picture session as native SteamOS Gaming Mode. If
`steamos-session-select` exists and works on your image, configure it under
`sessionSwitch` in `agent.json`; otherwise leave it and the dashboard will report
that switching is unavailable.

The virtual gamepad appears to Steam as an Xbox 360 pad (`045e:028e`), so Steam
Input can map it. If a game only supports Steam Input, enable Steam Input for
that game. The `QUICK` button sends `F13`; bind it if you want it to do something
specific.

## 5. Firewall and exposure

The agent port is a **private control channel**. Do not expose it to the internet.

On Windows, allow inbound TCP 8790 only from the VMware network (VMnet8 subnet,
usually `192.168.x.0/24`):

```powershell
New-NetFirewallRule -DisplayName "PlayMyDeck agent (VMware NAT)" `
  -Direction Inbound -Protocol TCP -LocalPort 8790 `
  -RemoteAddress 192.168.237.0/24 -Action Allow
```

The web port (8787) should be bound to `127.0.0.1` behind the tunnel/reverse proxy;
do not port-forward it directly. See [DEPLOYMENT.md](DEPLOYMENT.md).

## 6. Verification checklist

On the host:

- `GET /api/health` shows `agent: true` and `mode: live`.
- Admin → VM: the VMX was discovered, state is running, start/stop work.
- Admin → Agent: connected, version `1.0.0`, capture `streaming`, gamepad
  `PlayMyDeck Virtual Gamepad`.
- Browser: the live screen appears; no "SIMULATED" watermark.
- Queue: claim a turn; the on-screen controller moves the VM's cursor/Steam UI.
- Release: click End turn; all buttons release, the next player starts.
- Disconnect the browser mid-turn; within the grace period reconnect and confirm
  the turn resumes, or let it end and confirm `release-all`.
- Stop the VM from the dashboard; the page reports unavailable instead of showing
  a fake stream.

Record what fails. In live mode the UI never falls back to the simulator, so an
unavailable path stays visibly unavailable.

## 7. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `vmrun` not found | Workstation/Player not installed, or set `VMRUN_PATH` |
| VM not auto-detected | set `VMX_PATH` or `VM_DIR` |
| Agent connects then `bad-token` | token mismatch; copy it again from the dashboard |
| No video, `kmsgrab` error | virtual GPU/DRM limitation; the agent automatically falls back to `x11grab` after 10s without frames |
| `x11grab` shows a black desktop | XWayland does not composite native Wayland windows; log out and pick Plasma (X11) at the login screen, or use `kmsgrab` |
| Capture dies with EGL/DRM errors | try an X11 session, or verify `/dev/dri/card0` exists in the guest |
| Steam does not see the pad | `/dev/uinput` missing or service not root; `modprobe uinput`; restart Steam |
| Input works in Plasma but not in a game | the game window does not have focus, or Steam Input is disabled for that game |
| Video is slow | software encoding is the baseline; lower fps/bitrate in the dashboard or give the VM more vCPUs |
| No audio | intentional in this version; there is no audio capture path |

## 8. Honest limits

- **No GPU encoding claim.** The agent uses libx264. VAAPI/NVENC may work on some
  virtual GPUs but is not implemented or verified here.
- **No native Gaming Mode claim.** gamescope in a VM is host-dependent.
- **No host-side capture.** kmsgrab/x11grab run inside the guest; the host cannot
  see the VM's framebuffer without them.
- **No audio.** The player UI disables volume instead of pretending.
- **Quick Access** maps to F13 because generic Linux input has no QAM key.
