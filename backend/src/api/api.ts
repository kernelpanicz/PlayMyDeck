/**
 * REST API. Public endpoints are read-only; every administrative endpoint
 * requires the signed admin cookie, a same-origin request and a JSON body.
 */
import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AdminState,
  PublicStatus,
  Settings,
  StreamInfo,
  VmStatus,
} from '@shared/protocol';
import { STREAM_QUALITY_PRESETS } from '@shared/protocol';
import { config } from '../config';
import { getLogs, log } from '../log';
import type { DeckState } from '../queue/deckState';
import type { VmController } from '../vm/vmware';
import type { AgentLink } from '../stream/agentLink';
import type { StreamRelay } from '../stream/relay';
import type { Hub } from '../ws/hub';
import { clientIp } from '../ws/hub';
import {
  adminCookieClear,
  adminCookieHeader,
  constantTimeEquals,
  isAdmin,
  LoginThrottle,
  originAllowed,
  parseCookies,
  readViewerCookie,
  viewerCookieHeader,
  viewerCookieValue,
} from '../security/auth';
import { randomId } from '../util';

export interface ApiContext {
  deck: DeckState;
  vm: VmController;
  agent: AgentLink;
  hub: Hub;
  relay: StreamRelay;
  vmStatus: () => VmStatus;
  streamInfo: () => StreamInfo;
}

const throttle = new LoginThrottle();
const secureCookies = config.publicOrigin.startsWith('https://');
const startedAt = Date.now();

function baseHeaders(res: ServerResponse, origin?: string): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  if (origin && originAllowed(origin, config.allowedOrigins)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
}

function json(res: ServerResponse, status: number, payload: unknown, origin?: string): void {
  const body = JSON.stringify(payload);
  baseHeaders(res, origin);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function setCookies(res: ServerResponse, cookies: string[]): void {
  if (cookies.length === 0) return;
  const existing = res.getHeader('Set-Cookie');
  const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : [];
  res.setHeader('Set-Cookie', [...list, ...cookies]);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) return null;
    chunks.push(buffer);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isAdminRequest(req: IncomingMessage): boolean {
  const cookies = parseCookies(req.headers.cookie);
  return isAdmin(cookies, config.sessionSecret);
}

/**
 * A mutation is allowed from the configured public origins and from whatever
 * origin the request was actually addressed to. The latter keeps direct
 * loopback access (and reverse proxies that do not set X-Forwarded-Proto)
 * working without having to enumerate every host and port.
 */
function originPermitted(req: IncomingMessage, origin: string | undefined): boolean {
  if (originAllowed(origin, config.allowedOrigins)) return true;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  const forwarded = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
  const proto = forwarded || 'http';
  return origin.replace(/\/+$/, '') === `${proto}://${host}`;
}

function mutationAllowed(req: IncomingMessage, res: ServerResponse): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (!originPermitted(req, origin)) {
    json(res, 403, { error: 'cross-origin request refused' }, origin);
    return false;
  }
  const contentType = String(req.headers['content-type'] ?? '');
  if (!contentType.toLowerCase().startsWith('application/json')) {
    json(res, 415, { error: 'application/json required' }, origin);
    return false;
  }
  return true;
}

function requireAdmin(req: IncomingMessage, res: ServerResponse, origin?: string): boolean {
  if (!isAdminRequest(req)) {
    json(res, 401, { error: 'admin authentication required' }, origin);
    return false;
  }
  return true;
}

function publicStatus(ctx: ApiContext): PublicStatus {
  const vm = ctx.vmStatus();
  const stream = ctx.streamInfo();
  return {
    server: {
      online: true,
      version: config.version,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      viewers: ctx.hub.viewers,
      providerMode: config.mode,
      simulated: config.mode === 'dev',
      serverTime: Date.now(),
    },
    vm: {
      provider: vm.provider,
      simulated: vm.simulated,
      name: vm.name,
      state: vm.state,
      os: vm.os,
      displayMode: vm.displayMode,
      resolution: vm.resolution,
      uptimeSeconds: vm.uptimeSeconds,
      currentGame: vm.currentGame,
      usage: vm.usage,
    },
    stream,
    streamStats: ctx.relay.stats(),
    queue: {
      length: ctx.deck.waiting('public').length,
      currentPlayer: ctx.deck.current?.nickname ?? null,
      paused: ctx.deck.settings.queuePaused,
    },
    agent: {
      connected: ctx.agent.isConnected,
      version: ctx.agent.statusSnapshot().version,
      captureState: ctx.agent.statusSnapshot().captureState,
      connectedAt: ctx.agent.statusSnapshot().connectedAt,
    },
  };
}

