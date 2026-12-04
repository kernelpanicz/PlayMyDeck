/**
 * Validates browser input and forwards it to the guest agent, but only for the
 * viewer who currently owns the claimed session. Spectators are read-only.
 */
import { PAD_BUTTONS, type InputEvent, type PadButton } from '@shared/protocol';
import type { DeckState } from '../queue/deckState';
import type { AgentLink } from '../stream/agentLink';
import { log } from '../log';

const KEY_PATTERN =
  /^(Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|Arrow(?:Up|Down|Left|Right)|Space|Enter|Escape|Tab|Backspace|ShiftLeft|ShiftRight|ControlLeft|ControlRight|AltLeft|AltRight|MetaLeft|MetaRight|CapsLock|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Backquote|Comma|Period|Slash|Backslash|Insert|Delete|Home|End|PageUp|PageDown)$/;

const MAX_EVENTS_PER_BATCH = 64;
const MAX_EVENTS_PER_SECOND = 6000;

export class InputGateway {
  private held = new Map<string, Set<string>>();
  private window = new Map<string, { startedAt: number; count: number }>();
  private lastReject = new Map<string, number>();
  private lastOfflineLog = 0;

  constructor(
    private readonly deck: DeckState,
    private readonly agent: () => AgentLink,
  ) {}

  handle(viewerId: string, rawEvents: unknown): void {
    if (!Array.isArray(rawEvents)) return;
    if (rawEvents.length === 0) return;
    if (rawEvents.length > MAX_EVENTS_PER_BATCH) {
      this.reject(viewerId, 'Too many input events in one message.');
      return;
    }

    if (!this.deck.canControl(viewerId)) {
      this.reject(viewerId, 'You do not have control of the deck.');
      return;
    }

    if (!this.underRate(viewerId, rawEvents.length)) {
      this.reject(viewerId, 'Input rate limit exceeded.');
      return;
    }

    const events: InputEvent[] = [];
    for (const raw of rawEvents) {
      const clean = this.cleanEvent(raw);
      if (clean) events.push(clean);
    }
    if (events.length === 0) return;

    const link = this.agent();
    if (!link.isConnected) {
      const now = Date.now();
      if (now - this.lastOfflineLog > 10_000) {
        this.lastOfflineLog = now;
        log.warn('input', 'Input dropped: guest agent is not connected.');
      }
      return;
    }

    link.sendInput(events);
    this.deck.touchInput(viewerId);

    for (const event of events) {
      if (event.t === 'btn' || event.t === 'key' || event.t === 'mousebtn') {
        const key = event.t === 'btn' ? `pad:${event.c}` : event.t === 'key' ? `key:${event.c}` : `mouse:${event.b}`;
        const set = this.held.get(viewerId) ?? new Set<string>();
        if (event.v) set.add(key);
        else set.delete(key);
        this.held.set(viewerId, set);
      }
    }
  }

  private underRate(viewerId: string, count: number): boolean {
    const now = Date.now();
    const entry = this.window.get(viewerId);
    if (!entry || now - entry.startedAt > 1000) {
      this.window.set(viewerId, { startedAt: now, count });
      return count <= MAX_EVENTS_PER_SECOND;
    }
    entry.count += count;
    if (entry.count > MAX_EVENTS_PER_SECOND) return false;
    return true;
  }

  private reject(viewerId: string, message: string): void {
    const now = Date.now();
    if (now - (this.lastReject.get(viewerId) ?? 0) < 2000) return;
    this.lastReject.set(viewerId, now);
    log.warn('input', `Rejected input from ${viewerId}: ${message}`);
  }

  private cleanEvent(raw: unknown): InputEvent | null {
    if (!raw || typeof raw !== 'object') return null;
    const event = raw as Record<string, unknown>;
    switch (event.t) {
      case 'btn': {
        const code = event.c;
        if (typeof code !== 'string' || !PAD_BUTTONS.includes(code as PadButton)) return null;
        return { t: 'btn', c: code as PadButton, v: Boolean(event.v) };
      }
      case 'ax': {
        const side = event.s === 'r' ? 'r' : 'l';
        const x = Number(event.x);
        const y = Number(event.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        return {
          t: 'ax',
          s: side,
          x: Math.min(1, Math.max(-1, x)),
          y: Math.min(1, Math.max(-1, y)),
        };
      }
      case 'tr': {
        const side = event.s === 'r' ? 'r' : 'l';
        const value = Number(event.v);
        if (!Number.isFinite(value)) return null;
        return { t: 'tr', s: side, v: Math.min(1, Math.max(0, value)) };
      }
      case 'key': {
        const code = event.c;
        if (typeof code !== 'string' || !KEY_PATTERN.test(code)) return null;
        return { t: 'key', c: code, v: Boolean(event.v) };
      }
      case 'mouse': {
        const dx = Number(event.dx);
        const dy = Number(event.dy);
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
        return {
          t: 'mouse',
          dx: Math.max(-500, Math.min(500, Math.round(dx))),
          dy: Math.max(-500, Math.min(500, Math.round(dy))),
        };
      }
      case 'mousebtn': {
        const button = Number(event.b);
        if (button !== 0 && button !== 1 && button !== 2) return null;
        return { t: 'mousebtn', b: button, v: Boolean(event.v) };
      }
      case 'wheel': {
        const dy = Number(event.dy);
        if (!Number.isFinite(dy)) return null;
        return { t: 'wheel', dy: Math.max(-10, Math.min(10, Math.round(dy))) };
      }
      default:
        return null;
    }
  }

  /** Releases everything held by a viewer (session end, disconnect, admin). */
  releaseAll(viewerId: string, reason: string): void {
    this.held.delete(viewerId);
    this.window.delete(viewerId);
    const link = this.agent();
    if (link.isConnected) {
      link.releaseAll(reason);
      log.info('input', `Released all input for ${viewerId} (${reason}).`);
    }
  }

  releaseEverywhere(reason: string): void {
    this.held.clear();
    this.window.clear();
    const link = this.agent();
    if (link.isConnected) link.releaseAll(reason);
  }
}
