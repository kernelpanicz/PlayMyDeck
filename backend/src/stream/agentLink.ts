/**
 * TCP link to the PlayMyDeck guest agent inside the Bazzite VM.
 *
 * The guest is the only component that can capture the real compositor and
 * create real /dev/uinput devices, so this link is the production path for both
 * video and input. See docs/agent-protocol.md.
 */
import crypto from 'node:crypto';
import net from 'node:net';
import type { AgentStatus, AgentMessage, DeckMode, HostMessage, InputEvent, StreamQuality } from '@shared/protocol';
import { AGENT_FRAME_HEADER_BYTES, AGENT_VIDEO_MAGIC, STREAM_QUALITY_PRESETS } from '@shared/protocol';
import { config } from '../config';
import { log } from '../log';

const HANDSHAKE_TIMEOUT_MS = 5000;
const PING_INTERVAL_MS = 10_000;
const DEAD_AFTER_MS = 35_000;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const GOP_MAX_FRAMES = 240;
const GOP_MAX_BYTES = 6 * 1024 * 1024;

export interface AgentVideoConfig {
  codecString: string;
  width: number;
  height: number;
  fps: number;
  captureBackend: string;
}

type AgentListeners = {
  video: [frame: Buffer];
  connected: [status: AgentStatus];
  disconnected: [reason: string];
  stream: [];
  fault: [message: string];
};

class AgentEvents {
  private map = new Map<keyof AgentListeners, Set<(...args: never[]) => void>>();

  on<K extends keyof AgentListeners>(event: K, listener: (...args: AgentListeners[K]) => void): void {
    const set = this.map.get(event) ?? new Set();
    set.add(listener as (...args: never[]) => void);
    this.map.set(event, set);
  }

  emit<K extends keyof AgentListeners>(event: K, ...args: AgentListeners[K]): void {
    const set = this.map.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        (listener as (...values: AgentListeners[K]) => void)(...args);
      } catch (error) {
        log.error('agent', `listener failed: ${String(error)}`);
      }
    }
  }
}

interface Connection {
  socket: net.Socket;
  handshaken: boolean;
  remoteAddress: string;
  handshakeTimer: NodeJS.Timeout;
  lastMessageAt: number;
  buffer: Buffer;
  gop: Buffer[];
  gopBytes: number;
}

export class AgentLink {
  readonly events = new AgentEvents();
  private server: net.Server | null = null;
  private connection: Connection | null = null;
  private video: AgentVideoConfig | null = null;
  private status: AgentStatus = {
    connected: false,
    version: null,
    hostname: null,
    os: null,
    captureBackend: null,
    captureState: 'unknown',
    connectedAt: null,
    lastSeenAt: null,
    inputReady: false,
    gamepadName: null,
    remoteAddress: null,
    error: null,
  };
  private agentReport: {
    fps: number;
    bitrateKbps: number;
    width: number;
    height: number;
    encoder: string;
    cpuPercent: number | null;
    memUsedMb: number | null;
    memTotalMb: number | null;
    resolution: string | null;
    displayMode: DeckMode | null;
    currentGame: string | null;
    uptimeSeconds: number | null;
  } = {
    fps: 0,
    bitrateKbps: 0,
    width: 0,
    height: 0,
    encoder: '',
    cpuPercent: null,
    memUsedMb: null,
    memTotalMb: null,
    resolution: null,
    displayMode: null,
    currentGame: null,
    uptimeSeconds: null,
  };
  private pingId = 0;
  private lastPingAt = 0;
  private lastKeyframeRequest = 0;
  private keepalive: NodeJS.Timeout | null = null;

  constructor(private readonly quality: () => StreamQuality) {}

  get isConnected(): boolean {
    return Boolean(this.connection?.handshaken);
  }

  get videoConfig(): AgentVideoConfig | null {
    return this.video;
  }

  get report(): typeof this.agentReport {
    return { ...this.agentReport };
  }

  get gopFrames(): Buffer[] {
    return this.connection ? [...this.connection.gop] : [];
  }

  get keyframeAgeMs(): number | null {
    return this.status.lastSeenAt ? null : null;
  }

  statusSnapshot(): AgentStatus {
    return { ...this.status };
  }

