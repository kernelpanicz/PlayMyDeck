/**
 * VMware Workstation control. The VM already exists on the operator's machine;
 * PlayMyDeck only starts/stops/resets it and reads its .vmx configuration for
 * honest hardware reporting. Guest details (CPU load, resolution, game) come
 * from the guest agent, never from guesswork.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DeckMode, VmStatus } from '@shared/protocol';
import { config } from '../config';
import { log } from '../log';
import { normalizePath } from '../util';

export interface ActionResult {
  ok: boolean;
  message: string;
}

export interface VmController {
  readonly provider: 'vmware-workstation' | 'simulated';
  readonly simulated: boolean;
  readonly name: string;
  refresh(force?: boolean): Promise<VmStatus>;
  cached(): VmStatus;
  start(): Promise<ActionResult>;
  stop(): Promise<ActionResult>;
  restart(): Promise<ActionResult>;
  reset(): Promise<ActionResult>;
  switchMode(mode: DeckMode): Promise<ActionResult>;
  candidates(): Promise<string[]>;
  setVmx(vmxPath: string | null): void;
  lastError(): string | null;
  info(): { vmrunPath: string | null; vmxPath: string | null; lastError: string | null };
}

const VMRUN_CANDIDATES = [
  'C:\\Program Files (x86)\\VMware\\VMware Workstation\\vmrun.exe',
  'C:\\Program Files\\VMware\\VMware Workstation\\vmrun.exe',
  'C:\\Program Files (x86)\\VMware\\VMware Player\\vmrun.exe',
  '/usr/bin/vmrun',
  '/usr/local/bin/vmrun',
];

const VM_EXEC_TIMEOUT_MS = 90_000;

interface VmxInfo {
  displayName: string | null;
  memsizeMb: number | null;
  numvcpus: number | null;
  coresPerSocket: number | null;
  vramMb: number | null;
  guestOs: string | null;
  threeD: boolean | null;
}

function parseVmx(text: string): VmxInfo {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('.')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    values.set(key, value);
  }
  const int = (key: string): number | null => {
    const raw = values.get(key);
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  };
  const bool = (key: string): boolean | null => {
    const raw = values.get(key)?.toLowerCase();
    if (raw === undefined) return null;
    return raw === 'true' || raw === '1';
  };
  // VMware stores svga.vramSize in bytes despite the historical name.
  const vramBytes = int('svga.vramSize');
  return {
    displayName: values.get('displayName') ?? null,
    memsizeMb: int('memsize'),
    numvcpus: int('numvcpus'),
    coresPerSocket: int('cpuid.coresPerSocket'),
    vramMb: vramBytes ? Math.round(vramBytes / (1024 * 1024)) : null,
    guestOs: values.get('guestOS') ?? null,
    threeD: bool('mks.enable3d'),
  };
}

function execVmrun(vmrun: string, args: string[], timeout = VM_EXEC_TIMEOUT_MS): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      vmrun,
      ['-T', 'ws', ...args],
      { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? '') || (error ? error.message : ''),
        });
      },
    );
  });
}

function findVmpathNear(file: string): string {
  return normalizePath(file);
}

export class VmwareWorkstationController implements VmController {
  readonly provider = 'vmware-workstation' as const;
  readonly simulated = false;
  readonly name = 'Bazzite virtual Steam Deck';

  private vmrun: string | null = null;
  private vmx: string | null = null;
  private vmxInfo: VmxInfo | null = null;
  private transient: VmStatus['state'] = 'unknown';
  private startedAt: number | null = null;
  private guestIp: string | null = null;
  private guestIpAt = 0;
  private lastErrorText: string | null = null;
  private lastRefreshAt = 0;
  private cachedStatus: VmStatus;

  constructor() {
    this.vmrun = this.detectVmrun();
    this.vmx = config.vmxPath ?? null;
    this.cachedStatus = this.emptyStatus();
  }

  private detectVmrun(): string | null {
    const candidates = [config.vmrunPath, ...VMRUN_CANDIDATES].filter(Boolean) as string[];
    for (const candidate of candidates) {
      try {
        if (candidate === 'vmrun' || fs.existsSync(candidate)) return candidate;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  private emptyStatus(): VmStatus {
    return {
      provider: 'vmware-workstation',
      simulated: false,
      name: this.name,
      vmxPath: this.vmx,
      state: 'unknown',
      os: 'Bazzite KDE Plasma (SteamOS-like)',
      // The VMX does not tell us which session is running; only the guest agent does.
      displayMode: 'unknown',
      resolution: 'unknown',
      controllerConnected: false,
      controllerName: null,
      startedAt: null,
      uptimeSeconds: null,
      cpuModel: null,
      cpuCores: null,
      memoryMb: null,
      gpu: null,
      guestIp: null,
      currentGame: null,
      lastError: this.lastErrorText,
      usage: null,
    };
  }

  cached(): VmStatus {
    return { ...this.cachedStatus };
  }

  lastError(): string | null {
    return this.lastErrorText;
  }

  info(): { vmrunPath: string | null; vmxPath: string | null; lastError: string | null } {
    return { vmrunPath: this.vmrun, vmxPath: this.vmx, lastError: this.lastErrorText };
  }

  setVmx(vmxPath: string | null): void {
    if (vmxPath && !fs.existsSync(vmxPath)) {
      throw new Error(`VMX not found: ${vmxPath}`);
    }
    this.vmx = vmxPath;
    this.vmxInfo = null;
    this.lastRefreshAt = 0;
    log.info('vmware', vmxPath ? `Using VMX ${vmxPath}` : 'Cleared configured VMX');
  }

  private async resolveVmx(): Promise<string | null> {
    if (this.vmx && fs.existsSync(this.vmx)) return this.vmx;
    const candidates = await this.candidates();
    if (candidates.length === 1) {
      this.vmx = candidates[0]!;
      log.info('vmware', `Auto-detected VMX ${this.vmx}`);
      return this.vmx;
    }
    if (candidates.length > 1) {
      this.lastErrorText = `Found ${candidates.length} .vmx files. Choose one in the dashboard.`;
    }
    return null;
  }

  async candidates(): Promise<string[]> {
    const roots = new Set<string>();
    if (config.vmDir) roots.add(config.vmDir);
    else {
      roots.add(path.join(os.homedir(), 'Documents', 'Virtual Machines'));
      roots.add(path.join(os.homedir(), 'Documents', 'Virtual Machines.localized'));
      roots.add('C:\\VMs');
      roots.add(path.join(os.homedir(), 'VMs'));
    }
    const found: string[] = [];
    for (const root of roots) {
      await walkForVmx(root, 2, found);
    }
    if (this.vmx && !found.includes(this.vmx)) found.unshift(this.vmx);
    return [...new Set(found)].sort();
  }

  private readVmxInfo(file: string): VmxInfo | null {
    try {
      return parseVmx(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      this.lastErrorText = `Could not read ${file}: ${String(error)}`;
      return null;
    }
  }

  private async guestIpFor(vmx: string, running: boolean): Promise<string | null> {
    if (!running) return null;
    if (Date.now() - this.guestIpAt < 30_000) return this.guestIp;
    this.guestIpAt = Date.now();
    if (!this.vmrun) return null;
    const result = await execVmrun(this.vmrun, ['getGuestIPAddress', vmx], 12_000);
    if (!result.ok) return this.guestIp;
    const line = result.stdout
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value));
    this.guestIp = line ?? null;
    return this.guestIp;
  }

  async refresh(force = false): Promise<VmStatus> {
    const now = Date.now();
    if (!force && now - this.lastRefreshAt < 4000) return this.cached();
    this.lastRefreshAt = now;

    const vmx = await this.resolveVmx();
    if (!this.vmrun) {
      this.lastErrorText = 'vmrun.exe was not found. Install VMware Workstation or set VMRUN_PATH.';
      this.cachedStatus = { ...this.emptyStatus(), vmxPath: vmx, state: 'error', lastError: this.lastErrorText };
      return this.cached();
    }
    if (!vmx) {
      this.cachedStatus = {
        ...this.emptyStatus(),
        state: 'unknown',
        lastError: this.lastErrorText ?? 'No Bazzite .vmx file configured. Set VMX_PATH in .env or pick one in the dashboard.',
      };
      return this.cached();
    }

    const list = await execVmrun(this.vmrun, ['list'], 15_000);
    if (!list.ok) {
      this.lastErrorText = `vmrun list failed: ${list.stderr.trim() || 'unknown error'}`;
    }
    const running = list.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .some((line) => findVmpathNear(line) === findVmpathNear(vmx));

    if (!running) this.startedAt = null;
    if (!running && this.transient === 'starting') this.transient = 'unknown';

    if (!this.vmxInfo) this.vmxInfo = this.readVmxInfo(vmx);
    const info = this.vmxInfo;
    const guestIp = await this.guestIpFor(vmx, running);

    const gpuParts = ['VMware SVGA II (virtual)'];
    if (info?.vramMb) gpuParts.push(`${info.vramMb} MB VRAM`);
    if (info?.threeD === false) gpuParts.push('3D disabled');

    const cores =
      info?.numvcpus ??
      (info?.coresPerSocket ? info.coresPerSocket * 2 : null);

    this.cachedStatus = {
      provider: 'vmware-workstation',
      simulated: false,
      name: info?.displayName ?? this.name,
      vmxPath: vmx,
      state: running ? 'running' : 'stopped',
      os: 'Bazzite KDE Plasma (SteamOS-like)',
      displayMode: this.cachedStatus.displayMode,
      resolution: this.cachedStatus.resolution,
      controllerConnected: this.cachedStatus.controllerConnected,
      controllerName: this.cachedStatus.controllerName,
      startedAt: this.startedAt,
      uptimeSeconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : null,
      cpuModel: `VMware virtual CPU (host: ${os.cpus()[0]?.model ?? 'unknown'})`,
      cpuCores: cores,
      memoryMb: info?.memsizeMb ?? null,
      gpu: gpuParts.join(' · '),
      guestIp,
      currentGame: this.cachedStatus.currentGame,
      lastError: this.lastErrorText,
      usage: this.cachedStatus.usage,
    };

    if (running && this.startedAt === null) {
      // The VM was started outside PlayMyDeck; do not invent an uptime.
      this.startedAt = null;
    }
    return this.cached();
  }

  private async run(args: string[], timeout?: number): Promise<ActionResult> {
    if (!this.vmrun) return { ok: false, message: 'vmrun.exe not found.' };
    const vmx = await this.resolveVmx();
    if (!vmx) return { ok: false, message: this.lastErrorText ?? 'No .vmx configured.' };
    const result = await execVmrun(this.vmrun, [args[0]!, vmx, ...args.slice(1)], timeout);
    if (!result.ok) {
      const message = result.stderr.trim() || result.stdout.trim() || 'vmrun failed';
      this.lastErrorText = message;
      log.error('vmware', `vmrun ${args[0]} failed: ${message}`);
      return { ok: false, message };
    }
    this.lastErrorText = null;
    this.lastRefreshAt = 0;
    return { ok: true, message: result.stdout.trim() || 'ok' };
  }

  async start(): Promise<ActionResult> {
    this.transient = 'starting';
    const headless = process.env.PMD_VM_HEADLESS === '1';
    const result = await this.run(['start', headless ? 'nogui' : 'gui']);
    if (result.ok) {
      this.startedAt = Date.now();
      this.transient = 'running';
      log.info('vmware', 'VM start requested.');
    } else {
      this.transient = 'error';
    }
    await this.refresh(true);
    return result;
  }

  async stop(): Promise<ActionResult> {
    this.transient = 'stopping';
    const result = await this.run(['stop', 'soft'], 120_000);
    if (result.ok) {
      this.startedAt = null;
      this.transient = 'stopped';
    } else {
      this.transient = 'error';
      this.lastErrorText =
        `${result.message} — a soft stop needs open-vm-tools in Bazzite. ` +
        'Use "Stop (hard)" from the dashboard if the guest does not respond.';
    }
    await this.refresh(true);
    return result.ok ? result : { ok: false, message: this.lastErrorText ?? result.message };
  }

  async stopHard(): Promise<ActionResult> {
    this.transient = 'stopping';
    const result = await this.run(['stop', 'hard'], 60_000);
    if (result.ok) {
      this.startedAt = null;
      this.transient = 'stopped';
    }
    await this.refresh(true);
    return result;
  }

  async restart(): Promise<ActionResult> {
    this.transient = 'stopping';
    const result = await this.run(['reset', 'soft'], 120_000);
    this.transient = result.ok ? 'running' : 'error';
    if (result.ok) this.startedAt = Date.now();
    await this.refresh(true);
    return result;
  }

  async reset(): Promise<ActionResult> {
    const snapshot = process.env.PMD_VM_SNAPSHOT ?? 'playmydeck-clean';
    const vmx = await this.resolveVmx();
    if (!vmx) return { ok: false, message: this.lastErrorText ?? 'No .vmx configured.' };
    const wasRunning = this.cachedStatus.state === 'running';
    if (wasRunning) {
      const stopped = await this.stop();
      if (!stopped.ok) return { ok: false, message: `Could not stop before reset: ${stopped.message}` };
    }
    const revert = await this.run(['revertToSnapshot', snapshot], 120_000);
    if (!revert.ok) {
      return {
        ok: false,
        message:
          `Could not revert to snapshot "${snapshot}": ${revert.message}. ` +
          `Create it once in VMware Workstation, or set PMD_VM_SNAPSHOT to an existing snapshot.`,
      };
    }
    const started = await this.start();
    return started.ok
      ? { ok: true, message: `Reverted to "${snapshot}" and started the VM.` }
      : started;
  }

  async switchMode(mode: DeckMode): Promise<ActionResult> {
    return {
      ok: false,
      message: `Session switching is handled by the guest agent (${mode}). Open the dashboard's agent panel to verify it is connected.`,
    };
  }
}

export class SimulatedVmController implements VmController {
  readonly provider = 'simulated' as const;
  readonly simulated = true;
  readonly name = 'Development virtual deck (simulated)';
  private state: VmStatus['state'] = 'running';
  private startedAt = Date.now();
  private mode: DeckMode = 'gaming';
  private lastErrorText: string | null = null;

  private build(): VmStatus {
    return {
      provider: 'simulated',
      simulated: true,
      name: this.name,
      vmxPath: null,
      state: this.state,
      os: 'Bazzite KDE Plasma (simulated)',
      displayMode: this.mode,
      resolution: '1280x800',
      controllerConnected: this.mode === 'gaming',
      controllerName: this.mode === 'gaming' ? 'PlayMyDeck Virtual Gamepad (simulated)' : null,
      startedAt: this.startedAt,
      uptimeSeconds: this.state === 'running' ? Math.round((Date.now() - this.startedAt) / 1000) : null,
      cpuModel: 'Simulated AMD64 virtual CPU (no VM attached)',
      cpuCores: 8,
      memoryMb: 16384,
      gpu: 'Simulated virtual GPU (no VM attached)',
      guestIp: null,
      currentGame: 'No game running (simulation)',
      lastError: this.lastErrorText,
      usage: null,
    };
  }

  cached(): VmStatus {
    return this.build();
  }

  async refresh(): Promise<VmStatus> {
    return this.build();
  }

  lastError(): string | null {
    return this.lastErrorText;
  }

  info(): { vmrunPath: string | null; vmxPath: string | null; lastError: string | null } {
    return { vmrunPath: null, vmxPath: null, lastError: this.lastErrorText };
  }

  setVmx(): void {
    this.lastErrorText = 'The development simulator ignores VMX paths. Set PMD_MODE=live to use VMware Workstation.';
  }

  async candidates(): Promise<string[]> {
    return [];
  }

  private delay(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 250));
  }

  async start(): Promise<ActionResult> {
    if (this.state === 'running') return { ok: true, message: 'Already running (simulated).' };
    this.state = 'starting';
    await this.delay();
    this.state = 'running';
    this.startedAt = Date.now();
    return { ok: true, message: 'Simulated deck started. This is not a real VM.' };
  }

  async stop(): Promise<ActionResult> {
    this.state = 'stopping';
    await this.delay();
    this.state = 'stopped';
    return { ok: true, message: 'Simulated deck stopped. This is not a real VM.' };
  }

  async restart(): Promise<ActionResult> {
    this.state = 'starting';
    await this.delay();
    this.state = 'running';
    this.startedAt = Date.now();
    return { ok: true, message: 'Simulated deck restarted. This is not a real VM.' };
  }

  async reset(): Promise<ActionResult> {
    this.startedAt = Date.now();
    this.mode = 'gaming';
    return { ok: true, message: 'Simulated deck reset. This is not a real VM.' };
  }

  async switchMode(mode: DeckMode): Promise<ActionResult> {
    this.mode = mode;
    return { ok: true, message: `Simulated mode set to ${mode}.` };
  }
}

async function walkForVmx(dir: string, depth: number, found: string[]): Promise<void> {
  if (depth < 0) return;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      await walkForVmx(full, depth - 1, found);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.vmx')) {
      found.push(full);
    }
  }
}
