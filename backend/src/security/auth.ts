import crypto from 'node:crypto';

const COOKIE_VIEWER = 'pmd_viewer';
const COOKIE_ADMIN = 'pmd_admin';
export const ADMIN_SESSION_COOKIE = COOKIE_ADMIN;

export interface ViewerCookie {
  v: string;
  n?: string;
}

export function signToken(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function verifyToken<T>(token: string | undefined, secret: string): T | null {
  if (!token) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (mac.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

interface CookieOptions {
  maxAgeSeconds?: number;
  secure?: boolean;
}

function serialize(name: string, value: string, options: CookieOptions): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAgeSeconds ?? 0}`,
  ];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function viewerCookieValue(viewer: ViewerCookie, secret: string): string {
  return signToken({ v: viewer.v, n: viewer.n ?? null, t: Date.now() }, secret);
}

export function readViewerCookie(
  cookies: Record<string, string>,
  secret: string,
): ViewerCookie | null {
  const payload = verifyToken<{ v?: string; n?: string | null }>(cookies[COOKIE_VIEWER], secret);
  if (!payload?.v || typeof payload.v !== 'string') return null;
  return { v: payload.v, ...(typeof payload.n === 'string' ? { n: payload.n } : {}) };
}

export function viewerCookieHeader(value: string, secure: boolean): string {
  return serialize(COOKIE_VIEWER, value, { maxAgeSeconds: 60 * 60 * 24 * 90, secure });
}

export interface AdminCookie {
  exp: number;
  sub: 'admin';
}

export function adminCookieHeader(exp: number, secret: string, secure: boolean): string {
  const value = signToken({ exp, sub: 'admin' } satisfies AdminCookie, secret);
  return serialize(COOKIE_ADMIN, value, { maxAgeSeconds: Math.max(0, Math.floor((exp - Date.now()) / 1000)), secure });
}

export function adminCookieClear(secure: boolean): string {
  return serialize(COOKIE_ADMIN, '', { maxAgeSeconds: 0, secure });
}

export function isAdmin(
  cookies: Record<string, string>,
  secret: string,
  now = Date.now(),
): boolean {
  const payload = verifyToken<AdminCookie>(cookies[COOKIE_ADMIN], secret);
  if (!payload || payload.sub !== 'admin') return false;
  if (typeof payload.exp !== 'number' || payload.exp < now) return false;
  return true;
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Still do a comparison to keep timing uniform.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

interface Attempt {
  count: number;
  blockedUntil: number;
  lastAt: number;
}

/** Simple in-memory login throttle keyed by client address. */
export class LoginThrottle {
  private attempts = new Map<string, Attempt>();

  private attempt(key: string): Attempt {
    const existing = this.attempts.get(key);
    if (existing) return existing;
    const fresh: Attempt = { count: 0, blockedUntil: 0, lastAt: 0 };
    this.attempts.set(key, fresh);
    return fresh;
  }

  /** Returns remaining block time in ms, or 0 when a login may be attempted. */
  blockedFor(key: string, now = Date.now()): number {
    const attempt = this.attempt(key);
    if (attempt.blockedUntil > now) return attempt.blockedUntil - now;
    if (attempt.count >= 6 && now - attempt.lastAt > 15 * 60 * 1000) {
      attempt.count = 0;
      attempt.blockedUntil = 0;
    }
    return 0;
  }

  fail(key: string, now = Date.now()): void {
    const attempt = this.attempt(key);
    attempt.count += 1;
    attempt.lastAt = now;
    if (attempt.count >= 5) {
      const backoffMs = Math.min(15 * 60 * 1000, 2 ** (attempt.count - 4) * 15 * 1000);
      attempt.blockedUntil = now + backoffMs;
    }
  }

  succeed(key: string): void {
    this.attempts.delete(key);
  }
}

export function originAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  return allowed.includes(origin.replace(/\/+$/, ''));
}
