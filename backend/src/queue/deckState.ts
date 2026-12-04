/**
 * Authoritative, durable state for the single shared virtual deck:
 * settings, the public queue, the current session and chat history.
 *
 * Every timer is server-side and persisted as absolute epoch milliseconds, so a
 * browser can never extend its own turn and a restart resumes honestly.
 */
import type {
  ChatMessage,
  DeckMode,
  NotifyKind,
  QueueEntry,
  RecentSession,
  SessionInfo,
  Settings,
  StreamQuality,
} from '@shared/protocol';
import { config } from '../config';
import { log } from '../log';
import { JsonStore } from '../store';
import { clamp, randomId, sanitizeChat, sanitizeNickname } from '../util';

export class DeckError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DeckError';
  }
}

interface Entry {
  id: string;
  viewerId: string;
  nickname: string;
  joinedAt: number;
  lastSeenAt: number;
}

interface CurrentSession {
  sessionId: string;
  entryId: string;
  viewerId: string;
  nickname: string;
  claimed: boolean;
  createdAt: number;
  claimDeadline: number;
  claimedAt: number | null;
  endsAt: number | null;
  lastInputAt: number;
  warnedInactive: boolean;
  warnedEnding: boolean;
  disconnectedAt: number | null;
}

type StoredChat = ChatMessage & { viewerId?: string };

interface PersistedDeck {
  version: 1;
  settings: Settings;
  queue: Entry[];
  current: CurrentSession | null;
  chat: StoredChat[];
  mutes: { viewerId: string; nickname: string; at: number }[];
  recent: RecentSession[];
  nicknames: Record<string, string>;
  stats: { sessionsServed: number; turnsSkipped: number; startedAt: number };
}

type Listeners = {
  change: [reason: string];
  notify: [viewerId: string, kind: NotifyKind, message: string, endsAt?: number | null];
  release: [viewerId: string, reason: string];
  sessionEnd: [session: CurrentSession, reason: string];
  chat: [message: ChatMessage];
  chatDeleted: [id: string, by: string];
  chatReplaced: [messages: ChatMessage[]];
  settings: [settings: Settings];
};

type Listener = (...args: any[]) => void;

class Emitter {
  private map = new Map<keyof Listeners, Set<Listener>>();

  on<K extends keyof Listeners>(event: K, listener: (...args: Listeners[K]) => void): void {
    const set = this.map.get(event) ?? new Set<Listener>();
    set.add(listener as Listener);
    this.map.set(event, set);
  }

  emit<K extends keyof Listeners>(event: K, ...args: Listeners[K]): void {
    const set = this.map.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(...args);
      } catch (error) {
        log.error('deck', `listener for ${String(event)} failed: ${String(error)}`);
      }
    }
  }
}

const RATE_WINDOW_MS = 30_000;
const QUEUE_REAP_MS = 5 * 60_000;
const MAX_CHAT_HISTORY = 200;

function defaultSettings(): Settings {
  return {
    sessionSeconds: config.defaults.sessionSeconds,
    claimSeconds: config.defaults.claimSeconds,
    graceSeconds: config.defaults.graceSeconds,
    inactivityWarnSeconds: config.defaults.inactivityWarnSeconds,
    inactivityEndSeconds: config.defaults.inactivityEndSeconds,
    maxQueue: config.defaults.maxQueue,
    chatEnabled: true,
    queuePaused: false,
    streamQuality: 'balanced',
    desktopModeEnabled: true,
  };
}

function asInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return clamp(Math.round(num), min, max);
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function quality(value: unknown, fallback: StreamQuality): StreamQuality {
  return value === 'low' || value === 'balanced' || value === 'high' ? value : fallback;
}

export class DeckState {
  readonly events = new Emitter();
  private readonly store: JsonStore<PersistedDeck>;
  private data: PersistedDeck;

  constructor(file: string) {
    this.store = new JsonStore<PersistedDeck>(file, this.freshState, 'deck');
    this.data = this.normalize(this.store.get());
    this.recoverAfterRestart();
    this.store.set(this.data);
  }

