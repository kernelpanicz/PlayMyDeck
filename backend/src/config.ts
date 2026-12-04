/**
 * Runtime configuration. Everything is environment driven; see .env.example.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.0.0';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../..');

function loadDotEnv(): void {
  const candidates = [path.join(process.cwd(), '.env'), path.join(REPO_ROOT, '.env')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    break;
  }
}

loadDotEnv();

function str(key: string, fallback = ''): string {
  const value = process.env[key];
  return value === undefined || value === '' ? fallback : value;
}

function num(key: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[key];
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function bool(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readOrCreate(file: string, factory: () => string, mode = 0o600): { value: string; created: boolean } {
  try {
    if (fs.existsSync(file)) {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) return { value, created: false };
    }
  } catch {
    /* fall through and recreate */
  }
  const value = factory();
  fs.writeFileSync(file, value + '\n', { encoding: 'utf8', mode });
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* Windows ignores POSIX modes */
  }
  return { value, created: true };
}

function readablePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(24);
  let out = '';
  for (let i = 0; i < 24; i += 1) {
    out += alphabet[bytes[i]! % alphabet.length];
    if (i % 4 === 3 && i !== 23) out += '-';
  }
  return out;
}

export interface AppConfig {
  version: string;
  mode: 'dev' | 'live';
  isProduction: boolean;
  host: string;
  port: number;
  publicOrigin: string;
  allowedOrigins: string[];
  dataDir: string;
  adminPassword: string;
  adminPasswordCreated: boolean;
  adminPasswordFile: string;
  adminSessionHours: number;
  sessionSecret: string;
  agentPort: number;
  agentBind: string;
  agentToken: string;
  agentTokenFile: string;
  vmxPath: string | null;
  vmDir: string | null;
  vmrunPath: string | null;
  streamBitrateKbps: number;
  streamFps: number;
  maxViewers: number;
  defaults: {
    sessionSeconds: number;
    claimSeconds: number;
    graceSeconds: number;
    inactivityWarnSeconds: number;
    inactivityEndSeconds: number;
    maxQueue: number;
  };
  repoRoot: string;
  frontendDist: string;
  development: boolean;
}

export function loadConfig(): AppConfig {
  const mode: 'dev' | 'live' = str('PMD_MODE', 'dev').toLowerCase() === 'live' ? 'live' : 'dev';
  const development = mode === 'dev';
  const isProduction = !development || str('NODE_ENV') === 'production';
  const publicOrigin = str(
    'PUBLIC_ORIGIN',
    development ? 'http://localhost:5173' : 'https://deck.playmy.net',
  ).replace(/\/+$/, '');

  const extraOrigins = str('ALLOWED_ORIGINS')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const allowedOrigins = Array.from(
    new Set([
      publicOrigin,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:8787',
      'http://127.0.0.1:8787',
      ...extraOrigins,
    ]),
  );

  // Resolve relative DATA_DIR values against the repository, not the process
  // cwd: the dev runner starts the backend with cwd=backend, while `bun run
  // start` runs from the root, and both must use the same queue/secrets.
  const dataDirSetting = str('DATA_DIR', 'data');
  const dataDir = ensureDir(
    path.isAbsolute(dataDirSetting) ? dataDirSetting : path.resolve(REPO_ROOT, dataDirSetting),
  );

  const adminPasswordFile = path.join(dataDir, 'admin-password.txt');
  const envAdminPassword = str('ADMIN_PASSWORD');
  const admin = envAdminPassword
    ? { value: envAdminPassword, created: false }
    : readOrCreate(adminPasswordFile, readablePassword);

  const agentTokenFile = path.join(dataDir, 'agent-token.txt');
  const envAgentToken = str('AGENT_TOKEN');
  const agent = envAgentToken
    ? { value: envAgentToken, created: false }
    : readOrCreate(agentTokenFile, () => crypto.randomBytes(32).toString('base64url'));

  const sessionSecret = readOrCreate(
    path.join(dataDir, 'session.secret'),
    () => crypto.randomBytes(48).toString('base64url'),
  ).value;

  return {
    version: VERSION,
    mode,
    isProduction,
    host: str('HOST', '127.0.0.1'),
    port: num('PORT', 8787, 1, 65535),
    publicOrigin,
    allowedOrigins,
    dataDir,
    adminPassword: admin.value,
    adminPasswordCreated: admin.created,
    adminPasswordFile,
    adminSessionHours: num('ADMIN_SESSION_HOURS', 12, 1, 24 * 30),
    sessionSecret,
    agentPort: num('AGENT_PORT', 8790, 1, 65535),
    // In live mode the VMware guest must be able to reach the listener; in dev
    // mode keep it on loopback so Windows does not prompt for firewall access.
    agentBind: str('AGENT_BIND', mode === 'live' ? '0.0.0.0' : '127.0.0.1'),
    agentToken: agent.value,
    agentTokenFile,
    vmxPath: str('VMX_PATH') || null,
    vmDir: str('VM_DIR') || null,
    vmrunPath: str('VMRUN_PATH') || null,
    streamBitrateKbps: num('STREAM_BITRATE_KBPS', 5000, 300, 30000),
    streamFps: num('STREAM_FPS', 60, 15, 120),
    maxViewers: num('MAX_VIEWERS', 250, 5, 5000),
    defaults: {
      sessionSeconds: num('SESSION_SECONDS', 300, 15, 3600),
      claimSeconds: num('CLAIM_SECONDS', 20, 5, 120),
      graceSeconds: num('GRACE_SECONDS', 30, 5, 300),
      inactivityWarnSeconds: num('INACTIVITY_WARN_SECONDS', 30, 10, 600),
      inactivityEndSeconds: num('INACTIVITY_END_SECONDS', 75, 20, 1800),
      maxQueue: num('MAX_QUEUE', 50, 1, 200),
    },
    repoRoot: REPO_ROOT,
    frontendDist: path.join(REPO_ROOT, 'frontend', 'dist'),
    development,
  };
}

export const config = loadConfig();
