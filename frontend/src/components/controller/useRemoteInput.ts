import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InputEvent, PadButton } from '@shared/protocol';
import { useDeck } from '../../lib/deck';
import { loadInputSettings, type InputSettings } from '../../lib/settings';

export interface PadVisual {
  buttons: Set<PadButton>;
  left: { x: number; y: number };
  right: { x: number; y: number };
  l2: number;
  r2: number;
}

export interface RemoteInput {
  pad: PadVisual;
  canControl: boolean;
  gamepadName: string | null;
  pointerMode: boolean;
  press: (button: PadButton) => void;
  release: (button: PadButton) => void;
  setStick: (side: 'l' | 'r', x: number, y: number) => void;
  setTrigger: (side: 'l' | 'r', value: number) => void;
  releaseAll: () => void;
  look: (dx: number, dy: number) => void;
  moveMouse: (dx: number, dy: number) => void;
  mouseButton: (button: 0 | 1 | 2, down: boolean) => void;
  wheel: (dy: number) => void;
  setMouseCaptured: (captured: boolean) => void;
}

const MOVEMENT_CODES = ['KeyW', 'KeyA', 'KeyS', 'KeyD'] as const;
const MAX_QUEUE = 240;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function blankPad(): PadVisual {
  return { buttons: new Set(), left: { x: 0, y: 0 }, right: { x: 0, y: 0 }, l2: 0, r2: 0 };
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

const GAMEPAD_BUTTONS: Record<number, PadButton> = {
  0: 'A',
  1: 'B',
  2: 'X',
  3: 'Y',
  4: 'L1',
  5: 'R1',
  8: 'SELECT',
  9: 'START',
  10: 'L3',
  11: 'R3',
  12: 'DPAD_UP',
  13: 'DPAD_DOWN',
  14: 'DPAD_LEFT',
  15: 'DPAD_RIGHT',
};

export function useRemoteInput(settings: InputSettings): RemoteInput {
  const { snapshot, actions } = useDeck();
  const canControl = Boolean(snapshot?.you.session?.canControl);
  const [pad, setPad] = useState<PadVisual>(blankPad);
  const [gamepadName, setGamepadName] = useState<string | null>(null);
  const queueRef = useRef<InputEvent[]>([]);
  const canControlRef = useRef(canControl);
  const padRef = useRef(pad);
  const settingsRef = useRef(settings);
  const capturedRef = useRef(false);
  const decayRef = useRef<number | null>(null);
  const pointerMode = settings.inputMode === 'pointer';

  canControlRef.current = canControl;
  settingsRef.current = settings;

  useEffect(() => {
    padRef.current = pad;
  }, [pad]);

  const enqueue = useCallback((event: InputEvent) => {
    if (!canControlRef.current) return;
    if (queueRef.current.length >= MAX_QUEUE) queueRef.current.shift();
    queueRef.current.push(event);
  }, []);

  // Flush to the server at ~60 Hz so a drag does not flood the socket.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!canControlRef.current) {
        queueRef.current = [];
        return;
      }
      if (queueRef.current.length === 0) return;
      const batch = queueRef.current.splice(0, 48);
      actions.sendInput(batch);
    }, 16);
    return () => window.clearInterval(timer);
  }, [actions]);

  const releaseAll = useCallback(() => {
    queueRef.current = [];
    setPad(blankPad());
    if (canControlRef.current) actions.releaseInput();
  }, [actions]);

  const press = useCallback((button: PadButton) => {
    setPad((current) => {
      if (current.buttons.has(button)) return current;
      const next = new Set(current.buttons);
      next.add(button);
      return { ...current, buttons: next };
    });
    enqueue({ t: 'btn', c: button, v: true });
  }, [enqueue]);

  const release = useCallback((button: PadButton) => {
    setPad((current) => {
      if (!current.buttons.has(button)) return current;
      const next = new Set(current.buttons);
      next.delete(button);
      return { ...current, buttons: next };
    });
    enqueue({ t: 'btn', c: button, v: false });
  }, [enqueue]);

  const setStick = useCallback((side: 'l' | 'r', x: number, y: number) => {
    const config = settingsRef.current;
    const magnitude = Math.hypot(x, y);
    let nextX = magnitude < config.deadzone ? 0 : clamp(x, -1, 1);
    let nextY = magnitude < config.deadzone ? 0 : clamp(y, -1, 1);
    if (side === 'r' && config.invertY) nextY = -nextY;

    const previous = side === 'l' ? padRef.current.left : padRef.current.right;
    if (Math.abs(previous.x - nextX) < 0.012 && Math.abs(previous.y - nextY) < 0.012) return;

    padRef.current = {
      ...padRef.current,
      [side === 'l' ? 'left' : 'right']: { x: nextX, y: nextY },
    };
    setPad((current) => ({ ...current, [side === 'l' ? 'left' : 'right']: { x: nextX, y: nextY } }));
    enqueue({ t: 'ax', s: side, x: Number(nextX.toFixed(3)), y: Number(nextY.toFixed(3)) });
  }, [enqueue]);

  const setTrigger = useCallback((side: 'l' | 'r', value: number) => {
    const next = clamp(value, 0, 1);
    const key = side === 'l' ? 'l2' : 'r2';
    if (Math.abs(padRef.current[key] - next) < 0.01) return;
    padRef.current = { ...padRef.current, [key]: next };
    setPad((current) => ({ ...current, [key]: next }));
    enqueue({ t: 'tr', s: side, v: Number(next.toFixed(3)) });
  }, [enqueue]);

  const look = useCallback((dx: number, dy: number) => {
    if (!canControlRef.current) return;
    const config = settingsRef.current;
    if (config.inputMode === 'pointer') {
      enqueue({
        t: 'mouse',
        dx: clamp(dx * config.mouseSensitivity, -400, 400),
        dy: clamp(dy * config.mouseSensitivity, -400, 400),
      });
      return;
    }
    if (!config.mouseLook) return;
    const x = clamp(dx / 18, -1, 1);
    const y = clamp(dy / 18, -1, 1);
    setStick('r', x, y);
    if (decayRef.current) window.clearTimeout(decayRef.current);
    decayRef.current = window.setTimeout(() => {
      decayRef.current = null;
      setStick('r', 0, 0);
    }, 90);
  }, [enqueue, setStick]);

  const moveMouse = useCallback((dx: number, dy: number) => {
    const config = settingsRef.current;
    enqueue({
      t: 'mouse',
      dx: clamp(dx * config.mouseSensitivity, -400, 400),
      dy: clamp(dy * config.mouseSensitivity, -400, 400),
    });
  }, [enqueue]);

  const mouseButton = useCallback((button: 0 | 1 | 2, down: boolean) => {
    if (settingsRef.current.inputMode === 'pointer') {
      enqueue({ t: 'mousebtn', b: button, v: down });
      return;
    }
    // Gamepad-style: left click is the right trigger, right click the left trigger.
    if (button === 0) setTrigger('r', down ? 1 : 0);
    if (button === 2) setTrigger('l', down ? 1 : 0);
  }, [enqueue, setTrigger]);

  const wheel = useCallback((dy: number) => {
    enqueue({ t: 'wheel', dy: Math.sign(dy) * Math.min(3, Math.abs(dy)) });
  }, [enqueue]);

  const setMouseCaptured = useCallback((captured: boolean) => {
    capturedRef.current = captured;
  }, []);

  // --- keyboard -------------------------------------------------------------
  const keyMap = useMemo(() => {
    const map = new Map<string, PadButton>();
    for (const [button, codes] of Object.entries(settings.bindings) as [PadButton, string[]][]) {
      for (const code of codes) if (code) map.set(code, button);
    }
    return map;
  }, [settings.bindings]);

  const movementRef = useRef(new Set<string>());

  useEffect(() => {
    if (!canControl) return;
    const held = new Map<string, PadButton>();

    const applyMovement = (): void => {
      const codes = movementRef.current;
      const x = (codes.has('KeyD') ? 1 : 0) - (codes.has('KeyA') ? 1 : 0);
      const y = (codes.has('KeyS') ? 1 : 0) - (codes.has('KeyW') ? 1 : 0);
      setStick('l', x, y);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target)) return;
      if (event.code === 'Escape') return;
      // In desktop pointer mode every key, including WASD, is typed into the
      // guest. Gamepad movement is only used in gamepad mode.
      if (pointerMode) {
        if (event.repeat) return;
        if (/^(Key[A-Z]|Digit[0-9]|F[1-9]|F1[0-2]|Arrow(Up|Down|Left|Right)|Space|Enter|Escape|Tab|Backspace|Shift(Left|Right)|Control(Left|Right)|Alt(Left|Right)|Meta(Left|Right)|Backquote|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Comma|Period|Slash|Backslash)$/.test(event.code)) {
          enqueue({ t: 'key', c: event.code, v: true });
          event.preventDefault();
        }
        return;
      }
      if (MOVEMENT_CODES.includes(event.code as (typeof MOVEMENT_CODES)[number])) {
        if (!movementRef.current.has(event.code)) {
          movementRef.current.add(event.code);
          applyMovement();
        }
        event.preventDefault();
        return;
      }
      const button = keyMap.get(event.code);
      if (!button) return;
      event.preventDefault();
      if (event.repeat || held.has(event.code)) return;
      held.set(event.code, button);
      press(button);
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (pointerMode) {
        enqueue({ t: 'key', c: event.code, v: false });
        return;
      }
      if (MOVEMENT_CODES.includes(event.code as (typeof MOVEMENT_CODES)[number])) {
        movementRef.current.delete(event.code);
        applyMovement();
        return;
      }
      const button = held.get(event.code) ?? keyMap.get(event.code);
      if (!button) return;
      held.delete(event.code);
      release(button);
    };

    const onBlur = (): void => {
      movementRef.current.clear();
      setStick('l', 0, 0);
      for (const button of held.values()) release(button);
      held.clear();
      releaseAll();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      movementRef.current.clear();
      held.clear();
    };
  }, [canControl, enqueue, keyMap, pointerMode, press, release, releaseAll, setStick]);

  // --- mouse look / desktop pointer -----------------------------------------
  useEffect(() => {
    if (!canControl) return;
    const onMouseMove = (event: MouseEvent): void => {
      const locked = document.pointerLockElement !== null;
      if (!locked && !capturedRef.current) return;
      look(event.movementX, event.movementY);
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (document.pointerLockElement === null && !capturedRef.current) return;
      if (event.button > 2) return;
      mouseButton(event.button as 0 | 1 | 2, true);
    };
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button > 2) return;
      mouseButton(event.button as 0 | 1 | 2, false);
    };
    const onWheel = (event: WheelEvent): void => {
      if (!capturedRef.current && document.pointerLockElement === null) return;
      if (!pointerMode) return;
      wheel(event.deltaY);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('wheel', onWheel);
    };
  }, [canControl, look, mouseButton, pointerMode, wheel]);

  // --- gamepad --------------------------------------------------------------
  useEffect(() => {
    let raf = 0;
    let previous: { buttons: boolean[]; axes: number[] } | null = null;

    const poll = (): void => {
      const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      const gamepad = Array.from(pads).find((candidate): candidate is Gamepad => Boolean(candidate?.connected));
      setGamepadName(gamepad?.id ?? null);
      if (gamepad && canControl && !pointerMode) {
        for (const [index, button] of Object.entries(GAMEPAD_BUTTONS)) {
          const pressed = Boolean(gamepad.buttons[Number(index)]?.pressed);
          const was = previous?.buttons[Number(index)] ?? false;
          if (pressed !== was) {
            if (pressed) press(button);
            else release(button);
          }
        }
        const deadzone = Math.max(0.08, settingsRef.current.deadzone);
        const axis = (index: number): number => {
          const value = gamepad.axes[index] ?? 0;
          return Math.abs(value) < deadzone ? 0 : value;
        };
        const left = { x: axis(0), y: axis(1) };
        const right = { x: axis(2), y: axis(3) };
        const previousAxes = previous?.axes ?? [0, 0, 0, 0];
        if (Math.abs(left.x - previousAxes[0]!) > 0.02 || Math.abs(left.y - previousAxes[1]!) > 0.02) {
          setStick('l', left.x, left.y);
        }
        if (Math.abs(right.x - previousAxes[2]!) > 0.02 || Math.abs(right.y - previousAxes[3]!) > 0.02) {
          setStick('r', right.x, right.y);
        }
        setTrigger('l', gamepad.buttons[6]?.value ?? 0);
        setTrigger('r', gamepad.buttons[7]?.value ?? 0);
        previous = {
          buttons: gamepad.buttons.map((button) => button.pressed),
          axes: [left.x, left.y, right.x, right.y],
        };
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [canControl, pointerMode, press, release, setStick, setTrigger]);

  // Release everything when control ends, the tab hides, or the UI unmounts.
  useEffect(() => {
    if (!canControl) {
      setPad(blankPad());
      queueRef.current = [];
    }
  }, [canControl]);

  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden' && canControlRef.current) {
        actions.releaseInput();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [actions]);

  const releaseEverythingForUnmount = useCallback(() => {
    if (!canControlRef.current) return;
    // The server releases every held button, key, stick and trigger for us.
    actions.releaseInput();
    queueRef.current = [];
  }, [actions]);

  useEffect(() => () => releaseEverythingForUnmount(), [releaseEverythingForUnmount]);

  return {
    pad,
    canControl,
    gamepadName,
    pointerMode,
    press,
    release,
    setStick,
    setTrigger,
    releaseAll,
    look,
    moveMouse,
    mouseButton,
    wheel,
    setMouseCaptured,
  };
}

export function useInputSettingsState(initial?: InputSettings): [InputSettings, (next: InputSettings) => void] {
  const [settings, setSettings] = useState<InputSettings>(() => initial ?? loadInputSettings());
  return [settings, setSettings];
}
