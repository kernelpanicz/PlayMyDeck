#!/usr/bin/env node
/**
 * PlayMyDeck end-to-end test.
 *
 * Runs a real server on a test port, a guest-agent simulator streaming real
 * H.264 frames from ffmpeg, two browser WebSocket clients and the admin API.
 * Verifies the queue, claim window, input authorization, video relay, chat rate
 * limiting, session expiry, release-all, admin actions and restart persistence.
 *
 * Usage: bun scripts/e2e.mjs  (or: node scripts/e2e.mjs)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const require = createRequire(path.join(repoRoot, 'backend', 'package.json'));
const { WebSocket } = require('ws');

const PORT = 8899;
const AGENT_PORT = 8891;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_BASE = `ws://127.0.0.1:${PORT}/ws`;
const DATA_DIR = path.join(repoRoot, 'data-e2e');
const ADMIN_PASSWORD = 'e2e-admin-password';
const AGENT_TOKEN = 'e2e-agent-token-value';

let passed = 0;
const failures = [];
let serverLog = '';
let agentLog = '';

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(checkFn, timeoutMs = 8000, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await checkFn();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function extractCookies(response) {
  const raw =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  return raw
    .filter(Boolean)
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

async function startServer() {
  serverLog = '';
  const child = spawn(process.execPath, [path.join(repoRoot, 'backend', 'src', 'index.ts')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PMD_MODE: 'dev',
      HOST: '127.0.0.1',
      PORT: String(PORT),
      DATA_DIR,
      ADMIN_PASSWORD,
      AGENT_TOKEN,
      AGENT_PORT: String(AGENT_PORT),
      AGENT_BIND: '127.0.0.1',
      SESSION_SECONDS: '15',
      CLAIM_SECONDS: '5',
      GRACE_SECONDS: '5',
      INACTIVITY_WARN_SECONDS: '30',
      INACTIVITY_END_SECONDS: '90',
      MAX_QUEUE: '20',
      STREAM_QUALITY: 'low',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  child.on('exit', (code) => {
    serverLog += `\n[server exited ${code}]`;
  });
  return child;
}

async function waitHealthy() {
  await waitFor(
    async () => {
      try {
        const response = await fetch(`${BASE}/api/health`);
        return response.ok;
      } catch {
        return false;
      }
    },
    20_000,
    'server health',
  );
}

function startAgent() {
  agentLog = '';
  const child = spawn(
    process.execPath,
    [path.join(repoRoot, 'scripts', 'agent-sim.mjs')],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PMD_AGENT_TOKEN: AGENT_TOKEN,
        AGENT_HOST: '127.0.0.1',
        AGENT_PORT: String(AGENT_PORT),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout.on('data', (chunk) => {
    agentLog += chunk.toString();
    if (process.env.PMD_E2E_VERBOSE) process.stdout.write(`    [agent] ${chunk}`);
  });
  child.stderr.on('data', (chunk) => {
    agentLog += chunk.toString();
  });
  return child;
}

function agentInputLines() {
  return agentLog.split(/\r?\n/).filter((line) => line.startsWith('INPUT '));
}

function agentReleaseCount() {
  return agentLog.split(/\r?\n/).filter((line) => line.startsWith('RELEASE_ALL')).length;
}

function nalTypes(data) {
  const types = [];
  for (let index = 0; index + 3 < data.length; index += 1) {
    if (data[index] === 0 && data[index + 1] === 0 && data[index + 2] === 1) {
      const header = index + 3;
      if (header < data.length) types.push(data[header] & 0x1f);
      index = header;
    }
  }
  return types;
}

class WsClient {
  constructor(name, cookie = '') {
    this.name = name;
    this.cookie = cookie;
    this.messages = [];
    this.binaryFrames = 0;
    this.keyframes = 0;
    this.firstFrameByte = null;
    this.keyframeFrame = null;
    this.lastFrame = null;
    this.waiters = [];
    this.ws = null;
    this.snapshot = null;
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const headers = { Origin: BASE };
      if (this.cookie) headers.Cookie = this.cookie;
      const ws = new WebSocket(WS_BASE, { headers });
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`${this.name}: websocket open timeout`)), 8000);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const frame = Buffer.from(data);
          if (this.binaryFrames === 0) this.firstFrameByte = frame[0];
          this.binaryFrames += 1;
          if ((frame[0] ?? 0) & 1) {
            this.keyframes += 1;
            if (!this.keyframeFrame) this.keyframeFrame = frame;
          }
          this.lastFrame = frame;
          return;
        }
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        this.messages.push(message);
        if (message.type === 'snapshot') this.snapshot = message.snapshot;
        for (const waiter of [...this.waiters]) {
          if (waiter.match(message)) {
            this.waiters = this.waiters.filter((entry) => entry !== waiter);
            clearTimeout(waiter.timer);
            waiter.resolve(message);
          }
        }
      });
    });
    await this.waitFor((message) => message.type === 'snapshot', 8000, 'initial snapshot');
    return this;
  }

  waitFor(match, timeoutMs = 8000, label = 'message') {
    const existing = this.messages.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { match, resolve };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((entry) => entry !== waiter);
        reject(new Error(`${this.name}: timeout waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  clear() {
    this.messages = [];
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

async function createViewer(name) {
  const response = await fetch(`${BASE}/api/session`);
  const cookie = extractCookies(response);
  const body = await response.json();
  return { name, cookie, viewerId: body.viewerId };
}

async function adminLogin() {
  const response = await fetch(`${BASE}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`admin login failed ${response.status}`);
  return extractCookies(response);
}

async function adminState(cookie) {
  const response = await fetch(`${BASE}/api/admin/state`, { headers: { Cookie: cookie } });
  if (!response.ok) throw new Error(`admin state failed ${response.status}`);
  return response.json();
}

async function adminPost(cookie, route, body = {}) {
  const response = await fetch(`${BASE}/api/admin${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE, Cookie: cookie },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, payload };
}

async function main() {
  console.log('\n\x1b[1mPlayMyDeck end-to-end test\x1b[0m\n');
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  let server = await startServer();
  let agent = null;
  const clients = [];

  try {
    await waitHealthy();
    check('server starts and answers /api/health', true);

    const status = await (await fetch(`${BASE}/api/status`)).json();
    check('development mode is labelled as simulated', status.server.simulated === true);
    check('simulated deck reports a running VM', status.vm.state === 'running');

    const unauth = await fetch(`${BASE}/api/admin/state`);
    check('admin state requires authentication', unauth.status === 401, `status ${unauth.status}`);

    const crossOrigin = await fetch(`${BASE}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ password: ADMIN_PASSWORD }),
    });
    check('cross-origin admin login is refused', crossOrigin.status === 403, `status ${crossOrigin.status}`);

    const wrong = await fetch(`${BASE}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({ password: 'wrong' }),
    });
    check('wrong admin password is rejected', wrong.status === 401, `status ${wrong.status}`);

    const adminCookie = await adminLogin();
    check('admin login sets a session cookie', adminCookie.includes('pmd_admin'));

    const evilOriginStatus = await new Promise((resolve) => {
      const socket = new WebSocket(WS_BASE, { headers: { Origin: 'https://evil.example' } });
      const timer = setTimeout(() => resolve(-2), 5000);
      socket.on('unexpected-response', (_request, response) => {
        clearTimeout(timer);
        socket.terminate();
        resolve(response.statusCode);
      });
      socket.on('open', () => {
        clearTimeout(timer);
        socket.close();
        resolve(0);
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve(-1);
      });
    });
    check('cross-origin WebSocket upgrade is refused', evilOriginStatus === 403, `got ${evilOriginStatus}`);

    const initial = await adminState(adminCookie);
    check('admin dashboard state loads', Boolean(initial.settings));
    check('session duration is seeded from env', initial.settings.sessionSeconds === 15, `${initial.settings.sessionSeconds}`);

    agent = startAgent();
    await waitFor(() => agentLog.includes('AGENT_READY'), 25_000, 'agent handshake');
    check('guest agent simulator authenticates', true);

    await waitFor(async () => {
      const live = await (await fetch(`${BASE}/api/status`)).json();
      return live.agent.connected && live.stream.transport === 'websocket-h264';
    }, 10_000, 'agent registration');
    check('agent connection switches the stream to live H.264', true);

    const afterAgent = await adminState(adminCookie);
    check('dashboard shows the agent version', afterAgent.agent.version === 'sim-1.0.0', String(afterAgent.agent.version));

    const viewerA = await createViewer('A');
    const viewerB = await createViewer('B');
    check('viewer sessions receive signed cookies', Boolean(viewerA.cookie && viewerB.cookie));

    const a = await new WsClient('A', viewerA.cookie).connect();
    const b = await new WsClient('B', viewerB.cookie).connect();
    clients.push(a, b);
    check('websocket clients receive snapshots', Boolean(a.snapshot && b.snapshot));

    a.send({ type: 'queue.join', nickname: 'kernelpanicz' });
    const joined = await a.waitFor(
      (message) => message.type === 'snapshot' && Boolean(message.snapshot.you.session),
      6000,
      'A session',
    );
    check('joining an empty queue starts a turn immediately', joined.snapshot.you.session.claimed === false);
    check('claim window is server-authoritative', joined.snapshot.you.session.claimDeadline > Date.now());

    b.send({ type: 'queue.join', nickname: 'spectator-two' });
    const bQueued = await b.waitFor(
      (message) => message.type === 'snapshot' && Boolean(message.snapshot.you.queue),
      6000,
      'B queue position',
    );
    check('second player is queued behind the active player', bQueued.snapshot.you.queue.position === 1);

    const inputsBeforeB = agentInputLines().length;
    b.send({ type: 'input', events: [{ t: 'btn', c: 'B', v: true }] });
    await sleep(300);
    check('spectator input is not forwarded', agentInputLines().length === inputsBeforeB);

    const inputsBeforeClaim = agentInputLines().length;
    a.send({ type: 'input', events: [{ t: 'btn', c: 'A', v: true }] });
    await sleep(300);
    check('unclaimed player input is not forwarded', agentInputLines().length === inputsBeforeClaim);

    a.clear();
    a.send({ type: 'session.claim' });
    const claimed = await a.waitFor(
      (message) => message.type === 'snapshot' && message.snapshot.you.session?.claimed === true,
      6000,
      'claim',
    );
    check('claiming the turn grants control', claimed.snapshot.you.session.canControl === true);

    const inputsBeforeA = agentInputLines().length;
    a.send({
      type: 'input',
      events: [
        { t: 'btn', c: 'A', v: true },
        { t: 'ax', s: 'l', x: 0.5, y: -0.5 },
        { t: 'tr', s: 'r', v: 0.75 },
      ],
    });
    await waitFor(() => agentInputLines().length > inputsBeforeA, 4000, 'input delivery');
    const delivered = agentInputLines().at(-1) ?? '';
    check('authorized input reaches the guest agent', delivered.includes('"c":"A"') && delivered.includes('"t":"ax"'));
    check('analog trigger values reach the agent', delivered.includes('"v":0.75'));

    a.clear();
    a.send({ type: 'stream.subscribe' });
    await waitFor(() => a.binaryFrames > 0, 8000, 'video frames');
    const frame = a.lastFrame;
    check('browser receives binary H.264 frames', a.binaryFrames > 0);
    check('video frame header is valid', Boolean(frame && frame.length > 1000 && frame.length < 4 * 1024 * 1024));
    check('first replayed frame is a keyframe', a.firstFrameByte === 1, `first byte ${a.firstFrameByte}`);
    await waitFor(() => a.keyframes > 0, 3000, 'keyframes');
    check('keyframe flag is set on IDR frames', a.keyframes > 0);
    const keyframePayload = a.keyframeFrame ? a.keyframeFrame.subarray(8) : null;
    const types = keyframePayload ? nalTypes(keyframePayload) : [];
    check(
      'keyframes are Annex-B with SPS, PPS and an IDR slice',
      Boolean(
        keyframePayload &&
          keyframePayload.subarray(0, 4).equals(Buffer.from([0, 0, 0, 1])) &&
          types.includes(7) &&
          types.includes(8) &&
          types.includes(5),
      ),
      `types ${types.slice(0, 12).join(',')}`,
    );

    await waitFor(async () => {
      const live = await (await fetch(`${BASE}/api/status`)).json();
      return live.streamStats.fps > 0;
    }, 8000, 'relay fps');
    check('relay reports real frame rate and bitrate', true);

    a.clear();
    b.clear();
    a.send({ type: 'chat.send', text: 'hello from the e2e test' });
    const chat = await b.waitFor((message) => message.type === 'chat.message', 5000, 'chat broadcast');
    check('chat is broadcast to other viewers', chat.message.text === 'hello from the e2e test');
    a.send({ type: 'chat.send', text: 'too fast' });
    const rateLimited = await a.waitFor(
      (message) => message.type === 'error' && message.code === 'slow-down',
      4000,
      'chat rate limit',
    );
    check('chat rate limiting is enforced', rateLimited.code === 'slow-down');

    const releasesBefore = agentReleaseCount();
    a.clear();
    await waitFor(
      () => a.messages.some((message) => message.type === 'notify' && message.kind === 'session_end'),
      25_000,
      'session expiry',
    );
    check('session expires on the server timer', true);
    await waitFor(() => agentReleaseCount() > releasesBefore, 5000, 'release-all');
    check('expiry releases every held input', true);

    b.clear();
    await waitFor(
      () => b.messages.some((message) => message.type === 'snapshot' && Boolean(message.snapshot.you.session)),
      8000,
      'B turn',
    );
    b.send({ type: 'session.claim' });
    await waitFor(
      () => b.messages.some((message) => message.type === 'snapshot' && message.snapshot.you.session?.claimed),
      5000,
      'B claim',
    );
    check('control passes to the next player automatically', true);

    b.clear();
    const skip = await adminPost(adminCookie, '/queue/skip');
    check('admin can skip the active player', skip.ok);
    const kicked = await b.waitFor(
      (message) => message.type === 'notify' && message.kind === 'session_end',
      5000,
      'B session end',
    );
    check('skipped player is notified', kicked.kind === 'session_end');

    // --- disconnect releases input immediately ----------------------------
    const viewerE = await createViewer('E');
    const e = await new WsClient('E', viewerE.cookie).connect();
    clients.push(e);
    e.send({ type: 'queue.join', nickname: 'drop-player' });
    await e.waitFor(
      (message) => message.type === 'snapshot' && Boolean(message.snapshot.you.session),
      6000,
      'E session',
    );
    e.send({ type: 'session.claim' });
    await e.waitFor(
      (message) => message.type === 'snapshot' && message.snapshot.you.session?.claimed,
      5000,
      'E claim',
    );
    const releasesBeforeDrop = agentReleaseCount();
    e.send({ type: 'input', events: [{ t: 'btn', c: 'X', v: true }] });
    await sleep(200);
    e.close();
    clients.splice(clients.indexOf(e), 1);
    await waitFor(() => agentReleaseCount() > releasesBeforeDrop, 3000, 'disconnect release');
    check('disconnecting the controlling viewer releases held input', true);
    const duringGrace = await adminState(adminCookie);
    check(
      'turn still exists during the disconnect grace period',
      duringGrace.queue.current?.nickname === 'drop-player',
      String(duringGrace.queue.current?.nickname),
    );
    await adminPost(adminCookie, '/queue/end');

    // --- persistence across a restart -------------------------------------
    const viewerC = await createViewer('C');
    const c = await new WsClient('C', viewerC.cookie).connect();
    clients.push(c);
    c.send({ type: 'queue.join', nickname: 'restart-player' });
    await c.waitFor(
      (message) => message.type === 'snapshot' && Boolean(message.snapshot.you.session),
      6000,
      'C session',
    );
    c.send({ type: 'session.claim' });
    await c.waitFor(
      (message) => message.type === 'snapshot' && message.snapshot.you.session?.claimed,
      5000,
      'C claim',
    );

    const viewerD = await createViewer('D');
    const d = await new WsClient('D', viewerD.cookie).connect();
    clients.push(d);
    d.send({ type: 'queue.join', nickname: 'waiting-player' });
    await d.waitFor(
      (message) => message.type === 'snapshot' && message.snapshot.you.queue?.position === 1,
      6000,
      'D queue position',
    );

    // --- admin mute resolves a public queue entry to its viewer -----------
    const viewerF = await createViewer('F');
    const f = await new WsClient('F', viewerF.cookie).connect();
    clients.push(f);
    f.send({ type: 'queue.join', nickname: 'muter-player' });
    await f.waitFor(
      (message) => message.type === 'snapshot' && message.snapshot.you.queue?.position === 2,
      6000,
      'F queue position',
    );
    const withF = await adminState(adminCookie);
    const fEntry = withF.queue.waiting.find((entry) => entry.nickname === 'muter-player');
    f.clear();
    const muteResult = await adminPost(adminCookie, '/mute', {
      entryId: fEntry?.id,
      nickname: 'muter-player',
      muted: true,
    });
    check('admin can mute a waiting viewer by queue entry', muteResult.ok && Boolean(fEntry));
    await f.waitFor((message) => message.type === 'notify' && message.kind === 'muted', 4000, 'mute notice');
    await waitFor(async () => {
      const afterMute = await adminState(adminCookie);
      return !afterMute.queue.waiting.some((entry) => entry.nickname === 'muter-player');
    }, 4000, 'muted player removal');
    check('muting removes the waiting player from the queue', true);
    f.clear();
    f.send({ type: 'chat.send', text: 'still here?' });
    const mutedChat = await f.waitFor(
      (message) => message.type === 'error' && message.code === 'muted',
      4000,
      'muted chat rejection',
    );
    check('a muted viewer cannot chat', mutedChat.code === 'muted');
    f.close();
    clients.splice(clients.indexOf(f), 1);

    c.send({ type: 'chat.send', text: 'persist me' });
    await sleep(600);
    const paused = await adminPost(adminCookie, '/queue/pause', { paused: true });
    check('admin can pause the queue', paused.ok);

    for (const client of [a, b, c, d]) client.close();
    clients.length = 0;
    server.kill('SIGTERM');
    await waitFor(() => server.exitCode !== null || server.signalCode !== null, 8000, 'server shutdown');
    await sleep(600);

    server = await startServer();
    await waitHealthy();
    const adminCookie2 = await adminLogin();
    const afterRestart = await adminState(adminCookie2);
    check('queue survives a server restart', afterRestart.settings.queuePaused === true);
    check(
      'waiting player is restored from disk',
      afterRestart.queue.waiting.some((entry) => entry.nickname === 'waiting-player'),
      JSON.stringify(afterRestart.queue.waiting.map((entry) => entry.nickname)),
    );
    check(
      'chat history survives a server restart',
      afterRestart.chat.some((message) => message.text === 'persist me'),
    );

    agent = startAgent();
    await waitFor(() => agentLog.includes('AGENT_READY'), 25_000, 'agent reconnection');
    check('guest agent reconnects after the restart', true);

    const resumed = await adminPost(adminCookie2, '/queue/pause', { paused: false });
    check('admin can resume the queue', resumed.ok);

    const settingsResult = await adminPost(adminCookie2, '/settings', { sessionSeconds: 120, maxQueue: 30 });
    check('admin can change settings', settingsResult.ok && settingsResult.payload.settings.sessionSeconds === 120);

    const quality = await adminPost(adminCookie2, '/stream/quality', { quality: 'low' });
    check('admin can set stream quality', quality.ok);

    const finalStatus = await (await fetch(`${BASE}/api/status`)).json();
    check('public status reports the agent connection', finalStatus.agent.connected === true);
    check('public status never exposes admin-only fields', !('agentToken' in finalStatus));
  } catch (error) {
    failures.push(`unexpected: ${error.message}`);
    console.log(`\n\x1b[31mUnexpected failure:\x1b[0m ${error.message}`);
  } finally {
    for (const client of clients) client.close();
    if (agent) {
      agent.kill('SIGTERM');
    }
    server.kill('SIGTERM');
    await sleep(500);
  }

  console.log(`\n\x1b[1m${passed} passed, ${failures.length} failed\x1b[0m`);
  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const failure of failures) console.log(` - ${failure}`);
    console.log('\n--- server log ---\n' + serverLog.slice(-4000));
    console.log('\n--- agent log ---\n' + agentLog.slice(-2000));
    console.log(`\nState kept for inspection: ${DATA_DIR}`);
    process.exit(1);
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
