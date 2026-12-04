import { useRef, useState } from 'react';
import type { PadButton } from '@shared/protocol';
import type { PadVisual, RemoteInput } from './useRemoteInput';

interface Props {
  remote: RemoteInput;
  pad: PadVisual;
  expandedHint?: string;
}

function ControlButton({
  code,
  label,
  className = '',
  pressed,
  onPress,
  onRelease,
  children,
}: {
  code: PadButton;
  label: string;
  className?: string;
  pressed: boolean;
  onPress: (button: PadButton) => void;
  onRelease: (button: PadButton) => void;
  children?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      data-pressed={pressed}
      className={`pad-btn ${className}`}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        onPress(code);
      }}
      onPointerUp={() => onRelease(code)}
      onPointerCancel={() => onRelease(code)}
      onPointerLeave={() => onRelease(code)}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children ?? label}
    </button>
  );
}

function Stick({
  side,
  value,
  onChange,
  onL3,
  l3Pressed,
}: {
  side: 'l' | 'r';
  value: { x: number; y: number };
  onChange: (x: number, y: number) => void;
  onL3: () => void;
  l3Pressed: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const display = drag ?? value;

  const update = (clientX: number, clientY: number): void => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let x = (clientX - cx) / (rect.width / 2);
    let y = (clientY - cy) / (rect.height / 2);
    const magnitude = Math.hypot(x, y);
    if (magnitude > 1) {
      x /= magnitude;
      y /= magnitude;
    }
    setDrag({ x, y });
    onChange(x, y);
  };

  return (
    <div className="stick-wrap">
      <div
        ref={ref}
        className="stick"
        role="slider"
        aria-label={side === 'l' ? 'Left analog stick' : 'Right analog stick'}
        aria-valuemin={-1}
        aria-valuemax={1}
        aria-valuenow={Number(Math.hypot(display.x, display.y).toFixed(2))}
        tabIndex={-1}
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = true;
          update(event.clientX, event.clientY);
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          update(event.clientX, event.clientY);
        }}
        onPointerUp={() => {
          dragging.current = false;
          setDrag(null);
          onChange(0, 0);
        }}
        onPointerCancel={() => {
          dragging.current = false;
          setDrag(null);
          onChange(0, 0);
        }}
      >
        <span className="stick-ring" />
        <span
          className="stick-cap"
          style={{ transform: `translate(-50%, -50%) translate(${display.x * 40}%, ${display.y * 40}%)` }}
        >
          <span className="stick-dot" />
        </span>
      </div>
      <button
        type="button"
        tabIndex={-1}
        aria-label={side === 'l' ? 'L3' : 'R3'}
        className={`l3-btn ${l3Pressed ? 'is-down' : ''}`}
        onPointerDown={(event) => {
          event.preventDefault();
          onL3();
        }}
        onPointerUp={(event) => {
          event.preventDefault();
        }}
      >
        {side === 'l' ? 'L3' : 'R3'}
      </button>
    </div>
  );
}

function Trigger({
  side,
  value,
  onChange,
}: {
  side: 'l' | 'r';
  value: number;
  onChange: (value: number) => void;
}) {
  const [down, setDown] = useState(false);
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={side === 'l' ? 'L2 analog trigger' : 'R2 analog trigger'}
      className={`trigger ${down ? 'is-down' : ''}`}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDown(true);
        onChange(1);
      }}
      onPointerUp={() => {
        setDown(false);
        onChange(0);
      }}
      onPointerCancel={() => {
        setDown(false);
        onChange(0);
      }}
      onPointerLeave={() => {
        if (down) {
          setDown(false);
          onChange(0);
        }
      }}
    >
      <span className="trigger-track">
        <span className="trigger-fill" style={{ height: `${Math.round(value * 100)}%` }} />
      </span>
      <span className="trigger-label">{side === 'l' ? 'L2' : 'R2'}</span>
    </button>
  );
}

function Trackpad({
  label,
  onMove,
  onButton,
}: {
  label: string;
  onMove: (dx: number, dy: number) => void;
  onButton: (down: boolean) => void;
}) {
  const last = useRef<{ x: number; y: number } | null>(null);
  const [touching, setTouching] = useState(false);

  const end = (): void => {
    last.current = null;
    setTouching(false);
    onButton(false);
  };

  return (
    <div
      className={`trackpad ${touching ? 'is-touching' : ''}`}
      role="button"
      tabIndex={-1}
      aria-label={`${label} trackpad (mouse)`}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        last.current = { x: event.clientX, y: event.clientY };
        setTouching(true);
        onButton(true);
      }}
      onPointerMove={(event) => {
        if (!last.current) return;
        const dx = event.clientX - last.current.x;
        const dy = event.clientY - last.current.y;
        last.current = { x: event.clientX, y: event.clientY };
        onMove(dx, dy);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={() => {
        if (last.current) end();
      }}
    >
      <span className="trackpad-grid" />
      <span className="trackpad-label">{label}</span>
    </div>
  );
}

