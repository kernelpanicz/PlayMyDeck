/**
 * WebSocket hub: browser presence, snapshots, chat delivery and video fan-out.
 *
 * One H.264 encode from the guest is relayed to every subscribed browser; the
 * hub never re-encodes and never invents stream metrics.
 */
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ChatMessage,
  ClientMessage,
  InputEvent,
  NotifyKind,
  ServerMessage,
  Snapshot,
  StreamInfo,
  StreamStats,
  VmStatus,
  YouState,
} from '@shared/protocol';
import { PROTOCOL_VERSION } from '@shared/protocol';
import { config } from '../config';
import { log } from '../log';
import type { DeckState, DeckError } from '../queue/deckState';
import type { InputGateway } from '../input/gateway';
import type { AgentLink } from '../stream/agentLink';
import { isAdmin, originAllowed, parseCookies, readViewerCookie, signToken, viewerCookieValue, verifyToken } from '../security/auth';
import { randomId, sanitizeNickname } from '../util';

interface Client {
  id: string;
  viewerId: string;
  nickname: string | null;
  ws: WebSocket;
  ip: string;
  admin: boolean;
  video: boolean;
  alive: boolean;
  lastChatAt: number;
  chatCount: number;
  chatWindowStart: number;
  messageWindowStart: number;
  messageCount: number;
  lastKeyframeAt: number;
  lastReplayAt: number;
  stats: { fps: number; dropped: number; decodeMs: number; at: number } | null;
}

export interface HubDeps {
  deck: DeckState;
  gateway: InputGateway;
  agent: AgentLink;
  vmStatus: () => VmStatus;
  streamInfo: () => StreamInfo;
  streamStats: () => StreamStats;
  maxViewers: number;
  startedAt: number;
}

const CHAT_MIN_INTERVAL_MS = 1200;
const CHAT_MAX_PER_MINUTE = 12;
const MAX_MESSAGES_PER_SECOND = 500;
const MAX_BODY_BYTES = 16 * 1024;
const BACKPRESSURE_BYTES = 2_500_000;

