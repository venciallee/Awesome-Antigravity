import { spawn,                   } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { delimiter, join } from 'node:path';
import { buildRuntimeEnv } from '../utils/exec.js';
import { IDB_BRIDGE_PY, IDB_MJPEG_STREAM_PY } from './ios-idb-scripts.js';

                                    
                     
               
                          
 

                                 
                     
                                                                                               
                          
                 
                                     
                                                                                              
                              
 

                        
                                    
                                                   
 

                                  
              
                 
                                                                                       
                   
 

/** Time for a reply on top of the gesture's own duration. */
export const INPUT_TIMEOUT_MS = 4000;

/** Calls wait this long for a new bridge. After that they use another channel until it is ready. */
const START_WAIT_MS = 4000;

/** A busy Mac can need much longer than START_WAIT_MS. A bridge that is not ready by now is stuck. */
const START_LIMIT_MS = 30_000;

/** These only read state, so repeating one is always safe. */
const READ_ONLY_OPS = new Set         (['describe', 'preview', 'ui_tree']);

function isRunning(proc              )          {
  return !proc.killed && proc.exitCode === null && proc.signalCode === null;
}

function killOnExit(proc              )       {
  const kill = () => {
    try { proc.kill('SIGTERM'); } catch {}
  };
  process.once('exit', kill);
  const forget = () => process.off('exit', kill);
  proc.once('exit', forget);
  proc.once('error', forget);
}

                                   
             
                                    
                    
             
 

                                      
                    
                                              
                        
 

export class IosIdbBridge {
           companions = new Map                           ();
           bridges = new Map                        ();
           lastUsedAt = new Map                ();
                   startingCompanions = new Map                                ();
                   startingBridges = new Map                                        ();

  lastBridgeError                = null;
  lastStreamError                = null;
  lastControl                          = null;

                   disabled         ;
                   onBridgeClosed                             ;
                   startLimitMs        ;

  constructor(options                     ) {
    this.disabled = options.disabled;
    this.onBridgeClosed = options.onBridgeClosed;
    this.startLimitMs = options.startLimitMs ?? START_LIMIT_MS;
  }

  touchActivity(deviceId        )       {
    this.lastUsedAt.set(deviceId, Date.now());
  }

  hasBridge(deviceId        )          {
    return this.bridges.has(deviceId);
  }