export function DeckController({ remote, pad, expandedHint }: Props) {
  const { press, release } = remote;
  const pressed = (button: PadButton): boolean => pad.buttons.has(button);

  const dpad = (
    [
      ['DPAD_UP', '↑', 'grid-dpad-up'],
      ['DPAD_LEFT', '←', 'grid-dpad-left'],
      ['DPAD_RIGHT', '→', 'grid-dpad-right'],
      ['DPAD_DOWN', '↓', 'grid-dpad-down'],
    ] as [PadButton, string, string][]
  ).map(([code, glyph, className]) => (
    <ControlButton
      key={code}
      code={code}
      label={`D-pad ${glyph}`}
      className={`dpad-btn ${className}`}
      pressed={pressed(code)}
      onPress={press}
      onRelease={release}
    >
      {glyph}
    </ControlButton>
  ));

  return (
    <div className={`deck ${remote.canControl ? 'is-live' : ''}`}>
      <div className="deck-glow" aria-hidden="true" />
      <div className="deck-chassis">
        <div className="deck-shoulders">
          <Trigger side="l" value={pad.l2} onChange={(value) => remote.setTrigger('l', value)} />
          <div className="bumper-row">
            <ControlButton
              code="L1"
              label="L1 bumper"
              className="bumper"
              pressed={pressed('L1')}
              onPress={press}
              onRelease={release}
            >
              L1
            </ControlButton>
            <ControlButton
              code="R1"
              label="R1 bumper"
              className="bumper"
              pressed={pressed('R1')}
              onPress={press}
              onRelease={release}
            >
              R1
            </ControlButton>
          </div>
          <Trigger side="r" value={pad.r2} onChange={(value) => remote.setTrigger('r', value)} />
        </div>

        <div className="deck-face">
          <div className="deck-wing deck-wing-left">
            <Stick
              side="l"
              value={pad.left}
              onChange={(x, y) => remote.setStick('l', x, y)}
              onL3={() => (pressed('L3') ? release('L3') : press('L3'))}
              l3Pressed={pressed('L3')}
            />
            <div className="dpad" role="group" aria-label="D-pad">
              <span className="dpad-hub" aria-hidden="true" />
              {dpad}
            </div>
          </div>

          <div className="deck-center">
            <div className="deck-brand">
              <span className="deck-brand-mark">PlayMyDeck</span>
              <span className="deck-brand-sub">VIRTUAL STEAM DECK CONTROLLER</span>
            </div>
            <div className="trackpad-row">
              <Trackpad
                label="L"
                onMove={(dx, dy) => remote.moveMouse(dx, dy)}
                onButton={(down) => remote.mouseButton(0, down)}
              />
              <Trackpad
                label="R"
                onMove={(dx, dy) => remote.moveMouse(dx, dy)}
                onButton={(down) => remote.mouseButton(0, down)}
              />
            </div>
            <div className="deck-system">
              <ControlButton
                code="STEAM"
                label="Steam button"
                className="round system-btn"
                pressed={pressed('STEAM')}
                onPress={press}
                onRelease={release}
              >
                <span className="steam-glyph">◉</span>
              </ControlButton>
              <ControlButton
                code="QUICK"
                label="Quick Access button"
                className="round system-btn"
                pressed={pressed('QUICK')}
                onPress={press}
                onRelease={release}
              >
                <span className="quick-glyph">⋯</span>
              </ControlButton>
            </div>
            <div className="deck-startselect">
              <ControlButton
                code="SELECT"
                label="Select / View button"
                className="pill tiny"
                pressed={pressed('SELECT')}
                onPress={press}
                onRelease={release}
              >
                SELECT
              </ControlButton>
              <ControlButton
                code="START"
                label="Start / Menu button"
                className="pill tiny"
                pressed={pressed('START')}
                onPress={press}
                onRelease={release}
              >
                START
              </ControlButton>
            </div>
            {expandedHint && <p className="deck-hint">{expandedHint}</p>}
          </div>

          <div className="deck-wing deck-wing-right">
            <div className="abxy" role="group" aria-label="Face buttons">
              <ControlButton
                code="Y"
                label="Y button"
                className="face-btn face-y"
                pressed={pressed('Y')}
                onPress={press}
                onRelease={release}
              >
                Y
              </ControlButton>
              <ControlButton
                code="X"
                label="X button"
                className="face-btn face-x"
                pressed={pressed('X')}
                onPress={press}
                onRelease={release}
              >
                X
              </ControlButton>
              <ControlButton
                code="B"
                label="B button"
                className="face-btn face-b"
                pressed={pressed('B')}
                onPress={press}
                onRelease={release}
              >
                B
              </ControlButton>
              <ControlButton
                code="A"
                label="A button"
                className="face-btn face-a"
                pressed={pressed('A')}
                onPress={press}
                onRelease={release}
              >
                A
              </ControlButton>
            </div>
            <Stick
              side="r"
              value={pad.right}
              onChange={(x, y) => remote.setStick('r', x, y)}
              onL3={() => (pressed('R3') ? release('R3') : press('R3'))}
              l3Pressed={pressed('R3')}
            />
          </div>
        </div>

        <div className="deck-bottom">
          <span className={`deck-status ${remote.canControl ? 'ok' : ''}`}>
            <i />
            {remote.canControl
              ? remote.pointerMode
                ? 'Desktop input active'
                : 'Controller active'
              : 'Read-only — join the queue for control'}
          </span>
          <span className="deck-gamepad">
            {remote.gamepadName ? `Gamepad: ${remote.gamepadName.slice(0, 40)}` : 'No physical gamepad detected'}
          </span>
        </div>
      </div>
    </div>
  );
}
