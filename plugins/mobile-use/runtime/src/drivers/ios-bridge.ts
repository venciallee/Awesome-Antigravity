import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { delimiter, join } from 'node:path';
import { buildRuntimeEnv } from '../utils/exec.ts';
import { IDB_BRIDGE_PY, IDB_MJPEG_STREAM_PY } from './ios-idb-scripts.ts';

export interface IdbCompanionEntry {
  proc: ChildProcess;
  port: number;
  ready: Promise<boolean>;
}

export interface IdbBridgeEntry {
  proc: ChildProcess;
  ready: Promise<boolean>;
  nextId: number;
  pending: Map<number, { resolve: (data?: unknown) => void; reject: (err: Error) => void }>;
}

export interface IdbControlRecord {
  op: string;
  mode: 'bridge' | 'cli' | 'dtuhid';
  latencyMs: number;
  at: string;
}

export interface IosIdbBridgeOptions {
  disabled: boolean;
  onBridgeClosed?: (deviceId: string) => void;
}

export class IosIdbBridge {
  readonly companions = new Map<string, IdbCompanionEntry>();
  readonly bridges = new Map<string, IdbBridgeEntry>();
  readonly lastUsedAt = new Map<string, number>();

  lastBridgeError: string | null = null;
  lastStreamError: string | null = null;
  lastControl: IdbControlRecord | null = null;

  private readonly disabled: boolean;
  private readonly onBridgeClosed?: (deviceId: string) => void;

  constructor(options: IosIdbBridgeOptions) {
    this.disabled = options.disabled;
    this.onBridgeClosed = options.onBridgeClosed;
  }

  touchActivity(deviceId: string): void {
    this.lastUsedAt.set(deviceId, Date.now());
  }

  hasBridge(deviceId: string): boolean {
    return this.bridges.has(deviceId);
  }

