import { useEffect, useRef } from 'react';
import type { PadVisual } from '../controller/useRemoteInput';

const GAMES = [
  { title: 'Neon Drift', meta: 'Sample library', from: '#12355c', to: '#1a9fff', accent: '#66c0f4' },
  { title: 'Hollow Circuit', meta: 'Sample library', from: '#2a1440', to: '#8a4bff', accent: '#c9a6ff' },
  { title: 'Starforge', meta: 'Sample library', from: '#0f3327', to: '#2bb673', accent: '#8ff0c0' },
];

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function glyph(ctx: CanvasRenderingContext2D, kind: number, x: number, y: number, active: boolean): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = active ? '#eaf6ff' : '#7e8ea1';
  ctx.fillStyle = active ? 'rgba(26,159,255,0.18)' : 'rgba(255,255,255,0.03)';
  ctx.lineWidth = 2;
  roundRect(ctx, -22, -22, 44, 44, 12);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = active ? '#7ed0ff' : '#8b99ab';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  if (kind === 0) {
    ctx.moveTo(-9, -9);
    ctx.lineTo(0, 0);
    ctx.lineTo(9, -9);
    ctx.moveTo(-9, 1);
    ctx.lineTo(0, 10);
    ctx.lineTo(9, 1);
  } else if (kind === 1) {
    ctx.rect(-10, -9, 20, 18);
    ctx.moveTo(-10, -2);
    ctx.lineTo(10, -2);
  } else if (kind === 2) {
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.moveTo(-10, 2);
    ctx.lineTo(10, 2);
  } else {
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.moveTo(0, -14);
    ctx.lineTo(0, -9);
    ctx.moveTo(0, 9);
    ctx.lineTo(0, 14);
    ctx.moveTo(-14, 0);
    ctx.lineTo(-9, 0);
    ctx.moveTo(9, 0);
    ctx.lineTo(14, 0);
  }
  ctx.stroke();
  ctx.restore();
}