  private freshState = (): PersistedDeck => ({
    version: 1,
    settings: defaultSettings(),
    queue: [],
    current: null,
    chat: [],
    mutes: [],
    recent: [],
    nicknames: {},
    stats: { sessionsServed: 0, turnsSkipped: 0, startedAt: Date.now() },
  });

  private normalize(raw: PersistedDeck): PersistedDeck {
    const fresh = this.freshState();
    const base = raw && typeof raw === 'object' ? raw : fresh;
    const s = (base.settings ?? {}) as Partial<Settings>;
    const settings: Settings = {
      sessionSeconds: asInt(s.sessionSeconds, fresh.settings.sessionSeconds, 15, 3600),
      claimSeconds: asInt(s.claimSeconds, fresh.settings.claimSeconds, 5, 120),
      graceSeconds: asInt(s.graceSeconds, fresh.settings.graceSeconds, 5, 300),
      inactivityWarnSeconds: asInt(
        s.inactivityWarnSeconds,
        fresh.settings.inactivityWarnSeconds,
        10,
        600,
      ),
      inactivityEndSeconds: asInt(
        s.inactivityEndSeconds,
        fresh.settings.inactivityEndSeconds,
        20,
        1800,
      ),
      maxQueue: asInt(s.maxQueue, fresh.settings.maxQueue, 1, 200),
      chatEnabled: asBool(s.chatEnabled, true),
      queuePaused: asBool(s.queuePaused, false),
      streamQuality: quality(s.streamQuality, 'balanced'),
      desktopModeEnabled: asBool(s.desktopModeEnabled, true),
    };
    settings.inactivityEndSeconds = Math.max(
      settings.inactivityWarnSeconds + 10,
      settings.inactivityEndSeconds,
    );

    const queue: Entry[] = Array.isArray(base.queue)
      ? base.queue
          .filter(
            (entry): entry is Entry =>
              Boolean(entry) &&
              typeof entry.id === 'string' &&
              typeof entry.viewerId === 'string' &&
              typeof entry.nickname === 'string' &&
              typeof entry.joinedAt === 'number',
          )
          .map((entry) => ({
            ...entry,
            lastSeenAt: typeof entry.lastSeenAt === 'number' ? entry.lastSeenAt : Date.now(),
          }))
          .slice(0, 200)
      : [];

    const current =
      base.current &&
      typeof base.current.viewerId === 'string' &&
      typeof base.current.sessionId === 'string' &&
      typeof base.current.claimDeadline === 'number'
        ? { ...base.current, warnedEnding: Boolean(base.current.warnedEnding) }
        : null;

    const chat: StoredChat[] = Array.isArray(base.chat)
      ? base.chat
          .filter(
            (message): message is StoredChat =>
              Boolean(message) &&
              typeof message.id === 'string' &&
              typeof message.text === 'string' &&
              typeof message.at === 'number',
          )
          .slice(-MAX_CHAT_HISTORY)
      : [];

    const mutes = Array.isArray(base.mutes)
      ? base.mutes.filter(
          (mute) => mute && typeof mute.viewerId === 'string' && typeof mute.nickname === 'string',
        )
      : [];

    const recent = Array.isArray(base.recent) ? base.recent.slice(-25) : [];

    return {
      version: 1,
      settings,
      queue,
      current,
      chat,
      mutes,
      recent,
      nicknames: base.nicknames && typeof base.nicknames === 'object' ? base.nicknames : {},
      stats: {
        sessionsServed: asInt(base.stats?.sessionsServed, 0, 0, 1e9),
        turnsSkipped: asInt(base.stats?.turnsSkipped, 0, 0, 1e9),
        startedAt: asInt(base.stats?.startedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
      },
    };
  }

  private recoverAfterRestart(): void {
    const now = Date.now();
    this.data.queue = this.data.queue.map((entry) => ({ ...entry, lastSeenAt: now }));
    if (this.data.current) {
      this.data.current.disconnectedAt = now;
      this.data.current.lastInputAt = now;
      this.data.current.warnedInactive = false;
      this.data.current.warnedEnding = false;
    }
  }

  flush(): void {
    this.store.flush();
  }

  // --- getters -------------------------------------------------------------

  get settings(): Settings {
    return this.data.settings;
  }

  get currentOwnerId(): string | null {
    return this.data.current?.viewerId ?? null;
  }

  get current(): SessionInfo | null {
    const current = this.data.current;
    if (!current) return null;
    return {
      sessionId: current.sessionId,
      nickname: current.nickname,
      claimed: current.claimed,
      startedAt: current.createdAt,
      claimDeadline: current.claimDeadline,
      endsAt: current.endsAt,
      lastInputAt: current.lastInputAt,
    };
  }

  get chatHistory(): ChatMessage[] {
    return this.data.chat.slice(-80);
  }

  get recentSessions(): RecentSession[] {
    return [...this.data.recent].reverse();
  }

  get mutes(): { viewerId: string; nickname: string; at: number }[] {
    return [...this.data.mutes];
  }

  get stats(): PersistedDeck['stats'] {
    return { ...this.data.stats };
  }

  nicknameFor(viewerId: string): string | null {
    const current = this.data.current;
    if (current?.viewerId === viewerId) return current.nickname;
    const entry = this.data.queue.find((item) => item.viewerId === viewerId);
    if (entry) return entry.nickname;
    return this.data.nicknames[viewerId] ?? null;
  }

  isMuted(viewerId: string): boolean {
    return this.data.mutes.some((mute) => mute.viewerId === viewerId);
  }

  canControl(viewerId: string): boolean {
    const current = this.data.current;
    if (!current || current.viewerId !== viewerId) return false;
    if (!current.claimed) return false;
    if (current.endsAt === null) return false;
    return Date.now() < current.endsAt;
  }

  waiting(viewerId: string): QueueEntry[] {
    return this.data.queue.map((entry, index) => ({
      id: entry.id,
      nickname: entry.nickname,
      joinedAt: entry.joinedAt,
      position: index + 1,
      isYou: entry.viewerId === viewerId,
    }));
  }

  averageSessionSeconds(): number {
    const completed = this.data.recent.filter((session) => session.seconds >= 5);
    if (completed.length >= 3) {
      const total = completed.reduce((sum, session) => sum + session.seconds, 0);
      return Math.round(total / completed.length);
    }
    return Math.max(20, Math.round(this.data.settings.sessionSeconds * 0.75));
  }

  etaForPosition(position: number, now = Date.now()): number {
    const current = this.data.current;
    let remaining = 0;
    if (current) {
      const until = current.claimed
        ? (current.endsAt ?? current.claimDeadline)
        : current.claimDeadline;
      remaining = Math.max(0, Math.ceil((until - now) / 1000));
    }
    const slotsAhead = Math.max(0, position - 1);
    return remaining + slotsAhead * this.averageSessionSeconds();
  }

  // --- queue ---------------------------------------------------------------

  joinQueue(viewerId: string, rawNickname: unknown): { position: number; started: boolean } {
    const nickname = sanitizeNickname(rawNickname);
    if (nickname.startsWith('!')) throw new DeckError('bad-nickname', nickname.slice(1));
    if (this.data.current?.viewerId === viewerId) {
      throw new DeckError('already-playing', 'You already have the deck. Finish your turn first.');
    }
    if (this.data.current && !this.data.current.claimed) {
      // The claim window belongs to someone else; joining is still fine.
    }
    if (this.isMuted(viewerId)) {
      throw new DeckError('muted', 'You are muted and cannot join the queue right now.');
    }

    this.rememberNickname(viewerId, nickname);

    const existing = this.data.queue.find((entry) => entry.viewerId === viewerId);
    if (existing) {
      existing.nickname = nickname;
      existing.lastSeenAt = Date.now();
      this.saveNow();
      this.events.emit('change', 'queue.nickname');
      return { position: this.positionOf(viewerId), started: false };
    }

    if (this.data.settings.queuePaused) {
      throw new DeckError('queue-paused', 'The queue is paused by an administrator.');
    }
    if (this.data.queue.length >= this.data.settings.maxQueue) {
      throw new DeckError('queue-full', 'The queue is full. Try again in a few minutes.');
    }
    if (!this.data.current && this.data.settings.queuePaused) {
      throw new DeckError('queue-paused', 'The queue is paused by an administrator.');
    }

    const entry: Entry = {
      id: randomId('q'),
      viewerId,
      nickname,
      joinedAt: Date.now(),
      lastSeenAt: Date.now(),
    };

    if (!this.data.current) {
      this.beginTurn(entry, 'queue.join');
      this.saveNow();
      this.events.emit('change', 'queue.join');
      return { position: 0, started: true };
    }

    this.data.queue.push(entry);
    this.saveNow();
    this.events.emit('change', 'queue.join');
    if (this.data.queue.length === 1) {
      this.events.emit(
        'notify',
        entry.viewerId,
        'turn_next',
        "You are next in line. Keep this tab open — it's almost your turn!",
      );
    }
    return { position: this.positionOf(viewerId), started: false };
  }

  leaveQueue(viewerId: string): void {
    const current = this.data.current;
    if (current?.viewerId === viewerId) {
      this.endSession('left', 'left the queue');
      return;
    }
    const before = this.data.queue.length;
    this.data.queue = this.data.queue.filter((entry) => entry.viewerId !== viewerId);
    if (this.data.queue.length !== before) {
      this.saveNow();
      this.events.emit('change', 'queue.leave');
      this.events.emit('notify', viewerId, 'queue_left', 'You left the queue.');
    }
  }

  claim(viewerId: string): void {
    const current = this.data.current;
    if (!current || current.viewerId !== viewerId) {
      throw new DeckError('not-your-turn', 'It is not your turn yet.');
    }
    if (current.claimed) {
      throw new DeckError('already-claimed', 'You have already claimed the controller.');
    }
    const now = Date.now();
    if (now > current.claimDeadline) {
      throw new DeckError('claim-expired', 'Your claim window expired.');
    }
    current.claimed = true;
    current.claimedAt = now;
    current.endsAt = now + this.data.settings.sessionSeconds * 1000;
    current.lastInputAt = now;
    current.warnedInactive = false;
    current.warnedEnding = false;
    this.saveNow();
    this.events.emit('change', 'session.claim');
    this.events.emit('notify', viewerId, 'session_claimed', 'Controller unlocked. Have fun!');
    this.systemMessage(`${current.nickname} took control of the virtual deck.`);
  }

  touchInput(viewerId: string): void {
    const current = this.data.current;
    if (!current || current.viewerId !== viewerId) return;
    current.lastInputAt = Date.now();
    current.warnedInactive = false;
  }

  markPresent(viewerId: string): void {
    const now = Date.now();
    let changed = false;
    for (const entry of this.data.queue) {
      if (entry.viewerId === viewerId) {
        entry.lastSeenAt = now;
        changed = true;
      }
    }
    const current = this.data.current;
    if (current?.viewerId === viewerId && current.disconnectedAt !== null) {
      current.disconnectedAt = null;
      changed = true;
    }
    if (changed) {
      this.save();
      this.events.emit('change', 'presence');
    }
  }

  markAbsent(viewerId: string): void {
    const now = Date.now();
    let changed = false;
    for (const entry of this.data.queue) {
      if (entry.viewerId === viewerId) {
        entry.lastSeenAt = now;
        changed = true;
      }
    }
    const current = this.data.current;
    if (current?.viewerId === viewerId) {
      current.disconnectedAt = now;
      changed = true;
      this.events.emit(
        'notify',
        viewerId,
        'session_warning',
        'Connection lost. Reconnect within the grace period to keep playing.',
      );
    }
    if (changed) {
      this.save();
      this.events.emit('change', 'presence');
    }
  }

  // --- session lifecycle ---------------------------------------------------

  private beginTurn(entry: Entry, reason: string): void {
    const now = Date.now();
    this.data.current = {
      sessionId: randomId('s'),
      entryId: entry.id,
      viewerId: entry.viewerId,
      nickname: entry.nickname,
      claimed: false,
      createdAt: now,
      claimDeadline: now + this.data.settings.claimSeconds * 1000,
      claimedAt: null,
      endsAt: null,
      lastInputAt: now,
      warnedInactive: false,
      warnedEnding: false,
      disconnectedAt: null,
    };
    this.data.queue = this.data.queue.filter((item) => item.id !== entry.id);
    this.events.emit(
      'notify',
      entry.viewerId,
      'turn_start',
      `YOUR TURN! Claim the controller within ${this.data.settings.claimSeconds}s.`,
      this.data.current.claimDeadline,
    );
    const next = this.data.queue[0];
    if (next) {
      this.events.emit(
        'notify',
        next.viewerId,
        'turn_next',
        'You are next in line. Get your controller ready!',
      );
    }
    this.events.emit('change', reason);
  }

  private finishSession(session: CurrentSession, reason: string): void {
    const endedAt = Date.now();
    const startedAt = session.claimedAt ?? session.createdAt;
    const seconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
    this.data.recent.push({
      nickname: session.nickname,
      startedAt,
      endedAt,
      reason,
      seconds,
    });
    if (this.data.recent.length > 25) this.data.recent = this.data.recent.slice(-25);
    this.data.stats.sessionsServed += 1;
    this.events.emit('release', session.viewerId, reason);
    this.events.emit('sessionEnd', session, reason);
  }

  private reasonText(reason: string): string {
    switch (reason) {
      case 'expired':
        return 'Your turn ended — time limit reached.';
      case 'unclaimed':
        return 'Your claim window expired.';
      case 'disconnected':
        return 'Your turn ended because the connection was lost.';
      case 'inactive':
        return 'Your turn ended after a period of inactivity.';
      case 'skipped':
        return 'An administrator skipped your turn.';
      case 'left':
        return 'You left the queue.';
      case 'shutdown':
        return 'The server is restarting.';
      default:
        return 'Your turn ended.';
    }
  }

  endSession(reason: string, detail?: string): CurrentSession | null {
    const session = this.data.current;
    if (!session) return null;
    this.data.current = null;
    this.finishSession(session, reason);
    this.events.emit(
      'notify',
      session.viewerId,
      'session_end',
      this.reasonText(reason),
    );
    this.systemMessage(
      detail ? `${session.nickname}'s turn ended (${detail}).` : `${session.nickname}'s turn ended.`,
    );
    this.saveNow();
    this.events.emit('change', `session.end:${reason}`);
    this.startNextIfReady();
    return session;
  }

  private startNextIfReady(): void {
    if (this.data.current) return;
    if (this.data.settings.queuePaused) return;
    const next = this.data.queue.shift();
    if (!next) return;
    this.beginTurn(next, 'session.next');
    this.saveNow();
    this.events.emit('change', 'session.next');
  }

  /** Advances timers. Called every 250 ms by the server ticker. */
  tick(now = Date.now()): void {
    const current = this.data.current;
    if (current) {
      if (!current.claimed) {
        if (now >= current.claimDeadline) {
          log.info('deck', `${current.nickname} did not claim the turn; skipping.`);
          this.endSession('unclaimed', 'claim window expired');
          return;
        }
      } else {
        if (current.disconnectedAt !== null) {
          const graceMs = this.data.settings.graceSeconds * 1000;
          if (now - current.disconnectedAt >= graceMs) {
            this.endSession('disconnected', 'connection lost');
            return;
          }
        }
        if (current.endsAt !== null && now >= current.endsAt) {
          this.endSession('expired', 'time limit');
          return;
        }
        const idleMs = now - current.lastInputAt;
        if (idleMs >= this.data.settings.inactivityEndSeconds * 1000) {
          this.endSession('inactive', 'inactivity');
          return;
        }
        if (
          !current.warnedInactive &&
          idleMs >= this.data.settings.inactivityWarnSeconds * 1000
        ) {
          current.warnedInactive = true;
          this.events.emit(
            'notify',
            current.viewerId,
            'inactivity',
            'Still there? Your turn ends if you stay inactive.',
          );
        }
        if (
          !current.warnedEnding &&
          current.endsAt !== null &&
          this.data.settings.sessionSeconds > 30 &&
          current.endsAt - now <= 30_000
        ) {
          current.warnedEnding = true;
          this.events.emit(
            'notify',
            current.viewerId,
            'session_warning',
            '30 seconds left in your turn.',
            current.endsAt,
          );
        }
      }
    }

    this.data.queue = this.data.queue.filter(
      (entry) => now - entry.lastSeenAt < QUEUE_REAP_MS || entry.viewerId === current?.viewerId,
    );

    if (!this.data.current) this.startNextIfReady();
  }

  // --- admin ---------------------------------------------------------------

  updateSettings(patch: Partial<Settings>): Settings {
    const next: Settings = {
      ...this.data.settings,
      ...Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      ),
    };
    next.sessionSeconds = asInt(next.sessionSeconds, this.data.settings.sessionSeconds, 15, 3600);
    next.claimSeconds = asInt(next.claimSeconds, this.data.settings.claimSeconds, 5, 120);
    next.graceSeconds = asInt(next.graceSeconds, this.data.settings.graceSeconds, 5, 300);
    next.inactivityWarnSeconds = asInt(
      next.inactivityWarnSeconds,
      this.data.settings.inactivityWarnSeconds,
      10,
      600,
    );
    next.inactivityEndSeconds = asInt(
      next.inactivityEndSeconds,
      this.data.settings.inactivityEndSeconds,
      20,
      1800,
    );
    next.maxQueue = asInt(next.maxQueue, this.data.settings.maxQueue, 1, 200);
    next.chatEnabled = asBool(next.chatEnabled, this.data.settings.chatEnabled);
    next.queuePaused = asBool(next.queuePaused, this.data.settings.queuePaused);
    next.streamQuality = quality(next.streamQuality, this.data.settings.streamQuality);
    next.desktopModeEnabled = asBool(next.desktopModeEnabled, this.data.settings.desktopModeEnabled);
    if (next.inactivityEndSeconds <= next.inactivityWarnSeconds) {
      next.inactivityEndSeconds = next.inactivityWarnSeconds + 15;
    }

    const wasPaused = this.data.settings.queuePaused;
    this.data.settings = next;
    this.saveNow();
    this.events.emit('settings', next);
    this.events.emit('change', 'settings');

    if (wasPaused !== next.queuePaused) {
      if (next.queuePaused) {
        this.systemMessage('The queue was paused by an administrator.');
        this.events.emit('change', 'queue.paused');
      } else {
        this.systemMessage('The queue is open again.');
        this.events.emit('change', 'queue.resumed');
        this.startNextIfReady();
      }
    }
    return next;
  }

