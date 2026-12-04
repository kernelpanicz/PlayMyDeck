/**
 * PlayMyDeck server entry point.
 *
 * Wires the durable deck state, the VMware Workstation controller, the guest
 * agent link, the browser hub and the HTTP API together, then serves the built
 * frontend.
 */
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import type { StreamInfo, VmStatus } from '@shared/protocol';
import { STREAM_QUALITY_PRESETS } from '@shared/protocol';
import { config } from './config';
import { log } from './log';
import { DeckState } from './queue/deckState';
import { InputGateway } from './input/gateway';
import { AgentLink } from './stream/agentLink';
import { StreamRelay } from './stream/relay';
import { Hub } from './ws/hub';
import { createRequestHandler } from './http';
import type { ApiContext } from './api/api';
import { SimulatedVmController, VmwareWorkstationController, type VmController } from './vm/vmware';

const startedAt = Date.now();

const deck = new DeckState(path.join(config.dataDir, 'state.json'));
const relay = new StreamRelay();
const vm: VmController =
  config.mode === 'live' ? new VmwareWorkstationController() : new SimulatedVmController();
const agent = new AgentLink(() => deck.settings.streamQuality);
const gateway = new InputGateway(deck, () => agent);

let cachedVm: VmStatus = vm.cached();

function composeVm(status: VmStatus): VmStatus {
  if (status.provider !== 'vmware-workstation') return status;
  const report = agent.report;
  const agentStatus = agent.statusSnapshot();
  const usage =
    report.cpuPercent !== null && report.memTotalMb !== null
      ? {
          cpuPercent: report.cpuPercent,
          memUsedMb: report.memUsedMb ?? 0,
          memTotalMb: report.memTotalMb,
        }
      : status.usage;
  return {
    ...status,
    displayMode: report.displayMode ?? status.displayMode,
    resolution: report.resolution ?? status.resolution,
    controllerConnected: Boolean(agentStatus.gamepadName),
    controllerName: agentStatus.gamepadName,
    currentGame: report.currentGame ?? status.currentGame,
    usage,
    uptimeSeconds: report.uptimeSeconds ?? status.uptimeSeconds,
  };
}

function streamInfo(): StreamInfo {
  const quality = STREAM_QUALITY_PRESETS[deck.settings.streamQuality];
  const agentStatus = agent.statusSnapshot();
  const video = agent.videoConfig;
  if (agent.isConnected) {
    return {
      transport: 'websocket-h264',
      simulated: false,
      available: true,
      reason: null,
      width: video?.width ?? quality.width,
      height: video?.height ?? quality.height,
      fps: video?.fps ?? quality.fps,
      quality: deck.settings.streamQuality,
      codecString: video?.codecString ?? null,
      agentConnected: true,
      keyframeIntervalMs: 1000,
    };
  }
  if (config.mode === 'dev') {
    return {
      transport: 'simulated',
      simulated: true,
      available: true,
      reason:
        'No guest agent is connected. This is the labelled development simulation, not a video stream from a VM.',
      width: quality.width,
      height: quality.height,
      fps: quality.fps,
      quality: deck.settings.streamQuality,
      codecString: null,
      agentConnected: false,
      keyframeIntervalMs: 1000,
    };
  }
  return {
    transport: 'unavailable',
    simulated: false,
    available: false,
    reason:
      cachedVm.state === 'running'
        ? 'The guest agent is not connected. Install and start the PlayMyDeck agent inside the running Bazzite VM.'
        : 'The guest agent is not connected. Start the Bazzite VM and the PlayMyDeck agent inside it.',
    width: quality.width,
    height: quality.height,
    fps: quality.fps,
    quality: deck.settings.streamQuality,
    codecString: null,
    agentConnected: false,
    keyframeIntervalMs: 1000,
  };
}

const hub = new Hub({
  deck,
  gateway,
  agent,
  vmStatus: () => cachedVm,
  streamInfo,
  streamStats: () => relay.stats(),
  maxViewers: config.maxViewers,
  startedAt,
});

const apiContext: ApiContext = {
  deck,
  vm,
  agent,
  hub,
  relay,
  vmStatus: () => cachedVm,
  streamInfo,
};

