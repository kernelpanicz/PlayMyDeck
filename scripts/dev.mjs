#!/usr/bin/env node
// Runs the backend and the Vite dev server together with prefixed output.
// Works under Bun (bun run dev) and Node (node scripts/dev.mjs).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const runtime = process.execPath;
const isBun = Boolean(process.versions.bun) || /bun(\.exe)?$/i.test(path.basename(runtime));
const isWin = process.platform === 'win32';

function exists(file) {
  try {
    return fs.existsSync(file);
  } catch {
    return false;
  }
}

function viteBin() {
  for (const candidate of [
    path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
    path.join(repoRoot, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
  ]) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

const children = [];

function run(label, command, args, cwd, color, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv, FORCE_COLOR: '1' },
  });
  const prefix = `\x1b[${color}m[${label}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) out.write(prefix + line + '\n');
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    process.stdout.write(`${prefix}exited with code ${code}\n`);
    shutdown(code ?? 0);
  });
  children.push(child);
  return child;
}

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode === null) {
      try {
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const backendArgs = isBun ? ['--watch', 'src/index.ts'] : ['--import', 'tsx', 'src/index.ts'];
// The Vite proxy and the backend must agree on this port. Do not inherit an
// ambient PORT (editors and CI often set one), or /api and /ws break.
run('server', runtime, backendArgs, path.join(repoRoot, 'backend'), '36', {
  PORT: '8787',
});

const vite = viteBin();
if (!vite) {
  console.error(
    '[web] Vite is not installed. Run `bun install` (or `npm install`) in the project root first.',
  );
  process.exitCode = 1;
} else {
  run('web', runtime, [vite, '--host', '127.0.0.1', '--port', '5173'], path.join(repoRoot, 'frontend'), '35');
}