  skipCurrent(): CurrentSession | null {
    this.data.stats.turnsSkipped += 1;
    return this.endSession('skipped', 'skipped by admin');
  }

  removeEntry(entryId: string): string | null {
    const entry = this.data.queue.find((item) => item.id === entryId);
    if (!entry) return null;
    this.data.queue = this.data.queue.filter((item) => item.id !== entryId);
    this.saveNow();
    this.events.emit('change', 'queue.remove');
    this.events.emit('notify', entry.viewerId, 'admin_kick', 'An administrator removed you from the queue.');
    this.systemMessage(`${entry.nickname} was removed from the queue by an administrator.`);
    return entry.nickname;
  }

  clearQueue(): number {
    const count = this.data.queue.length;
    const removed = this.data.queue;
    this.data.queue = [];
    this.saveNow();
    this.events.emit('change', 'queue.clear');
    for (const entry of removed) {
      this.events.emit('notify', entry.viewerId, 'admin_kick', 'The queue was cleared by an administrator.');
    }
    return count;
  }

  setMuted(viewerId: string, nickname: string, muted: boolean): void {
    if (muted) {
      if (!this.data.mutes.some((mute) => mute.viewerId === viewerId)) {
        this.data.mutes.push({ viewerId, nickname, at: Date.now() });
      }
      this.events.emit('notify', viewerId, 'muted', 'You were muted by a moderator.');
      this.removeEntryFor(viewerId);
    } else {
      this.data.mutes = this.data.mutes.filter((mute) => mute.viewerId !== viewerId);
      this.events.emit('notify', viewerId, 'unmuted', 'You can chat again.');
    }
    this.saveNow();
    this.events.emit('change', 'mutes');
  }

