import type { PadButton } from '@shared/protocol';

export interface InputSettings {
  preset: 'deck' | 'shooter' | 'trackpad';
  mouseSensitivity: number;
  invertY: boolean;
  deadzone: number;
  inputMode: 'gamepad' | 'pointer';
  mouseLook: boolean;
  pointerLock: boolean;
  bindings: Record<PadButton, string[]>;
  notifyQueue: boolean;
  notifySound: boolean;
}

export const DEFAULT_BINDINGS: Record<PadButton, string[]> = {
  A: ['Space'],
  B: ['KeyL'],
  X: ['KeyK'],
  Y: ['KeyJ'],
  L1: ['KeyQ'],
  R1: ['KeyE'],
  L2: ['Digit1'],
  R2: ['Digit3'],
  L3: ['ShiftLeft'],
  R3: ['KeyR'],
  STEAM: ['Backquote'],
  QUICK: ['KeyF'],
  START: ['Enter'],
  SELECT: ['Tab'],
  DPAD_UP: ['ArrowUp'],
  DPAD_DOWN: ['ArrowDown'],
  DPAD_LEFT: ['ArrowLeft'],
  DPAD_RIGHT: ['ArrowRight'],
};

export const PRESETS: Record<InputSettings['preset'], { label: string; description: string; patch: Partial<InputSettings> }> = {
  deck: {
    label: 'Deck classic',
    description: 'WASD left stick, mouse right stick, Space = A',
    patch: { inputMode: 'gamepad', mouseLook: true, mouseSensitivity: 1, pointerLock: false, deadzone: 0.12 },
  },
  shooter: {
    label: 'Shooter',
    description: 'Faster mouse look, pointer lock, small deadzone',
    patch: { inputMode: 'gamepad', mouseLook: true, mouseSensitivity: 1.6, pointerLock: true, deadzone: 0.08 },
  },
  trackpad: {
    label: 'Desktop trackpad',
    description: 'Mouse controls the guest pointer, keys pass through',
    patch: { inputMode: 'pointer', mouseLook: false, mouseSensitivity: 1, pointerLock: false, deadzone: 0.12 },
  },
};

const STORAGE_KEY = 'pmd.inputSettings.v1';

export function defaultInputSettings(): InputSettings {
  return {
    preset: 'deck',
    mouseSensitivity: 1,
    invertY: false,
    deadzone: 0.12,
    inputMode: 'gamepad',
    mouseLook: true,
    pointerLock: false,
    bindings: { ...DEFAULT_BINDINGS },
    notifyQueue: true,
    notifySound: true,
  };
}

export function loadInputSettings(): InputSettings {
  const base = defaultInputSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<InputSettings>;
    return {
      ...base,
      ...parsed,
      bindings: { ...base.bindings, ...(parsed.bindings ?? {}) },
    };
  } catch {
    return base;
  }
}

export function saveInputSettings(settings: InputSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage may be unavailable */
  }
}

export function keyLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'Space') return 'Space';
  if (code === 'Escape') return 'Esc';
  if (code === 'Backquote') return '`';
  if (code.startsWith('Shift')) return 'Shift';
  if (code.startsWith('Control')) return 'Ctrl';
  if (code.startsWith('Alt')) return 'Alt';
  return code;
}
