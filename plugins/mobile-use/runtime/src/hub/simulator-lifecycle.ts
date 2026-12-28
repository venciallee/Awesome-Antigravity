import { basename } from 'node:path';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { DeviceInfo, Platform, SimulatorLaunch } from '../drivers/types.ts';
import { simulatorKey, simulatorProbe, type Instance, type SimulatorProbe } from './simulator-probe.ts';

export interface BootSource {
  agent?: string;
  task?: string;
  project?: string;
  windowId?: string;
}
export type Boot = (platform: Platform, selector?: string, waitSec?: number, source?: BootSource) => Promise<DeviceInfo>;

type Protection = Instance['busy'] | 'preview' | 'agent' | 'setup' | 'held' | 'stopping' | 'failed';
interface Managed {
  device: DeviceInfo;
  instance: Instance;
  source: BootSource;
  lastActiveAt: number;
  held: boolean;
  failed: boolean;
}

export function simulatorIdleMs(value = process.env.MOBILE_USE_SIMULATOR_IDLE_MS): number {
  const n = value?.trim() ? Number(value) : 30 * 60_000;
  return Number.isSafeInteger(n) && n >= 0 ? n : 30 * 60_000;
}

/** The panel needs short labels, never a full path or a tool's input. */
export function label(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return basename(value.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64) || undefined;
}

interface Options {
  drivers: DriverRegistry;
  busy: (device: DeviceInfo) => Protection;
  probe?: SimulatorProbe;
  now?: () => number;
  idleMs?: number;
}