export function SimDisplay({ pad }: { pad: PadVisual }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const padRef = useRef(pad);
  const stateRef = useRef({
    selected: 0,
    launched: false,
    prevA: false,
    prevB: false,
    prevLeft: 0,
    prevDpad: false,
    startedAt: performance.now(),
  });
  padRef.current = pad;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let lastDraw = 0;

    const draw = (time: number): void => {
      raf = requestAnimationFrame(draw);
      if (time - lastDraw < 33) return;
      lastDraw = time;

      const state = stateRef.current;
      const currentPad = padRef.current;
      const width = 1280;
      const height = 800;

      // Edge-triggered navigation from the real controller state.
      const leftX = currentPad.left.x;
      const dpadRight = currentPad.buttons.has('DPAD_RIGHT');
      const dpadLeft = currentPad.buttons.has('DPAD_LEFT');
      if (leftX > 0.6 && state.prevLeft <= 0.6) state.selected = (state.selected + 1) % GAMES.length;
      if (leftX < -0.6 && state.prevLeft >= -0.6) state.selected = (state.selected + GAMES.length - 1) % GAMES.length;
      if (dpadRight && !state.prevDpad) state.selected = (state.selected + 1) % GAMES.length;
      if (dpadLeft && !state.prevDpad) state.selected = (state.selected + GAMES.length - 1) % GAMES.length;
      state.prevLeft = leftX;
      state.prevDpad = dpadRight || dpadLeft;

      const buttonA = currentPad.buttons.has('A');
      const buttonB = currentPad.buttons.has('B');
      if (buttonA && !state.prevA) state.launched = true;
      if (buttonB && !state.prevB) state.launched = false;
      state.prevA = buttonA;
      state.prevB = buttonB;

      const now = new Date();
      const pulse = 0.5 + Math.sin(time / 700) * 0.5;

      ctx.clearRect(0, 0, width, height);
      const background = ctx.createLinearGradient(0, 0, width, height);
      background.addColorStop(0, '#05080d');
      background.addColorStop(0.5, '#0a1220');
      background.addColorStop(1, '#050a12');
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);

      const glow = ctx.createRadialGradient(640, 250, 40, 640, 250, 700);
      glow.addColorStop(0, 'rgba(26,159,255,0.22)');
      glow.addColorStop(1, 'rgba(26,159,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Top bar
      ctx.fillStyle = 'rgba(6,10,16,0.82)';
      ctx.fillRect(0, 0, width, 64);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath();
      ctx.moveTo(0, 64);
      ctx.lineTo(width, 64);
      ctx.stroke();

      ctx.fillStyle = '#e9eef6';
      ctx.font = '600 21px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('STEAM GAMING MODE', 96, 40);
      ctx.fillStyle = '#7e8ea1';
      ctx.font = '500 16px ui-monospace, monospace';
      ctx.fillText('PLAYMYDECK · DEV SIMULATION', 340, 40);

      const timeText = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      ctx.fillStyle = '#e9eef6';
      ctx.font = '600 19px ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(timeText, width - 220, 40);
      ctx.textAlign = 'left';

      // wifi + battery
      ctx.strokeStyle = '#8b99ab';
      ctx.lineWidth = 2;
      for (let index = 0; index < 3; index += 1) {
        ctx.beginPath();
        ctx.arc(width - 170, 32, 8 + index * 6, Math.PI * 1.25, Math.PI * 1.75);
        ctx.stroke();
      }
      ctx.strokeStyle = '#3ddc97';
      roundRect(ctx, width - 110, 22, 42, 20, 5);
      ctx.stroke();
      ctx.fillStyle = '#3ddc97';
      ctx.fillRect(width - 106, 26, 26, 12);
      ctx.fillRect(width - 66, 28, 4, 8);

      // Left rail
      ctx.fillStyle = 'rgba(8,13,20,0.7)';
      roundRect(ctx, 24, 92, 64, 392, 20);
      ctx.fill();
      glyph(ctx, 0, 56, 136, true);
      glyph(ctx, 1, 56, 208, false);
      glyph(ctx, 2, 56, 280, false);
      glyph(ctx, 3, 56, 352, false);

      if (state.launched) {
        const game = GAMES[state.selected]!;
        const art = ctx.createLinearGradient(180, 100, 1100, 720);
        art.addColorStop(0, game.from);
        art.addColorStop(1, game.to);
        ctx.fillStyle = art;
        roundRect(ctx, 130, 96, 1020, 610, 26);
        ctx.fill();
        ctx.fillStyle = 'rgba(4,8,14,0.55)';
        roundRect(ctx, 130, 96, 1020, 610, 26);
        ctx.fill();

        ctx.strokeStyle = `rgba(126,208,255,${0.25 + pulse * 0.35})`;
        ctx.lineWidth = 3;
        for (let ring = 0; ring < 4; ring += 1) {
          ctx.beginPath();
          ctx.arc(640, 380, 90 + ring * 46 + pulse * 12, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = '#eaf6ff';
        ctx.font = '700 46px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(game.title, 640, 540);
        ctx.font = '600 22px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = '#9fb6cc';
        ctx.fillText('SIMULATED GAME SESSION', 640, 584);
        ctx.font = '500 18px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = '#ffb648';
        ctx.fillText('Not a real game and not a VM stream. Press B to go back.', 640, 640);
        ctx.textAlign = 'left';
      } else {
        ctx.fillStyle = '#e9eef6';
        ctx.font = '700 34px "Segoe UI", system-ui, sans-serif';
        ctx.fillText('Recent Games', 136, 148);
        ctx.fillStyle = '#7e8ea1';
        ctx.font = '500 17px "Segoe UI", system-ui, sans-serif';
        ctx.fillText('Sample library — no games are installed in this simulation', 136, 178);

        GAMES.forEach((game, index) => {
          const x = 136 + index * 356;
          const y = 214;
          const selected = index === state.selected;
          const art = ctx.createLinearGradient(x, y, x + 320, y + 300);
          art.addColorStop(0, game.from);
          art.addColorStop(1, game.to);
          ctx.fillStyle = art;
          roundRect(ctx, x, y, 320, 300, 20);
          ctx.fill();

          ctx.save();
          roundRect(ctx, x, y, 320, 300, 20);
          ctx.clip();
          ctx.globalAlpha = 0.35;
          ctx.fillStyle = game.accent;
          for (let shapes = 0; shapes < 5; shapes += 1) {
            ctx.beginPath();
            ctx.arc(x + 60 + shapes * 62, y + 90 + (shapes % 2) * 90, 26 + shapes * 6, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();

          if (selected) {
            ctx.strokeStyle = '#7ed0ff';
            ctx.lineWidth = 3;
            roundRect(ctx, x - 6, y - 6, 332, 312, 24);
            ctx.stroke();
            ctx.fillStyle = 'rgba(26,159,255,0.22)';
            roundRect(ctx, x, y, 320, 300, 20);
            ctx.fill();
          }

          ctx.fillStyle = 'rgba(5,9,14,0.72)';
          roundRect(ctx, x + 16, y + 208, 200, 28, 8);
          ctx.fill();
          ctx.fillStyle = '#cfe6f7';
          ctx.font = '600 14px "Segoe UI", system-ui, sans-serif';
          ctx.fillText('SAMPLE · SIMULATED', x + 26, y + 227);

          ctx.fillStyle = '#e9eef6';
          ctx.font = '600 22px "Segoe UI", system-ui, sans-serif';
          ctx.fillText(game.title, x, y + 356);
          ctx.fillStyle = '#7e8ea1';
          ctx.font = '500 15px "Segoe UI", system-ui, sans-serif';
          ctx.fillText(game.meta, x, y + 382);
        });

        ctx.fillStyle = 'rgba(255,182,72,0.12)';
        roundRect(ctx, 136, 620, 880, 68, 14);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,182,72,0.45)';
        ctx.lineWidth = 1.5;
        roundRect(ctx, 136, 620, 880, 68, 14);
        ctx.stroke();
        ctx.fillStyle = '#ffcf7a';
        ctx.font = '600 18px "Segoe UI", system-ui, sans-serif';
        ctx.fillText('DEVELOPMENT SIMULATION — no virtual machine or video stream is connected.', 158, 660);
        ctx.fillStyle = '#8b99ab';
        ctx.font = '500 15px "Segoe UI", system-ui, sans-serif';
        ctx.fillText('D-pad / left stick: move · A: open · B: back · The real guest agent replaces this preview.', 158, 684);
      }

      // Controller echo
      ctx.fillStyle = 'rgba(8,13,20,0.78)';
      roundRect(ctx, 1050, 630, 200, 130, 16);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      roundRect(ctx, 1050, 630, 200, 130, 16);
      ctx.stroke();
      ctx.fillStyle = '#7e8ea1';
      ctx.font = '600 13px ui-monospace, monospace';
      ctx.fillText('INPUT ECHO', 1066, 656);
      const activeButtons = [...currentPad.buttons].slice(0, 4);
      ctx.fillStyle = '#7ed0ff';
      ctx.font = '600 16px ui-monospace, monospace';
      ctx.fillText(activeButtons.length ? activeButtons.join(' ') : '—', 1066, 682);
      ctx.fillStyle = '#8b99ab';
      ctx.font = '500 13px ui-monospace, monospace';
      ctx.fillText(`L ${currentPad.left.x.toFixed(2)} ${currentPad.left.y.toFixed(2)}`, 1066, 708);
      ctx.fillText(`R ${currentPad.right.x.toFixed(2)} ${currentPad.right.y.toFixed(2)}`, 1066, 728);
      ctx.fillText(`L2 ${currentPad.l2.toFixed(2)}  R2 ${currentPad.r2.toFixed(2)}`, 1066, 748);

      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      roundRect(ctx, 24, 736, 330, 40, 10);
      ctx.fill();
      ctx.fillStyle = '#ffcf7a';
      ctx.font = '600 15px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('SIMULATED PREVIEW · NOT A VM STREAM', 40, 762);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="sim-display">
      <canvas ref={canvasRef} width={1280} height={800} aria-label="Simulated Steam Deck display" />
      <span className="sim-badge">SIMULATED ENVIRONMENT</span>
    </div>
  );
}