  start(): void {
    if (this.server) return;
    const server = net.createServer((socket) => this.accept(socket));
    server.on('error', (error) => {
      log.error('agent', `Agent listener on ${config.agentBind}:${config.agentPort} failed: ${error.message}`);
    });
    server.listen(config.agentPort, config.agentBind, () => {
      log.info('agent', `Waiting for the guest agent on ${config.agentBind}:${config.agentPort}`);
    });
    this.server = server;
    this.keepalive = setInterval(() => this.checkAlive(), PING_INTERVAL_MS);
  }

  stop(): void {
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = null;
    this.destroyConnection('server shutting down');
    this.server?.close();
    this.server = null;
  }

  private accept(socket: net.Socket): void {
    const remoteAddress = `${socket.remoteAddress ?? 'unknown'}:${socket.remotePort ?? 0}`;
    if (this.connection?.handshaken) {
      // A new agent replaces the previous one; the old socket is torn down after
      // the new handshake succeeds to avoid a flapping agent taking over.
      log.warn('agent', `New agent connection from ${remoteAddress}; awaiting handshake.`);
    }
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);

    const connection: Connection = {
      socket,
      handshaken: false,
      remoteAddress,
      lastMessageAt: Date.now(),
      buffer: Buffer.alloc(0),
      gop: [],
      gopBytes: 0,
      handshakeTimer: setTimeout(() => {
        if (!connection.handshaken) {
          log.warn('agent', `Handshake timeout from ${remoteAddress}.`);
          socket.destroy();
        }
      }, HANDSHAKE_TIMEOUT_MS),
    };

    if (this.connection) {
      // Allow the replacement to handshake; drop the previous link now to avoid
      // two agents uploading video at once.
      this.destroyConnection('replaced by a new agent connection');
    }
    this.connection = connection;

