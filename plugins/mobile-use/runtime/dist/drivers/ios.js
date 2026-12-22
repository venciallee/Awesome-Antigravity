import { DtuHid,                       } from './dtuhid.js';
import { spawn,                   } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  buildRuntimeEnv,
  defaultCommandRunner,
  runChecked,
  sleep,
                     
} from '../utils/exec.js';
import {
  assertNormalizedPoint,
                        
                       
                      
                  
                          
                          
                         
                       
                    
                 
                       
                 
                  
                    
} from './types.js';
import { parseIosAccessibilityTree } from './ui-tree.js';

                                   
                               
                         
                                                                    
                       
 

                             
               
               
                
                        
 

                                
                                               
 

const IOS_PERMISSION_MAP                         = {
  camera: 'camera',
  microphone: 'microphone',
  photos: 'photos',
  location: 'location',
  notifications: 'notifications',
  contacts: 'contacts',
};

const IDB_BRIDGE_PY = `
import asyncio, json, logging, sys
from idb.common.types import TCPAddress, HIDButtonType
from idb.grpc.client import Client

try:
    from idb.common.types import HIDPress, HIDTouch, HIDDirection, Point
    HAS_HID_TOUCH = True
except Exception:
    HAS_HID_TOUCH = False

logging.disable(logging.CRITICAL)

async def main():
    host, port = sys.argv[1], int(sys.argv[2])
    logger = logging.getLogger("idb-bridge")
    async with Client.build(address=TCPAddress(host=host, port=port), logger=logger) as client:
        sys.stdout.write(json.dumps({"ready": True, "hidTouch": HAS_HID_TOUCH}) + "\\n")
        sys.stdout.flush()
        # Prime the simulator HID connection without pressing any key or touching the screen.
        try:
            from idb.common.types import HIDDelay
            await asyncio.wait_for(client.send_events([HIDDelay(duration=0.001)]), timeout=1.0)
        except Exception:
            pass
        loop = asyncio.get_running_loop()
        touch_queue = None
        touch_task = None
        last_xy = (0, 0)

        async def run_touch_stream(q):
            async def gen():
                while True:
                    try:
                        ev = await asyncio.wait_for(q.get(), timeout=3.0)
                    except asyncio.TimeoutError:
                        yield HIDPress(
                            action=HIDTouch(point=Point(x=last_xy[0], y=last_xy[1])),
                            direction=HIDDirection.UP,
                        )
                        break
                    if ev is None:
                        break
                    yield ev
            try:
                await client.hid(gen())
            except Exception:
                pass

        async def finish_touch(send_up=False):
            nonlocal touch_queue, touch_task
            if touch_queue is not None:
                if send_up and HAS_HID_TOUCH:
                    touch_queue.put_nowait(
                        HIDPress(
                            action=HIDTouch(point=Point(x=last_xy[0], y=last_xy[1])),
                            direction=HIDDirection.UP,
                        )
                    )
                touch_queue.put_nowait(None)
            if touch_task is not None:
                try:
                    await touch_task
                except Exception:
                    pass
            touch_queue = None
            touch_task = None

        async def preview(rid):
            try:
                import base64
                from idb.common.types import ScreenshotFormat, ScreenshotOptions
                image = await client.screenshot(ScreenshotOptions(
                    format=ScreenshotFormat.JPEG, scale_factor=0.5, compression_quality=0.45))
                print(json.dumps({"id": rid, "ok": True, "data": base64.b64encode(image).decode("ascii")}), flush=True)
            except Exception as exc:
                print(json.dumps({"id": rid, "ok": False, "error": str(exc)}), flush=True)

        preview_task = None
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                await finish_touch(send_up=True)
                break
            req = json.loads(line)
            rid = req.get("id")
            try:
                op = req.get("op")
                if op == "touch" and HAS_HID_TOUCH:
                    phase = req.get("phase")
                    x, y = int(req["x"]), int(req["y"])
                    last_xy = (x, y)
                    if phase == "down":
                        await finish_touch(send_up=True)
                        touch_queue = asyncio.Queue()
                        touch_queue.put_nowait(
                            HIDPress(action=HIDTouch(point=Point(x=x, y=y)), direction=HIDDirection.DOWN)
                        )
                        touch_task = asyncio.create_task(run_touch_stream(touch_queue))
                    elif phase == "move":
                        if touch_queue is not None:
                            touch_queue.put_nowait(
                                HIDPress(action=HIDTouch(point=Point(x=x, y=y)), direction=HIDDirection.DOWN)
                            )
                    elif phase in ("up", "cancel"):
                        await finish_touch(send_up=True)
                elif op == "tap":
                    await finish_touch(send_up=True)
                    await client.tap(int(req["x"]), int(req["y"]), duration=req.get("duration"))
                elif op == "swipe":
                    await finish_touch(send_up=True)
                    await client.swipe(
                        p_start=(int(req["x1"]), int(req["y1"])),
                        p_end=(int(req["x2"]), int(req["y2"])),
                        duration=req.get("duration"),
                    )
                elif op == "button":
                    await finish_touch(send_up=True)
                    await client.button(HIDButtonType[req["button"]])
                elif op == "key":
                    await finish_touch(send_up=True)
                    await client.key(int(req["code"]))
                elif op == "preview":
                    if preview_task and not preview_task.done():
                        raise ValueError("Preview already in progress")
                    preview_task = asyncio.create_task(preview(rid))
                    continue
                elif op == "describe":
                    desc = await client.describe()
                    sd = getattr(desc, "screen_dimensions", None)
                    w = int(getattr(sd, "width_points", 0) or 0)
                    h = int(getattr(sd, "height_points", 0) or 0)
                    if (w <= 0 or h <= 0) and sd is not None:
                        density = float(getattr(sd, "density", 1) or 1)
                        w = int(round((getattr(sd, "width", 0) or 0) / density))
                        h = int(round((getattr(sd, "height", 0) or 0) / density))
                    if rid is not None:
                        sys.stdout.write(json.dumps({"id": rid, "ok": True, "data": {"width": w, "height": h}}) + "\\n")
                        sys.stdout.flush()
                    continue
                else:
                    raise ValueError(f"Unsupported op: {op}")
                if rid is not None:
                    sys.stdout.write(json.dumps({"id": rid, "ok": True}) + "\\n")
                    sys.stdout.flush()
            except Exception as exc:
                if rid is not None:
                    sys.stdout.write(json.dumps({"id": rid, "ok": False, "error": str(exc)}) + "\\n")
                    sys.stdout.flush()

asyncio.run(main())
`;

