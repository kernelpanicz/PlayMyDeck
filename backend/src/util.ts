import crypto from 'node:crypto';
import { MAX_CHAT_LENGTH, MAX_NICKNAME_LENGTH } from '@shared/protocol';

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function randomId(prefix = ''): string {
  const id = crypto.randomBytes(9).toString('base64url');
  return prefix ? `${prefix}_${id}` : id;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RESERVED_NICKNAMES = new Set([
  'admin',
  'administrator',
  'system',
  'playmydeck',
  'moderator',
  'mod',
  'staff',
  'server',
  'root',
]);

/** Returns a cleaned nickname or an error string prefixed with `!`. */
export function sanitizeNickname(input: unknown): string {
  if (typeof input !== 'string') return '!Nickname is required.';
  const cleaned = input
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) return '!Nickname must be at least 2 characters.';
  if (cleaned.length > MAX_NICKNAME_LENGTH) {
    return `!Nickname must be at most ${MAX_NICKNAME_LENGTH} characters.`;
  }
  if (!/^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M} _.\-]*$/u.test(cleaned)) {
    return '!Use letters, numbers, spaces, dots, dashes or underscores.';
  }
  if (RESERVED_NICKNAMES.has(cleaned.toLowerCase())) {
    return '!That nickname is reserved. Pick another one.';
  }
  return cleaned;
}

/** Returns a cleaned single-line chat message or an error string prefixed with `!`. */
export function sanitizeChat(input: unknown): string {
  if (typeof input !== 'string') return '!Message is empty.';
  const cleaned = input
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return '!Message is empty.';
  if (cleaned.length > MAX_CHAT_LENGTH) {
    return `!Message must be at most ${MAX_CHAT_LENGTH} characters.`;
  }
  return cleaned;
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function maskToken(token: string): string {
  if (token.length <= 8) return '••••';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

export function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
