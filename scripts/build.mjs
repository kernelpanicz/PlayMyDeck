#!/usr/bin/env node
// Builds the frontend into frontend/dist, which the backend serves in production.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const frontend = path.join(repoRoot, 'frontend');
const candidates = [
  path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
  path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'),
];
const vite = candidates.find((file) => fs.existsSync(file));
if (!vite) {
  console.error('Vite is not installed. Run `bun install` (or `npm install`) first.');
  process.exit(1);
}

const child = spawn(process.execPath, [vite, 'build'], { cwd: frontend, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
