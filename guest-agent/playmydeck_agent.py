#!/usr/bin/env python3
"""
PlayMyDeck guest agent.

Runs inside the Bazzite VM and is the only component that touches the real
guest: it captures the compositor's H.264 stream and creates a real
/dev/uinput gamepad, keyboard and mouse. The host never simulates this link.

Protocol: docs/agent-protocol.md. Configuration: /etc/playmydeck/agent.json
(see agent.json.example). Install: install.sh.

Capture backends
  kmsgrab   DRM/KMS scanout capture. Works under Wayland/KWin and does not need
            a compositor portal. Needs CAP_SYS_ADMIN and /dev/dri/card0, which
            is why the systemd unit runs as root inside the VM. Not verified on
            every virtual GPU; if it fails the agent falls back to x11grab.
  x11grab   X11 screen capture through ffmpeg. Needs DISPLAY/XAUTHORITY of the
            logged-in Plasma session.
  test      A synthesised ffmpeg test pattern, for testing the link only. It is
            never selected automatically: set it explicitly.

Encoder: libx264 (ultrafast, zerolatency). There is no claim of hardware
encoding; VAAPI may be added later once it has been verified on the VM's GPU.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import queue
import random
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Iterable

VERSION = "1.0.0"
DEFAULT_CONFIG_PATH = "/etc/playmydeck/agent.json"
PROTOCOL_LOG_INTERVAL = 0.5  # guest -> host log rate limit (2/s)

PAD_BUTTONS = {
    "A",
    "B",
    "X",
    "Y",
    "DPAD_UP",
    "DPAD_DOWN",
    "DPAD_LEFT",
    "DPAD_RIGHT",
    "L1",
    "R1",
    "L2",
    "R2",
    "L3",
    "R3",
    "STEAM",
    "QUICK",
    "START",
    "SELECT",
}

_print_lock = threading.Lock()


def log(level: str, message: str) -> None:
    stamp = time.strftime("%H:%M:%S")
    with _print_lock:
        print(f"[{stamp}] {level.upper():5} {message}", flush=True)


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------


@dataclass
class VideoSettings:
    width: int = 1280
    height: int = 800
    fps: int = 60
    bitrate_kbps: int = 5000
    keyframe_interval_ms: int = 1000
    backend: str = "auto"
    display: str = ":0"


@dataclass
class Config:
    host: str = ""
    port: int = 8790
    token: str = ""
    video: VideoSettings = field(default_factory=VideoSettings)
    session_switch: dict[str, str] = field(default_factory=dict)
    mouse_scale: float = 1.0
    encoder: str = "libx264"

    @staticmethod
    def load(path: str) -> "Config":
        config = Config()
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as handle:
                raw = json.load(handle)
        elif os.path.exists(os.path.join(os.path.dirname(__file__), "agent.json")):
            local = os.path.join(os.path.dirname(__file__), "agent.json")
            log("warn", f"Using {local}; the installed config belongs in {path}")
            with open(local, "r", encoding="utf-8") as handle:
                raw = json.load(handle)
        else:
            raise SystemExit(
                f"Missing {path}. Copy agent.json.example there and add the token "
                "shown in the PlayMyDeck admin dashboard."
            )

        config.host = str(raw.get("host") or "")
        config.port = int(raw.get("port") or 8790)
        config.token = str(raw.get("token") or "")
        config.mouse_scale = float(raw.get("mouseScale") or 1.0)

        video = raw.get("video") or {}
        config.video = VideoSettings(
            width=max(320, min(3840, int(video.get("width") or 1280))),
            height=max(200, min(2160, int(video.get("height") or 800))),
            fps=max(15, min(120, int(video.get("fps") or 60))),
            bitrate_kbps=max(300, min(30000, int(video.get("bitrateKbps") or 5000))),
            keyframe_interval_ms=max(250, min(5000, int(video.get("keyframeIntervalMs") or 1000))),
            backend=str(video.get("backend") or "auto"),
            display=str(video.get("display") or ":0"),
        )
        config.encoder = str(video.get("encoder") or "libx264")

        switch = raw.get("sessionSwitch") or {}
        config.session_switch = {
            key: str(value)
            for key, value in switch.items()
            if key in ("gaming", "desktop") and isinstance(value, str) and value.strip()
        }

        # Environment overrides make local testing and one-off changes easy.
        config.host = os.environ.get("PMD_HOST", config.host)
        config.port = int(os.environ.get("PMD_PORT", config.port))
        config.token = os.environ.get("PMD_TOKEN", config.token)
        config.video.backend = os.environ.get("PMD_CAPTURE", config.video.backend)
        config.video.display = os.environ.get("PMD_DISPLAY", config.video.display)
        config.video.fps = int(os.environ.get("PMD_FPS", config.video.fps))
        config.video.bitrate_kbps = int(os.environ.get("PMD_BITRATE_KBPS", config.video.bitrate_kbps))

        if not config.host:
            raise SystemExit("agent.json must set 'host' to the PlayMyDeck host IP.")
        if not config.token:
            raise SystemExit("agent.json must set 'token' (copy it from the dashboard).")
        return config


# ---------------------------------------------------------------------------
# Link to the host
# ---------------------------------------------------------------------------


class Link:
    """One authenticated connection: JSON control channel plus framed video."""

    def __init__(self, sock: socket.socket) -> None:
        self.sock = sock
        self.closed = threading.Event()
        self.send_lock = threading.Lock()
        self.video_queue: "queue.Queue[tuple[bytes, bytes, bool]]" = queue.Queue(maxsize=6)
        self.writer = threading.Thread(target=self._write_video, name="video-writer", daemon=True)
        self.frames_sent = 0
        self.frames_dropped = 0
        self.last_frame_at = 0.0
        self.last_keyframe_at = 0.0
        self.started_at = time.time()
        self.log_times: list[float] = []

    def send_json(self, payload: dict[str, Any]) -> bool:
        if self.closed.is_set():
            return False
        data = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        try:
            with self.send_lock:
                self.sock.sendall(data)
            return True
        except OSError:
            self.close()
            return False

    def send_guest_log(self, level: str, message: str) -> None:
        now = time.monotonic()
        self.log_times = [stamp for stamp in self.log_times if now - stamp < PROTOCOL_LOG_INTERVAL]
        if len(self.log_times) >= 2:
            return
        self.log_times.append(now)
        self.send_json({"op": "log", "level": level, "message": message[:500]})

    def send_frame(self, payload: bytes, keyframe: bool, pts_ms: int) -> None:
        if self.closed.is_set():
            return
        header = struct.pack("!4sB3xII", b"PMD1", 1 if keyframe else 0, pts_ms & 0xFFFFFFFF, len(payload))
        item = (header, payload, keyframe)
        try:
            self.video_queue.put_nowait(item)
        except queue.Full:
            self.frames_dropped += 1
            if keyframe:
                # A fresh keyframe matters more than an older delta.
                try:
                    self.video_queue.get_nowait()
                except queue.Empty:
                    pass
                try:
                    self.video_queue.put_nowait(item)
                except queue.Full:
                    pass
        self.last_frame_at = time.time()
        if keyframe:
            self.last_keyframe_at = time.time()

    def _write_video(self) -> None:
        while not self.closed.is_set():
            try:
                header, payload, _keyframe = self.video_queue.get(timeout=0.2)
            except queue.Empty:
                continue
            try:
                with self.send_lock:
                    self.sock.sendall(header + payload)
                self.frames_sent += 1
            except OSError:
                self.close()
                return

    def close(self) -> None:
        if self.closed.is_set():
            return
        self.closed.set()
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass

    def start_writer(self) -> None:
        self.writer.start()


# ---------------------------------------------------------------------------
# Real input injection through /dev/uinput
# ---------------------------------------------------------------------------


class InputManager:
    """Creates a real virtual Xbox-style pad, keyboard and mouse."""

    def __init__(self, mouse_scale: float = 1.0) -> None:
        self.mouse_scale = mouse_scale
        self.pad = None
        self.keyboard = None
        self.mouse = None
        self.evdev = None
        self.abs_info = None
        self.ecodes = None
        self.key_codes: dict[str, int] = {}
        self.pressed_buttons: set[str] = set()
        self.pressed_keys: set[int] = set()
        self.pressed_mouse: set[int] = set()
        self.sticks = {"l": (0, 0), "r": (0, 0)}
        self.triggers = {"l": 0, "r": 0}
        self.last_error: str | None = None

    @property
    def gamepad_name(self) -> str | None:
        return "PlayMyDeck Virtual Gamepad" if self.pad else None

    def open(self) -> bool:
        try:
            from evdev import AbsInfo, UInput, ecodes  # type: ignore
        except ImportError:
            self.last_error = "python3-evdev is not installed; input injection is unavailable."
            log("error", self.last_error)
            return False

        self.evdev = UInput
        self.abs_info = AbsInfo
        self.ecodes = ecodes
        self._build_key_map()
        if not os.path.exists("/dev/uinput"):
            self.last_error = "/dev/uinput is missing (load the uinput module)."
            log("error", self.last_error)
            return False

        pad_events = {
            ecodes.EV_KEY: [
                ecodes.BTN_A,
                ecodes.BTN_B,
                ecodes.BTN_X,
                ecodes.BTN_Y,
                ecodes.BTN_TL,
                ecodes.BTN_TR,
                ecodes.BTN_TL2,
                ecodes.BTN_TR2,
                ecodes.BTN_SELECT,
                ecodes.BTN_START,
                ecodes.BTN_MODE,
                ecodes.BTN_THUMBL,
                ecodes.BTN_THUMBR,
            ],
            ecodes.EV_ABS: [
                (ecodes.ABS_X, AbsInfo(0, -32768, 32767, 16, 128, 0)),
                (ecodes.ABS_Y, AbsInfo(0, -32768, 32767, 16, 128, 0)),
                (ecodes.ABS_RX, AbsInfo(0, -32768, 32767, 16, 128, 0)),
                (ecodes.ABS_RY, AbsInfo(0, -32768, 32767, 16, 128, 0)),
                (ecodes.ABS_Z, AbsInfo(0, 0, 255, 0, 0, 0)),
                (ecodes.ABS_RZ, AbsInfo(0, 0, 255, 0, 0, 0)),
                (ecodes.ABS_HAT0X, AbsInfo(0, -1, 1, 0, 0, 0)),
                (ecodes.ABS_HAT0Y, AbsInfo(0, -1, 1, 0, 0, 0)),
            ],
        }
        try:
            self.pad = UInput(
                pad_events,
                name="PlayMyDeck Virtual Gamepad",
                vendor=0x045E,  # Xbox 360 controller IDs help Steam recognise it
                product=0x028E,
                version=0x0110,
                bustype=ecodes.BUS_USB,
            )
            self.pad.syn()
        except OSError as error:
            self.pad = None
            self.last_error = f"Could not create the virtual gamepad: {error}"
            log("error", self.last_error)

        try:
            self.keyboard = UInput(
                {ecodes.EV_KEY: list(set(self.key_codes.values()))},
                name="PlayMyDeck Virtual Keyboard",
                vendor=0x045E,
                product=0x028E,
                version=0x0110,
                bustype=ecodes.BUS_USB,
            )
            self.keyboard.syn()
        except OSError as error:
            self.keyboard = None
            log("warn", f"Could not create the virtual keyboard: {error}")

        try:
            self.mouse = UInput(
                {
                    ecodes.EV_KEY: [ecodes.BTN_LEFT, ecodes.BTN_MIDDLE, ecodes.BTN_RIGHT],
                    ecodes.EV_REL: [ecodes.REL_X, ecodes.REL_Y, ecodes.REL_WHEEL],
                },
                name="PlayMyDeck Virtual Mouse",
                vendor=0x045E,
                product=0x028E,
                version=0x0110,
                bustype=ecodes.BUS_USB,
            )
            self.mouse.syn()
        except OSError as error:
            self.mouse = None
            log("warn", f"Could not create the virtual mouse: {error}")

        ready = bool(self.pad or self.keyboard or self.mouse)
        if ready:
            log("info", "Virtual input devices ready (gamepad=%s, keyboard=%s, mouse=%s)" % (
                bool(self.pad), bool(self.keyboard), bool(self.mouse)))
        return ready

    def _build_key_map(self) -> None:
        ecodes = self.ecodes
        mapping = {
            "Space": "KEY_SPACE",
            "Enter": "KEY_ENTER",
            "Escape": "KEY_ESC",
            "Tab": "KEY_TAB",
            "Backspace": "KEY_BACKSPACE",
            "ShiftLeft": "KEY_LEFTSHIFT",
            "ShiftRight": "KEY_RIGHTSHIFT",
            "ControlLeft": "KEY_LEFTCTRL",
            "ControlRight": "KEY_RIGHTCTRL",
            "AltLeft": "KEY_LEFTALT",
            "AltRight": "KEY_RIGHTALT",
            "MetaLeft": "KEY_LEFTMETA",
            "MetaRight": "KEY_RIGHTMETA",
            "CapsLock": "KEY_CAPSLOCK",
            "Minus": "KEY_MINUS",
            "Equal": "KEY_EQUAL",
            "BracketLeft": "KEY_LEFTBRACE",
            "BracketRight": "KEY_RIGHTBRACE",
            "Semicolon": "KEY_SEMICOLON",
            "Quote": "KEY_APOSTROPHE",
            "Backquote": "KEY_GRAVE",
            "Comma": "KEY_COMMA",
            "Period": "KEY_DOT",
            "Slash": "KEY_SLASH",
            "Backslash": "KEY_BACKSLASH",
            "Insert": "KEY_INSERT",
            "Delete": "KEY_DELETE",
            "Home": "KEY_HOME",
            "End": "KEY_END",
            "PageUp": "KEY_PAGEUP",
            "PageDown": "KEY_PAGEDOWN",
            "ArrowUp": "KEY_UP",
            "ArrowDown": "KEY_DOWN",
            "ArrowLeft": "KEY_LEFT",
            "ArrowRight": "KEY_RIGHT",
        }
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            mapping[f"Key{letter}"] = f"KEY_{letter}"
        for digit in "0123456789":
            mapping[f"Digit{digit}"] = f"KEY_{digit}"
        for number in range(1, 13):
            mapping[f"F{number}"] = f"KEY_F{number}"

        for code, name in mapping.items():
            value = ecodes.ecodes.get(name)
            if isinstance(value, int):
                self.key_codes[code] = value

    # -- event handling -----------------------------------------------------

    def apply(self, events: Iterable[dict[str, Any]]) -> None:
        if not (self.pad or self.keyboard or self.mouse):
            return
        pad_touched = False
        keyboard_touched = False
        mouse_touched = False

        for raw in events:
            if not isinstance(raw, dict):
                continue
            kind = raw.get("t")
            try:
                if kind == "btn":
                    pad_touched = self._pad_button(raw, pad_touched)
                elif kind == "ax":
                    pad_touched = self._stick(raw, pad_touched)
                elif kind == "tr":
                    pad_touched = self._trigger(raw, pad_touched)
                elif kind == "key":
                    keyboard_touched = self._key(raw, keyboard_touched)
                elif kind == "mouse":
                    mouse_touched = self._mouse_move(raw, mouse_touched)
                elif kind == "mousebtn":
                    mouse_touched = self._mouse_button(raw, mouse_touched)
                elif kind == "wheel":
                    mouse_touched = self._wheel(raw, mouse_touched)
            except (OSError, ValueError) as error:
                log("warn", f"Input event failed: {error}")

        for device, touched in (
            (self.pad, pad_touched),
            (self.keyboard, keyboard_touched),
            (self.mouse, mouse_touched),
        ):
            if device and touched:
                try:
                    device.syn()
                except OSError:
                    pass

    def _pad_button(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.pad:
            return touched
        button = raw.get("c")
        pressed = bool(raw.get("v"))
        if button not in PAD_BUTTONS:
            return touched
        ecodes = self.ecodes
        if button == "L2":
            self.triggers["l"] = 255 if pressed else 0
            self.pad.write(ecodes.EV_ABS, ecodes.ABS_Z, self.triggers["l"])
            self.pad.write(ecodes.EV_KEY, ecodes.BTN_TL2, 1 if pressed else 0)
            return True
        if button == "R2":
            self.triggers["r"] = 255 if pressed else 0
            self.pad.write(ecodes.EV_ABS, ecodes.ABS_RZ, self.triggers["r"])
            self.pad.write(ecodes.EV_KEY, ecodes.BTN_TR2, 1 if pressed else 0)
            return True
        if button in ("DPAD_UP", "DPAD_DOWN", "DPAD_LEFT", "DPAD_RIGHT"):
            direction = {
                "DPAD_UP": (ecodes.ABS_HAT0Y, -1),
                "DPAD_DOWN": (ecodes.ABS_HAT0Y, 1),
                "DPAD_LEFT": (ecodes.ABS_HAT0X, -1),
                "DPAD_RIGHT": (ecodes.ABS_HAT0X, 1),
            }
            axis = direction[button][0]
            if pressed:
                self.pressed_buttons.add(button)
            else:
                self.pressed_buttons.discard(button)
            # Recompute the axis from every held direction so releasing one
            # arrow cannot clear a still-held opposite arrow.
            value = 0
            for name, (candidate_axis, candidate_value) in direction.items():
                if candidate_axis == axis and name in self.pressed_buttons:
                    value = candidate_value
            self.pad.write(ecodes.EV_ABS, axis, value)
            return True
        if button == "QUICK":
            # No standard evdev code exists for Deck's Quick Access button.
            # F13 is deliberately unused on desktop Linux and can be bound in
            # Steam Input or Plasma to whatever the operator wants.
            if self.keyboard:
                code = self.ecodes.ecodes.get("KEY_F13")
                if pressed:
                    self.pressed_keys.add(code)
                else:
                    self.pressed_keys.discard(code)
                self.keyboard.write(ecodes.EV_KEY, code, 1 if pressed else 0)
                self.keyboard.syn()
            return touched
        code = {
            "A": ecodes.BTN_A,
            "B": ecodes.BTN_B,
            "X": ecodes.BTN_X,
            "Y": ecodes.BTN_Y,
            "L1": ecodes.BTN_TL,
            "R1": ecodes.BTN_TR,
            "L3": ecodes.BTN_THUMBL,
            "R3": ecodes.BTN_THUMBR,
            "START": ecodes.BTN_START,
            "SELECT": ecodes.BTN_SELECT,
            "STEAM": ecodes.BTN_MODE,
        }.get(button)
        if code is None:
            return touched
        if pressed:
            self.pressed_buttons.add(button)
        else:
            self.pressed_buttons.discard(button)
        self.pad.write(ecodes.EV_KEY, code, 1 if pressed else 0)
        return True

    def _stick(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.pad:
            return touched
        side = "r" if raw.get("s") == "r" else "l"
        x = max(-1.0, min(1.0, float(raw.get("x") or 0)))
        y = max(-1.0, min(1.0, float(raw.get("y") or 0)))
        self.sticks[side] = (x, y)
        ecodes = self.ecodes
        self.pad.write(ecodes.EV_ABS, ecodes.ABS_X if side == "l" else ecodes.ABS_RX, int(x * 32767))
        self.pad.write(ecodes.EV_ABS, ecodes.ABS_Y if side == "l" else ecodes.ABS_RY, int(y * 32767))
        return True

    def _trigger(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.pad:
            return touched
        side = "r" if raw.get("s") == "r" else "l"
        value = max(0.0, min(1.0, float(raw.get("v") or 0)))
        self.triggers[side] = int(round(value * 255))
        ecodes = self.ecodes
        self.pad.write(ecodes.EV_ABS, ecodes.ABS_RZ if side == "r" else ecodes.ABS_Z, self.triggers[side])
        button = ecodes.BTN_TR2 if side == "r" else ecodes.BTN_TL2
        self.pad.write(ecodes.EV_KEY, button, 1 if value > 0.5 else 0)
        return True

    def _key(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.keyboard:
            return touched
        code = self.key_codes.get(str(raw.get("c")))
        if code is None:
            return touched
        pressed = bool(raw.get("v"))
        if pressed:
            self.pressed_keys.add(code)
        else:
            self.pressed_keys.discard(code)
        self.keyboard.write(self.ecodes.EV_KEY, code, 1 if pressed else 0)
        return True

    def _mouse_move(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.mouse:
            return touched
        dx = max(-500.0, min(500.0, float(raw.get("dx") or 0))) * self.mouse_scale
        dy = max(-500.0, min(500.0, float(raw.get("dy") or 0))) * self.mouse_scale
        if dx:
            self.mouse.write(self.ecodes.EV_REL, self.ecodes.REL_X, int(round(dx)))
        if dy:
            self.mouse.write(self.ecodes.EV_REL, self.ecodes.REL_Y, int(round(dy)))
        return True

    def _mouse_button(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.mouse:
            return touched
        button = int(raw.get("b") or 0)
        code = {0: self.ecodes.BTN_LEFT, 1: self.ecodes.BTN_MIDDLE, 2: self.ecodes.BTN_RIGHT}.get(button)
        if code is None:
            return touched
        pressed = bool(raw.get("v"))
        if pressed:
            self.pressed_mouse.add(code)
        else:
            self.pressed_mouse.discard(code)
        self.mouse.write(self.ecodes.EV_KEY, code, 1 if pressed else 0)
        return True

    def _wheel(self, raw: dict[str, Any], touched: bool) -> bool:
        if not self.mouse:
            return touched
        dy = max(-10.0, min(10.0, float(raw.get("dy") or 0)))
        if dy:
            # Browser wheel: positive = down. Linux REL_WHEEL: positive = up.
            self.mouse.write(self.ecodes.EV_REL, self.ecodes.REL_WHEEL, int(round(-dy)))
        return True

    def release_all(self) -> None:
        """Idempotent: releases everything, including after a broken link."""
        ecodes = self.ecodes
        try:
            if self.pad:
                for button in list(self.pressed_buttons):
                    code = {
                        "A": ecodes.BTN_A,
                        "B": ecodes.BTN_B,
                        "X": ecodes.BTN_X,
                        "Y": ecodes.BTN_Y,
                        "L1": ecodes.BTN_TL,
                        "R1": ecodes.BTN_TR,
                        "L3": ecodes.BTN_THUMBL,
                        "R3": ecodes.BTN_THUMBR,
                        "START": ecodes.BTN_START,
                        "SELECT": ecodes.BTN_SELECT,
                        "STEAM": ecodes.BTN_MODE,
                    }.get(button)
                    if code:
                        self.pad.write(ecodes.EV_KEY, code, 0)
                for axis in (ecodes.ABS_X, ecodes.ABS_Y, ecodes.ABS_RX, ecodes.ABS_RY):
                    self.pad.write(ecodes.EV_ABS, axis, 0)
                for axis in (ecodes.ABS_Z, ecodes.ABS_RZ, ecodes.ABS_HAT0X, ecodes.ABS_HAT0Y):
                    self.pad.write(ecodes.EV_ABS, axis, 0)
                self.pad.write(ecodes.EV_KEY, ecodes.BTN_TL2, 0)
                self.pad.write(ecodes.EV_KEY, ecodes.BTN_TR2, 0)
                self.pad.syn()
            if self.keyboard:
                for code in list(self.pressed_keys):
                    self.keyboard.write(ecodes.EV_KEY, code, 0)
                self.keyboard.syn()
            if self.mouse:
                for code in list(self.pressed_mouse):
                    self.mouse.write(ecodes.EV_KEY, code, 0)
                self.mouse.syn()
        except OSError:
            pass
        self.pressed_buttons.clear()
        self.pressed_keys.clear()
        self.pressed_mouse.clear()
        self.sticks = {"l": (0, 0), "r": (0, 0)}
        self.triggers = {"l": 0, "r": 0}


# ---------------------------------------------------------------------------
# Video capture and framing
# ---------------------------------------------------------------------------


def split_nal_units(buffer: bytes) -> tuple[list[bytes], bytes]:
    starts: list[int] = []
    index = 0
    while index + 3 < len(buffer):
        if buffer[index] == 0 and buffer[index + 1] == 0 and buffer[index + 2] == 1:
            starts.append(index)
            index += 3
        else:
            index += 1
    if len(starts) < 2:
        return [], buffer
    units: list[bytes] = []
    for position in range(len(starts) - 1):
        start = starts[position]
        end = starts[position + 1]
        payload_start = start + 3
        if payload_start < end and buffer[payload_start] == 0:
            payload_start += 1
        if end > payload_start:
            units.append(buffer[payload_start:end])
    return units, buffer[starts[-1]:]


def codec_string_from_sps(sps: bytes) -> str | None:
    if len(sps) < 4:
        return None
    return "avc1.%02x%02x%02x" % (sps[1], sps[2], sps[3])


def find_xauthority() -> str | None:
    """Find the active session's X cookie so a root service can use x11grab."""
    patterns = (
        "/run/user/*/xauth_*",
        "/run/user/*/.Xauthority",
        "/run/user/*/gdm/Xauthority",
        "/home/*/.Xauthority",
        "/root/.Xauthority",
    )
    paths: list[str] = []
    for pattern in patterns:
        for candidate in glob.glob(pattern):
            if os.path.isfile(candidate):
                paths.append(candidate)
    if not paths:
        return None
    try:
        paths.sort(key=os.path.getmtime, reverse=True)
    except OSError:
        pass
    return paths[0]