function adminState(ctx: ApiContext): AdminState {
  const settings = ctx.deck.settings;
  return {
    snapshot: ctx.hub.snapshotFor('admin', true),
    settings,
    vm: ctx.vmStatus(),
    agent: ctx.agent.statusSnapshot(),
    streamStats: ctx.relay.stats(),
    clientDecode: ctx.hub.clientDecodeSummary(),
    chat: ctx.deck.chatHistory,
    mutes: ctx.deck.mutes,
    queue: {
      current: ctx.deck.current,
      waiting: ctx.deck.waiting('admin'),
      recent: ctx.deck.recentSessions,
    },
    logs: getLogs(200),
    system: {
      hostPlatform: `${process.platform} ${process.arch} (${process.release?.name ?? 'node'})`,
      nodeVersion: process.versions.bun ? `Bun ${process.versions.bun}` : process.version,
      dataDir: config.dataDir,
      agentToken: config.agentToken,
      agentPort: config.agentPort,
      publicOrigin: config.publicOrigin,
      hostAddresses: hostAddresses(),
      vmrunPath: ctx.vm.info().vmrunPath,
      vmxCandidates: [],
      mode: config.mode,
    },
  };
}

function hostAddresses(): string[] {
  const out: string[] = [];
  try {
    for (const [name, entries] of Object.entries(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) out.push(`${name}: ${entry.address}`);
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: ApiContext,
): Promise<boolean> {
  const path = url.pathname;
  if (!path.startsWith('/api/')) return false;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const method = (req.method ?? 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    baseHeaders(res, origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.writeHead(204);
    res.end();
    return true;
  }

  // --- public ---------------------------------------------------------------
  if (path === '/api/health' && method === 'GET') {
    json(res, 200, {
      ok: true,
      version: config.version,
      mode: config.mode,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      vm: ctx.vmStatus().state,
      agent: ctx.agent.isConnected,
      simulated: config.mode === 'dev',
    }, origin);
    return true;
  }

  if (path === '/api/session' && method === 'GET') {
    const cookies = parseCookies(req.headers.cookie);
    const existing = readViewerCookie(cookies, config.sessionSecret);
    const viewerId = existing?.v ?? randomId('v');
    const nickname = ctx.deck.nicknameFor(viewerId);
    setCookies(res, [
      viewerCookieHeader(
        viewerCookieValue({ v: viewerId, ...(nickname ? { n: nickname } : {}) }, config.sessionSecret),
        secureCookies,
      ),
    ]);
    json(res, 200, {
      viewerId,
      nickname,
      admin: isAdmin(cookies, config.sessionSecret),
      mode: config.mode,
      version: config.version,
      protocol: 1,
    }, origin);
    return true;
  }

  if (path === '/api/status' && method === 'GET') {
    json(res, 200, publicStatus(ctx), origin);
    return true;
  }

  // --- admin auth -----------------------------------------------------------
  if (path === '/api/admin/login' && method === 'POST') {
    if (!mutationAllowed(req, res)) return true;
    const ip = clientIp(req);
    const blocked = throttle.blockedFor(ip);
    if (blocked > 0) {
      res.setHeader('Retry-After', String(Math.ceil(blocked / 1000)));
      json(res, 429, { error: `Too many attempts. Try again in ${Math.ceil(blocked / 1000)}s.` }, origin);
      return true;
    }
    const body = await readJson(req);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!password || !constantTimeEquals(password, config.adminPassword)) {
      throttle.fail(ip);
      log.warn('admin', `Failed admin login from ${ip}`);
      json(res, 401, { error: 'Wrong password.' }, origin);
      return true;
    }
    throttle.succeed(ip);
    const exp = Date.now() + config.adminSessionHours * 3600_000;
    setCookies(res, [adminCookieHeader(exp, config.sessionSecret, secureCookies)]);
    log.info('admin', `Admin signed in from ${ip}`);
    json(res, 200, { ok: true, exp }, origin);
    return true;
  }

  if (path === '/api/admin/logout' && method === 'POST') {
    if (!originPermitted(req, origin)) {
      json(res, 403, { error: 'cross-origin request refused' }, origin);
      return true;
    }
    setCookies(res, [adminCookieClear(secureCookies)]);
    json(res, 200, { ok: true }, origin);
    return true;
  }

  if (path === '/api/admin/me' && method === 'GET') {
    json(res, 200, { admin: isAdminRequest(req) }, origin);
    return true;
  }

  // --- everything below requires admin --------------------------------------
  if (!path.startsWith('/api/admin/')) {
    json(res, 404, { error: 'not found' }, origin);
    return true;
  }
  if (!requireAdmin(req, res, origin)) return true;

  if (path === '/api/admin/state' && method === 'GET') {
    const state = adminState(ctx);
    state.system.vmxCandidates = await ctx.vm.candidates();
    json(res, 200, state, origin);
    return true;
  }

  if (method !== 'POST') {
    json(res, 405, { error: 'method not allowed' }, origin);
    return true;
  }
  if (!mutationAllowed(req, res)) return true;

  const body = await readJson(req);
  if (body === null) {
    json(res, 400, { error: 'invalid JSON body' }, origin);
    return true;
  }

  const fail = (message: string, status = 400): true => {
    json(res, status, { ok: false, message }, origin);
    return true;
  };

  switch (path) {
    case '/api/admin/settings': {
      const patch: Partial<Settings> = {};
      const keys: (keyof Settings)[] = [
        'sessionSeconds',
        'claimSeconds',
        'graceSeconds',
        'inactivityWarnSeconds',
        'inactivityEndSeconds',
        'maxQueue',
        'chatEnabled',
        'queuePaused',
        'streamQuality',
        'desktopModeEnabled',
      ];
      for (const key of keys) {
        if (key in body) (patch as Record<string, unknown>)[key] = body[key];
      }
      const settings = ctx.deck.updateSettings(patch);
      log.info('admin', `Settings updated: ${JSON.stringify(patch)}`);
      json(res, 200, { ok: true, settings }, origin);
      return true;
    }
    case '/api/admin/queue/skip': {
      const ended = ctx.deck.skipCurrent();
      json(res, 200, { ok: true, skipped: ended?.nickname ?? null }, origin);
      return true;
    }
    case '/api/admin/queue/end': {
      const ended = ctx.deck.endSession('skipped', 'ended by admin');
      json(res, 200, { ok: true, ended: ended?.nickname ?? null }, origin);
      return true;
    }
    case '/api/admin/queue/remove': {
      const id = typeof body.id === 'string' ? body.id : '';
      const removed = ctx.deck.removeEntry(id);
      if (!removed) return fail('No such queue entry.');
      json(res, 200, { ok: true, removed }, origin);
      return true;
    }
    case '/api/admin/queue/clear': {
      const count = ctx.deck.clearQueue();
      json(res, 200, { ok: true, cleared: count }, origin);
      return true;
    }
    case '/api/admin/queue/pause': {
      const settings = ctx.deck.updateSettings({ queuePaused: Boolean(body.paused) });
      json(res, 200, { ok: true, settings }, origin);
      return true;
    }
    case '/api/admin/chat/enabled': {
      const settings = ctx.deck.updateSettings({ chatEnabled: Boolean(body.enabled) });
      json(res, 200, { ok: true, settings }, origin);
      return true;
    }
    case '/api/admin/chat/delete': {
      const id = typeof body.id === 'string' ? body.id : '';
      const ok = ctx.deck.deleteChat(id, 'admin');
      if (!ok) return fail('No such message.');
      json(res, 200, { ok: true }, origin);
      return true;
    }
    case '/api/admin/chat/clear': {
      ctx.deck.clearChat();
      json(res, 200, { ok: true }, origin);
      return true;
    }
    case '/api/admin/mute': {
      const entryId = typeof body.entryId === 'string' ? body.entryId : '';
      const viewerId = entryId
        ? ctx.deck.viewerForEntry(entryId)
        : typeof body.viewerId === 'string'
          ? body.viewerId
          : null;
      const nickname = typeof body.nickname === 'string' ? body.nickname : 'viewer';
      if (!viewerId) return fail(entryId ? 'No such queue entry.' : 'viewerId or entryId is required.');
      ctx.deck.setMuted(viewerId, nickname, Boolean(body.muted));
      json(res, 200, { ok: true }, origin);
      return true;
    }
    case '/api/admin/vm/start': {
      const result = await ctx.vm.start();
      ctx.hub.scheduleSnapshot();
      json(res, result.ok ? 200 : 500, result, origin);
      return true;
    }
    case '/api/admin/vm/stop': {
      const result = await ctx.vm.stop();
      ctx.hub.scheduleSnapshot();
      json(res, result.ok ? 200 : 500, result, origin);
      return true;
    }
    case '/api/admin/vm/stop-hard': {
      const stopHard = (ctx.vm as unknown as { stopHard?: () => Promise<{ ok: boolean; message: string }> }).stopHard;
      if (typeof stopHard !== 'function') return fail('Hard stop is only available for VMware Workstation.');
      const result = await stopHard.call(ctx.vm);
      ctx.hub.scheduleSnapshot();
      json(res, result.ok ? 200 : 500, result, origin);
      return true;
    }
    case '/api/admin/vm/restart': {
      const result = await ctx.vm.restart();
      ctx.hub.scheduleSnapshot();
      json(res, result.ok ? 200 : 500, result, origin);
      return true;
    }
    case '/api/admin/vm/reset': {
      const result = await ctx.vm.reset();
      ctx.hub.scheduleSnapshot();
      json(res, result.ok ? 200 : 500, result, origin);
      return true;
    }
    case '/api/admin/vm/mode': {
      const mode = body.mode === 'desktop' ? 'desktop' : body.mode === 'gaming' ? 'gaming' : null;
      if (!mode) return fail('mode must be "gaming" or "desktop".');
      if (mode === 'desktop' && !ctx.deck.settings.desktopModeEnabled) {
        return fail('Desktop mode is disabled in settings.', 409);
      }
      if (!ctx.agent.isConnected) {
        return fail('The guest agent is not connected, so the session cannot be switched.', 409);
      }
      ctx.agent.switchMode(mode);
      log.info('admin', `Requested session switch to ${mode}`);
      json(res, 200, { ok: true, message: `Requested ${mode} mode in the guest.` }, origin);
      return true;
    }
    case '/api/admin/vm/select': {
      const vmxPath = typeof body.vmxPath === 'string' ? body.vmxPath : null;
      try {
        ctx.vm.setVmx(vmxPath);
      } catch (error) {
        return fail(String(error));
      }
      await ctx.vm.refresh(true);
      ctx.hub.scheduleSnapshot();
      json(res, 200, { ok: true, vm: ctx.vmStatus() }, origin);
      return true;
    }
    case '/api/admin/stream/keyframe': {
      ctx.agent.requestKeyframe(true);
      json(res, 200, { ok: true }, origin);
      return true;
    }
    case '/api/admin/stream/quality': {
      const value = body.quality;
      if (value !== 'low' && value !== 'balanced' && value !== 'high') {
        return fail('quality must be low, balanced or high.');
      }
      const settings = ctx.deck.updateSettings({ streamQuality: value });
      ctx.agent.setQuality(settings.streamQuality);
      ctx.hub.broadcastStreamInfo();
      json(res, 200, { ok: true, quality: STREAM_QUALITY_PRESETS[settings.streamQuality] }, origin);
      return true;
    }
    case '/api/admin/agent/restart': {
      if (!ctx.agent.isConnected) return fail('The guest agent is not connected.');
      ctx.agent.shutdownAgent();
      json(res, 200, { ok: true, message: 'Asked the agent to exit; systemd restarts it.' }, origin);
      return true;
    }
    case '/api/admin/agent/keyframe': {
      ctx.agent.requestKeyframe(true);
      json(res, 200, { ok: true }, origin);
      return true;
    }
    default:
      json(res, 404, { error: 'not found' }, origin);
      return true;
  }
}