  /** Resolves a public queue entry id to its signed-cookie viewer id (admin use). */
  viewerForEntry(entryId: string): string | null {
    return this.data.queue.find((entry) => entry.id === entryId)?.viewerId ?? null;
  }

  private removeEntryFor(viewerId: string): void {
    const before = this.data.queue.length;
    this.data.queue = this.data.queue.filter((entry) => entry.viewerId !== viewerId);
    if (before !== this.data.queue.length) this.events.emit('change', 'queue.remove');
  }

  // --- chat ----------------------------------------------------------------

  addChat(viewerId: string, nickname: string, rawText: unknown): ChatMessage {
    if (!this.data.settings.chatEnabled) {
      throw new DeckError('chat-disabled', 'Chat is disabled right now.');
    }
    if (this.isMuted(viewerId)) {
      throw new DeckError('muted', 'You are muted.');
    }
    const text = sanitizeChat(rawText);
    if (text.startsWith('!')) throw new DeckError('bad-message', text.slice(1));

    const recentDuplicate = this.data.chat
      .slice(-12)
      .some(
        (message) =>
          message.kind === 'viewer' &&
          message.viewerId === viewerId &&
          message.text === text &&
          Date.now() - message.at < RATE_WINDOW_MS,
      );
    if (recentDuplicate) {
      throw new DeckError('spam', 'You just sent that. Wait a moment before repeating it.');
    }

    const message: ChatMessage = {
      id: randomId('c'),
      nickname,
      text,
      at: Date.now(),
      kind: 'viewer',
    };
    this.pushChat({ ...message, viewerId });
    this.events.emit('chat', message);
    return message;
  }