  static pickFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = createNetServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close(() => resolve(port));
      });
    });
  }

  static findIdbPython(): string | null {
    const env = buildRuntimeEnv();
    const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
    for (const dir of dirs) {
      const idbBin = join(dir, 'idb');
      if (!existsSync(idbBin)) continue;
      try {
        const head = readFileSync(idbBin, 'utf8').split(/\r?\n/, 1)[0] ?? '';
        if (head.startsWith('#!')) {
          const raw = head.slice(2).trim();
          const parts = raw.split(/\s+/);
          const py = parts[0] === '/usr/bin/env' ? parts[1] : parts[0];
          if (py && existsSync(py)) return py;
        }
      } catch {
        // Try next PATH entry
      }
    }
    return null;
  }

  async ensureCompanionPort(deviceId: string): Promise<number | null> {
    if (this.disabled) return null;
    this.touchActivity(deviceId);
    const existing = this.companions.get(deviceId);
    if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
      return (await existing.ready) ? existing.port : null;
    }
    let port: number;
    try {
      port = await IosIdbBridge.pickFreePort();
    } catch {
      return null;
    }
    let proc: ChildProcess;
    try {
      proc = spawn('idb_companion', ['--udid', deviceId, '--grpc-port', String(port)], {
        env: buildRuntimeEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
    proc.unref();
    const cleanup = () => {
      if (this.companions.get(deviceId)?.proc === proc) {
        this.companions.delete(deviceId);
      }
    };
    proc.on('exit', cleanup);
    proc.on('error', cleanup);
    process.once('exit', () => {
      try { proc.kill('SIGTERM'); } catch {}
    });

    const ready = new Promise<boolean>((resolveReady) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolveReady(ok);
        }
      };
      const onOutput = (buf: Buffer) => {
        const text = buf.toString('utf8');
        if (/grpc_port|Companion.*started|listening/i.test(text)) {
          finish(true);
        }
      };
      proc.stdout?.on('data', onOutput);
      proc.stderr?.on('data', onOutput);
      proc.once('error', () => finish(false));
      proc.once('exit', () => finish(false));
      setTimeout(() => finish(!proc.killed && proc.exitCode === null), 1000);
    });

    this.companions.set(deviceId, { proc, port, ready });
    return (await ready) ? port : null;
  }

  async ensureBridge(deviceId: string): Promise<IdbBridgeEntry | null> {
    if (this.disabled) return null;
    this.touchActivity(deviceId);
    const existing = this.bridges.get(deviceId);
    if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
      return (await existing.ready) ? existing : null;
    }
    const py = IosIdbBridge.findIdbPython();
    if (!py) return null;
    const port = await this.ensureCompanionPort(deviceId);
    if (!port) return null;

    let proc: ChildProcess;
    try {
      proc = spawn(py, ['-u', '-c', IDB_BRIDGE_PY, '127.0.0.1', String(port)], {
        env: buildRuntimeEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
    proc.unref();
    const pending = new Map<number, { resolve: (data?: unknown) => void; reject: (err: Error) => void }>();
    let buf = '';
    let resolveReady!: (ok: boolean) => void;
    let readySettled = false;
    const finishReady = (ok: boolean) => {
      if (!readySettled) {
        readySettled = true;
        resolveReady(ok);
      }
    };
    const ready = new Promise<boolean>((r) => { resolveReady = r; });

    proc.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let idx = buf.indexOf('\n');
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as { ready?: boolean; id?: number; ok?: boolean; data?: unknown; error?: string };
            if (msg.ready) {
              finishReady(true);
            } else if (typeof msg.id === 'number') {
              const p = pending.get(msg.id);
              if (p) {
                pending.delete(msg.id);
                if (msg.ok) p.resolve(msg.data);
                else p.reject(new Error(msg.error || 'idb bridge error'));
              }
            }
          } catch {
            // Ignore non-JSON log lines
          }
        }
        idx = buf.indexOf('\n');
      }
    });
    const cleanup = () => {
      finishReady(false);
      if (this.bridges.get(deviceId)?.proc === proc) {
        this.bridges.delete(deviceId);
        this.onBridgeClosed?.(deviceId);
      }
      for (const p of pending.values()) p.reject(new Error('idb bridge closed'));
      pending.clear();
    };
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.lastBridgeError = text.slice(-240);
    });
    proc.on('exit', cleanup);
    proc.on('error', (err) => {
      this.lastBridgeError = err.message;
      cleanup();
    });
    process.once('exit', () => {
      try { proc.kill('SIGTERM'); } catch {}
    });
    setTimeout(() => finishReady(false), 4000);

    const entry: IdbBridgeEntry = { proc, ready, nextId: 1, pending };
    this.bridges.set(deviceId, entry);
    return (await ready) ? entry : null;
  }

  async sendQuery(
    deviceId: string,
    payload: Record<string, unknown>,
    timeoutMs = 4000,
  ): Promise<{ ok: boolean; data?: unknown }> {
    const t0 = Date.now();
    const bridge = await this.ensureBridge(deviceId);
    if (!bridge || !bridge.proc.stdin?.writable) return { ok: false };
    const id = bridge.nextId++;
    return await new Promise<{ ok: boolean; data?: unknown }>((resolve) => {
      const timer = setTimeout(() => {
        bridge.pending.delete(id);
        this.lastBridgeError = `bridge timeout on ${String(payload.op)}`;
        resolve({ ok: false });
      }, timeoutMs);
      bridge.pending.set(id, {
        resolve: (data) => {
          clearTimeout(timer);
          if (payload.op !== 'describe' && payload.op !== 'preview' && payload.op !== 'ui_tree') {
            this.lastControl = {
              op: String(payload.op ?? 'unknown'),
              mode: 'bridge',
              latencyMs: Date.now() - t0,
              at: new Date().toISOString(),
            };
          }
          resolve({ ok: true, data });
        },
        reject: (err) => {
          clearTimeout(timer);
          this.lastBridgeError = err.message;
          resolve({ ok: false });
        },
      });
      try {
        bridge.proc.stdin!.write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch {
        clearTimeout(timer);
        bridge.pending.delete(id);
        resolve({ ok: false });
      }
    });
  }

  async send(deviceId: string, payload: Record<string, unknown>): Promise<boolean> {
    const res = await this.sendQuery(deviceId, payload);
    return res.ok;
  }

  async sendTouchMove(deviceId: string, x: number, y: number): Promise<boolean> {
    const bridge = await this.ensureBridge(deviceId);
    if (!bridge || !bridge.proc.stdin?.writable) return false;
    try {
      bridge.proc.stdin.write(`${JSON.stringify({ op: 'touch', phase: 'move', x, y })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  async startMjpegStream(
    deviceId: string,
    fps = 45,
    onBeforeSpawn?: () => void,
  ): Promise<ChildProcess | null> {
    if (this.disabled) return null;
    const py = IosIdbBridge.findIdbPython();
    if (!py) {
      this.lastStreamError = 'idb Python interpreter not found on PATH';
      return null;
    }
    const port = await this.ensureCompanionPort(deviceId);
    if (!port) {
      this.lastStreamError = 'idb_companion failed to start';
      return null;
    }
    this.lastStreamError = null;
    onBeforeSpawn?.();
    void this.ensureBridge(deviceId);
    try {
      const child = spawn(py, ['-u', '-c', IDB_MJPEG_STREAM_PY, '127.0.0.1', String(port), String(fps)], {
        env: buildRuntimeEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text) this.lastStreamError = text.slice(-240);
      });
      return child;
    } catch (err) {
      this.lastStreamError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  stopDevice(deviceId: string): void {
    const bridge = this.bridges.get(deviceId);
    if (bridge) {
      try { bridge.proc.kill('SIGTERM'); } catch {}
      this.bridges.delete(deviceId);
    }
    const companion = this.companions.get(deviceId);
    if (companion) {
      try { companion.proc.kill('SIGTERM'); } catch {}
      this.companions.delete(deviceId);
    }
    this.lastUsedAt.delete(deviceId);
  }

  reapIdle(
    idleMs = 5 * 60_000,
    activeDeviceIds: ReadonlySet<string> = new Set(),
    bootedDeviceIds?: ReadonlySet<string>,
    extraCandidateIds: Iterable<string> = [],
    onReapDevice?: (deviceId: string) => void,
  ): { reapedDevices: string[] } {
    const now = Date.now();
    const candidates = new Set<string>([
      ...this.companions.keys(),
      ...this.bridges.keys(),
      ...extraCandidateIds,
    ]);
    const reapedDevices: string[] = [];
    for (const deviceId of candidates) {
      if (activeDeviceIds.has(deviceId)) {
        this.touchActivity(deviceId);
        continue;
      }
      const isDead = bootedDeviceIds !== undefined && !bootedDeviceIds.has(deviceId);
      const lastUsed = this.lastUsedAt.get(deviceId) ?? 0;
      const isIdle = idleMs <= 0 || now - lastUsed >= idleMs;
      if (!isDead && !isIdle) continue;

      onReapDevice?.(deviceId);
      this.stopDevice(deviceId);
      reapedDevices.push(deviceId);
    }
    return { reapedDevices };
  }

  dispose(): void {
    for (const entry of [...this.bridges.values(), ...this.companions.values()]) {
      try { entry.proc.kill('SIGTERM'); } catch {}
    }
    this.bridges.clear();
    this.companions.clear();
    this.lastUsedAt.clear();
  }
}