const IDB_MJPEG_STREAM_PY = `
import asyncio, inspect, logging, sys
from idb.common.types import TCPAddress
from idb.grpc.client import Client

logging.disable(logging.CRITICAL)

async def main():
    host, port, fps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    logger = logging.getLogger("idb-stream")
    fmt = "mjpeg"
    for mod in ("idb.common.types", "idb.common.video"):
        try:
            m = __import__(mod, fromlist=["VideoFormat"])
            if hasattr(m, "VideoFormat"):
                fmt = m.VideoFormat.MJPEG
                break
        except Exception:
            pass
    async with Client.build(address=TCPAddress(host=host, port=port), logger=logger) as client:
        sig = inspect.signature(client.stream_video)
        kwargs = {}
        if "output_file" in sig.parameters:
            kwargs["output_file"] = None
        if "fps" in sig.parameters:
            kwargs["fps"] = fps
        if "format" in sig.parameters:
            kwargs["format"] = fmt
        if "compression_quality" in sig.parameters:
            kwargs["compression_quality"] = 0.38
        if "scale_factor" in sig.parameters:
            kwargs["scale_factor"] = 0.5
        async for chunk in client.stream_video(**kwargs):
            if chunk:
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()

asyncio.run(main())
`;

                          
                     
                          
                 
                                                                                            
 

export class IosDriver                         {
           platform                   ;
           capabilities                     = {
    streamProxy: true,
    nativeGfxInfo: false,
    animationHitchesTrace: true,
    networkFaultInjection: false,
    permissionFaultInjection: true,
    memoryWarningInjection: true,
    appearanceToggle: true,
  };

                   runner               ;
                   native         ;
                   useCustomRunner         ;
          serveSimUrl         ;
                   companions = new Map                                                                       ();
                   bridges = new Map                        ();
                   lastUsedAt = new Map                ();
          lastBridgeError                = null;
          lastStreamError                = null;
          lastControl                                                                                          = null;
                   previewSizes = new Map                                         ();
                   touchSizes = new Map                    ();
          screenSizeCache = new Map                                                 ();

  constructor(options                   = {}) {
    this.platform = options.platform ?? 'ios';
    this.runner = options.runner ?? defaultCommandRunner;
    this.useCustomRunner = Boolean(options.runner);
    this.serveSimUrl = options.serveSimUrl;
    if (this.platform === 'ios' && process.platform === 'darwin' && !this.useCustomRunner &&
        process.env.MOBILE_USE_DTUHID !== '0') this.native = new DtuHid();
  }

          touchActivity(deviceId        )       {
    this.lastUsedAt.set(deviceId, Date.now());
  }

          async digitizer(deviceId        , command                  )                   {
    this.touchActivity(deviceId);
    const start = Date.now();
    if (!await this.native?.send(deviceId, command)) return false;
    this.lastControl = {
      op: command.op, mode: 'dtuhid', latencyMs: Date.now() - start, at: new Date().toISOString(),
    };
    return true;
  }

