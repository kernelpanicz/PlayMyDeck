#!/usr/bin/env bash
# Install the PlayMyDeck guest agent inside the Bazzite VM.
#
# Run this INSIDE the Bazzite guest, as root:
#   sudo ./install.sh
#
# It installs ffmpeg and python3-evdev, copies the agent to /opt/playmydeck,
# creates /etc/playmydeck/agent.json if missing and enables the service. Bazzite
# is an atomic Fedora image, so new packages may require a reboot before the
# agent can start.
set -euo pipefail

if [[ ${EUID} -ne 0 ]]; then
  echo "Run as root: sudo ./install.sh" >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR=/etc/playmydeck
CONFIG_FILE="$CONFIG_DIR/agent.json"

echo "==> Installing PlayMyDeck guest agent"
echo "    Bazzite Gaming Mode has no terminal; switch to Desktop Mode and open Konsole."

missing=()
FFMPEG_LAYERED=0
command -v ffmpeg >/dev/null 2>&1 || missing+=("ffmpeg")
python3 -c 'import evdev' >/dev/null 2>&1 || missing+=("python3-evdev")

if ((${#missing[@]} > 0)); then
  echo "==> Installing: ${missing[*]}"
  if command -v rpm-ostree >/dev/null 2>&1 && rpm-ostree status >/dev/null 2>&1; then
    rpm-ostree install --idempotent "${missing[@]}" || {
      echo "rpm-ostree could not install the packages automatically." >&2
      echo "Run: sudo rpm-ostree install ${missing[*]} && sudo systemctl reboot" >&2
      exit 1
    }
    printf '%s\n' "${missing[@]}" | grep -qx ffmpeg && FFMPEG_LAYERED=1
    NEEDS_REBOOT=1
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y "${missing[@]}"
  else
    echo "Install ${missing[*]} with your package manager, then re-run." >&2
    exit 1
  fi
fi

if [[ "$FFMPEG_LAYERED" != "1" ]]; then
  if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -qE '[[:space:]]libx264[[:space:]]'; then
    echo "ffmpeg does not provide the libx264 encoder." >&2
    echo "On Bazzite install the full ffmpeg build, then re-run:" >&2
    echo "  sudo rpm-ostree install ffmpeg && sudo systemctl reboot" >&2
    exit 1
  fi
fi

install -d -m 0755 /opt/playmydeck
install -m 0644 "$HERE/playmydeck_agent.py" /opt/playmydeck/playmydeck_agent.py
install -m 0644 "$HERE/playmydeck-agent.service" /etc/systemd/system/playmydeck-agent.service

if [[ ! -f "$CONFIG_FILE" ]]; then
  install -d -m 0700 "$CONFIG_DIR"
  if [[ -f "$HERE/agent.json" ]]; then
    install -m 0600 "$HERE/agent.json" "$CONFIG_FILE"
    # Do not leave a second token-bearing copy in /tmp or the transfer folder.
    rm -f "$HERE/agent.json"
    echo "==> Installed the pre-filled agent configuration"
  else
    install -m 0600 "$HERE/agent.json.example" "$CONFIG_FILE"
    echo
    echo "!! Edit $CONFIG_FILE first:"
    echo "   - host:  the host's VMware adapter address, usually 192.168.x.1"
    echo "            (VMnet8 on Windows). Do NOT use the guest's default"
    echo "            gateway (usually .2); that is the NAT device, not the host."
    echo "   - token: copy it from the PlayMyDeck admin dashboard"
    echo
  fi
fi

if [[ ! -e /dev/uinput ]]; then
  echo "==> Loading the uinput module"
  modprobe uinput || true
  echo "uinput" > /etc/modules-load.d/playmydeck.conf
fi

systemctl daemon-reload
systemctl enable playmydeck-agent.service

if [[ "${NEEDS_REBOOT:-0}" == "1" ]]; then
  echo
  echo "Packages were layered with rpm-ostree. Reboot the VM, then run:"
  echo "  sudo systemctl start playmydeck-agent"
  echo "  journalctl -u playmydeck-agent -f"
  exit 0
fi

systemctl restart playmydeck-agent.service
echo
echo "Agent installed. Follow its log with:"
echo "  journalctl -u playmydeck-agent -f"