  static pickFreePort()                  {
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

  static findIdbPython()                {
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

  async ensureCompanionPort(deviceId        )                         {
    if (this.disabled) return null;
    this.touchActivity(deviceId);
    const existing = this.companions.get(deviceId);
    if (existing && isRunning(existing.proc)) {
      return (await existing.ready) ? existing.port : null;
    }
    // Callers that arrive while the port is being picked must share one companion.
    const starting = this.startingCompanions.get(deviceId);
    if (starting) return starting;
    const start = this.startCompanion(deviceId).finally(() => this.startingCompanions.delete(deviceId));
    this.startingCompanions.set(deviceId, start);
    return start;
  }

          async startCompanion(deviceId        )                         {
    let port        ;
    try {
      port = await IosIdbBridge.pickFreePort();
    } catch {
      return null;
    }
    let proc              ;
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
    killOnExit(proc);

    const ready = new Promise         ((resolveReady) => {
      let settled = false;
      const finish = (ok         ) => {
        if (!settled) {
          settled = true;
          resolveReady(ok);
        }
      };
      const onOutput = (buf        ) => {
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

  async ensureBridge(deviceId        )                                 {
    if (this.disabled) return null;
    this.touchActivity(deviceId);
    const existing = this.bridges.get(deviceId);
    if (existing && isRunning(existing.proc)) {
      return (await existing.ready) ? existing : null;
    }
    const starting = this.startingBridges.get(deviceId);
    if (starting) return starting;
    const start = this.startBridge(deviceId).finally(() => this.startingBridges.delete(deviceId));
    this.startingBridges.set(deviceId, start);
    return start;
  }

          async startBridge(deviceId        )                                 {
    const py = IosIdbBridge.findIdbPython();
    if (!py) return null;
    const port = await this.ensureCompanionPort(deviceId);
    if (!port) return null;

    let proc              ;
    try {
      proc = spawn(py, ['-u', '-c', IDB_BRIDGE_PY, '127.0.0.1', String(port)], {
        env: buildRuntimeEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
    proc.unref();
    const pending = new Map                      ();
    let buf = '';
    let resolveReady                        ;
    const ready = new Promise         ((r) => { resolveReady = r; });
    const entry                 = { proc, ready, nextId: 1, pending, inputTail: Promise.resolve() };
    const waitTimer = setTimeout(() => resolveReady(false), START_WAIT_MS);
    const limitTimer = setTimeout(() => {
      this.lastBridgeError = `idb bridge was not ready after ${this.startLimitMs} ms`;
      proc.kill('SIGTERM');
    }, this.startLimitMs);
    const finishStart = (ok         ) => {
      clearTimeout(waitTimer);
      clearTimeout(limitTimer);
      resolveReady(ok);
      // Callers may have stopped waiting already. Nothing was sent for them, so later calls can use this bridge.
      if (ok) entry.ready = Promise.resolve(true);
    };

    proc.stdout?.on('data', (chunk        ) => {
      buf += chunk.toString('utf8');
      let idx = buf.indexOf('\n');
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line)                                                                                                       ;
            if (msg.ready) {
              finishStart(true);
            } else if (typeof msg.id === 'number') {
              const p = pending.get(msg.id);
              if (p) {
                pending.delete(msg.id);
                if (msg.ok) p.resolve(msg.data);
                else p.reject(new Error(msg.error || 'idb bridge error'), msg.uncertain === true);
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
      finishStart(false);
      if (this.bridges.get(deviceId)?.proc === proc) {
        this.bridges.delete(deviceId);
        this.onBridgeClosed?.(deviceId);
      }
      for (const p of pending.values()) p.reject(new Error('idb bridge closed'), true);
      pending.clear();
    };
    // Writing to a bridge that just died raises EPIPE here. The exit handler reports the failure.
    proc.stdin?.on('error', () => {});
    proc.stderr?.on('data', (chunk        ) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.lastBridgeError = text.slice(-240);
    });
    proc.on('exit', cleanup);
    proc.on('error', (err) => {
      this.lastBridgeError = err.message;
      cleanup();
    });
    killOnExit(proc);

    this.bridges.set(deviceId, entry);
    return (await ready) ? entry : null;
  }

  /**
   * Input whose outcome is unknown (timeout, lost connection, closed bridge) returns `uncertain`.
   * A plain `ok: false` means that it did not run, so the caller may use another channel.
   */
  async sendQuery(
    deviceId        ,
    payload                         ,
    timeoutMs = INPUT_TIMEOUT_MS,
  )                           {
    const bridge = await this.ensureBridge(deviceId);
    if (!bridge) return { ok: false };
    if (READ_ONLY_OPS.has(payload.op)) return this.request(bridge, payload, timeoutMs);
    // Start the timeout when this input's turn comes, not while an earlier gesture is still running.
    const result = bridge.inputTail.then(() => this.request(bridge, payload, timeoutMs));
    bridge.inputTail = result;
    return result;
  }

          request(
    bridge                ,
    payload                         ,
    timeoutMs        ,
  )                           {
    if (!isRunning(bridge.proc) || !bridge.proc.stdin?.writable) return Promise.resolve({ ok: false });
    const isInput = !READ_ONLY_OPS.has(payload.op);
    const failed = (uncertain         )                  => (
      uncertain && isInput ? { ok: false, uncertain: true } : { ok: false }
    );
    const t0 = Date.now();
    const id = bridge.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        bridge.pending.delete(id);
        this.lastBridgeError = `bridge timeout on ${String(payload.op)}`;
        // Later input would wait behind the stuck one. The next call starts a new bridge.
        if (isInput) bridge.proc.kill('SIGTERM');
        resolve(failed(true));
      }, timeoutMs);
      bridge.pending.set(id, {
        resolve: (data) => {
          clearTimeout(timer);
          if (isInput) {
            this.lastControl = {
              op: String(payload.op ?? 'unknown'),
              mode: 'bridge',
              latencyMs: Date.now() - t0,
              at: new Date().toISOString(),
            };
          }
          resolve({ ok: true, data });
        },
        reject: (err, uncertain) => {
          clearTimeout(timer);
          this.lastBridgeError = err.message;
          resolve(failed(uncertain));
        },
      });
      try {
        bridge.proc.stdin .write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch {
        clearTimeout(timer);
        bridge.pending.delete(id);
        resolve(failed(false));
      }
    });
  }

  async sendTouchMove(deviceId        , x        , y        )                   {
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
    deviceId        ,
    fps = 45,
    onBeforeSpawn             ,
  )                               {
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
      child.stderr?.on('data', (chunk        ) => {
        const text = chunk.toString('utf8').trim();
        if (text) this.lastStreamError = text.slice(-240);
      });
      return child;
    } catch (err) {
      this.lastStreamError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  stopDevice(deviceId        )       {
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
    activeDeviceIds                      = new Set(),
    bootedDeviceIds                      ,
    extraCandidateIds                   = [],
    onReapDevice                             ,
  )                              {
    const now = Date.now();
    const candidates = new Set        ([
      ...this.companions.keys(),
      ...this.bridges.keys(),
      ...extraCandidateIds,
    ]);
    const reapedDevices           = [];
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

  dispose()       {
    for (const entry of [...this.bridges.values(), ...this.companions.values()]) {
      try { entry.proc.kill('SIGTERM'); } catch {}
    }
    this.bridges.clear();
    this.companions.clear();
    this.lastUsedAt.clear();
  }
}