  private pushChat(message: StoredChat): void {
    this.data.chat.push(message);
    if (this.data.chat.length > MAX_CHAT_HISTORY) {
      this.data.chat = this.data.chat.slice(-MAX_CHAT_HISTORY);
    }
    this.save();
  }

  systemMessage(text: string): void {
    const message: ChatMessage = {
      id: randomId('c'),
      nickname: 'PlayMyDeck',
      text,
      at: Date.now(),
      kind: 'system',
    };
    this.pushChat(message);
    this.events.emit('chat', message);
  }

  deleteChat(id: string, by: string): boolean {
    const exists = this.data.chat.some((message) => message.id === id);
    if (!exists) return false;
    this.data.chat = this.data.chat.filter((message) => message.id !== id);
    this.saveNow();
    this.events.emit('chatDeleted', id, by);
    return true;
  }

  clearChat(): void {
    this.data.chat = [];
    this.saveNow();
    this.events.emit('chatReplaced', []);
  }

  rememberNickname(viewerId: string, nickname: string): void {
    this.data.nicknames[viewerId] = nickname;
    const keys = Object.keys(this.data.nicknames);
    if (keys.length > 5000) {
      for (const key of keys.slice(0, keys.length - 4000)) delete this.data.nicknames[key];
    }
  }

  /** Sets a nickname without joining the queue (used before chatting). */
  setNickname(viewerId: string, rawNickname: unknown): string {
    const nickname = sanitizeNickname(rawNickname);
    if (nickname.startsWith('!')) throw new DeckError('bad-nickname', nickname.slice(1));
    this.rememberNickname(viewerId, nickname);
    const entry = this.data.queue.find((item) => item.viewerId === viewerId);
    if (entry) entry.nickname = nickname;
    const current = this.data.current;
    if (current?.viewerId === viewerId) current.nickname = nickname;
    this.save();
    this.events.emit('change', 'profile.nickname');
    return nickname;
  }

  private positionOf(viewerId: string): number {
    const index = this.data.queue.findIndex((entry) => entry.viewerId === viewerId);
    return index === -1 ? 0 : index + 1;
  }

  private save(): void {
    this.store.set(this.data);
  }

  /** Writes structural changes before returning so a crash cannot lose them. */
  private saveNow(): void {
    this.store.setNow(this.data);
  }
}

