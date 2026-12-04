import type { LogEntry } from '@shared/protocol';

const RING_SIZE = 400;
const ring: LogEntry[] = [];

const COLORS: Record<LogEntry['level'], string> = {
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};

function write(level: LogEntry['level'], scope: string, message: string): void {
  const entry: LogEntry = { at: Date.now(), level, scope, message };
  ring.push(entry);
  if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
  const time = new Date(entry.at).toISOString().slice(11, 23);
  const color = COLORS[level];
  const line = `${color}${time}\x1b[0m \x1b[2m${scope.padEnd(10).slice(0, 10)}\x1b[0m ${message}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const log = {
  info: (scope: string, message: string) => write('info', scope, message),
  warn: (scope: string, message: string) => write('warn', scope, message),
  error: (scope: string, message: string) => write('error', scope, message),
};

export function getLogs(limit = 200): LogEntry[] {
  return ring.slice(-limit);
}