export class Hub {
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly clients = new Map<string, Client>();
  private readonly ipConnections = new Map<string, number>();
  private readonly ipAttempts = new Map<string, number[]>();
  private readonly chatWindows = new Map<string, { startedAt: number; count: number; lastAt: number }>();
  private snapshotTimer: NodeJS.Timeout | null = null;
  private deckTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: HubDeps) {
    const { deck } = deps;
    deck.events.on('change', () => this.scheduleSnapshot());
    deck.events.on('notify', (viewerId, kind, message, endsAt) =>
      this.notify(viewerId, kind, message, endsAt ?? null),
    );
    deck.events.on('release', (viewerId, reason) => deps.gateway.releaseAll(viewerId, reason));
    deck.events.on('chat', (message) => this.broadcast({ type: 'chat.message', message }, true));
    deck.events.on('chatDeleted', (id, by) => this.broadcast({ type: 'chat.deleted', id, by }, true));
    deck.events.on('settings', () => this.scheduleSnapshot());
  }

  start(): void {
    // Turn timers are authoritative and must advance even with no viewers.
    this.deckTimer = setInterval(() => {
      try {
        this.deps.deck.tick();
      } catch (error) {
        log.error('deck', `Timer tick failed: ${String(error)}`);
      }
    }, 250);
    this.deps.deck.tick();
    this.tickTimer = setInterval(() => this.tick(), 1000);
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 25_000);
  }

  stop(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    if (this.deckTimer) clearInterval(this.deckTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.snapshotTimer = null;
    this.deckTimer = null;
    this.tickTimer = null;
    this.heartbeatTimer = null;
    for (const client of this.clients.values()) {
      try {
        client.ws.close(1001, 'server shutting down');
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.wss.close();
  }

  get viewers(): number {
    return this.clients.size;
  }

  // --- upgrade / connection ------------------------------------------------

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const ip = clientIp(req);
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!upgradeOriginAllowed(req, origin)) {
      rejectUpgrade(socket, 403, 'Cross-origin WebSocket refused.');
      return;
    }
    if (this.clients.size >= this.deps.maxViewers) {
      rejectUpgrade(socket, 503, 'The deck is at capacity. Try again in a moment.');
      return;
    }
    const currentForIp = this.ipConnections.get(ip) ?? 0;
    if (currentForIp >= 10) {
      rejectUpgrade(socket, 429, 'Too many connections from this address.');
      return;
    }
    const attempts = (this.ipAttempts.get(ip) ?? []).filter((at) => Date.now() - at < 60_000);
    if (attempts.length >= 40) {
      rejectUpgrade(socket, 429, 'Too many connections. Slow down.');
      return;
    }
    attempts.push(Date.now());
    this.ipAttempts.set(ip, attempts);

    const cookies = parseCookies(req.headers.cookie);
    const viewer = readViewerCookie(cookies, config.sessionSecret);
    const viewerId = viewer?.v ?? randomId('v');
    const admin = isAdmin(cookies, config.sessionSecret);

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attach(ws, req, viewerId, admin, ip);
    });
  }

  private attach(ws: WebSocket, req: IncomingMessage, viewerId: string, admin: boolean, ip: string): void {
    const client: Client = {
      id: randomId('c'),
      viewerId,
      nickname: this.deps.deck.nicknameFor(viewerId),
      ws,
      ip,
      admin,
      video: false,
      alive: true,
      lastChatAt: 0,
      chatCount: 0,
      chatWindowStart: Date.now(),
      messageWindowStart: Date.now(),
      messageCount: 0,
      lastKeyframeAt: 0,
      lastReplayAt: 0,
      stats: null,
    };
    this.clients.set(client.id, client);
    this.ipConnections.set(ip, (this.ipConnections.get(ip) ?? 0) + 1);
    this.deps.deck.markPresent(viewerId);
    log.info('ws', `Viewer ${viewerId.slice(0, 8)} connected (${this.clients.size} total)`);

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.onMessage(client, data.toString());
    });
    ws.on('close', () => this.detach(client));
    ws.on('error', () => this.detach(client));

    this.send(client, { type: 'snapshot', snapshot: this.snapshotFor(client.viewerId, client.admin) });
    this.scheduleSnapshot();

    // A tiny welcome notice, only for the first socket of a viewer.
    if (!this.hasViewer(client.viewerId, client.id)) {
      this.send(client, {
        type: 'notice',
        level: 'info',
        message: 'Connected to PlayMyDeck. You are watching as a spectator.',
      });
    }
    void req;
  }

  private hasViewer(viewerId: string, exceptId: string): boolean {
    for (const client of this.clients.values()) {
      if (client.viewerId === viewerId && client.id !== exceptId) return true;
    }
    return false;
  }

  private detach(client: Client): void {
    if (!this.clients.has(client.id)) return;
    this.clients.delete(client.id);
    const remaining = this.ipConnections.get(client.ip) ?? 0;
    if (remaining <= 1) this.ipConnections.delete(client.ip);
    else this.ipConnections.set(client.ip, remaining - 1);
    if (!this.hasViewer(client.viewerId, '')) {
      // Release held input the moment the controlling viewer is gone, without
      // waiting for the grace period. Spectators cannot release another player.
      if (this.deps.deck.canControl(client.viewerId)) {
        this.deps.gateway.releaseAll(client.viewerId, 'viewer disconnected');
      }
      this.deps.deck.markAbsent(client.viewerId);
      this.chatWindows.delete(client.viewerId);
    }
    this.scheduleSnapshot();
    log.info('ws', `Viewer ${client.viewerId.slice(0, 8)} disconnected (${this.clients.size} total)`);
  }

  // --- messages ------------------------------------------------------------

  private onMessage(client: Client, raw: string): void {
    if (raw.length > MAX_BODY_BYTES) {
      this.fail(client, 'message-too-large', 'That message is too large.');
      return;
    }
    const now = Date.now();
    if (now - client.messageWindowStart > 1000) {
      client.messageWindowStart = now;
      client.messageCount = 0;
    }
    client.messageCount += 1;
    if (client.messageCount > MAX_MESSAGES_PER_SECOND) {
      client.ws.close(1008, 'rate limit');
      return;
    }

    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      this.fail(client, 'bad-json', 'Malformed message.');
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') return;

    try {
      switch (message.type) {
        case 'profile.nickname': {
          const nickname = this.deps.deck.setNickname(client.viewerId, message.nickname);
          client.nickname = nickname;
          this.send(client, { type: 'snapshot', snapshot: this.snapshotFor(client.viewerId, client.admin) });
          break;
        }
        case 'queue.join': {
          const result = this.deps.deck.joinQueue(client.viewerId, message.nickname);
          client.nickname = this.deps.deck.nicknameFor(client.viewerId);
          if (result.started) {
            this.send(client, {
              type: 'notice',
              level: 'info',
              message: 'You are up now. Claim the controller to start playing.',
            });
          } else if (result.position > 0) {
            this.send(client, {
              type: 'notice',
              level: 'info',
              message: `You are #${result.position} in the queue.`,
            });
          }
          break;
        }
        case 'queue.leave':
          this.deps.deck.leaveQueue(client.viewerId);
          break;
        case 'session.claim':
          this.deps.deck.claim(client.viewerId);
          this.send(client, {
            type: 'notice',
            level: 'info',
            message: 'Controller unlocked. Use the on-screen deck, keyboard, mouse or a gamepad.',
          });
          break;
        case 'chat.send': {
          if (!this.deckNickname(client)) {
            this.fail(client, 'nickname-required', 'Choose a nickname before chatting.');
            return;
          }
          if (!this.allowChat(client)) return;
          const messageOut = this.deps.deck.addChat(
            client.viewerId,
            this.deckNickname(client) as string,
            message.text,
          );
          client.lastChatAt = now;
          const window = this.chatWindows.get(client.viewerId);
          if (window) window.lastAt = now;
          void messageOut;
          break;
        }
        case 'input': {
          const events = message.events as InputEvent[];
          this.deps.gateway.handle(client.viewerId, events);
          break;
        }
        case 'input.release': {
          if (this.deps.deck.canControl(client.viewerId)) {
            this.deps.gateway.releaseAll(client.viewerId, 'client released input');
          }
          break;
        }
        case 'stream.subscribe': {
          const firstSubscribe = !client.video;
          client.video = true;
          this.send(client, { type: 'stream.info', stream: this.deps.streamInfo() });
          // Replaying the GOP is useful for a new decoder, but must be
          // idempotent and bounded: a spectator cannot amplify it by spamming
          // subscribe or by not reading the socket.
          const now = Date.now();
          if ((firstSubscribe || now - client.lastReplayAt > 2000) && client.ws.bufferedAmount < BACKPRESSURE_BYTES) {
            client.lastReplayAt = now;
            for (const frame of this.deps.agent.gopFrames) {
              if (client.ws.bufferedAmount > BACKPRESSURE_BYTES) break;
              this.sendBinary(client, frame);
            }
          }
          break;
        }
        case 'stream.unsubscribe':
          client.video = false;
          break;
        case 'stream.request-keyframe': {
          // Browser keyframe requests are advisory and per-client throttled;
          // force-restarting the encoder on demand would let any spectator
          // disturb the stream.
          const now = Date.now();
          if (now - client.lastKeyframeAt < 3000) break;
          client.lastKeyframeAt = now;
          this.deps.agent.requestKeyframe();
          break;
        }
        case 'stream.stats': {
          const fps = Number(message.fps);
          const dropped = Number(message.droppedFrames);
          const decodeMs = Number(message.decodeMs);
          if (Number.isFinite(fps) && Number.isFinite(dropped) && Number.isFinite(decodeMs)) {
            client.stats = {
              fps: Math.max(0, Math.min(240, Math.round(fps))),
              dropped: Math.max(0, Math.round(dropped)),
              decodeMs: Math.max(0, Math.min(5000, Math.round(decodeMs))),
              at: Date.now(),
            };
          }
          break;
        }
        case 'ping':
          this.send(client, { type: 'pong', t: Number(message.t) || 0, serverTime: Date.now() });
          break;
        default:
          break;
      }
    } catch (error) {
      const deckError = error as DeckError;
      if (deckError && typeof deckError.code === 'string') {
        this.fail(client, deckError.code, deckError.message);
      } else {
        log.error('ws', `Failed to handle ${message.type}: ${String(error)}`);
        this.fail(client, 'internal', 'Something went wrong.');
      }
    }
  }

  private deckNickname(client: Client): string | null {
    const nickname = this.deps.deck.nicknameFor(client.viewerId);
    if (nickname) client.nickname = nickname;
    return nickname;
  }

  private allowChat(client: Client): boolean {
    const now = Date.now();
    const window = this.chatWindows.get(client.viewerId) ?? {
      startedAt: now,
      count: 0,
      lastAt: 0,
    };
    if (now - window.startedAt > 60_000) {
      window.startedAt = now;
      window.count = 0;
    }
    if (now - window.lastAt < CHAT_MIN_INTERVAL_MS) {
      this.fail(client, 'slow-down', 'You are sending messages too quickly.');
      return false;
    }
    if (window.count >= CHAT_MAX_PER_MINUTE) {
      this.fail(client, 'chat-rate', 'Chat limit reached. Take a short break.');
      return false;
    }
    window.count += 1;
    window.lastAt = now;
    this.chatWindows.set(client.viewerId, window);
    return true;
  }

  // --- snapshots ------------------------------------------------------------

  private youFor(viewerId: string, admin: boolean): YouState {
    const deck = this.deps.deck;
    const entry = deck.waiting(viewerId).find((item) => item.isYou) ?? null;
    const current = deck.current;
    const isPlayer = deck.currentOwnerId === viewerId;
    return {
      viewerId,
      nickname: deck.nicknameFor(viewerId),
      role: isPlayer ? 'player' : admin ? 'admin' : 'viewer',
      queue: entry
        ? {
            entryId: entry.id,
            position: entry.position,
            ahead: Math.max(0, entry.position - 1),
            etaSeconds: deck.etaForPosition(entry.position),
          }
        : null,
      session:
        current && isPlayer
          ? {
              sessionId: current.sessionId,
              claimed: current.claimed,
              canControl: deck.canControl(viewerId),
              startedAt: current.startedAt,
              endsAt: current.endsAt,
              claimDeadline: current.claimDeadline,
            }
          : null,
      muted: deck.isMuted(viewerId),
    };
  }

  snapshotFor(viewerId: string, admin = false): Snapshot {
    const deck = this.deps.deck;
    const settings = deck.settings;
    return {
      server: {
        online: true,
        version: config.version,
        uptimeSeconds: Math.round((Date.now() - this.deps.startedAt) / 1000),
        viewers: this.clients.size,
        providerMode: config.mode,
        simulated: config.mode === 'dev',
        serverTime: Date.now(),
      },
      vm: this.deps.vmStatus(),
      stream: this.deps.streamInfo(),
      streamStats: this.deps.streamStats(),
      settings: {
        sessionSeconds: settings.sessionSeconds,
        claimSeconds: settings.claimSeconds,
        chatEnabled: settings.chatEnabled,
        queuePaused: settings.queuePaused,
        streamQuality: settings.streamQuality,
      },
      queue: {
        current: deck.current,
        next: deck.waiting(viewerId)[0]?.nickname ?? null,
        length: deck.waiting(viewerId).length,
        waiting: deck.waiting(viewerId),
        averageWaitSeconds: deck.averageSessionSeconds(),
      },
      chat: deck.chatHistory,
      you: this.youFor(viewerId, admin),
    };
  }

  scheduleSnapshot(): void {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.broadcastSnapshots();
    }, 80);
  }

  broadcastSnapshots(): void {
    for (const client of this.clients.values()) {
      this.send(client, {
        type: 'snapshot',
        snapshot: this.snapshotFor(client.viewerId, client.admin),
      });
    }
  }

  broadcastStreamInfo(): void {
    this.broadcast({ type: 'stream.info', stream: this.deps.streamInfo() }, true);
    this.scheduleSnapshot();
  }

  private tick(): void {
    for (const client of this.clients.values()) {
      const you = this.youFor(client.viewerId, client.admin);
      this.send(client, {
        type: 'tick',
        serverTime: Date.now(),
        endsAt: you.session?.endsAt ?? null,
        claimDeadline: you.session?.claimDeadline ?? null,
        you: { queue: you.queue, session: you.session },
        viewers: this.clients.size,
      });
    }
  }

  private heartbeat(): void {
    for (const client of this.clients.values()) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        /* ignore */
      }
    }
  }

  // --- sending --------------------------------------------------------------

  private send(client: Client, message: ServerMessage): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(JSON.stringify(message));
    } catch {
      /* socket closed mid-send */
    }
  }

  private sendBinary(client: Client, frame: Buffer): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(frame, { binary: true });
    } catch {
      /* ignore */
    }
  }

  private broadcast(message: ServerMessage, includeAll = false): void {
    for (const client of this.clients.values()) {
      if (!includeAll && !client.admin && !client.video) continue;
      this.send(client, message);
    }
  }

  private broadcastVideoToAll(message: ServerMessage): void {
    for (const client of this.clients.values()) this.send(client, message);
  }

  notify(viewerId: string, kind: NotifyKind, message: string, endsAt: number | null = null): void {
    for (const client of this.clients.values()) {
      if (client.viewerId !== viewerId) continue;
      const payload: ServerMessage = { type: 'notify', kind, message };
      if (endsAt !== null) payload.endsAt = endsAt;
      this.send(client, payload);
    }
  }

  fail(client: Client, code: string, message: string): void {
    this.send(client, { type: 'error', code, message });
  }

  notice(level: 'info' | 'warn' | 'error', message: string): void {
    this.broadcastVideoToAll({ type: 'notice', level, message });
  }

  /** Relays one encoded frame (with its 8-byte browser header) to subscribers. */
  broadcastVideo(frame: Buffer): void {
    if (frame.length < 8 + 1) return;
    const keyframe = (frame[0] & 1) === 1;
    for (const client of this.clients.values()) {
      if (!client.video) continue;
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (!keyframe && client.ws.bufferedAmount > BACKPRESSURE_BYTES) continue;
      this.sendBinary(client, frame);
    }
  }

  clientDecodeSummary(): { clients: number; avgFps: number; avgDropped: number; avgDecodeMs: number } | null {
    const now = Date.now();
    const recent = [...this.clients.values()]
      .map((client) => client.stats)
      .filter((stats): stats is NonNullable<Client['stats']> => stats !== null && now - stats.at < 12_000);
    if (recent.length === 0) return null;
    const avg = (pick: (stats: NonNullable<Client['stats']>) => number): number =>
      Math.round(recent.reduce((sum, stats) => sum + pick(stats!), 0) / recent.length);
    return {
      clients: recent.length,
      avgFps: avg((stats) => stats.fps),
      avgDropped: avg((stats) => stats.dropped),
      avgDecodeMs: avg((stats) => stats.decodeMs),
    };
  }
}

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  );
}

function upgradeOriginAllowed(req: IncomingMessage, origin: string | undefined): boolean {
  if (!origin) return true; // non-browser clients such as the e2e harness
  if (originAllowed(origin, config.allowedOrigins)) return true;
  const host = req.headers.host;
  if (!host) return false;
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
  return origin.replace(/\/+$/, '') === `${forwarded || 'http'}://${host}`;
}

export function clientIp(req: IncomingMessage): string {
  const socketAddress = req.socket.remoteAddress ?? 'unknown';
  // Forwarded headers are only trustworthy when the request came from a local
  // proxy (Cloudflare Tunnel, nginx, Caddy). Direct remote clients cannot spoof
  // their address to evade login throttling.
  if (isLoopback(socketAddress)) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf.trim()) return cf.trim();
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0]!.trim();
  }
  return socketAddress;
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  const body = JSON.stringify({ error: message });
  const reason = status === 503 ? 'Service Unavailable' : status === 403 ? 'Forbidden' : 'Too Many Requests';
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n` +
      'Content-Type: application/json\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n\r\n' +
      body,
  );
  socket.destroy();
}

// Re-exported for the API's admin cookie refresh path.
export { signToken, viewerCookieValue, verifyToken, sanitizeNickname };
