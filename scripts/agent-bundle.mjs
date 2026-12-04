#!/usr/bin/env node
// Build a pre-filled guest-agent tarball for one host address.
//
//   PMD_AGENT_HOST=192.168.x.1 bun run agent:bundle
//
// The tarball lives in data/ (gitignored) because it contains the agent token.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const host = process.argv[2] ?? process.env.PMD_AGENT_HOST ?? '';
if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
  console.error('Usage: PMD_AGENT_HOST=192.168.x.1 bun run agent:bundle');
  process.exit(1);
}

const tokenFile = path.join(repoRoot, 'data', 'agent-token.txt');
if (!fs.existsSync(tokenFile)) {
  console.error('Missing data/agent-token.txt. Start the PlayMyDeck server once first.');
  process.exit(1);
}
const token = fs.readFileSync(tokenFile, 'utf8').trim();
if (token.length < 20) {
  console.error('data/agent-token.txt looks invalid. Delete it and restart the server to rotate it.');
  process.exit(1);
}

const source = path.join(repoRoot, 'guest-agent');
const bundleRoot = path.join(repoRoot, 'data', 'agent-bundle');
const bundle = path.join(bundleRoot, 'guest-agent');
fs.rmSync(bundleRoot, { recursive: true, force: true });
fs.mkdirSync(bundle, { recursive: true });

const files = [
  'install.sh',
  'playmydeck_agent.py',
  'playmydeck-agent.service',
  'agent.json.example',
  'README.md',
];
for (const name of files) {
  fs.copyFileSync(path.join(source, name), path.join(bundle, name));
}
fs.chmodSync(path.join(bundle, 'install.sh'), 0o755);

const config = {
  host,
  port: 8790,
  token,
  mouseScale: 1.0,
  video: {
    backend: 'auto',
    display: ':0',
    width: 1280,
    height: 800,
    fps: 60,
    bitrateKbps: 5000,
    keyframeIntervalMs: 1000,
    encoder: 'libx264',
  },
  sessionSwitch: {
    gaming: 'steamos-session-select gamescope',
    desktop: 'steamos-session-select plasma',
  },
};
fs.writeFileSync(path.join(bundle, 'agent.json'), `${JSON.stringify(config, null, 2)}\n`, {
  mode: 0o600,
});

const tarball = path.join(repoRoot, 'data', 'playmydeck-agent.tar.gz');
// Relative paths: Git Bash's GNU tar treats "C:\\..." as a remote host spec.
execFileSync('tar', ['-czf', 'data/playmydeck-agent.tar.gz', '-C', 'data/agent-bundle', 'guest-agent'], {
  cwd: repoRoot,
  stdio: 'inherit',
});

const install = fs.readFileSync(path.join(bundle, 'install.sh'), 'utf8');
const agent = fs.readFileSync(path.join(bundle, 'playmydeck_agent.py'), 'utf8');
const checks = [
  ['installer verifies libx264', install.includes('libx264')],
  ['x11grab finds XAUTHORITY', agent.includes('find_xauthority')],
  ['capture watchdog is present', agent.includes('def _watch')],
  ['prefilled agent.json is included', fs.existsSync(path.join(bundle, 'agent.json'))],
  ['service unit is included', fs.existsSync(path.join(bundle, 'playmydeck-agent.service'))],
];
for (const [label, ok] of checks) {
  if (!ok) {
    console.error(`Bundle check failed: ${label}`);
    process.exit(1);
  }
}

const listing = execFileSync('tar', ['-tzf', 'data/playmydeck-agent.tar.gz'], {
  cwd: repoRoot,
  encoding: 'utf8',
})
  .split(/\r?\n/)
  .filter(Boolean);
if (!listing.includes('guest-agent/agent.json') || !listing.includes('guest-agent/install.sh')) {
  console.error('Tarball is missing required files.');
  process.exit(1);
}

console.log(`Bundle ready: ${tarball}`);
for (const [label] of checks) console.log(`  ✓ ${label}`);
console.log('The tarball contains the agent token; keep it in data/ and delete it after installation.');
