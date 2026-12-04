#!/usr/bin/env node
/**
 * PlayMyDeck guest-agent simulator.
 *
 * This is a TEST HARNESS, not the real guest agent. It speaks the real agent
 * protocol (docs/agent-protocol.md) so you can verify the host relay, browser
 * decoding, input authorization and admin dashboard before installing the
 * Python agent inside the Bazzite VM. Its video is an ffmpeg test pattern, and
 * it says so in the admin dashboard.
 *
 * Usage:
 *   PMD_AGENT_TOKEN=<token> node scripts/agent-sim.mjs
 *   PMD_AGENT_TOKEN=<token> node scripts/agent-sim.mjs --no-video
 *
 * Env: AGENT_HOST (default 127.0.0.1), AGENT_PORT (default 8790).
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import process from 'node:process';

const HOST = process.env.AGENT_HOST ?? '127.0.0.1';
const PORT = Number(process.env.AGENT_PORT ?? 8790);
const TOKEN = process.env.PMD_AGENT_TOKEN ?? '';
const NO_VIDEO = process.argv.includes('--no-video');
const QUIET = process.argv.includes('--quiet');
const WIDTH = 1280;
const HEIGHT = 800;
const FPS = 30;

if (!TOKEN) {
  console.error('Set PMD_AGENT_TOKEN (the token from data/agent-token.txt or the dashboard).');
  process.exit(1);
}

function note(line) {
  if (!QUIET) process.stdout.write(`${line}\n`);
}

// --- H.264 access-unit extraction ------------------------------------------

function splitNalUnits(buffer) {
  const starts = [];
  for (let index = 0; index + 3 < buffer.length; index += 1) {
    if (buffer[index] === 0 && buffer[index + 1] === 0 && buffer[index + 2] === 1) {
      starts.push(index);
      index += 2;
    }
  }
  if (starts.length < 2) return { units: [], rest: buffer };
  const units = [];
  for (let index = 0; index < starts.length - 1; index += 1) {
    const start = starts[index];
    const end = starts[index + 1];
    let payloadStart = start + 3;
    if (payloadStart < end && buffer[payloadStart] === 0) payloadStart += 1;
    if (end > payloadStart) units.push(buffer.subarray(payloadStart, end));
  }
  return { units, rest: buffer.subarray(starts[starts.length - 1]) };
}

let cachedSps = null;
let cachedPps = null;
let spsCodec = null;

function codecStringFromSps(sps) {
  if (!sps || sps.length < 4) return null;
  const hex = (value) => value.toString(16).padStart(2, '0');
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

// --- agent link -------------------------------------------------------------

const socket = net.createConnection({ host: HOST, port: PORT });
socket.setNoDelay(true);

const state = {
  handshaken: false,
  videoBuffer: Buffer.alloc(0),
  rxBuffer: Buffer.alloc(0),
  au: [],
  auHasSlice: false,
  frames: 0,
  keyframes: 0,
  ffmpeg: null,
  started: false,
};

function sendJson(message) {
  if (socket.destroyed) return;
  socket.write(`${JSON.stringify(message)}\n`);
}

function sendFrame(payload, keyframe, ptsMs) {
  const header = Buffer.alloc(16);
  header.write('PMD1', 0, 'ascii');
  header[4] = keyframe ? 1 : 0;
  header.writeUInt32BE(Date.now() >>> 0, 8);
  header.writeUInt32BE(payload.length, 12);
  socket.write(Buffer.concat([header, payload]));
  state.frames += 1;
  if (keyframe) state.keyframes += 1;
  void ptsMs;
}

const ANNEX_B = Buffer.from([0x00, 0x00, 0x00, 0x01]);

function flushAccessUnit() {
  if (state.au.length === 0) return;
  // The host and browser expect Annex-B access units, and splitNalUnits()
  // strips the start codes. Put one back on every NAL.
  const payload = Buffer.concat(state.au.flatMap((unit) => [ANNEX_B, unit]));
  const keyframe = state.au.some((unit) => (unit[0] & 0x1f) === 5);
  state.au = [];
  state.auHasSlice = false;
  if (!state.handshaken) return;
  sendFrame(payload, keyframe, Date.now());
}

function handleNal(unit) {
  if (unit.length === 0) return;
  const type = unit[0] & 0x1f;
  const isSlice = type === 1 || type === 5;
  // x264 can split a picture into several slices. A new picture starts only
  // when first_mb_in_slice == 0, whose ue(v) encoding starts with a 1 bit.
  const startsPicture = isSlice && (unit.length < 2 || (unit[1] & 0x80) !== 0);

  if (startsPicture && state.auHasSlice) flushAccessUnit();
  if (type === 7) {
    cachedSps = Buffer.from(unit);
    const codec = codecStringFromSps(unit);
    if (codec && codec !== spsCodec) {
      spsCodec = codec;
      sendJson({
        op: 'video-config',
        codec: 'h264',
        codecString: codec,
        width: WIDTH,
        height: HEIGHT,
        fps: FPS,
        captureBackend: 'ffmpeg-test-pattern',
      });
      note(`CONFIG ${codec}`);
    }
  }
  if (type === 8) {
    cachedPps = Buffer.from(unit);
  }
  if (type === 5) {
    // Some encoders emit SPS/PPS once; make every IDR self-contained.
    if (cachedSps && !state.au.some((prior) => (prior[0] & 0x1f) === 7)) {
      state.au.push(cachedSps);
    }
    if (cachedPps && !state.au.some((prior) => (prior[0] & 0x1f) === 8)) {
      state.au.push(cachedPps);
    }
  }
  state.au.push(Buffer.from(unit));
  if (isSlice) state.auHasSlice = true;
}

function onFfmpegData(chunk) {
  state.videoBuffer = Buffer.concat([state.videoBuffer, chunk]);
  const { units, rest } = splitNalUnits(state.videoBuffer);
  state.videoBuffer = rest;
  for (const unit of units) handleNal(unit);
}

function startVideo() {
  if (NO_VIDEO || state.started) return;
  state.started = true;
  const ffmpeg = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-re',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${WIDTH}x${HEIGHT}:rate=${FPS}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-g',
      String(FPS),
      '-keyint_min',
      String(FPS),
      '-b:v',
      '2500k',
      '-pix_fmt',
      'yuv420p',
      '-f',
      'h264',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  state.ffmpeg = ffmpeg;
  ffmpeg.stdout.on('data', onFfmpegData);
  ffmpeg.stderr.on('data', (chunk) => {
    const line = chunk.toString().trim();
    if (line) note(`FFMPEG ${line}`);
  });
  ffmpeg.on('exit', (code) => {
    note(`FFMPEG_EXIT ${code}`);
  });
  note('VIDEO_STARTED ffmpeg testsrc2 1280x800@30 h264');
}

function stopVideo() {
  if (state.ffmpeg) {
    try {
      state.ffmpeg.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    state.ffmpeg = null;
  }
  state.started = false;
}

function status() {
  sendJson({
    op: 'status',
    capture: {
      backend: NO_VIDEO ? 'none' : 'ffmpeg-test-pattern',
      state: NO_VIDEO ? 'idle' : 'streaming',
      lastFrameAt: Date.now(),
    },
    video: {
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      bitrateKbps: 2500,
      encoder: 'libx264-test',
    },
    display: { mode: 'gaming', resolution: `${WIDTH}x${HEIGHT}`, refreshHz: 60 },
    system: { cpuPercent: 0, memUsedMb: 0, memTotalMb: 0, uptimeSeconds: 0 },
    input: { gamepad: 'PlayMyDeck Simulator Pad', keyboard: true, mouse: true },
    currentGame: null,
    agent: { version: 'sim-1.0.0', pid: process.pid },
  });
}

const statusTimer = setInterval(() => {
  if (state.handshaken) status();
}, 2000);

function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!message || typeof message.op !== 'string') return;

  switch (message.op) {
    case 'welcome': {
      state.handshaken = true;
      note('AGENT_READY');
      note(
        `WELCOME ${message.video?.width}x${message.video?.height}@${message.video?.fps} ` +
          `${message.video?.bitrateKbps}kbps`,
      );
      status();
      startVideo();
      break;
    }
    case 'reject':
      note(`REJECTED ${message.reason}`);
      cleanup(2);
      break;
    case 'input':
      note(`INPUT ${JSON.stringify(message.events ?? [])}`);
      break;
    case 'release-all':
      note(`RELEASE_ALL ${message.reason ?? ''}`.trim());
      break;
    case 'request-keyframe':
      note('KEYFRAME_REQUEST');
      break;
    case 'video-config':
      note(`VIDEO_CONFIG ${JSON.stringify(message)}`);
      break;
    case 'mode':
      note(`MODE ${message.mode}`);
      sendJson({ op: 'mode-result', mode: message.mode, ok: true, detail: 'simulator' });
      break;
    case 'ping':
      sendJson({ op: 'pong', id: message.id });
      break;
    case 'devices':
      sendJson({
        op: 'devices',
        gamepad: 'PlayMyDeck Simulator Pad',
        keyboard: true,
        mouse: true,
        backend: 'simulator',
      });
      break;
    case 'shutdown-agent':
      note('SHUTDOWN_REQUESTED');
      cleanup(0);
      break;
    default:
      break;
  }
}

socket.on('connect', () => {
  note(`CONNECTED ${HOST}:${PORT}`);
  sendJson({
    op: 'hello',
    token: TOKEN,
    agentVersion: 'sim-1.0.0',
    os: 'agent-simulator',
    hostname: 'ffmpeg-test-pattern',
    capabilities: { capture: ['ffmpeg-test-pattern'], input: 'simulated', encoder: ['libx264-test'] },
  });
});

socket.on('data', (chunk) => {
  state.rxBuffer = Buffer.concat([state.rxBuffer, chunk]);
  let newline = state.rxBuffer.indexOf(0x0a);
  while (newline !== -1) {
    const line = state.rxBuffer.subarray(0, newline).toString('utf8').trim();
    state.rxBuffer = state.rxBuffer.subarray(newline + 1);
    if (line) handleLine(line);
    newline = state.rxBuffer.indexOf(0x0a);
  }
  // The host only sends JSON; keep the receive buffer bounded.
  if (state.rxBuffer.length > 1024 * 1024) state.rxBuffer = Buffer.alloc(0);
});

socket.on('error', (error) => {
  note(`SOCKET_ERROR ${error.message}`);
});

socket.on('close', () => {
  note('SOCKET_CLOSED');
  cleanup(1);
});

let cleanedUp = false;
function cleanup(code) {
  if (cleanedUp) return;
  cleanedUp = true;
  clearInterval(statusTimer);
  stopVideo();
  try {
    socket.destroy();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(code), 50);
}

process.on('SIGINT', () => cleanup(0));
process.on('SIGTERM', () => cleanup(0));