  reapIdleHelpers(
    idleMs = 5 * 60_000,
    activeDeviceIds                      = new Set(),
    bootedDeviceIds                      ,
  )                              {
    const now = Date.now();
    const candidates = new Set        ([
      ...this.companions.keys(),
      ...this.bridges.keys(),
      ...(this.native?.connectedIds() ?? []),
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

      this.native?.disconnect(deviceId);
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
      this.screenSizeCache.delete(deviceId);
      this.touchSizes.delete(deviceId);
      reapedDevices.push(deviceId);
    }
    return { reapedDevices };
  }

  dispose()       {
    this.native?.dispose();
    for (const entry of [...this.bridges.values(), ...this.companions.values()]) {
      try { entry.proc.kill('SIGTERM'); } catch {}
    }
    this.bridges.clear();
    this.companions.clear();
    this.lastUsedAt.clear();
  }

  getDiagnostics()   
                                  
                             
                          
                                   
                                   
                                                                                                         
    {
    return {
      nativeFallback: this.native ? this.native.reason : 'Disabled or unsupported',
      activeCompanions: this.companions.size,
      activeBridges: this.bridges.size,
      lastBridgeError: this.lastBridgeError,
      lastStreamError: this.lastStreamError,
      lastControl: this.lastControl,
    };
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
    if (this.useCustomRunner) return null;
    this.touchActivity(deviceId);
    const existing = this.companions.get(deviceId);
    if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
      return (await existing.ready) ? existing.port : null;
    }
    let port        ;
    try {
      port = await IosDriver.pickFreePort();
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
    process.once('exit', () => {
      try { proc.kill('SIGTERM'); } catch {}
    });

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
    if (this.useCustomRunner) return null;
    this.touchActivity(deviceId);
    const existing = this.bridges.get(deviceId);
    if (existing && !existing.proc.killed && existing.proc.exitCode === null) {
      return (await existing.ready) ? existing : null;
    }
    const py = IosDriver.findIdbPython();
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
    const pending = new Map                                                                             ();
    let buf = '';
    let resolveReady                        ;
    let readySettled = false;
    const finishReady = (ok         ) => {
      if (!readySettled) {
        readySettled = true;
        resolveReady(ok);
      }
    };
    const ready = new Promise         ((r) => { resolveReady = r; });

    proc.stdout?.on('data', (chunk        ) => {
      buf += chunk.toString('utf8');
      let idx = buf.indexOf('\n');
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line)                                                                                  ;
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
        this.invalidateScreenSize(deviceId);
      }
      for (const p of pending.values()) p.reject(new Error('idb bridge closed'));
      pending.clear();
    };
    proc.stderr?.on('data', (chunk        ) => {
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

    const entry                 = { proc, ready, nextId: 1, pending };
    this.bridges.set(deviceId, entry);
    return (await ready) ? entry : null;
  }

          async sendBridgeQuery(
    deviceId        ,
    payload                         ,
  )                                           {
    const t0 = Date.now();
    const bridge = await this.ensureBridge(deviceId);
    if (!bridge || !bridge.proc.stdin?.writable) return { ok: false };
    const id = bridge.nextId++;
    return await new Promise                                 ((resolve) => {
      const timer = setTimeout(() => {
        bridge.pending.delete(id);
        this.lastBridgeError = `bridge timeout on ${String(payload.op)}`;
        resolve({ ok: false });
      }, 4000);
      bridge.pending.set(id, {
        resolve: (data) => {
          clearTimeout(timer);
          if (payload.op !== 'describe' && payload.op !== 'preview') {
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
        bridge.proc.stdin .write(`${JSON.stringify({ id, ...payload })}\n`);
      } catch {
        clearTimeout(timer);
        bridge.pending.delete(id);
        resolve({ ok: false });
      }
    });
  }

          async sendBridge(deviceId        , payload                         )                   {
    const res = await this.sendBridgeQuery(deviceId, payload);
    return res.ok;
  }

  async ensureServeSim(deviceId        )                                                              {
    if (this.useCustomRunner) return null;
    // The external iframe handles input itself. Prefer Hub controls when native input and idb video are available.
    if (IosDriver.findIdbPython() && await this.native?.available(deviceId)) return null;
    const loopbackHost = '127.0.0.1';
    const makeEndpoint = (port        ) => ({
      host: loopbackHost,
      port,
      url: ['http:', '', `${loopbackHost}:${port}`].join('/'),
    });
    const parseServeSimEndpoint = (raw        )                                                     => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(trimmed)           ;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const rec = item                           ;
          const urlStr = typeof rec.url === 'string' ? rec.url : undefined;
          if (urlStr) {
            const u = new URL(urlStr);
            const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
            if (port > 0) return makeEndpoint(port);
          }
          const portNum = Number(rec.port);
          if (Number.isFinite(portNum) && portNum > 0) {
            return makeEndpoint(portNum);
          }
        }
      } catch {
        // Fall through to regex extraction
      }
      const portMatch = /(?:127\.0\.0\.1|localhost):(\d{4,5})\b/i.exec(trimmed);
      if (portMatch?.[1]) {
        const port = Number(portMatch[1]);
        if (port > 0) return makeEndpoint(port);
      }
      return null;
    };

    const whichRes = await this.runner('which', ['serve-sim'], { timeoutMs: 3000 });
    if (whichRes.exitCode !== 0) return null;

    const listRes = await this.runner('serve-sim', ['--list'], { timeoutMs: 4000 });
    if (listRes.exitCode === 0) {
      const existing = parseServeSimEndpoint(listRes.stdout || listRes.stderr);
      if (existing) {
        this.serveSimUrl = existing.url;
        return existing;
      }
    }

    const detachRes = await this.runner('serve-sim', ['--detach', deviceId], { timeoutMs: 12_000 });
    const started = parseServeSimEndpoint(detachRes.stdout || detachRes.stderr);
    if (started) {
      this.serveSimUrl = started.url;
      return started;
    }
    const retryList = await this.runner('serve-sim', ['--list'], { timeoutMs: 4000 });
    const fallback = parseServeSimEndpoint(retryList.stdout || retryList.stderr);
    if (fallback) {
      this.serveSimUrl = fallback.url;
      return fallback;
    }
    return null;
  }

  async sendTouch(
    deviceId        ,
    phase                                   ,
    point                 ,
  )                   {
    assertNormalizedPoint(point);
    if (await this.digitizer(deviceId, { op: phase, x: point.x, y: point.y })) return true;
    if (phase !== 'down' && !this.touchSizes.has(deviceId)) return false;
    // Keep a single coordinate space throughout a gesture, even across cache expiry.
    const screen = (phase !== 'down' && this.touchSizes.get(deviceId)) || await this.getScreenSize(deviceId);
    if (phase === 'down') this.touchSizes.set(deviceId, screen);
    if (phase === 'up' || phase === 'cancel') this.touchSizes.delete(deviceId);
    const x = Math.round(point.x * screen.width);
    const y = Math.round(point.y * screen.height);
    const t0 = Date.now();
    const bridge = await this.ensureBridge(deviceId);
    if (!bridge || !bridge.proc.stdin?.writable) return false;
    try {
      if (phase === 'move') {
        bridge.proc.stdin.write(`${JSON.stringify({ op: 'touch', phase, x, y })}\n`);
        return true;
      }
      const ok = await this.sendBridge(deviceId, { op: 'touch', phase, x, y });
      if (ok) {
        this.lastControl = {
          op: `touch:${phase}`,
          mode: 'bridge',
          latencyMs: Date.now() - t0,
          at: new Date().toISOString(),
        };
      }
      return ok;
    } catch {
      return false;
    }
  }

  async startMjpegStream(deviceId        , fps = 45)                               {
    if (this.useCustomRunner) return null;
    const py = IosDriver.findIdbPython();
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
    void this.native?.available(deviceId);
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

  setServeSimUrl(url                    )       {
    this.serveSimUrl = url;
  }

  async shutdownDevice(id        )                {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new Error('Invalid UDID');
    await runChecked(this.runner, 'xcrun', ['simctl', 'shutdown', id]);
    this.native?.disconnect(id);
    this.bridges.get(id)?.proc.kill('SIGTERM');
    this.companions.get(id)?.proc.kill('SIGTERM');
    this.screenSizeCache.delete(id);
    this.touchSizes.delete(id);
  }

  async listDevices()                        {
    const stdout = await runChecked(this.runner, 'xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
    const parsed = JSON.parse(stdout)                        ;
    const devices               = [];

    for (const [runtimeKey, list] of Object.entries(parsed.devices ?? {})) {
      const isWatch = runtimeKey.includes('watchOS');
      const isIos = runtimeKey.includes('iOS');
      if (this.platform === 'watchos' ? !isWatch : !isIos) continue;
      const prefix = isWatch ? 'watchOS' : 'iOS';
      const versionMatch = /(?:iOS|watchOS)[- ](\d+[-.]\d+(?:[-.]\d+)?)/.exec(runtimeKey);
      const osVersion = versionMatch?.[1]?.replace(/-/g, '.') ?? runtimeKey;

      for (const item of list) {
        if (item.isAvailable === false) continue;
        const lower = item.state.toLowerCase();
        const state                      =
          lower === 'booted' ? 'booted' : lower === 'shutdown' ? 'shutdown' : 'unknown';
        devices.push({
          id: item.udid,
          name: item.name,
          platform: this.platform,
          osVersion: `${prefix} ${osVersion}`,
          state,
          isSimulator: true,
        });
      }
    }

    return devices;
  }

  async bootDevice(deviceId         , waitReadySec = 60)                      {
    const devices = await this.listDevices();
    const target = deviceId
      ? devices.find((d) => d.id === deviceId || d.name.toLowerCase() === deviceId.toLowerCase())
      : devices.find((d) => d.state === 'booted') ?? devices.find((d) => d.name.includes('iPhone')) ?? devices[0];

    if (!target) {
      throw new Error(deviceId ? `iOS Simulator "${deviceId}" not found.` : 'No available iOS Simulators found.');
    }

    if (target.state !== 'booted') {
      let bootRes = await this.runner('xcrun', ['simctl', 'boot', target.id], { timeoutMs: 20_000 });
      if (bootRes.exitCode !== 0 && /Shutting Down/i.test(bootRes.stderr + bootRes.stdout)) {
        await sleep(1800);
        bootRes = await this.runner('xcrun', ['simctl', 'boot', target.id], { timeoutMs: 20_000 });
      }
      if (bootRes.exitCode !== 0 && !/Unable to boot device in current state:\s*Booted/i.test(bootRes.stderr + bootRes.stdout)) {
        throw new Error(`xcrun simctl boot failed: ${(bootRes.stderr || bootRes.stdout).trim()}`);
      }
    }
    await runChecked(this.runner, 'xcrun', ['simctl', 'bootstatus', target.id, '-b'], {
      timeoutMs: waitReadySec * 1000,
    });

    this.invalidateScreenSize(target.id);
    return { ...target, state: 'booted' };
  }

  // Track the encoded dimensions without decoding the JPEG or treating pixels as points.
  observePreviewFrame(deviceId        , frame        )       {
    for (let i = 2; i + 8 < frame.length && frame[i] === 0xff;) {
      const marker = frame[i + 1];
      const length = frame.readUInt16BE(i + 2);
      if (length < 2 || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc2) {
        const shape = frame.readUInt32BE(i + 5);
        const previous = this.previewSizes.get(deviceId);
        if (previous?.shape !== shape) {
          this.invalidateScreenSize(deviceId);
          if (this.bridges.has(deviceId)) void this.getScreenSize(deviceId).catch(() => {});
        }
        this.previewSizes.set(deviceId, { shape, seen: Date.now() });
        return;
      }
      i += length + 2;
    }
  }

          invalidateScreenSize(deviceId        )       {
    this.screenSizeCache.delete(deviceId);
    this.touchSizes.delete(deviceId);
  }

  async getScreenSize(deviceId        )                      {
    if (this.serveSimUrl) {
      try {
        const res = await fetch(`${this.serveSimUrl}/info`);
        if (res.ok) {
          const info = (await res.json())                                       ;
          if (info.width && info.height) {
            return { width: info.width, height: info.height };
          }
        }
      } catch {
        // Fall through to idb / cached logical dimensions
      }
    }

    const cached = this.screenSizeCache.get(deviceId);
    const now = Date.now();
    const preview = this.previewSizes.get(deviceId);
    const live = preview && now - preview.seen < 1000;
    if (cached && now - cached.fetchedAt < (live ? 30_000 : 2500)) {
      return cached.size;
    }

    if (!this.useCustomRunner) {
      const q = await this.sendBridgeQuery(deviceId, { op: 'describe' });
      const d = q.data                                                   ;
      if (q.ok && d && d.width && d.height && d.width > 0 && d.height > 0) {
        const size = { width: d.width, height: d.height };
        this.screenSizeCache.set(deviceId, { size, fetchedAt: Date.now() });
        return size;
      }

      try {
        const res = await this.runner('idb', ['describe', '--udid', deviceId, '--json'], { timeoutMs: 2500 });
        if (res.exitCode === 0 && res.stdout.trim()) {
          const parsed = JSON.parse(res.stdout)     
                                                                                                                                     
           ;
          const sd = parsed.screen_dimensions;
          let w = sd?.width_points ?? 0;
          let h = sd?.height_points ?? 0;
          if ((w <= 0 || h <= 0) && sd?.width && sd?.height) {
            const density = sd.density && sd.density > 0 ? sd.density : 1;
            w = Math.round(sd.width / density);
            h = Math.round(sd.height / density);
          }
          if (w > 0 && h > 0) {
            const size = { width: w, height: h };
            this.screenSizeCache.set(deviceId, { size, fetchedAt: Date.now() });
            return size;
          }
        }
      } catch {
        // Fall back to cached or default size
      }
    }

    if (this.platform === 'watchos' && !cached) throw new Error('Cannot determine Watch screen dimensions. Check idb.');
    return cached?.size ?? { width: 393, height: 852 };
  }

  async toggleDuoPosture(
    deviceId        ,
  )                                                                                        {
    const script = [
      'tell application "Simulator" to activate',
      'delay 0.15',
      'tell application "System Events"',
      '  tell process "Simulator"',
      '    repeat with m in menus of menu bar 1',
      '      repeat with mi in menu items of m',
      '        try',
      '          set n to name of mi',
      '          if n is not missing value then',
      '            if n contains "Unfold" or n contains "Fold" or n contains "展开" or n contains "折叠" then',
      '              click mi',
      '              return n',
      '            end if',
      '          end if',
      '          if (count of menus of mi) > 0 then',
      '            repeat with submi in menu items of menu 1 of mi',
      '              try',
      '                set sn to name of submi',
      '                if sn is not missing value then',
      '                  if sn contains "Unfold" or sn contains "Fold" or sn contains "Open" or sn contains "Close" or sn contains "展开" or sn contains "折叠" then',
      '                    click submi',
      '                    return sn',
      '                  end if',
      '                end if',
      '              end try',
      '            end repeat',
      '          end if',
      '        end try',
      '      end repeat',
      '    end repeat',
      '  end tell',
      'end tell',
      'return ""',
    ].join('\n');

    const res = await this.runner('osascript', ['-e', script], { timeoutMs: 5000 });
    const clicked = res.stdout.trim();
    if (res.exitCode === 0 && clicked) {
      this.invalidateScreenSize(deviceId);
      return { ok: true, toggled: true, detail: clicked };
    }

    await this.runner('open', ['-a', 'Simulator'], { timeoutMs: 3000 }).catch(() => {});
    const errMsg = (res.stderr || '').trim();
    const needsPerm = /not allowed assistive access|1002|assistive|permission/i.test(errMsg);
    return {
      ok: false,
      toggled: false,
      openedSimulator: true,
      detail: needsPerm
        ? '已拉起 Xcode Simulator，请在菜单栏 Device 中切换展开/折叠（或在系统设置→辅助功能授权后即可一键切换）'
        : '已拉起 Xcode Simulator，请在 Simulator 窗口菜单栏中切换展开/折叠，预览会自动跟随适配',
    };
  }

  async appAction(deviceId        , request                  )                           {
    switch (request.action) {
      case 'install':
        await runChecked(this.runner, 'xcrun', ['simctl', 'install', deviceId, request.target]);
        return { action: 'install', target: request.target, detail: 'Installed app bundle on iOS Simulator.' };
      case 'uninstall':
        await runChecked(this.runner, 'xcrun', ['simctl', 'uninstall', deviceId, request.target]);
        return { action: 'uninstall', target: request.target, detail: 'Uninstalled app from iOS Simulator.' };
      case 'terminate':
        await this.runner('xcrun', ['simctl', 'terminate', deviceId, request.target]);
        return { action: 'terminate', target: request.target, detail: 'Terminated app process.' };
      case 'open_url':
        await runChecked(this.runner, 'xcrun', ['simctl', 'openurl', deviceId, request.target]);
        return { action: 'open_url', target: request.target, detail: `Opened URL ${request.target}` };
      case 'clear_data': {
        await this.runner('xcrun', ['simctl', 'terminate', deviceId, request.target]);
        await this.runner('xcrun', ['simctl', 'privacy', deviceId, 'reset', 'all', request.target]);
        return {
          action: 'clear_data',
          target: request.target,
          detail: 'Terminated app and reset simulator privacy grants. Reinstall or pass a clean-launch arg if container wipe is required.',
        };
      }
      case 'launch': {
        const env                    = { ...process.env };
        if (request.env) {
          for (const [k, v] of Object.entries(request.env)) {
            env[`SIMCTL_CHILD_${k}`] = v;
          }
        }
        const args = ['simctl', 'launch', deviceId, request.target, ...(request.args ?? [])];
        const out = await runChecked(this.runner, 'xcrun', args, { env });
        return { action: 'launch', target: request.target, detail: out.trim() || 'Launched iOS app.' };
      }
    }
  }

  async isAppRunning(deviceId        , packageOrBundleId        )                   {
    const res = await this.runner('xcrun', ['simctl', 'spawn', deviceId, 'launchctl', 'list']);
    if (res.exitCode !== 0) return false;
    return res.stdout.split('\n').some(line => {
      const [pid, , label] = line.trim().split(/\s+/);
      return /^[1-9]\d*$/.test(pid ?? "") && (label === packageOrBundleId ||
        label?.startsWith('UIKitApplication:' + packageOrBundleId + '[') ||
        label?.startsWith('application.' + packageOrBundleId + '.'));
    });
  }

  async previewJpeg(deviceId        )                         {
    const result = await this.sendBridgeQuery(deviceId, { op: 'preview' });
    if (!result.ok || typeof result.data !== 'string') return null;
    const bytes = Buffer.from(result.data, 'base64');
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    this.observePreviewFrame(deviceId, bytes);
    return bytes;
  }

  async takeScreenshot(deviceId        , outputPath        )                {
    const type = /\.jpe?g$/i.test(outputPath) ? 'jpeg' : 'png';
    await runChecked(this.runner, 'xcrun', ['simctl', 'io', deviceId, 'screenshot', `--type=${type}`, outputPath]);
  }

  async getRawUiTree(deviceId        )                       {
    const screen = await this.getScreenSize(deviceId);
    if (this.serveSimUrl) {
      const res = await fetch(`${this.serveSimUrl}/ui-tree`);
      if (res.ok) {
        const payload = await res.json();
        return parseIosAccessibilityTree(payload, screen);
      }
    }
    const stdout = await this.runIdb(['ui', 'describe-all', '--udid', deviceId, '--json']);
    if (stdout.trim()) {
      const parsed = JSON.parse(stdout);
      return parseIosAccessibilityTree(parsed, screen);
    }
    throw new Error(
      'Unable to read iOS UI tree: neither serve-sim (/ui-tree) nor idb is available. Run mobile_doctor or mobile_ensure_preview.',
    );
  }

          async runIdb(args          )                  {
    const res = await this.runner('idb', args);
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim();
      if (!detail || /ENOENT|not found|No such file/i.test(detail)) {
        throw new Error('iOS 触控与按键需安装 idb，请在底部设置 → 环境检测中一键安装');
      }
      throw new Error(`idb ${args.join(' ')} failed (${res.exitCode}): ${detail}`);
    }
    return res.stdout;
  }

  async tapPoint(
    deviceId        ,
    point                 ,
    options                                                = {},
  )                {
    assertNormalizedPoint(point);
    if (await this.digitizer(deviceId, {
      op: options.doubleTap && !options.longPressMs ? 'double' : 'tap',
      x: point.x, y: point.y, ms: Math.round(options.longPressMs || 60),
    })) return;
    if (this.serveSimUrl) {
      const payload = options.longPressMs
        ? { type: 'long_press', x: point.x, y: point.y, durationMs: options.longPressMs }
        : options.doubleTap
          ? { type: 'double_tap', x: point.x, y: point.y }
          : { type: 'tap', x: point.x, y: point.y };
      const res = await fetch(`${this.serveSimUrl}/gesture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(`serve-sim /gesture tap failed (${res.status}): ${await res.text()}`);
      }
      return;
    }

    const screen = await this.getScreenSize(deviceId);
    const px = Math.round(point.x * screen.width);
    const py = Math.round(point.y * screen.height);
    const duration = options.longPressMs ? options.longPressMs / 1000 : 0.06;
    if (await this.sendBridge(deviceId, { op: 'tap', x: px, y: py, duration })) {
      if (options.doubleTap && !options.longPressMs) {
        await sleep(80);
        await this.sendBridge(deviceId, { op: 'tap', x: px, y: py, duration: 0.06 });
      }
      return;
    }
    if (options.longPressMs) {
      await this.runIdb([
        'ui', 'tap', '--udid', deviceId, '--duration', String(options.longPressMs / 1000), String(px), String(py),
      ]);
    } else {
      await this.runIdb(['ui', 'tap', '--udid', deviceId, String(px), String(py)]);
      if (options.doubleTap) {
        await sleep(80);
        await this.runIdb(['ui', 'tap', '--udid', deviceId, String(px), String(py)]);
      }
    }
  }

  async swipe(deviceId        , segment              )                {
    assertNormalizedPoint(segment.from);
    assertNormalizedPoint(segment.to);
    const durationMs = Math.max(50, segment.durationMs || 300);
    if (await this.digitizer(deviceId, {
      op: 'swipe', x: segment.from.x, y: segment.from.y,
      ex: segment.to.x, ey: segment.to.y, ms: Math.round(durationMs),
    })) return;

    if (this.serveSimUrl) {
      const steps = Math.max(4, segment.steps ?? Math.ceil(durationMs / 16));
      const res = await fetch(`${this.serveSimUrl}/gesture`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'swipe',
          from: segment.from,
          to: segment.to,
          durationMs,
          steps,
        }),
      });
      if (!res.ok) {
        throw new Error(`serve-sim /gesture swipe failed (${res.status}): ${await res.text()}`);
      }
      return;
    }

    const screen = await this.getScreenSize(deviceId);
    const x1 = Math.round(segment.from.x * screen.width);
    const y1 = Math.round(segment.from.y * screen.height);
    const x2 = Math.round(segment.to.x * screen.width);
    const y2 = Math.round(segment.to.y * screen.height);
    if (await this.sendBridge(deviceId, { op: 'swipe', x1, y1, x2, y2, duration: durationMs / 1000 })) {
      return;
    }
    await this.runIdb([
      'ui', 'swipe', '--udid', deviceId,
      '--duration', String(durationMs / 1000),
      String(x1), String(y1), String(x2), String(y2),
    ]);
  }

  async typeText(
    deviceId        ,
    text        ,
    options                                             = {},
  )                {
    if (this.serveSimUrl) {
      const res = await fetch(`${this.serveSimUrl}/paste`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, clearFirst: Boolean(options.clearFirst), submit: Boolean(options.submit) }),
      });
      if (res.ok) return;
    }

    if (options.clearFirst) throw new Error('Clearing text requires the preview paste driver.');
    // idb key-sequence accepts numeric HID codes only. Text uses the text command.
    await this.runIdb(['ui', 'text', '--udid', deviceId, '--', text]);
    if (options.submit) {
      await this.pressKey(deviceId, 'enter');
    }
  }

  async pressKey(
    deviceId        ,
    key            ,
    appearance                 ,
  )                  {
    const actions           = [];
    if (appearance) {
      await runChecked(this.runner, 'xcrun', ['simctl', 'ui', deviceId, 'appearance', appearance]);
      actions.push(`appearance=${appearance}`);
    }
    if (key) {
      if (key === 'home' && await this.digitizer(deviceId, { op: 'home' })) {
        actions.push('key=home');
        return actions.join(', ');
      }
      if (this.serveSimUrl) {
        const res = await fetch(`${this.serveSimUrl}/key`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key }),
        });
        if (res.ok) {
          actions.push(`key=${key}`);
          return actions.join(', ');
        }
      }
      if (key === 'home' || key === 'lock') {
        const btn = key === 'home' ? 'HOME' : 'LOCK';
        if (!(await this.sendBridge(deviceId, { op: 'button', button: btn }))) {
          await this.runIdb(['ui', 'button', '--udid', deviceId, btn]);
        }
      } else {
        const keyMap                         = {
          enter: '40',
          escape: '41',
          back: '41',
          volume_up: '128',
          volume_down: '129',
        };
        const hidCode = keyMap[key] ?? '40';
        if (!(await this.sendBridge(deviceId, { op: 'key', code: Number(hidCode) }))) {
          await this.runIdb(['ui', 'key', '--udid', deviceId, hidCode]);
        }
      }
      actions.push(`key=${key}`);
    }
    return actions.join(', ') || 'no-op';
  }

  async getRawLogs(deviceId        , options                 )                  {
    const sinceSec = Math.max(1, Math.min(options.sinceSec ?? 60, 3600));
    const args = [
      'simctl', 'spawn', deviceId, 'log', 'show',
      '--style', 'compact',
      '--last', `${sinceSec}s`,
    ];
    if (options.packageOrBundleId) {
      const procHint = options.packageOrBundleId.split('.').pop() ?? options.packageOrBundleId;
      args.push('--predicate', `subsystem CONTAINS "${options.packageOrBundleId}" OR processImagePath CONTAINS "${procHint}"`);
    }
    const res = await this.runner('xcrun', args, { timeoutMs: 20_000 });
    return res.stdout || res.stderr;
  }

  async injectFault(deviceId        , request                    )                             {
    switch (request.fault) {
      case 'permission': {
        const perm = IOS_PERMISSION_MAP[request.params?.permission ?? ''] ?? request.params?.permission;
        const state = request.params?.state ?? 'revoke';
        if (!perm || !request.packageOrBundleId) {
          throw new Error('iOS permission fault requires packageOrBundleId and params.permission.');
        }
        await runChecked(this.runner, 'xcrun', [
          'simctl', 'privacy', deviceId, state, perm, request.packageOrBundleId,
        ]);
        return {
          fault: 'permission',
          applied: true,
          supported: true,
          detail: `Set iOS privacy ${perm} -> ${state} for ${request.packageOrBundleId}.`,
        };
      }
      case 'memory_warning': {
        await runChecked(this.runner, 'xcrun', [
          'simctl', 'spawn', deviceId, 'notifyutil', '-p', 'com.apple.system.memorystatus',
        ]);
        return {
          fault: 'memory_warning',
          applied: true,
          supported: true,
          detail: 'Posted simulated low-memory notification on iOS Simulator.',
        };
      }
      case 'background_resume': {
        if (!request.packageOrBundleId) {
          throw new Error('background_resume requires packageOrBundleId.');
        }
        const durationMs = Math.max(500, request.params?.durationMs ?? 2500);
        await this.pressKey(deviceId, 'home');
        await sleep(durationMs);
        await this.appAction(deviceId, { action: 'launch', target: request.packageOrBundleId });
        return {
          fault: 'background_resume',
          applied: true,
          supported: true,
          detail: `Sent app to background for ${durationMs}ms and resumed ${request.packageOrBundleId}.`,
        };
      }
      case 'kill_process': {
        if (!request.packageOrBundleId) {
          throw new Error('kill_process requires packageOrBundleId.');
        }
        await this.appAction(deviceId, { action: 'terminate', target: request.packageOrBundleId });
        if (request.params?.relaunch) {
          await sleep(400);
          await this.appAction(deviceId, { action: 'launch', target: request.packageOrBundleId });
        }
        return {
          fault: 'kill_process',
          applied: true,
          supported: true,
          detail: request.params?.relaunch
            ? `Force-terminated and cold-relaunched ${request.packageOrBundleId}.`
            : `Force-terminated ${request.packageOrBundleId}.`,
        };
      }
      case 'orientation': {
        const orientation = request.params?.orientation ?? 'portrait';
        if (this.serveSimUrl) {
          const res = await fetch(`${this.serveSimUrl}/orientation`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orientation }),
          });
          if (res.ok) {
            return {
              fault: 'orientation',
              applied: true,
              supported: true,
              detail: `Set iOS Simulator orientation to ${orientation}.`,
            };
          }
        }
        return {
          fault: 'orientation',
          applied: false,
          supported: false,
          detail: 'iOS Simulator orientation rotation requires serve-sim /orientation support.',
          warnings: ['Start serve-sim via mobile_ensure_preview to enable orientation control.'],
        };
      }
      case 'network_profile': {
        return {
          fault: 'network_profile',
          applied: false,
          supported: false,
          detail: 'iOS Simulator shares the macOS host network stack; simctl cannot isolate per-simulator offline/3G profiles without Network Link Conditioner or an app-level mock bridge.',
          warnings: [
            'Use Network Link Conditioner on macOS or configure a project-level mock bridge in .agents/mobile-use.json for iOS offline/lossy tests.',
          ],
        };
      }
      case 'reset_all': {
        await this.runner('xcrun', ['simctl', 'ui', deviceId, 'appearance', 'light']);
        return {
          fault: 'reset_all',
          applied: true,
          supported: true,
          detail: 'Restored default iOS Simulator appearance state.',
        };
      }
    }
  }

  async recordAnimationHitches(
    deviceId        ,
    durationSec        ,
    work                     ,
  )                                                                                        {
    const tracePath = join(tmpdir(), `mobile-use-hitches-${Date.now()}.trace`);
    const recordPromise = this.runner(
      'xcrun',
      [
        'xctrace', 'record',
        '--template', 'Animation Hitches',
        '--device', deviceId,
        '--time-limit', `${Math.max(3, Math.round(durationSec))}s`,
        '--output', tracePath,
      ],
      { timeoutMs: (durationSec + 20) * 1000 },
    );

    await sleep(600);
    await work();
    const recordRes = await recordPromise;
    if (recordRes.exitCode !== 0 || !existsSync(tracePath)) {
      return {
        hitchTimeRatioMsPerSec: null,
        tracePath,
        detail: `xctrace failed (${recordRes.exitCode}): ${recordRes.stderr.trim() || recordRes.stdout.trim()}`,
      };
    }

    const exportPath = `${tracePath}.xml`;
    const exportRes = await this.runner('xcrun', [
      'xctrace', 'export', '--input', tracePath,
      '--xpath', '/trace-toc/run[@number="1"]/data/table[@schema="hitches"]',
      '--output', exportPath,
    ]);

    let hitchRatio                = null;
    if (exportRes.exitCode === 0 && existsSync(exportPath)) {
      const xml = readFileSync(exportPath, 'utf8');
      const durations = [...xml.matchAll(/<duration[^>]*>(\d+)<\/duration>/g)]
        .map((m) => Number(m[1]))
        .filter((n) => Number.isFinite(n));
      const totalHitchMs = durations.reduce((acc, ns) => acc + ns / 1_000_000, 0);
      hitchRatio = Math.round((totalHitchMs / Math.max(1, durationSec)) * 100) / 100;
      try {
        unlinkSync(exportPath);
      } catch {
        // Ignore cleanup failure
      }
    }

    return {
      hitchTimeRatioMsPerSec: hitchRatio,
      tracePath,
      detail: hitchRatio !== null
        ? `Animation Hitches trace exported: ${hitchRatio} ms/s`
        : 'Animation Hitches trace captured; no hitch rows exported.',
    };
  }
}
