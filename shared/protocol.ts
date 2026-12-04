/**
 * PlayMyDeck shared protocol.
 *
 * Imported by both the backend (node/tsx) and the frontend (vite) through the
 * `@shared/*` path alias. Keep this file dependency-free and runtime-safe.
 */

export const PROTOCOL_VERSION = 1;
export const APP_NAME = 'PlayMyDeck';
export const OFFICIAL_ORIGIN = 'https://deck.playmy.net';

export const MAX_NICKNAME_LENGTH = 18;
export const MAX_CHAT_LENGTH = 400;
export const MAX_QUEUE_ENTRIES = 200;

/** Browser binary video frame header (from backend to browser). */
export const BROWSER_FRAME_HEADER_BYTES = 8;
/** Agent binary video frame header (from guest agent to backend). */
export const AGENT_FRAME_HEADER_BYTES = 16;
export const AGENT_VIDEO_MAGIC = 0x504d4431; // "PMD1"

export const PAD_BUTTONS = [
  'A',
  'B',
  'X',
  'Y',
  'DPAD_UP',
  'DPAD_DOWN',
  'DPAD_LEFT',
  'DPAD_RIGHT',
  'L1',
  'R1',
  'L2',
  'R2',
  'L3',
  'R3',
  'STEAM',
  'QUICK',
  'START',
  'SELECT',
] as const;

export type PadButton = (typeof PAD_BUTTONS)[number];

export const PAD_BUTTON_LABELS: Record<PadButton, string> = {
  A: 'A',
  B: 'B',
  X: 'X',
  Y: 'Y',
  DPAD_UP: 'D-pad up',
  DPAD_DOWN: 'D-pad down',
  DPAD_LEFT: 'D-pad left',
  DPAD_RIGHT: 'D-pad right',
  L1: 'L1',
  R1: 'R1',
  L2: 'L2',
  R2: 'R2',
  L3: 'L3',
  R3: 'R3',
  STEAM: 'Steam',
  QUICK: 'Quick Access',
  START: 'Start',
  SELECT: 'Select',
};

export type InputEvent =
  | { t: 'btn'; c: PadButton; v: boolean }
  | { t: 'ax'; s: 'l' | 'r'; x: number; y: number }
  | { t: 'tr'; s: 'l' | 'r'; v: number }
  | { t: 'key'; c: string; v: boolean }
  | { t: 'mouse'; dx: number; dy: number }
  | { t: 'mousebtn'; b: 0 | 1 | 2; v: boolean }
  | { t: 'wheel'; dy: number };

export type StreamQuality = 'low' | 'balanced' | 'high';
export type DeckMode = 'gaming' | 'desktop';
export type ViewerRole = 'viewer' | 'player' | 'admin';
export type ProviderMode = 'dev' | 'live';

export const STREAM_QUALITY_PRESETS: Record<
  StreamQuality,
  { label: string; bitrateKbps: number; fps: number; width: number; height: number }
> = {
  low: { label: 'Low — 900 kbps', bitrateKbps: 900, fps: 30, width: 960, height: 600 },
  balanced: { label: 'Balanced — 3 Mbps', bitrateKbps: 3000, fps: 60, width: 1280, height: 800 },
  high: { label: 'High — 6 Mbps', bitrateKbps: 6000, fps: 60, width: 1280, height: 800 },
};

export interface Settings {
  sessionSeconds: number;
  claimSeconds: number;
  graceSeconds: number;
  inactivityWarnSeconds: number;
  inactivityEndSeconds: number;
  maxQueue: number;
  chatEnabled: boolean;
  queuePaused: boolean;
  streamQuality: StreamQuality;
  desktopModeEnabled: boolean;
}

export interface SessionInfo {
  sessionId: string;
  nickname: string;
  claimed: boolean;
  /** Epoch ms when the turn began (claim window opened). */
  startedAt: number;
  /** Epoch ms when the claim window closes. */
  claimDeadline: number;
  /** Epoch ms when control ends (set when claimed). */
  endsAt: number | null;
  /** Epoch ms of the last accepted input from the player. */
  lastInputAt: number;
}

export interface QueueEntry {
  id: string;
  nickname: string;
  joinedAt: number;
  position: number;
  isYou: boolean;
}

export interface ChatMessage {
  id: string;
  nickname: string;
  text: string;
  at: number;
  kind: 'viewer' | 'admin' | 'system';
}

