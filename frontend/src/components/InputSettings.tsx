import { useEffect, useState } from 'react';
import type { PadButton } from '@shared/protocol';
import { PAD_BUTTONS, PAD_BUTTON_LABELS } from '@shared/protocol';
import {
  PRESETS,
  keyLabel,
  saveInputSettings,
  type InputSettings as Settings,
} from '../lib/settings';
import {
  notificationPermission,
  playTone,
  requestNotificationPermission,
} from '../lib/notifications';

interface Props {
  settings: Settings;
  onChange: (settings: Settings) => void;
  onClose: () => void;
}

export function InputSettings({ settings, onChange, onClose }: Props) {
  const [listening, setListening] = useState<PadButton | null>(null);
  const [permission, setPermission] = useState(notificationPermission());

  const update = (patch: Partial<Settings>): void => {
    const next = { ...settings, ...patch };
    onChange(next);
    saveInputSettings(next);
  };

  useEffect(() => {
    if (!listening) return;
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') {
        setListening(null);
        return;
      }
      const next = { ...settings, bindings: { ...settings.bindings, [listening]: [event.code] } };
      onChange(next);
      saveInputSettings(next);
      setListening(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [listening, onChange, settings]);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Input and notification settings">
        <header className="modal-head">
          <div>
            <h2>Input settings</h2>
            <p>Saved in this browser. Only the active player can send input.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </header>

        <div className="modal-body">
          <section className="settings-group">
            <h3>Preset</h3>
            <div className="preset-grid">
              {(Object.keys(PRESETS) as Settings['preset'][]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`preset ${settings.preset === preset ? 'is-active' : ''}`}
                  onClick={() => update({ preset, ...PRESETS[preset].patch })}
                >
                  <strong>{PRESETS[preset].label}</strong>
                  <span>{PRESETS[preset].description}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="settings-group">
            <h3>Mouse and sticks</h3>
            <label className="field">
              <span>Input mode</span>
              <select
                className="input"
                value={settings.inputMode}
                onChange={(event) => update({ inputMode: event.target.value as Settings['inputMode'] })}
              >
                <option value="gamepad">Gamepad — mouse moves the right stick</option>
                <option value="pointer">Desktop — mouse moves the guest pointer</option>
              </select>
            </label>
            <label className="field range">
              <span>
                Mouse sensitivity <b>{settings.mouseSensitivity.toFixed(1)}×</b>
              </span>
              <input
                type="range"
                min={0.3}
                max={3}
                step={0.1}
                value={settings.mouseSensitivity}
                onChange={(event) => update({ mouseSensitivity: Number(event.target.value) })}
              />
            </label>
            <label className="field range">
              <span>
                Stick deadzone <b>{Math.round(settings.deadzone * 100)}%</b>
              </span>
              <input
                type="range"
                min={0}
                max={0.3}
                step={0.01}
                value={settings.deadzone}
                onChange={(event) => update({ deadzone: Number(event.target.value) })}
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.invertY}
                onChange={(event) => update({ invertY: event.target.checked })}
              />
              <span>Invert Y axis</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.mouseLook}
                onChange={(event) => update({ mouseLook: event.target.checked })}
              />
              <span>Mouse look (right stick follows mouse movement)</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.pointerLock}
                onChange={(event) => update({ pointerLock: event.target.checked })}
              />
              <span>Lock the pointer when I click the screen</span>
            </label>
          </section>

          <section className="settings-group">
            <div className="settings-group-head">
              <h3>Button mapping</h3>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  update({
                    bindings: PAD_BUTTONS.reduce(
                      (acc, button) => ({ ...acc, [button]: [] }),
                      {} as Settings['bindings'],
                    ),
                  })
                }
              >
                Clear all
              </button>
            </div>
            <p className="settings-hint">
              Click a binding, then press a key. WASD drives the left stick, the arrow keys drive the
              D-pad, and Escape cancels.
            </p>
            <div className="binding-grid">
              {PAD_BUTTONS.map((button) => (
                <button
                  key={button}
                  type="button"
                  className={`binding ${listening === button ? 'is-listening' : ''}`}
                  onClick={() => setListening(button)}
                >
                  <span>{PAD_BUTTON_LABELS[button]}</span>
                  <kbd>
                    {listening === button
                      ? 'press a key…'
                      : settings.bindings[button]?.map(keyLabel).join(' / ') || 'unbound'}
                  </kbd>
                </button>
              ))}
            </div>
          </section>

          <section className="settings-group">
            <h3>Notifications</h3>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.notifyQueue}
                onChange={(event) => update({ notifyQueue: event.target.checked })}
              />
              <span>Browser notifications for turn updates</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.notifySound}
                onChange={(event) => {
                  update({ notifySound: event.target.checked });
                  if (event.target.checked) playTone('positive');
                }}
              />
              <span>Sound alerts</span>
            </label>
            <div className="notification-row">
              <span className={`permission permission-${permission}`}>
                Browser permission: {permission}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={permission === 'granted' || permission === 'unsupported'}
                onClick={async () => setPermission(await requestNotificationPermission())}
              >
                Enable notifications
              </button>
            </div>
          </section>
        </div>

        <footer className="modal-foot">
          <span>These bindings apply to this browser only.</span>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