const server = createServer(createRequestHandler(apiContext));

server.on('upgrade', (req, socket, head) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    pathname = '/';
  }
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  hub.handleUpgrade(req, socket, head);
});

// --- wiring -----------------------------------------------------------------

agent.events.on('video', (frame) => {
  const keyframe = (frame[0] & 1) === 1;
  relay.recordFrame(frame.subarray(8), keyframe);
  hub.broadcastVideo(frame);
});

let lastVideoConfig = '';
agent.events.on('stream', () => {
  const video = agent.videoConfig;
  if (video) {
    const signature = `${video.width}x${video.height}:${video.fps}:${video.captureBackend}`;
    if (signature !== lastVideoConfig) {
      lastVideoConfig = signature;
      relay.setVideo(video.width, video.height, agent.report.encoder || null);
    }
  }
  hub.broadcastStreamInfo();
});

agent.events.on('connected', () => {
  gateway.releaseEverywhere('agent-connected');
  hub.notice('info', 'Guest agent connected. Live video from the virtual deck is starting.');
  hub.broadcastStreamInfo();
});

agent.events.on('disconnected', (reason) => {
  gateway.releaseEverywhere('agent-disconnected');
  relay.reset();
  lastVideoConfig = '';
  hub.notice('warn', 'Guest agent disconnected. Video paused and all inputs were released.');
  hub.broadcastStreamInfo();
  log.warn('agent', `Agent link down: ${reason}`);
});

agent.events.on('fault', (message) => {
  hub.notice('error', `Guest agent reported: ${message}`);
});

let lastQuality = deck.settings.streamQuality;
deck.events.on('settings', (settings) => {
  if (settings.streamQuality !== lastQuality) {
    lastQuality = settings.streamQuality;
    agent.setQuality(settings.streamQuality);
    log.info('settings', `Stream quality set to ${settings.streamQuality}`);
  }
  hub.broadcastStreamInfo();
});

async function refreshVm(force = false): Promise<void> {
  try {
    cachedVm = composeVm(await vm.refresh(force));
  } catch (error) {
    log.error('vm', `Status refresh failed: ${String(error)}`);
    cachedVm = {
      ...cachedVm,
      state: 'error',
      lastError: String(error),
    };
  }
}

// --- startup ----------------------------------------------------------------

async function start(): Promise<void> {
  log.info('server', `PlayMyDeck v${config.version} starting in ${config.mode.toUpperCase()} mode`);
  log.info(
    'server',
    config.mode === 'dev'
      ? 'Development mode: the virtual deck and stream are simulated and labelled as such in the UI.'
      : 'Live mode: VMware Workstation + guest agent only. Anything unavailable is reported, never simulated.',
  );

  agent.start();
  hub.start();
  await refreshVm(true);
  setInterval(() => void refreshVm(), 5000).unref?.();

  server.listen(config.port, config.host, () => {
    const base = `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`;
    log.info('server', `API and WebSocket listening on ${base}`);
    log.info('server', `Public origin: ${config.publicOrigin}`);
    log.info('server', `Admin password file: ${config.adminPasswordFile}`);
    log.info('server', `Guest agent token file: ${config.agentTokenFile}`);
    if (config.adminPasswordCreated) {
      log.warn('server', `Generated admin password: ${config.adminPassword}`);
    }
    if (config.development) {
      log.info('server', 'Frontend dev server: http://localhost:5173');
    }
  });

  server.on('error', (error) => {
    log.error('server', `HTTP server error: ${error.message}`);
  });
}

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('server', `${signal} received: shutting down`);
  try {
    gateway.releaseEverywhere('shutdown');
  } catch {
    /* ignore */
  }
  hub.stop();
  agent.stop();
  deck.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  log.error('server', `Unhandled rejection: ${String(reason)}`);
});
process.on('uncaughtException', (error) => {
  log.error('server', `Uncaught exception: ${error.stack ?? error.message}`);
});
process.on('exit', () => {
  try {
    deck.flush();
  } catch {
    /* ignore */
  }
});

void start();