export interface ServerStatus {
  online: boolean;
  version: string;
  uptimeSeconds: number;
  viewers: number;
  providerMode: ProviderMode;
  simulated: boolean;
  serverTime: number;
}

export interface VmStatus {
  provider: 'vmware-workstation' | 'simulated';
  simulated: boolean;
  name: string;
  vmxPath: string | null;
  state: 'running' | 'stopped' | 'suspended' | 'starting' | 'stopping' | 'unknown' | 'error';
  os: string;
  displayMode: DeckMode;
  resolution: string;
  controllerConnected: boolean;
  controllerName: string | null;
  startedAt: number | null;
  uptimeSeconds: number | null;
  cpuModel: string | null;
  cpuCores: number | null;
  memoryMb: number | null;
  gpu: string | null;
  guestIp: string | null;
  currentGame: string | null;
  lastError: string | null;
  usage: { cpuPercent: number; memUsedMb: number; memTotalMb: number } | null;
}

export interface StreamInfo {
  transport: 'websocket-h264' | 'simulated' | 'unavailable';
  simulated: boolean;
  available: boolean;
  reason: string | null;
  width: number;
  height: number;
  fps: number;
  quality: StreamQuality;
  codecString: string | null;
  agentConnected: boolean;
  keyframeIntervalMs: number;
}

export interface StreamStats {
  fps: number;
  kbps: number;
  width: number;
  height: number;
  lastFrameAgeMs: number | null;
  agentDecoder: string | null;
}

export interface AgentStatus {
  connected: boolean;
  version: string | null;
  hostname: string | null;
  os: string | null;
  captureBackend: string | null;
  captureState: 'streaming' | 'idle' | 'error' | 'starting' | 'unknown';
  connectedAt: number | null;
  lastSeenAt: number | null;
  inputReady: boolean;
  gamepadName: string | null;
  remoteAddress: string | null;
  error: string | null;
}

export interface YouState {
  viewerId: string;
  nickname: string | null;
  role: ViewerRole;
  queue: { entryId: string; position: number; ahead: number; etaSeconds: number } | null;
  session: {
    sessionId: string;
    claimed: boolean;
    canControl: boolean;
    startedAt: number;
    endsAt: number | null;
    claimDeadline: number;
  } | null;
  muted: boolean;
}

export interface Snapshot {
  server: ServerStatus;
  vm: VmStatus;
  stream: StreamInfo;
  streamStats: StreamStats;
  settings: Pick<
    Settings,
    'sessionSeconds' | 'claimSeconds' | 'chatEnabled' | 'queuePaused' | 'streamQuality'
  >;
  queue: {
    current: SessionInfo | null;
    next: string | null;
    length: number;
    waiting: QueueEntry[];
    averageWaitSeconds: number;
  };
  chat: ChatMessage[];
  you: YouState;
}

export interface PublicStatus {
  server: ServerStatus;
  vm: Pick<
    VmStatus,
    | 'provider'
    | 'simulated'
    | 'name'
    | 'state'
    | 'os'
    | 'displayMode'
    | 'resolution'
    | 'uptimeSeconds'
    | 'currentGame'
    | 'usage'
  >;
  stream: StreamInfo;
  streamStats: StreamStats;
  queue: { length: number; currentPlayer: string | null; paused: boolean };
  agent: Pick<AgentStatus, 'connected' | 'version' | 'captureState' | 'connectedAt'>;
}

// ---------------------------------------------------------------------------
// Browser <-> server messages
// ---------------------------------------------------------------------------

export type ClientMessage =
  | { type: 'profile.nickname'; nickname: string }
  | { type: 'queue.join'; nickname: string }
  | { type: 'queue.leave' }
  | { type: 'session.claim' }
  | { type: 'chat.send'; text: string }
  | { type: 'input'; events: InputEvent[] }
  | { type: 'input.release' }
  | { type: 'stream.subscribe' }
  | { type: 'stream.unsubscribe' }
  | { type: 'stream.request-keyframe' }
  | { type: 'stream.stats'; fps: number; droppedFrames: number; decodeMs: number }
  | { type: 'ping'; t: number };

