# VM and Bazzite notes

The deck is a **real** Bazzite KDE Plasma VM. This directory records the VMware
and guest choices that make it work, and the parts that are host-dependent.

## Minimum VM shape

| Resource | Value |
| --- | --- |
| vCPU | 4 (8 if the host has headroom) |
| RAM | 8 GB |
| Disk | 40 GB+ |
| Graphics | 3D acceleration on, 1 GB graphics memory |
| Display | 1280×800, 100% scale, single screen |
| Network | NAT (VMnet8) or host-only |
| Firmware | UEFI, secure boot as the Bazzite image expects |

Bazzite is an atomic Fedora image. Layer packages with `rpm-ostree` and reboot;
do not try to `dnf install` system packages permanently.

## Display

- The Deck is 16:10. A 1280×800 guest resolution matches the controller layout
  and the default capture size. Higher resolutions work but cost software-encode
  CPU; lower ones look blurry.
- Keep KDE display scaling at 100%. Fractional scaling changes the effective
  resolution and makes text in the stream soft.
- Disable screen blanking, suspend and the lock screen for a public deck (or
  accept that viewers will see a lock screen). Auto-login is a security trade-off
  inside a disposable gaming VM.
- Set the VM to a single virtual monitor. Multi-monitor capture is not
  implemented.

## Wayland vs X11

Bazzite's Plasma session is Wayland by default. The agent's default `kmsgrab`
backend reads the DRM scanout and needs `CAP_SYS_ADMIN`; the systemd unit runs as
root for that reason. If the virtual GPU rejects kmsgrab, log into an X11 Plasma
session and set `"backend": "x11grab"` (with the session's `DISPLAY`, normally
`:0`). Do not present a fallback X11 session as the native Deck gaming session.

## Gaming Mode and gamescope

Bazzite can boot into a gamescope "Gaming Mode" session. In a VM, gamescope may
fail to become DRM master and fall back or fail. The practical path is a Plasma
session plus Steam Big Picture (`steam -gamepadui`), which still gives the console
UI and controller navigation. The admin "switch session" control only works if
`steamos-session-select` (or a configured command) exists and can switch this
image. The dashboard reports failure instead of pretending it switched.

## 3D acceleration and encoding

VMware's virtual GPU provides basic 3D for Plasma and lighter games. It is **not**
a GPU encoding path for PlayMyDeck: the agent encodes with libx264 on the CPU.
Do not tell players a game is GPU-accelerated because the app is streaming; say
what the VM actually reports. Heavy 3D games may not be playable in this VM at
all, which is a limit of the VM, not of the stream.

## Audio

There is no audio capture or playback in this version. The player UI disables the
volume control instead of showing a control that does nothing. Adding audio would
need a second encoded stream (Opus/AAC) or WebRTC.

## Networking

- NAT: the guest's default gateway is the host's VMnet8 adapter, usually
  `192.168.x.1`. Use that as the agent's `host`.
- Host-only: use the host's VMnet1 address. No internet access in the guest
  unless you add a second adapter.
- Bridged: the guest gets a LAN address; give the agent the host's LAN address.
- The agent connects **out** to the host. Do not port-forward into the guest.
- Allow 8790 on the host only from the VM subnet. Expose 8787 only behind the
  tunnel/reverse proxy.

## VMware control

The server controls the VM with `vmrun` (start, stop, reset, list, IP). VMware
Workstation exposes no input-injection API, which is why the guest agent exists.
Keep a snapshot after a clean agent install so a broken game or a bad update can
be rolled back without redoing the setup.

## Snapshot and recovery

- Take an "agent installed and logged in" snapshot before a public session.
- A VM reset drops the guest's uinput devices; the agent reconnects and recreates
  them on restart. Stop the turn before resetting a VM to avoid a stuck game.
- Restarting the VM while a player is connected: the server reports the VM as
  unavailable, releases input and keeps the queue; the player's turn continues
  only if the timer has not expired.

## Honest limits

- No GPU encoding claim, no native SteamOS Gaming Mode claim.
- No audio.
- Multi-monitor, HDR and fractional scaling are not supported.
- A virtual GPU may be too slow for modern 3D titles.
- Quick Access is `F13`, not a real Steam Deck QAM key.
- The guest agent's capture and input paths are implemented but not verified on
  the target VM from this development machine; follow
  [../docs/TESTING.md](../docs/TESTING.md).