/** The shared Hub owns a particular boot, never a simulator name, UDID or reusable adb serial. */
export class SimulatorLifecycle {
  private readonly owned = new Map<string, Managed>();
  private readonly activity = new Map<string, number>();
  private readonly previews = new Map<string, number>();
  private readonly closing = new Set<string>();
  private readonly options: Options;
  private readonly now: () => number;
  private readonly probe: SimulatorProbe;
  readonly idleMs: number;
  private boots = 0;
  private sweeping = false;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.probe = options.probe ?? simulatorProbe();
    this.idleMs = options.idleMs ?? simulatorIdleMs();
  }

  get working() { return this.boots > 0 || this.closing.size > 0; }
  get pending() { return this.working || (this.idleMs > 0 && [...this.owned.values()].some(r => !r.held)); }

  boot: Boot = async (platform, selector, waitSec, source = {}) => {
    this.boots++;
    try {
      if (this.closing.size) throw new Error('Simulator shutdown in progress. Retry after it finishes.');
      const driver = this.options.drivers.get(platform);
      const device = await driver.bootDevice(selector, waitSec, async (started, launch) => {
        if (started.platform === platform) await this.register(started, launch, source);
      });
      this.touch(device.id);
      return device;
    } finally { this.boots--; }
  };

  private async register(device: DeviceInfo, launch: SimulatorLaunch, source: BootSource) {
    if (!device.isSimulator || device.state !== 'booted') return;
    const key = simulatorKey(device);
    const instance = (await this.probe([device]).catch(() => null))?.get(key);
    // ps start times have one-second precision. A different process must never inherit ownership.
    if (!instance || instance.startedAt < Math.floor(launch.at / 1000) * 1000 ||
        (launch.readyBy !== undefined && instance.startedAt > launch.readyBy) ||
        (device.platform === 'android' && (!launch.pid || (instance.pid !== launch.pid && instance.parent !== launch.pid)))) return;
    this.owned.set(key, {
      device, instance, held: false, failed: false, lastActiveAt: this.now(),
      source: { agent: label(source.agent), project: label(source.project), task: label(source.task), windowId: label(source.windowId) },
    });
  }

  touch(id: string, preview = false) {
    const now = this.now();
    this.activity.set(id, now);
    if (preview) this.previews.set(id, now);
    for (const r of this.owned.values()) if (r.device.id === id) r.lastActiveAt = now;
  }

  async canBulkStop(device: DeviceInfo): Promise<boolean> {
    const state = (await this.describe([device])).get(simulatorKey(device));
    return Boolean(state?.managed && !state.held && (!state.reason || state.reason === 'preview'));
  }

  retain(key: string, held: boolean) {
    const record = this.owned.get(key);
    if (!record || this.closing.has(key)) return false;
    record.held = held;
    record.lastActiveAt = this.now();
    record.failed = false;
    return true;
  }

  forget(device: DeviceInfo) {
    this.owned.delete(simulatorKey(device));
    this.activity.delete(device.id);
    this.previews.delete(device.id);
  }

  private protection(device: DeviceInfo, instance?: Instance): Protection {
    if (this.closing.has(simulatorKey(device))) return 'stopping';
    if (this.boots) return 'setup';
    if (instance?.busy) return instance.busy;
    const use = this.options.busy(device);
    if (use) return use;
    const seen = this.previews.get(device.id);
    if (seen !== undefined && this.now() - seen < 15_000) return 'preview';
    return instance ? undefined : 'unknown';
  }

  private observe(device: DeviceInfo, instance?: Instance) {
    const key = simulatorKey(device);
    let record = this.owned.get(key);
    if (record && instance && (record.instance.pid !== instance.pid || record.instance.startedAt !== instance.startedAt)) {
      this.forget(device);
      record = undefined;
    }
    const busy = this.protection(device, instance);
    if (busy && busy !== 'unknown') this.touch(device.id);
    // A failed observation is never evidence of a full idle period.
    if (record && busy === 'unknown') record.lastActiveAt = this.now();
    const lastActiveAt = record?.lastActiveAt ?? this.activity.get(device.id);
    const reason = record?.held ? 'held' : busy ?? (record?.failed ? 'failed' : undefined);
    return {
      managed: Boolean(record), source: record?.source, startedAt: instance?.startedAt,
      lastActiveAt, reason, held: record?.held ?? false, idleMs: this.idleMs,
      shutdownAt: record && this.idleMs && (!reason || reason === 'failed') ? record.lastActiveAt + this.idleMs : null,
    };
  }

  async describe(devices: DeviceInfo[]) {
    const instances = await this.probe(devices).catch(() => new Map<string, Instance>());
    return new Map(devices.map(d => [simulatorKey(d), this.observe(d, instances.get(simulatorKey(d)))]));
  }

  async sweep(booted: Map<Platform, Set<string>>) {
    if (this.sweeping || this.boots) return;
    this.sweeping = true;
    try {
      const now = this.now();
      for (const [id, at] of this.previews) if (now - at > 15_000) this.previews.delete(id);
      for (const [id, at] of this.activity) if (now - at > 86_400_000) this.activity.delete(id);
      const candidates: DeviceInfo[] = [];
      for (const { device } of this.owned.values()) {
        const ids = booted.get(device.platform);
        if (!ids) { this.touch(device.id); continue; }
        if (!ids.has(device.id)) this.forget(device);
        else candidates.push(device);
      }
      if (!candidates.length || !this.idleMs) return;
      const statuses = await this.describe(candidates);
      for (const device of candidates) {
        const key = simulatorKey(device);
        const status = statuses.get(key);
        if (status?.shutdownAt == null || status.shutdownAt > this.now()) continue;
        const record = this.owned.get(key);
        if (!record) continue;
        const driver = this.options.drivers.get(device.platform);
        if (!driver.shutdownDevice) continue;
        try {
          // Refresh both identity and use after all asynchronous probes, immediately before stopping.
          const current = (await driver.listDevices()).find(d => d.isSimulator && d.state === 'booted' && simulatorKey(d) === key);
          if (!current) { if (record === this.owned.get(key)) this.forget(device); continue; }
          const instance = (await this.probe([current])).get(key);
          const check = this.observe(current, instance);
          if (record !== this.owned.get(key) || check.shutdownAt == null || check.shutdownAt > this.now()) continue;
          this.closing.add(key);
          await driver.shutdownDevice(device.id);
          const after = await driver.listDevices();
          if (after.some(d => simulatorKey(d) === key && d.state !== 'shutdown')) throw new Error('Shutdown unconfirmed');
          this.forget(device);
        } catch {
          record.failed = true;
          record.lastActiveAt = this.now();
        } finally { this.closing.delete(key); }
      }
    } finally { this.sweeping = false; }
  }
}