def x11_screen_size(display: str, env: dict[str, str]) -> tuple[int, int] | None:
    """Ask xrandr for the real screen size instead of assuming 1280x800."""
    command = ["xrandr", "--current", "--display", display]
    try:
        result = subprocess.run(
            command,
            env={**env, "LC_ALL": "C"},
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=3,
            text=True,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    match = re.search(r"current\s+(\d+)\s*x\s*(\d+)", result.stdout or "")
    if not match:
        return None
    width, height = int(match.group(1)), int(match.group(2))
    return (width, height) if width >= 320 and height >= 200 else None


class Capture:
    """Owns ffmpeg, parses access units and feeds framed video to the link."""

    def __init__(self, link: Link, config: Config) -> None:
        self.link = link
        self.config = config
        self.settings = config.video
        self.thread: threading.Thread | None = None
        self.running = False
        self.process: subprocess.Popen[bytes] | None = None
        self.restart = threading.Event()
        self.lock = threading.Lock()
        self.state = "starting"
        self.backend = ""
        self.encoder = "libx264"
        self.sps: bytes | None = None
        self.pps: bytes | None = None
        self.codec_string: str | None = None
        self.last_keyframe = 0.0
        self.restart_at = 0.0
        self.frames = 0
        self.dropped = 0
        self.buffer = b""
        self.au: list[bytes] = []
        self.au_has_slice = False
        self.backends = self._candidate_backends()
        self.last_data_at = 0.0
        self.watchdog_fired = False

    def _candidate_backends(self) -> list[str]:
        requested = (self.settings.backend or "auto").lower()
        if requested in ("kmsgrab", "x11grab", "test"):
            return [requested]
        candidates: list[str] = []
        if os.path.exists("/dev/dri/card0"):
            candidates.append("kmsgrab")
        if os.environ.get("DISPLAY") or self.settings.display:
            candidates.append("x11grab")
        if not candidates:
            candidates = ["kmsgrab", "x11grab"]
        return candidates

    def start(self) -> None:
        self.running = True
        self.thread = threading.Thread(target=self._run, name="capture", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.running = False
        self._kill()
        if self.thread:
            self.thread.join(timeout=4)
            self.thread = None

    def update(self, patch: dict[str, Any]) -> None:
        changed = False
        with self.lock:
            for key, value in patch.items():
                if key in ("bitrateKbps", "fps", "width", "height") and isinstance(value, (int, float)):
                    attribute = "bitrate_kbps" if key == "bitrateKbps" else key
                    if getattr(self.settings, attribute) != int(value):
                        setattr(self.settings, attribute, int(value))
                        changed = True
                if key == "captureBackend" and isinstance(value, str) and value != self.settings.backend:
                    self.settings.backend = value
                    self.backends = self._candidate_backends()
                    changed = True
        if changed:
            log("info", "Video settings changed; restarting the encoder")
            self.request_keyframe(force=True)

    def request_keyframe(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force:
            # A keyframe is only one GOP away; restarting the pipeline every
            # time a browser calls request-keyframe would be worse.
            if now - self.last_keyframe < 1.5:
                return
            if now - self.restart_at < 3.0:
                return
        elif now - self.restart_at < 1.0:
            return
        self.restart_at = now
        self.restart.set()
        self._kill()

    def _kill(self) -> None:
        process = self.process
        if process and process.poll() is None:
            try:
                process.kill()
            except OSError:
                pass

    def _capture_env(self) -> dict[str, str]:
        env = dict(os.environ)
        env["DISPLAY"] = self.settings.display
        if not env.get("XAUTHORITY"):
            auth = find_xauthority()
            if auth:
                env["XAUTHORITY"] = auth
                log("info", f"Using XAUTHORITY {auth} for x11grab")
            else:
                log("warn", "No XAUTHORITY found; x11grab may not be able to read the screen")
        return env

    def _command(self, backend: str) -> list[str]:
        settings = self.settings
        width, height = settings.width, settings.height
        gop = max(1, round(settings.fps * settings.keyframe_interval_ms / 1000))
        base = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"]
        if backend == "kmsgrab":
            source = [
                "-f", "kmsgrab", "-framerate", str(settings.fps), "-i", "-",
                "-vf", f"hwdownload,format=bgr0,scale={width}:{height}",
            ]
        elif backend == "x11grab":
            env = self._capture_env()
            screen_w, screen_h = x11_screen_size(settings.display, env) or (width, height)
            source = [
                "-f", "x11grab", "-draw_mouse", "0", "-framerate", str(settings.fps),
                "-video_size", f"{screen_w}x{screen_h}", "-i", settings.display,
                "-vf", f"scale={width}:{height}",
            ]
        else:
            source = [
                "-re", "-f", "lavfi", "-i",
                f"testsrc2=size={width}x{height}:rate={settings.fps}",
            ]
        encode = [
            "-an",
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-tune", "zerolatency",
            "-profile:v", "main",
            "-g", str(gop),
            "-keyint_min", str(gop),
            "-sc_threshold", "0",
            "-b:v", f"{settings.bitrate_kbps}k",
            "-maxrate", f"{settings.bitrate_kbps}k",
            "-bufsize", f"{settings.bitrate_kbps * 2}k",
            "-pix_fmt", "yuv420p",
            "-f", "h264",
            "pipe:1",
        ]
        return base + source + encode

    def _run(self) -> None:
        index = 0
        failures = 0
        while self.running and not self.link.closed.is_set():
            self.restart.clear()
            backend = self.backends[min(index, len(self.backends) - 1)]
            command = self._command(backend)
            log("info", f"Starting capture backend '{backend}': {' '.join(command)}")
            started = time.monotonic()
            try:
                process = subprocess.Popen(
                    command,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    bufsize=0,
                    env=self._capture_env() if backend == "x11grab" else None,
                )
            except FileNotFoundError:
                self._error("ffmpeg is not installed; video capture is unavailable.")
                self.state = "error"
                time.sleep(5)
                continue
            except OSError as error:
                self._error(f"Could not start ffmpeg: {error}")
                time.sleep(3)
                continue
            self.process = process
            self.backend = backend
            self.state = "starting"
            self.buffer = b""
            self.au = []
            self.au_has_slice = False
            self.last_data_at = time.monotonic()
            self.watchdog_fired = False
            stderr_thread = threading.Thread(target=self._read_stderr, args=(process,), daemon=True)
            stderr_thread.start()
            watchdog = threading.Thread(
                target=self._watch, args=(process, started, self.frames), daemon=True
            )
            watchdog.start()

            try:
                self._read_frames(process)
            finally:
                self._flush_access_unit()
                try:
                    process.kill()
                except OSError:
                    pass
                self.process = None
                stderr_thread.join(timeout=1)

            if not self.running or self.link.closed.is_set():
                return
            if self.restart.is_set():
                # A keyframe request or a quality change intentionally stopped
                # the encoder; that is not a capture failure and must not cause
                # a false error or a backend fallback.
                continue
            if self.watchdog_fired:
                self.state = "error"
                self._error(f"Capture backend '{backend}' produced no video for 10s.")
                if len(self.backends) > 1 and index + 1 < len(self.backends):
                    index += 1
                    failures = 0
                    log("warn", f"Falling back to capture backend '{self.backends[index]}'")
                    continue
            lived = time.monotonic() - started
            self.state = "error"
            self._error(f"Capture backend '{backend}' stopped; check the agent log.")
            if lived < 5 and len(self.backends) > 1 and index + 1 < len(self.backends):
                index += 1
                failures = 0
                log("warn", f"Falling back to capture backend '{self.backends[index]}'")
                continue
            failures += 1
            delay = min(15, 2 ** min(failures, 3))
            log("warn", f"Restarting capture in {delay}s")
            deadline = time.monotonic() + delay
            while self.running and not self.link.closed.is_set() and time.monotonic() < deadline:
                time.sleep(0.2)

    def _watch(self, process: subprocess.Popen[bytes], started: float, frames_at_start: int) -> None:
        """Kill a backend that stays alive but never yields a usable frame."""
        while self.running and not self.link.closed.is_set():
            if process.poll() is not None or self.restart.is_set():
                return
            now = time.monotonic()
            no_frames = self.frames == frames_at_start and now - started > 10
            stalled = self.last_data_at > 0 and now - self.last_data_at > 10
            if no_frames or stalled:
                self.watchdog_fired = True
                log("warn", "No video data for 10s; restarting capture")
                self._kill()
                return
            time.sleep(0.5)

    def _read_stderr(self, process: subprocess.Popen[bytes]) -> None:
        if not process.stderr:
            return
        for raw in iter(process.stderr.readline, b""):
            line = raw.decode("utf-8", "replace").strip()
            if line:
                log("warn", f"ffmpeg: {line[:300]}")
                self.link.send_guest_log("warn", f"ffmpeg: {line[:300]}")

    def _read_frames(self, process: subprocess.Popen[bytes]) -> None:
        assert process.stdout is not None
        fd = process.stdout.fileno()
        while self.running and not self.restart.is_set():
            try:
                ready, _, _ = select.select([fd], [], [], 0.5)
            except (OSError, ValueError):
                return
            if not ready:
                if process.poll() is not None:
                    return
                continue
            chunk = os.read(fd, 65536)
            if chunk:
                self.last_data_at = time.monotonic()
            if not chunk:
                return
            self.buffer += chunk
            units, self.buffer = split_nal_units(self.buffer)
            for unit in units:
                self._handle_nal(unit)
            self._flush_access_unit_if_needed()

    def _flush_access_unit_if_needed(self) -> None:
        # Keep a complete AU until the next slice proves it is finished.
        if len(self.au) > 64:
            self._flush_access_unit()

    def _handle_nal(self, unit: bytes) -> None:
        if not unit:
            return
        nal_type = unit[0] & 0x1F
        is_slice = nal_type in (1, 5)
        # x264 can split one picture into several slices. Only a slice with
        # first_mb_in_slice == 0 (ue(v) starts with a 1 bit) begins a picture.
        starts_picture = is_slice and (len(unit) < 2 or (unit[1] & 0x80) != 0)
        if starts_picture and self.au_has_slice:
            self._flush_access_unit()
        if nal_type == 7:
            if self.sps != unit:
                self.sps = bytes(unit)
                codec = codec_string_from_sps(self.sps)
                if codec and codec != self.codec_string:
                    self.codec_string = codec
                    self.link.send_json(
                        {
                            "op": "video-config",
                            "codec": "h264",
                            "codecString": codec,
                            "width": self.settings.width,
                            "height": self.settings.height,
                            "fps": self.settings.fps,
                            "captureBackend": self.backend,
                        }
                    )
        if nal_type == 8:
            self.pps = bytes(unit)
        if nal_type == 5:
            self.last_keyframe = time.monotonic()
            # Keyframes must be self-contained: SPS and PPS in-band before IDR.
            if self.sps and not any((prior[0] & 0x1F) == 7 for prior in self.au):
                self.au.append(self.sps)
            if self.pps and not any((prior[0] & 0x1F) == 8 for prior in self.au):
                self.au.append(self.pps)
        self.au.append(bytes(unit))
        if is_slice:
            self.au_has_slice = True

    def _flush_access_unit(self) -> None:
        if not self.au:
            return
        # The browser expects Annex-B; split_nal_units() removed the original
        # start codes, so restore one per NAL before sending the access unit.
        payload = b"".join(b"\x00\x00\x00\x01" + unit for unit in self.au)
        keyframe = any((unit[0] & 0x1F) == 5 for unit in self.au)
        self.au = []
        self.au_has_slice = False
        self.frames += 1
        self.state = "streaming"
        pts = int((time.monotonic() % 4294967.0) * 1000)
        self.link.send_frame(payload, keyframe, pts)

    def _error(self, message: str) -> None:
        log("error", message)
        self.link.send_json({"op": "error", "code": "capture", "message": message, "fatal": False})
        self.link.send_guest_log("error", message)


# ---------------------------------------------------------------------------
# Status reporting
# ---------------------------------------------------------------------------


class SystemStats:
    def __init__(self) -> None:
        self.last_cpu = self._cpu_times()
        self.last_at = time.monotonic()

    @staticmethod
    def _cpu_times() -> tuple[int, int]:
        try:
            with open("/proc/stat", "r", encoding="utf-8") as handle:
                parts = handle.readline().split()
            values = [int(value) for value in parts[1:]]
            idle = values[3] + values[4] if len(values) > 4 else values[3]
            total = sum(values)
            return idle, total
        except (OSError, ValueError, IndexError):
            return 0, 0

    def sample(self) -> dict[str, Any]:
        idle, total = self._cpu_times()
        last_idle, last_total = self.last_cpu
        cpu = 0.0
        if total > last_total:
            cpu = max(0.0, min(100.0, 100.0 * (1 - (idle - last_idle) / (total - last_total))))
        self.last_cpu = (idle, total)
        mem_used = mem_total = 0
        try:
            with open("/proc/meminfo", "r", encoding="utf-8") as handle:
                values = {}
                for line in handle:
                    key, _, rest = line.partition(":")
                    values[key] = int(rest.strip().split()[0])
            mem_total = values.get("MemTotal", 0) // 1024
            available = values.get("MemAvailable", values.get("MemFree", 0)) // 1024
            mem_used = max(0, mem_total - available)
        except (OSError, ValueError):
            pass
        try:
            load1 = os.getloadavg()[0]
        except (OSError, AttributeError):
            load1 = 0.0
        try:
            with open("/proc/uptime", "r", encoding="utf-8") as handle:
                uptime = int(float(handle.readline().split()[0]))
        except (OSError, ValueError, IndexError):
            uptime = 0
        return {
            "cpuPercent": round(cpu, 1),
            "memUsedMb": mem_used,
            "memTotalMb": mem_total,
            "load1": round(load1, 2),
            "uptimeSeconds": uptime,
        }


class SessionInfo:
    """Best-effort detection of the running session and focused window."""

    def __init__(self) -> None:
        self._mode = "desktop"
        self._game: str | None = None
        self._at = 0.0

    def refresh(self) -> None:
        if time.monotonic() - self._at < 5:
            return
        self._at = time.monotonic()
        self._mode = "gaming" if self._is_gaming() else "desktop"
        self._game = self._focused_window()

    @staticmethod
    def _is_gaming() -> bool:
        for name, args in (
            ("gamescope", ["pgrep", "-x", "gamescope"]),
            ("gamescope-session", ["pgrep", "-f", "gamescope-session"]),
        ):
            if not shutil.which(args[0]):
                continue
            try:
                result = subprocess.run(args, capture_output=True, timeout=1)
                if result.returncode == 0:
                    return True
            except (OSError, subprocess.SubprocessError):
                continue
        return False

    @staticmethod
    def _focused_window() -> str | None:
        if not shutil.which("xdotool") or not os.environ.get("DISPLAY"):
            return None
        try:
            result = subprocess.run(
                ["xdotool", "getactivewindow", "getwindowname"],
                capture_output=True,
                timeout=1,
                text=True,
            )
            title = result.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return None
        if not title:
            return None
        lowered = title.lower()
        ignored = ("steam", "desktop", "plasmashell", "kwin", "playmydeck")
        if any(word in lowered for word in ignored):
            return None
        return title[:120]

    @property
    def mode(self) -> str:
        return self._mode

    @property
    def game(self) -> str | None:
        return self._game


# ---------------------------------------------------------------------------
# Session switch
# ---------------------------------------------------------------------------


def switch_session(config: Config, target: str) -> tuple[bool, str]:
    command = config.session_switch.get(target)
    if command:
        candidates = [command]
    elif shutil.which("steamos-session-select"):
        candidates = [f"steamos-session-select {'gamescope' if target == 'gaming' else 'plasma'}"]
    elif shutil.which("bazzite-session-select"):
        candidates = [f"bazzite-session-select {'gamescope' if target == 'gaming' else 'plasma'}"]
    else:
        return False, "No session switch command is configured on this system."

    for candidate in candidates:
        try:
            result = subprocess.run(candidate, shell=True, capture_output=True, text=True, timeout=20)
        except (OSError, subprocess.SubprocessError) as error:
            return False, f"{candidate}: {error}"
        if result.returncode == 0:
            return True, candidate
        detail = (result.stderr or result.stdout).strip().splitlines()
        return False, f"{candidate}: {detail[-1] if detail else 'command failed'}"
    return False, "No session switch command succeeded."


# ---------------------------------------------------------------------------
# Connection lifecycle
# ---------------------------------------------------------------------------


def status_payload(
    link: Link,
    capture: Capture,
    input_manager: InputManager,
    session: SessionInfo,
    stats: SystemStats,
) -> dict[str, Any]:
    session.refresh()
    return {
        "op": "status",
        "capture": {
            "backend": capture.backend or "starting",
            "state": capture.state,
            "lastFrameAt": int(link.last_frame_at * 1000) if link.last_frame_at else None,
        },
        "video": {
            "width": capture.settings.width,
            "height": capture.settings.height,
            "fps": capture.settings.fps,
            "bitrateKbps": capture.settings.bitrate_kbps,
            "encoder": capture.encoder,
        },
        "display": {
            "mode": session.mode,
            "resolution": f"{capture.settings.width}x{capture.settings.height}",
            "refreshHz": capture.settings.fps,
        },
        "system": stats.sample(),
        "input": {
            "gamepad": input_manager.gamepad_name,
            "keyboard": bool(input_manager.keyboard),
            "mouse": bool(input_manager.mouse),
        },
        "currentGame": {"name": session.game} if session.game else None,
        "agent": {"version": VERSION, "pid": os.getpid()},
    }


def wait_for_welcome(link: Link, timeout: float = 5.0) -> dict[str, Any] | None:
    deadline = time.monotonic() + timeout
    buffer = b""
    sock = link.sock
    while time.monotonic() < deadline:
        try:
            chunk = sock.recv(4096)
        except socket.timeout:
            continue
        if not chunk:
            return None
        buffer += chunk
        while b"\n" in buffer:
            line, buffer = buffer.split(b"\n", 1)
            try:
                message = json.loads(line.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                continue
            if message.get("op") == "welcome":
                return message
            if message.get("op") == "reject":
                raise ConnectionRefusedError(str(message.get("reason") or "rejected"))
    return None


def run_connection(config: Config, stop: threading.Event) -> None:
    log("info", f"Connecting to {config.host}:{config.port}")
    sock = socket.create_connection((config.host, config.port), timeout=10)
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    sock.settimeout(1.0)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    link = Link(sock)
    input_manager = InputManager(config.mouse_scale)
    system_stats = SystemStats()
    input_manager.open()
    session = SessionInfo()

    hello = {
        "op": "hello",
        "token": config.token,
        "agentVersion": VERSION,
        "os": "bazzite",
        "hostname": socket.gethostname(),
        "capabilities": {
            "capture": ["kmsgrab", "x11grab"],
            "input": "uinput" if input_manager.gamepad_name else "unavailable",
            "sessionSwitch": bool(config.session_switch or shutil.which("steamos-session-select")),
            "encoder": ["libx264"],
        },
    }
    link.send_json(hello)
    try:
        welcome = wait_for_welcome(link)
    except ConnectionRefusedError as error:
        link.close()
        reason = str(error)
        if reason == "bad-token":
            log("error", "The host rejected our token. Copy data/agent-token.txt from the host into agent.json.")
            raise
        log("error", f"The host rejected the agent: {reason}")
        raise
    finally:
        sock.settimeout(None)
    if not welcome:
        link.close()
        raise ConnectionError("No welcome message from the host")

    log("info", f"Connected to host {welcome.get('hostVersion', '?')}")
    link.start_writer()
    if input_manager.last_error:
        link.send_guest_log("warn", input_manager.last_error)

    capture = Capture(link, config)
    capture.start()

    stopping = threading.Event()

    def status_loop() -> None:
        while not stopping.is_set() and not link.closed.is_set():
            if stopping.wait(2.0):
                return
            try:
                link.send_json(status_payload(link, capture, input_manager, session, system_stats))
            except OSError:
                return

    status_thread = threading.Thread(target=status_loop, name="status", daemon=True)
    status_thread.start()

    def request_stop(*_args: Any) -> None:
        stopping.set()
        stop.set()
        link.close()

    previous_term = signal.signal(signal.SIGTERM, request_stop) if threading.current_thread() is threading.main_thread() else None
    previous_int = signal.signal(signal.SIGINT, request_stop) if threading.current_thread() is threading.main_thread() else None

    reader = sock.makefile("rb")
    try:
        while not stop.is_set() and not link.closed.is_set():
            line = reader.readline()
            if not line:
                break
            try:
                message = json.loads(line.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                log("warn", "Ignoring malformed JSON from the host")
                continue
            op = message.get("op")
            if op == "input":
                events = message.get("events")
                if isinstance(events, list):
                    input_manager.apply(events)
            elif op == "release-all":
                input_manager.release_all()
                log("info", f"Released all input ({message.get('reason') or 'host request'})")
            elif op == "request-keyframe":
                capture.request_keyframe()
            elif op == "video-config":
                capture.update(
                    {
                        key: message.get(key)
                        for key in ("bitrateKbps", "fps", "width", "height", "captureBackend")
                        if message.get(key) is not None
                    }
                )
            elif op == "mode":
                target = "gaming" if message.get("mode") == "gaming" else "desktop"
                ok, detail = switch_session(config, target)
                link.send_json({"op": "mode-result", "mode": target, "ok": ok, "detail": detail})
            elif op == "ping":
                link.send_json({"op": "pong", "id": message.get("id")})
            elif op == "devices":
                link.send_json(
                    {
                        "op": "devices",
                        "gamepad": input_manager.gamepad_name,
                        "keyboard": bool(input_manager.keyboard),
                        "mouse": bool(input_manager.mouse),
                        "backend": "uinput",
                    }
                )
            elif op == "shutdown-agent":
                log("info", "Host asked the agent to exit")
                stop.set()
                break
    except OSError as error:
        if not stop.is_set():
            log("warn", f"Connection lost: {error}")
    finally:
        stopping.set()
        capture.stop()
        input_manager.release_all()
        link.close()
        if previous_term is not None:
            signal.signal(signal.SIGTERM, previous_term)
        if previous_int is not None:
            signal.signal(signal.SIGINT, previous_int)
        log("info", "Disconnected from the host")


def main() -> int:
    parser = argparse.ArgumentParser(description="PlayMyDeck guest agent")
    parser.add_argument("--config", default=DEFAULT_CONFIG_PATH, help="path to agent.json")
    parser.add_argument("--once", action="store_true", help="do not reconnect after a disconnect")
    args = parser.parse_args()

    config = Config.load(args.config)
    stop = threading.Event()

    def handle_signal(*_args: Any) -> None:
        log("info", "Shutting down")
        stop.set()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    backoff = 1.0
    while not stop.is_set():
        started = time.monotonic()
        try:
            run_connection(config, stop)
            backoff = 1.0
        except KeyboardInterrupt:
            break
        except ConnectionRefusedError:
            backoff = 60.0
        except (OSError, ConnectionError) as error:
            if not stop.is_set():
                log("warn", f"Connection failed: {error}")
        except Exception as error:  # keep the agent alive; report the fault
            log("error", f"Unexpected agent error: {error!r}")
        if stop.is_set() or args.once:
            break
        lived = time.monotonic() - started
        if lived > 10:
            backoff = 1.0
        delay = min(30.0, backoff) * (0.8 + random.random() * 0.4)
        log("info", f"Reconnecting in {delay:.1f}s")
        if stop.wait(delay):
            break
        backoff = min(30.0, backoff * 2)

    log("info", "Agent stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