export type NotifyKind =
  | 'turn_next'
  | 'turn_start'
  | 'session_claimed'
  | 'session_end'
  | 'session_warning'
  | 'inactivity'
  | 'queue_left'
  | 'queue_paused'
  | 'queue_resumed'
  | 'muted'
  | 'unmuted'
  | 'admin_kick'
  | 'chat_disabled'
  | 'agent_connected'
  | 'agent_disconnected'
  | 'stream_ready';

export type ServerMessage =
  | { type: 'snapshot'; snapshot: Snapshot }
  | {
      type: 'tick';
      serverTime: number;
      endsAt: number | null;
      claimDeadline: number | null;
      you: Pick<YouState, 'queue' | 'session'>;
      viewers: number;
    }
  | { type: 'chat.message'; message: ChatMessage }
  | { type: 'chat.deleted'; id: string; by: string }
  | { type: 'chat.replaced'; messages: ChatMessage[] }
  | { type: 'notify'; kind: NotifyKind; message: string; endsAt?: number | null }
  | { type: 'stream.info'; stream: StreamInfo }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; t: number; serverTime: number }
  | { type: 'notice'; level: 'info' | 'warn' | 'error'; message: string };

export type AgentMessage =
  | {
      op: 'hello';
      token: string;
      agentVersion: string;
      os: string;
      hostname: string;
      capabilities: {
        capture: string[];
        input: string;
        sessionSwitch?: boolean;
        encoder?: string[];
      };
    }
  | { op: 'video-config'; codec: 'h264'; codecString: string; width: number; height: number; fps: number; captureBackend: string }
  | {
      op: 'status';
      capture: { backend: string; state: 'streaming' | 'idle' | 'error' | 'starting' | 'unknown'; lastFrameAt?: number };
      video: { width: number; height: number; fps: number; bitrateKbps: number; encoder: string };
      display: { mode: DeckMode; resolution: string; refreshHz?: number };
      system?: { cpuPercent: number; memUsedMb: number; memTotalMb: number; load1?: number; uptimeSeconds?: number };
      input: { gamepad: string | null; keyboard: boolean; mouse: boolean };
      currentGame: { name: string; appId?: string } | null;
      agent: { version: string; pid?: number };
    }
  | { op: 'mode-result'; mode: DeckMode; ok: boolean; detail?: string }
  | { op: 'pong'; id: number }
  | { op: 'devices'; gamepad: string | null; keyboard: boolean; mouse: boolean; backend: string }
  | { op: 'error'; code: string; message: string; fatal: boolean }
  | { op: 'log'; level: 'info' | 'warn' | 'error'; message: string };

export type HostMessage =
  | {
      op: 'welcome';
      hostVersion: string;
      serverTime: number;
      video: {
        codec: 'h264';
        streamFormat: 'annexb';
        width: number;
        height: number;
        fps: number;
        bitrateKbps: number;
        keyframeIntervalMs: number;
        captureBackend: string;
      };
      input: { mouseScale: number; createGamepad: boolean; createKeyboardMouse: boolean };
    }
  | { op: 'reject'; reason: string }
  | { op: 'input'; events: InputEvent[] }
  | { op: 'release-all'; reason?: string }
  | { op: 'request-keyframe' }
  | { op: 'video-config'; bitrateKbps?: number; fps?: number; width?: number; height?: number; captureBackend?: string }
  | { op: 'mode'; mode: DeckMode }
  | { op: 'ping'; id: number }
  | { op: 'devices' }
  | { op: 'shutdown-agent' };

export interface AdminState {
  snapshot: Snapshot;
  settings: Settings;
  vm: VmStatus;
  agent: AgentStatus;
  streamStats: StreamStats;
  clientDecode: { clients: number; avgFps: number; avgDropped: number; avgDecodeMs: number } | null;
  chat: ChatMessage[];
  mutes: { viewerId: string; nickname: string; at: number }[];
  queue: { current: SessionInfo | null; waiting: QueueEntry[]; recent: RecentSession[] };
  logs: LogEntry[];
  system: {
    hostPlatform: string;
    nodeVersion: string;
    dataDir: string;
    agentToken: string;
    agentPort: number;
    publicOrigin: string;
    hostAddresses: string[];
    vmrunPath: string | null;
    vmxCandidates: string[];
    mode: ProviderMode;
  };
}

export interface RecentSession {
  nickname: string;
  startedAt: number;
  endedAt: number;
  reason: string;
  seconds: number;
}

export interface LogEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
}