    socket.on('data', (chunk) => this.onData(connection, chunk));
    socket.on('error', (error) => {
      if (connection.handshaken) log.warn('agent', `Agent socket error: ${error.message}`);
    });
    socket.on('close', () => {
      clearTimeout(connection.handshakeTimer);
      if (this.connection === connection) {
        this.connection = null;
        this.video = null;
        this.resetStatus('connection closed');
        this.events.emit('disconnected', 'connection closed');
        this.events.emit('stream');
      }
    });
  }

  private destroyConnection(reason: string): void {
    const connection = this.connection;
    if (!connection) return;
    this.connection = null;
    clearTimeout(connection.handshakeTimer);
    try {
      connection.socket.destroy();
    } catch {
      /* ignore */
    }
    this.video = null;
    this.resetStatus(reason);
    this.events.emit('disconnected', reason);
    this.events.emit('stream');
  }

  private resetStatus(reason: string): void {
    this.status = {
      connected: false,
      version: null,
      hostname: null,
      os: null,
      captureBackend: null,
      captureState: 'unknown',
      connectedAt: null,
      lastSeenAt: null,
      inputReady: false,
      gamepadName: null,
      remoteAddress: null,
      error: reason,
    };
  }

  private onData(connection: Connection, chunk: Buffer): void {
    connection.lastMessageAt = Date.now();
    connection.buffer =
      connection.buffer.length === 0 ? chunk : Buffer.concat([connection.buffer, chunk]);
    if (connection.buffer.length > MAX_FRAME_BYTES + MAX_JSON_BYTES) {
      log.error('agent', 'Agent buffer overflow; dropping connection.');
      connection.socket.destroy();
      return;
    }

    let guard = 0;
    while (connection.buffer.length > 0 && guard < 500) {
      guard += 1;
      // Skip stray newlines/whitespace between messages.
      while (
        connection.buffer.length > 0 &&
        (connection.buffer[0] === 0x0a || connection.buffer[0] === 0x0d || connection.buffer[0] === 0x20)
      ) {
        connection.buffer = connection.buffer.subarray(1);
      }
      if (connection.buffer.length === 0) break;

      if (connection.buffer[0] === 0x7b) {
        const newline = connection.buffer.indexOf(0x0a);
        if (newline === -1) {
          if (connection.buffer.length > MAX_JSON_BYTES) {
            log.error('agent', 'Oversized JSON line from agent.');
            connection.socket.destroy();
          }
          return;
        }
        const line = connection.buffer.subarray(0, newline).toString('utf8').trim();
        connection.buffer = connection.buffer.subarray(newline + 1);
        if (line) this.handleLine(connection, line);
        continue;
      }

      if (connection.buffer.length >= 4 && connection.buffer.readUInt32BE(0) === AGENT_VIDEO_MAGIC) {
        if (connection.buffer.length < AGENT_FRAME_HEADER_BYTES) return;
        const length = connection.buffer.readUInt32BE(12);
        if (length <= 0 || length > MAX_FRAME_BYTES) {
          log.error('agent', `Invalid video frame length ${length}.`);
          connection.socket.destroy();
          return;
        }
        if (connection.buffer.length < AGENT_FRAME_HEADER_BYTES + length) return;
        const flags = connection.buffer[4];
        const ptsMs = connection.buffer.readUInt32BE(8);
        const payload = Buffer.from(
          connection.buffer.subarray(AGENT_FRAME_HEADER_BYTES, AGENT_FRAME_HEADER_BYTES + length),
        );
        connection.buffer = connection.buffer.subarray(AGENT_FRAME_HEADER_BYTES + length);
        this.handleVideo(connection, flags, ptsMs, payload);
        continue;
      }

      log.error('agent', 'Unknown bytes on agent link; dropping connection.');
      connection.socket.destroy();
      return;
    }
  }

  private handleVideo(connection: Connection, flags: number, ptsMs: number, payload: Buffer): void {
    if (!connection.handshaken) return;
    const keyframe = (flags & 1) !== 0;
    const header = Buffer.allocUnsafe(8);
    header[0] = flags & 0x03;
    header[1] = 0;
    header[2] = 0;
    header[3] = 0;
    header.writeUInt32BE(ptsMs >>> 0, 4);
    const frame = Buffer.concat([header, payload]);

    if (keyframe) {
      connection.gop = [frame];
      connection.gopBytes = frame.length;
    } else if (connection.gop.length > 0 && connection.gopBytes + frame.length <= GOP_MAX_BYTES) {
      connection.gop.push(frame);
      connection.gopBytes += frame.length;
      if (connection.gop.length > GOP_MAX_FRAMES) {
        connection.gop = [];
        connection.gopBytes = 0;
      }
    }
    this.events.emit('video', frame);
  }

  private handleLine(connection: Connection, line: string): void {
    let message: AgentMessage;
    try {
      message = JSON.parse(line) as AgentMessage;
    } catch {
      log.warn('agent', 'Malformed JSON from agent.');
      return;
    }
    if (!message || typeof message !== 'object' || typeof message.op !== 'string') return;

    if (!connection.handshaken) {
      if (message.op !== 'hello') {
        this.reject(connection, 'expected-hello');
        return;
      }
      if (!this.tokenMatches(message.token)) {
        log.warn('agent', `Rejected agent from ${connection.remoteAddress}: bad token.`);
        this.reject(connection, 'bad-token');
        return;
      }
      connection.handshaken = true;
      clearTimeout(connection.handshakeTimer);
      const quality = STREAM_QUALITY_PRESETS[this.quality()];
      const welcome: HostMessage = {
        op: 'welcome',
        hostVersion: config.version,
        serverTime: Date.now(),
        video: {
          codec: 'h264',
          streamFormat: 'annexb',
          width: quality.width,
          height: quality.height,
          fps: quality.fps,
          bitrateKbps: quality.bitrateKbps,
          keyframeIntervalMs: 1000,
          captureBackend: 'auto',
        },
        input: { mouseScale: 1.0, createGamepad: true, createKeyboardMouse: true },
      };
      this.send(welcome);
      this.status = {
        connected: true,
        version: message.agentVersion ?? null,
        hostname: message.hostname ?? null,
        os: message.os ?? null,
        captureBackend: 'auto',
        captureState: 'starting',
        connectedAt: Date.now(),
        lastSeenAt: Date.now(),
        inputReady: true,
        gamepadName: null,
        remoteAddress: connection.remoteAddress,
        error: null,
      };
      log.info(
        'agent',
        `Guest agent connected: ${message.hostname ?? 'unknown host'} (${message.os ?? 'linux'}) v${message.agentVersion ?? '?'}`,
      );
      this.events.emit('connected', this.statusSnapshot());
      this.events.emit('stream');
      return;
    }

    switch (message.op) {
      case 'status': {
        this.status = {
          ...this.status,
          connected: true,
          lastSeenAt: Date.now(),
          captureBackend: message.capture.backend,
          captureState: message.capture.state,
          gamepadName: message.input?.gamepad ?? null,
          inputReady: Boolean(message.input?.gamepad || message.input?.keyboard),
          error: null,
        };
        this.agentReport = {
          fps: Number(message.video?.fps) || 0,
          bitrateKbps: Number(message.video?.bitrateKbps) || 0,
          width: Number(message.video?.width) || 0,
          height: Number(message.video?.height) || 0,
          encoder: message.video?.encoder ?? '',
          cpuPercent: message.system ? Number(message.system.cpuPercent) : null,
          memUsedMb: message.system ? Number(message.system.memUsedMb) : null,
          memTotalMb: message.system ? Number(message.system.memTotalMb) : null,
          resolution: message.display?.resolution ?? null,
          displayMode: message.display?.mode ?? null,
          currentGame: message.currentGame?.name ?? null,
          uptimeSeconds: message.system?.uptimeSeconds ?? null,
        };
        this.events.emit('stream');
        break;
      }
      case 'video-config': {
        this.video = {
          codecString: message.codecString,
          width: message.width,
          height: message.height,
          fps: message.fps,
          captureBackend: message.captureBackend,
        };
        this.agentReport.width = message.width;
        this.agentReport.height = message.height;
        this.agentReport.fps = message.fps;
        this.events.emit('stream');
        break;
      }
      case 'mode-result': {
        log.info('agent', `Mode switch to ${message.mode}: ${message.ok ? 'ok' : 'failed'} ${message.detail ?? ''}`);
        break;
      }
      case 'error': {
        this.status = { ...this.status, error: `${message.code}: ${message.message}` };
        log.error('agent', `Agent error ${message.code}: ${message.message}`);
        this.events.emit('fault', message.message);
        break;
      }
      case 'log': {
        const level = message.level === 'error' ? 'error' : message.level === 'warn' ? 'warn' : 'info';
        log[level]('guest', message.message);
        break;
      }
      case 'devices': {
        this.status = {
          ...this.status,
          gamepadName: message.gamepad,
          inputReady: Boolean(message.gamepad || message.keyboard),
        };
        break;
      }
      case 'pong':
        break;
      default:
        break;
    }
  }

  private reject(connection: Connection, reason: string): void {
    this.send({ op: 'reject', reason });
    setTimeout(() => connection.socket.destroy(), 150);
  }

  private tokenMatches(token: unknown): boolean {
    if (typeof token !== 'string') return false;
    const a = Buffer.from(token);
    const b = Buffer.from(config.agentToken);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private send(message: HostMessage): void {
    const connection = this.connection;
    if (!connection || connection.socket.destroyed) return;
    try {
      connection.socket.write(JSON.stringify(message) + '\n');
    } catch (error) {
      log.warn('agent', `Failed to write to agent: ${String(error)}`);
    }
  }

  sendInput(events: InputEvent[]): void {
    this.send({ op: 'input', events });
  }

  releaseAll(reason: string): void {
    this.send({ op: 'release-all', reason });
  }

  requestKeyframe(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastKeyframeRequest < 1000) return;
    this.lastKeyframeRequest = now;
    this.send({ op: 'request-keyframe' });
  }

  setQuality(quality: StreamQuality): void {
    this.setVideoConfig({
      bitrateKbps: STREAM_QUALITY_PRESETS[quality].bitrateKbps,
      fps: STREAM_QUALITY_PRESETS[quality].fps,
      width: STREAM_QUALITY_PRESETS[quality].width,
      height: STREAM_QUALITY_PRESETS[quality].height,
    });
  }

  setVideoConfig(patch: { bitrateKbps?: number; fps?: number; width?: number; height?: number }): void {
    if (!this.isConnected) return;
    this.send({ op: 'video-config', ...patch });
    log.info('agent', `Requested video reconfiguration: ${JSON.stringify(patch)}`);
  }

  switchMode(mode: DeckMode): void {
    this.send({ op: 'mode', mode });
  }

  requestDevices(): void {
    this.send({ op: 'devices' });
  }

  shutdownAgent(): void {
    this.send({ op: 'shutdown-agent' });
    setTimeout(() => this.destroyConnection('agent shutdown requested'), 500);
  }

  private checkAlive(): void {
    const connection = this.connection;
    if (!connection) return;
    const now = Date.now();
    if (now - connection.lastMessageAt > DEAD_AFTER_MS) {
      log.warn('agent', 'Agent went silent; dropping connection.');
      connection.socket.destroy();
      return;
    }
    if (connection.handshaken) {
      this.pingId += 1;
      this.lastPingAt = now;
      this.send({ op: 'ping', id: this.pingId });
    }
  }
}
