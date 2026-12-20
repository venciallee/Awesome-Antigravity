import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { connect as netConnect, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../cli/doctor.ts';
import {
  SETUP_ALLOWED_ACTIONS,
  SetupRunner,
  type SetupActionId,
} from '../cli/setup.ts';
import { loadProjectConfig, type MobileUseProjectConfig } from '../config/project.ts';
import {
  getArtifactsDir,
  getLocalConfigFilePath,
  pruneDeadProcesses,
  readLocalConfig,
  readState,
  stopPid,
  writeLocalConfig,
  writeState,
  type MobileUseLocalConfig,
} from '../config/state.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { AppearanceMode, MobileKey, Platform } from '../drivers/types.ts';
import { probeSkyDiveModel } from '../skydive/providers.ts';
import { SkyDiveEngine } from '../skydive/engine.ts';
import {
  mergeSkyDiveConfig,
  toPublicSkyDiveConfig,
  type SkyDiveConfig,
} from '../skydive/types.ts';
import { buildRuntimeEnv } from '../utils/exec.ts';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 17;

function maskLocalConfigForClient(cfg: MobileUseLocalConfig) {
  return {
    executionMode: cfg.executionMode ?? 'auto',
    preferredPlatform: cfg.preferredPlatform,
    androidSdkRoot: cfg.androidSdkRoot,
    androidAvdHome: cfg.androidAvdHome,
    xcodeDeveloperDir: cfg.xcodeDeveloperDir,
    skydive: toPublicSkyDiveConfig(cfg.skydive),
  };
}

export interface PreviewHubOptions {
  host?: string;
  port?: number;
  drivers?: DriverRegistry;
  setup?: SetupRunner;
  projectRoot?: string;
  upstreams?: Partial<Record<Platform, { host: string; port: number }>>;
}

export interface PreviewHubHandle {
  host: string;
  port: number;
  baseUrl: string;
  server: Server;
  setUpstream(platform: Platform, target: { host: string; port: number } | undefined): void;
  setProjectRoot(projectRoot?: string): void;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

function proxyHttp(
  req: IncomingMessage,
  res: ServerResponse,
  upstream: { host: string; port: number },
  strippedPath: string,
): void {
  const proxyReq = httpRequest(
    {
      hostname: upstream.host,
      port: upstream.port,
      path: strippedPath || '/',
      method: req.method,
      headers: {
        ...req.headers,
        host: `${upstream.host}:${upstream.port}`,
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, {
        ok: false,
        error: `Upstream stream proxy unavailable: ${err.message}`,
      });
    }
  });

  req.pipe(proxyReq);
}

function proxyWebSocket(
  req: IncomingMessage,
  clientSocket: Socket,
  head: Buffer,
  upstream: { host: string; port: number },
  strippedPath: string,
): void {
  const upstreamSocket = netConnect(upstream.port, upstream.host, () => {
    const headers: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1] ?? '';
      if (!name) continue;
      if (name.toLowerCase() === 'host') {
        headers.push(`Host: ${upstream.host}:${upstream.port}`);
      } else {
        headers.push(`${name}: ${value}`);
      }
    }
    const rawRequest =
      `${req.method ?? 'GET'} ${strippedPath || '/'} HTTP/${req.httpVersion}\r\n` +
      `${headers.join('\r\n')}\r\n\r\n`;
    upstreamSocket.write(rawRequest);
    if (head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  upstreamSocket.on('error', () => {
    clientSocket.destroy();
  });
  clientSocket.on('error', () => {
    upstreamSocket.destroy();
  });
}

export async function startPreviewHub(options: PreviewHubOptions = {}): Promise<PreviewHubHandle> {
  // Enforce loopback-only binding for security
  const host = DEFAULT_HUB_HOST;
  const port = options.port ?? Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  const upstreams: Partial<Record<Platform, { host: string; port: number }>> = {
    ...(options.upstreams ?? {}),
  };
  let projectRoot = options.projectRoot;
  const setupRunner = options.setup ?? new SetupRunner(options.drivers);
  const skydiveEngine = new SkyDiveEngine({ drivers: options.drivers });
  interface DeviceStreamHub {
    deviceId: string;
    subscribers: Set<{ res: ServerResponse; headersSent: boolean; startupTimer?: ReturnType<typeof setTimeout> }>;
    lastFrame: Buffer | null;
    graceTimer: ReturnType<typeof setTimeout> | null;
    stop: () => void;
    attach: (req: IncomingMessage, res: ServerResponse) => void;
  }
  const activeStreams = new Map<string, DeviceStreamHub>();
  const streamDiag = {
    mode: 'idle' as 'idle' | 'mjpeg' | 'snapshot',
    activeStreams: 0,
    fps: 0,
    framesTotal: 0,
    droppedFrames: 0,
    lastFrameBytes: 0,
    lastFrameAt: null as string | null,
    lastError: null as string | null,
    _windowFrames: 0,
    _windowStart: Date.now(),
  };

  const uiHtmlPath = join(dirname(fileURLToPath(import.meta.url)), 'ui', 'index.html');

  const resolveProject = (): { path: string | null; config: MobileUseProjectConfig } => {
    try {
      return loadProjectConfig(projectRoot);
    } catch {
      return { path: null, config: {} };
    }
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;

      // Same-origin reverse proxy for /ios/* and /android/*
      if (pathname === '/ios' || pathname.startsWith('/ios/')) {
        const upstream = upstreams.ios;
        if (!upstream) {
          sendJson(res, 503, {
            ok: false,
            error: 'No serve-sim stream upstream configured. Preview UI will use live screenshot polling.',
          });
          return;
        }
        const stripped = pathname.slice('/ios'.length) || '/';
        proxyHttp(req, res, upstream, `${stripped}${url.search}`);
        return;
      }

      if (pathname === '/android' || pathname.startsWith('/android/')) {
        const upstream = upstreams.android;
        if (!upstream) {
          sendJson(res, 503, {
            ok: false,
            error: 'No ws-scrcpy stream upstream configured. Preview UI will use live screenshot polling.',
          });
          return;
        }
        const stripped = pathname.slice('/android'.length) || '/';
        proxyHttp(req, res, upstream, `${stripped}${url.search}`);
        return;
      }

      if (pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          apiVersion: HUB_API_VERSION,
          pid: process.pid,
          host,
          port,
          upstreams: {
            ios: Boolean(upstreams.ios),
            android: Boolean(upstreams.android),
          },
        });
        return;
      }

      if (pathname === '/api/restart' && req.method === 'POST') {
        const hubDir = dirname(fileURLToPath(import.meta.url));
        const jsEntry = join(hubDir, 'standalone.js');
        const tsEntry = join(hubDir, 'standalone.ts');
        const standaloneScript = existsSync(jsEntry) ? jsEntry : tsEntry;
        sendJson(res, 200, { ok: true, restarting: true, fullReinit: true, pid: process.pid });
        setTimeout(() => {
          // Force-stop active MJPEG streams & managed processes so server.close() completes immediately
          skydiveEngine.stop();
          for (const hub of Array.from(activeStreams.values())) {
            try { hub.stop(); } catch {}
          }
          activeStreams.clear();
          stopManagedPreviewProcesses({ all: true });
          let launched = false;
          const launchFresh = () => {
            if (launched) return;
            launched = true;
            const child = spawn(process.execPath, [standaloneScript], {
              detached: true,
              stdio: 'ignore',
              env: {
                ...process.env,
                MOBILE_USE_HUB_PORT: String(actualPort),
                ...(projectRoot ? { MOBILE_USE_PROJECT_ROOT: projectRoot } : {}),
              },
            });
            child.unref();
            setTimeout(() => process.exit(0), 60);
          };
          server.close(launchFresh);
          server.closeAllConnections?.();
          setTimeout(launchFresh, 500);
        }, 120);
        return;
      }

      if (pathname === '/api/doctor') {
        const platform = (url.searchParams.get('platform') as Platform | 'all' | null) ?? 'all';
        const report = await runDoctor(platform);
        sendJson(res, 200, { ok: true, report });
        return;
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const env = buildRuntimeEnv();
        sendJson(res, 200, {
          ok: true,
          configPath: getLocalConfigFilePath(),
          config: maskLocalConfigForClient(readLocalConfig()),
          effectiveEnv: {
            ANDROID_HOME: env.ANDROID_HOME ?? null,
            ANDROID_AVD_HOME: env.ANDROID_AVD_HOME ?? null,
            DEVELOPER_DIR: env.DEVELOPER_DIR ?? null,
          },
        });
        return;
      }

      if (pathname === '/api/config' && req.method === 'POST') {
        const body = await readJsonBody<MobileUseLocalConfig>(req);
        const saved = writeLocalConfig(body);
        sendJson(res, 200, { ok: true, config: maskLocalConfigForClient(saved) });
        return;
      }

      if (pathname === '/api/skydive/status' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          session: skydiveEngine.getSnapshot(),
          config: toPublicSkyDiveConfig(readLocalConfig().skydive),
        });
        return;
      }

      if (pathname === '/api/skydive/events' && req.method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(skydiveEngine.getSnapshot())}\n\n`);
        const unsub = skydiveEngine.subscribe((event) => {
          if (!res.writableEnded) {
            res.write(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`);
          }
        });
        const pingTimer = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15_000);
        req.on('close', () => {
          clearInterval(pingTimer);
          unsub();
        });
        return;
      }

      if (pathname === '/api/skydive/probe' && req.method === 'POST') {
        const patch = await readJsonBody<Partial<SkyDiveConfig>>(req);
        const config = mergeSkyDiveConfig(readLocalConfig().skydive, patch);
        if (!config.apiKey) {
          sendJson(res, 400, { ok: false, error: 'Enter a key for this endpoint first.' });
          return;
        }
        try {
          sendJson(res, 200, { ok: true, ...await probeSkyDiveModel(config) });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Connection failed';
          sendJson(res, 502, { ok: false, error: message.replaceAll(config.apiKey, '****') });
        }
        return;
      }

      if (pathname === '/api/skydive/config' && req.method === 'POST') {
        const body = await readJsonBody<Partial<SkyDiveConfig> & { clearApiKey?: boolean }>(req);
        const existing = readLocalConfig().skydive;
        const merged = mergeSkyDiveConfig(existing, body.clearApiKey ? { ...body, apiKey: '' } : body);
        const saved = writeLocalConfig({ skydive: { ...merged, apiKey: merged.apiKey ?? '' } });
        sendJson(res, 200, { ok: true, config: toPublicSkyDiveConfig(saved.skydive) });
        return;
      }

      if (pathname === '/api/skydive/start' && req.method === 'POST') {
        const body = await readJsonBody<{
          platform?: Platform;
          deviceId?: string;
          goal?: string;
          steps?: string[];
          stopCondition?: string;
          guardrails?: string[];
          maxActions?: number;
          timeoutSec?: number;
          config?: Partial<SkyDiveConfig>;
        }>(req);
        if (!body.platform || !body.deviceId || !body.goal?.trim()) {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, and goal are required.' });
          return;
        }
        const existing = readLocalConfig().skydive;
        const merged = mergeSkyDiveConfig(existing, body.config ?? {});
        if (!merged.apiKey) {
          sendJson(res, 400, { ok: false, error: 'This endpoint needs its own API key. For keyless tests use MCP agent mode.' });
          return;
        }
        if (['connecting', 'running', 'paused'].includes(skydiveEngine.getSnapshot().status)) {
          sendJson(res, 409, { ok: false, error: 'Stop the active SkyDive session first.' });
          return;
        }
        if (body.config) {
          writeLocalConfig({ skydive: merged });
        }
        const session = await skydiveEngine.start({
          platform: body.platform,
          deviceId: body.deviceId,
          goal: body.goal,
          steps: body.steps,
          stopCondition: body.stopCondition,
          guardrails: body.guardrails,
          maxActions: body.maxActions,
          timeoutSec: body.timeoutSec,
          config: merged,
        });
        sendJson(res, 200, { ok: true, session, config: toPublicSkyDiveConfig(merged) });
        return;
      }

      if (pathname === '/api/skydive/steer' && req.method === 'POST') {
        const body = await readJsonBody<{ text?: string }>(req);
        if (!body.text?.trim()) {
          sendJson(res, 400, { ok: false, error: 'text is required.' });
          return;
        }
        const accepted = skydiveEngine.steer(body.text);
        sendJson(res, accepted ? 200 : 409, {
          ok: accepted,
          session: skydiveEngine.getSnapshot(),
          ...(accepted ? {} : { error: 'SkyDive session is not running.' }),
        });
        return;
      }

      if (pathname === '/api/skydive/pause' && req.method === 'POST') {
        const body = await readJsonBody<{ reason?: string }>(req);
        sendJson(res, 200, { ok: true, session: skydiveEngine.pause(body.reason) });
        return;
      }

      if (pathname === '/api/skydive/resume' && req.method === 'POST') {
        sendJson(res, 200, { ok: true, session: skydiveEngine.resume() });
        return;
      }

      if (pathname === '/api/skydive/stop' && req.method === 'POST') {
        const { sessionId } = await readJsonBody<{ sessionId?: string }>(req);
        if (sessionId && sessionId !== skydiveEngine.getSnapshot().sessionId) {
          sendJson(res, 409, { ok: false, error: 'SkyDive session replaced.' });
          return;
        }
        sendJson(res, 200, { ok: true, session: skydiveEngine.stop() });
        return;
      }

      if (pathname === '/api/setup/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, jobs: setupRunner.listJobs() });
        return;
      }

      if (pathname === '/api/setup/action' && req.method === 'POST') {
        const body = await readJsonBody<{
          action?: SetupActionId;
          platform?: Platform;
          deviceId?: string;
        }>(req);
        if (!body.action || !SETUP_ALLOWED_ACTIONS.includes(body.action)) {
          sendJson(res, 400, { ok: false, error: 'Unsupported setup action.' });
          return;
        }
        const job = setupRunner.launch(body.action, body.platform, body.deviceId);
        sendJson(res, 202, { ok: true, job });
        return;
      }

      if (pathname === '/api/status') {
        const state = pruneDeadProcesses(readState());
        const proj = resolveProject();
        const iosDiag = options.drivers
          ? (options.drivers.get('ios') as unknown as { getDiagnostics?: () => unknown }).getDiagnostics?.() ?? null
          : null;
        sendJson(res, 200, {
          ok: true,
          projectConfigPath: proj.path,
          projectName: proj.config.projectName ?? null,
          defaultPlatform: proj.config.defaultPlatform ?? null,
          localConfig: maskLocalConfigForClient(readLocalConfig()),
          scenarios: proj.config.scenarios ?? [],
          upstreams: {
            ios: Boolean(upstreams.ios),
            iosUrl: upstreams.ios ? ['http:', '', `${upstreams.ios.host}:${upstreams.ios.port}`].join('/') : null,
            android: Boolean(upstreams.android),
          },
          lastPerf: state.lastPerf ?? {},
          diagnostics: {
            stream: {
              mode: streamDiag.mode,
              activeStreams: Array.from(activeStreams.values()).reduce((sum, h) => sum + h.subscribers.size, 0),
              fps: streamDiag.fps,
              framesTotal: streamDiag.framesTotal,
              droppedFrames: streamDiag.droppedFrames,
              lastFrameBytes: streamDiag.lastFrameBytes,
              lastFrameAt: streamDiag.lastFrameAt,
              lastError: streamDiag.lastError,
            },
            ios: iosDiag,
          },
        });
        return;
      }

      if (pathname === '/api/devices' && options.drivers) {
        const results = await Promise.allSettled(
          options.drivers.listPlatforms().map((p) => options.drivers!.get(p).listDevices()),
        );
        const devices = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/api/stream' && options.drivers) {
        const platform = url.searchParams.get('platform') as Platform | null;
        const deviceId = url.searchParams.get('device');
        if ((platform !== 'ios' && platform !== 'watchos' && platform !== 'android') || !deviceId) {
          sendJson(res, 400, { ok: false, error: 'Live MJPEG stream requires a simulator and device.' });
          return;
        }
        const streamKey = `${platform}:${deviceId}`;
        let hub = activeStreams.get(streamKey);

        if (!hub) {
          const driver = options.drivers.get(platform) as unknown as {
            previewPng?: (id: string) => Promise<Buffer>;
            observePreviewFrame?: (id: string, frame: Buffer) => void;
            startMjpegStream?: (id: string, fps?: number) => Promise<ReturnType<typeof spawn> | null>;
          };
          const proc = driver.startMjpegStream ? await driver.startMjpegStream(deviceId, 45) : null;
          if (!proc || !proc.stdout) {
            sendJson(res, 503, { ok: false, error: 'Live MJPEG stream unavailable.' });
            return;
          }

          // A tab can disappear while ADB negotiates the capture size.
          if (res.destroyed || activeStreams.has(streamKey)) {
            proc.kill('SIGTERM');
            if (!res.destroyed) activeStreams.get(streamKey)?.attach(req, res);
            return;
          }
          let closed = false;
          let lastSentAt = 0;
          let buf: Buffer = Buffer.alloc(0);
          const SOI = Buffer.from([0xff, 0xd8]);
          const EOI = Buffer.from([0xff, 0xd9]);
          const CRLF = Buffer.from('\r\n');

          const writeFrameToSub = (
            sub: { res: ServerResponse; headersSent: boolean; startupTimer?: ReturnType<typeof setTimeout> },
            frame: Buffer,
          ) => {
            if (sub.res.writableEnded || sub.res.destroyed) return;
            const firstFrame = !sub.headersSent;
            if (firstFrame) {
              if (sub.startupTimer) {
                clearTimeout(sub.startupTimer);
                sub.startupTimer = undefined;
              }
              sub.headersSent = true;
              sub.res.writeHead(200, {
                'content-type': 'multipart/x-mixed-replace; boundary=frame',
                'cache-control': 'no-store, no-cache, must-revalidate',
                connection: 'keep-alive',
              });
            } else if (sub.res.writableNeedDrain) {
              streamDiag.droppedFrames += 1;
              return;
            }
            const header = Buffer.from(
              `--frame\r\nContent-Type: image/${frame[0] === 0x89 ? 'png' : 'jpeg'}\r\nContent-Length: ${frame.length}\r\n\r\n`,
            );
            try {
              sub.res.write(Buffer.concat([header, frame, CRLF]));
              // Multipart image decoders may wait for the next header to display a still.
              if (platform === 'android' && firstFrame) {
                setTimeout(() => {
                  if (!closed && !sub.res.destroyed && !sub.res.writableEnded && createdHub.lastFrame === frame) {
                    sub.res.write(Buffer.concat([header, frame, CRLF]));
                  }
                }, 80);
              }
            } catch {
              // Subscriber disconnected mid-write
            }
          };

          const createdHub: DeviceStreamHub = {
            deviceId,
            subscribers: new Set(),
            lastFrame: null,
            graceTimer: null,
            stop() {
              if (closed) return;
              closed = true;
              if (createdHub.graceTimer) {
                clearTimeout(createdHub.graceTimer);
                createdHub.graceTimer = null;
              }
              if (activeStreams.get(streamKey) === createdHub) {
                activeStreams.delete(streamKey);
              }
              for (const sub of Array.from(createdHub.subscribers)) {
                if (sub.startupTimer) clearTimeout(sub.startupTimer);
                if (!sub.headersSent && !sub.res.writableEnded) {
                  sendJson(sub.res, 503, { ok: false, error: 'MJPEG stream stopped.' });
                } else if (!sub.res.writableEnded) {
                  sub.res.end();
                }
              }
              createdHub.subscribers.clear();
              try { proc.kill('SIGTERM'); } catch {}
            },
            attach(clientReq, clientRes) {
              clientRes.socket?.setNoDelay(true);
              if (createdHub.graceTimer) {
                clearTimeout(createdHub.graceTimer);
                createdHub.graceTimer = null;
              }
              const sub: { res: ServerResponse; headersSent: boolean; startupTimer?: ReturnType<typeof setTimeout> } = {
                res: clientRes,
                headersSent: false,
              };
              createdHub.subscribers.add(sub);

              const detach = () => {
                if (sub.startupTimer) {
                  clearTimeout(sub.startupTimer);
                  sub.startupTimer = undefined;
                }
                createdHub.subscribers.delete(sub);
                if (!clientRes.writableEnded) clientRes.end();
                if (createdHub.subscribers.size === 0 && !closed) {
                  // Keep encoder warm briefly so fast page refreshes reconnect instantaneously
                  createdHub.graceTimer = setTimeout(() => {
                    if (createdHub.subscribers.size === 0) createdHub.stop();
                  }, 1500);
                }
              };
              clientReq.on('close', detach);

              if (createdHub.lastFrame) {
                writeFrameToSub(sub, createdHub.lastFrame);
              } else {
                sub.startupTimer = setTimeout(() => {
                  if (!sub.headersSent && !clientRes.writableEnded) {
                    sendJson(clientRes, 504, { ok: false, error: 'MJPEG stream timed out waiting for first frame.' });
                    detach();
                  }
                }, 4000);
              }
            },
          };

          activeStreams.set(streamKey, createdHub);
          hub = createdHub;

          // A static Android screen may not produce a second AVC frame for the decoder.
          // Seed the preview without waiting for input, and never overwrite newer video.
          const seed = driver.previewPng;
          if (seed) {
            setTimeout(() => {
              if (closed || createdHub.lastFrame || !createdHub.subscribers.size) return;
              void seed.call(driver, deviceId).then((frame) => {
                if (closed || createdHub.lastFrame) return;
                createdHub.lastFrame = frame;
                for (const sub of createdHub.subscribers) writeFrameToSub(sub, frame);
              }).catch(() => {}); // Existing first-frame timeout handles capture failure.
            }, 300);
          }

          proc.stdout.on('data', (chunk: Buffer) => {
            if (closed) return;
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
            let latestFrame: Buffer | null = null;
            let parsedInChunk = 0;
            while (true) {
              const start = buf.indexOf(SOI);
              if (start < 0) { buf = Buffer.alloc(0); break; }
              if (start > 0) buf = buf.subarray(start);
              const end = buf.indexOf(EOI, 2);
              if (end < 0) break;
              latestFrame = buf.subarray(0, end + 2);
              buf = buf.subarray(end + 2);
              parsedInChunk += 1;
            }
            if (!latestFrame) return;
            if (parsedInChunk > 1) streamDiag.droppedFrames += parsedInChunk - 1;
            const now = Date.now();
            if (createdHub.lastFrame && now - lastSentAt < 14) {
              streamDiag.droppedFrames += 1;
              return;
            }
            driver.observePreviewFrame?.(deviceId, latestFrame);
            createdHub.lastFrame = latestFrame;
            lastSentAt = now;
            streamDiag.mode = 'mjpeg';
            streamDiag.lastError = null;
            streamDiag.framesTotal += 1;
            streamDiag.lastFrameBytes = latestFrame.length;
            streamDiag.lastFrameAt = new Date().toISOString();
            streamDiag._windowFrames += 1;
            const elapsedMs = now - streamDiag._windowStart;
            if (elapsedMs >= 1000) {
              streamDiag.fps = Math.round((streamDiag._windowFrames * 1000) / elapsedMs);
              streamDiag._windowFrames = 0;
              streamDiag._windowStart = now;
            }
            for (const sub of Array.from(createdHub.subscribers)) {
              writeFrameToSub(sub, latestFrame);
            }
          });

          proc.on('exit', () => {
            if (!closed) {
              streamDiag.lastError = 'MJPEG stream exited';
              createdHub.stop();
            }
          });
          proc.on('error', (err) => {
            if (!closed) {
              streamDiag.lastError = `MJPEG stream error: ${err.message}`;
              createdHub.stop();
            }
          });
        }

        hub.attach(req, res);
        return;
      }

      if (pathname === '/api/snapshot' && options.drivers) {
        const platform = url.searchParams.get('platform') as Platform | null;
        const deviceId = url.searchParams.get('device');
        const useJpeg = platform === 'ios' && url.searchParams.get('format') === 'jpeg';
        if (!platform || !deviceId || (platform !== 'ios' && platform !== 'watchos' && platform !== 'android')) {
          sendJson(res, 400, { ok: false, error: 'Missing platform or device query parameter.' });
          return;
        }
        const driver = options.drivers.get(platform);
        if (useJpeg && url.searchParams.get('preview') === '1' && driver.previewJpeg) {
          const frame = await driver.previewJpeg(deviceId);
          if (frame) {
            res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
            res.end(frame);
            return;
          }
        }
        const ext = useJpeg ? 'jpg' : 'png';
        const shotPath = join(getArtifactsDir(), `hub-live-${platform}-${deviceId.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`);
        await driver.takeScreenshot(deviceId, shotPath);
        const buf = readFileSync(shotPath);
        res.writeHead(200, {
          'content-type': useJpeg ? 'image/jpeg' : 'image/png',
          'cache-control': 'no-store',
        });
        res.end(buf);
        return;
      }

      if (pathname === '/api/serve-sim/ensure' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{ deviceId?: string }>(req);
        if (!body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'deviceId is required.' });
          return;
        }
        const iosDriver = options.drivers.get('ios') as unknown as {
          ensureServeSim?: (id: string) => Promise<{ host: string; port: number; url: string } | null>;
        };
        const endpoint = iosDriver.ensureServeSim ? await iosDriver.ensureServeSim(body.deviceId) : null;
        if (endpoint) {
          upstreams.ios = { host: endpoint.host, port: endpoint.port };
          sendJson(res, 200, { ok: true, available: true, url: endpoint.url, port: endpoint.port });
        } else {
          sendJson(res, 200, { ok: true, available: false });
        }
        return;
      }

      if (pathname === '/api/touch' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{
          platform?: Platform;
          deviceId?: string;
          phase?: 'down' | 'move' | 'up' | 'cancel';
          x?: number;
          y?: number;
        }>(req);
        if (
          (body.platform !== 'ios' && body.platform !== 'watchos' && body.platform !== 'android') ||
          !body.deviceId ||
          !body.phase || !['down', 'move', 'up', 'cancel'].includes(body.phase) ||
          typeof body.x !== 'number' ||
          typeof body.y !== 'number'
        ) {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, phase, x, and y are required.' });
          return;
        }
        const driver = options.drivers.get(body.platform) as unknown as {
          sendTouch?: (id: string, phase: 'down' | 'move' | 'up' | 'cancel', pt: { x: number; y: number }) => Promise<boolean>;
        };
        const ok = driver.sendTouch ? await driver.sendTouch(body.deviceId, body.phase, { x: body.x, y: body.y }) : false;
        sendJson(res, ok ? 200 : 503, ok ? { ok: true } : { ok: false, error: 'Live touch unavailable.' });
        return;
      }

      if (pathname === '/api/tap' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{ platform?: Platform; deviceId?: string; x?: number; y?: number }>(req);
        if (!body.platform || !body.deviceId || typeof body.x !== 'number' || typeof body.y !== 'number') {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, x, and y are required.' });
          return;
        }
        await options.drivers.get(body.platform).tapPoint(body.deviceId, { x: body.x, y: body.y });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/swipe' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{
          platform?: Platform;
          deviceId?: string;
          from?: { x: number; y: number };
          to?: { x: number; y: number };
          durationMs?: number;
        }>(req);
        if (
          !body.platform ||
          !body.deviceId ||
          !body.from ||
          !body.to ||
          typeof body.from.x !== 'number' ||
          typeof body.from.y !== 'number' ||
          typeof body.to.x !== 'number' ||
          typeof body.to.y !== 'number'
        ) {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, from, and to are required.' });
          return;
        }
        const driver = options.drivers.get(body.platform);
        const isIosBottomHomeSwipe =
          body.platform === 'ios' &&
          body.from.y >= 0.94 &&
          body.from.y - body.to.y >= 0.14 &&
          Math.abs(body.to.x - body.from.x) < 0.25;
        if (isIosBottomHomeSwipe) {
          await driver.pressKey(body.deviceId, 'home');
        } else {
          await driver.swipe(body.deviceId, {
            from: body.from,
            to: body.to,
            durationMs: body.durationMs ?? 280,
          });
        }
        sendJson(res, 200, { ok: true, homeGesture: isIosBottomHomeSwipe });
        return;
      }

      if (pathname === '/api/duo/posture' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{ deviceId?: string }>(req);
        if (!body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'deviceId is required.' });
          return;
        }
        const iosDriver = options.drivers.get('ios') as unknown as {
          toggleDuoPosture?: (
            id: string,
          ) => Promise<{ ok: boolean; toggled: boolean; detail: string; openedSimulator?: boolean }>;
        };
        const result = iosDriver.toggleDuoPosture
          ? await iosDriver.toggleDuoPosture(body.deviceId)
          : { ok: false, toggled: false, detail: 'Duo posture toggle unavailable.' };
        sendJson(res, result.ok ? 200 : 202, result);
        return;
      }

      if (pathname === '/api/key' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{
          platform?: Platform;
          deviceId?: string;
          key?: MobileKey;
          appearance?: AppearanceMode;
        }>(req);
        if (!body.platform || !body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'platform and deviceId are required.' });
          return;
        }
        const detail = await options.drivers.get(body.platform).pressKey(body.deviceId, body.key, body.appearance);
        sendJson(res, 200, { ok: true, detail });
        return;
      }

      if (pathname === '/api/scenario' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody<{ platform?: Platform; deviceId?: string; deepLink?: string }>(req);
        if (!body.platform || !body.deviceId || !body.deepLink) {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, and deepLink are required.' });
          return;
        }
        const result = await options.drivers.get(body.platform).appAction(body.deviceId, {
          action: 'open_url',
          target: body.deepLink,
        });
        sendJson(res, 200, { ok: true, result });
        return;
      }

      if (pathname === '/' || pathname === '/index.html') {
        const html = readFileSync(uiHtmlPath, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(html);
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    if (url.pathname === '/ios' || url.pathname.startsWith('/ios/')) {
      const upstream = upstreams.ios;
      if (!upstream) {
        socket.destroy();
        return;
      }
      const stripped = url.pathname.slice('/ios'.length) || '/';
      proxyWebSocket(req, socket as Socket, head, upstream, `${stripped}${url.search}`);
      return;
    }
    if (url.pathname === '/android' || url.pathname.startsWith('/android/')) {
      const upstream = upstreams.android;
      if (!upstream) {
        socket.destroy();
        return;
      }
      const stripped = url.pathname.slice('/android'.length) || '/';
      proxyWebSocket(req, socket as Socket, head, upstream, `${stripped}${url.search}`);
      return;
    }
    socket.destroy();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const baseUrl = `http://${host}:${actualPort}`;

  const state = pruneDeadProcesses(readState());
  state.hub = {
    pid: process.pid,
    port: actualPort,
    host,
    startedAt: new Date().toISOString(),
  };
  writeState(state);

  return {
    host,
    port: actualPort,
    baseUrl,
    server,
    setUpstream(platform, target) {
      if (target) upstreams[platform] = target;
      else delete upstreams[platform];
    },
    setProjectRoot(nextRoot) {
      projectRoot = nextRoot;
    },
    async close() {
      skydiveEngine.stop();
      for (const hub of Array.from(activeStreams.values())) {
        try { hub.stop(); } catch {}
      }
      activeStreams.clear();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      const current = pruneDeadProcesses(readState());
      if (current.hub?.pid === process.pid) {
        current.hub = undefined;
        writeState(current);
      }
    },
  };
}

export interface HubHealthInfo {
  ok: boolean;
  apiVersion: number;
  pid?: number;
}

export async function getHubHealth(
  host = DEFAULT_HUB_HOST,
  port = DEFAULT_HUB_PORT,
): Promise<HubHealthInfo | null> {
  try {
    const res = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as Partial<HubHealthInfo>;
    return {
      ok: Boolean(data.ok ?? true),
      apiVersion: typeof data.apiVersion === 'number' ? data.apiVersion : 1,
      pid: typeof data.pid === 'number' ? data.pid : undefined,
    };
  } catch {
    return null;
  }
}

export async function checkHubHealth(host = DEFAULT_HUB_HOST, port = DEFAULT_HUB_PORT): Promise<boolean> {
  const info = await getHubHealth(host, port);
  return Boolean(info?.ok);
}

export function stopManagedPreviewProcesses(options: {
  platform?: Platform;
  deviceId?: string;
  all?: boolean;
}): { stoppedPids: number[]; remainingStreams: number; hubStopped: boolean } {
  const state = pruneDeadProcesses(readState());
  const stoppedPids: number[] = [];
  let hubStopped = false;

  if (options.all || (!options.platform && !options.deviceId)) {
    for (const [key, proc] of Object.entries(state.streams)) {
      if (stopPid(proc.pid)) stoppedPids.push(proc.pid);
      delete state.streams[key];
    }
    if (state.hub) {
      if (state.hub.pid !== process.pid && stopPid(state.hub.pid)) {
        stoppedPids.push(state.hub.pid);
      }
      state.hub = undefined;
      hubStopped = true;
    }
  } else {
    const prefix = options.deviceId
      ? `${options.platform ?? ''}:${options.deviceId}`
      : `${options.platform}:`;
    for (const [key, proc] of Object.entries(state.streams)) {
      if (key === prefix || key.startsWith(prefix)) {
        if (stopPid(proc.pid)) stoppedPids.push(proc.pid);
        delete state.streams[key];
      }
    }
  }

  writeState(state);
  return {
    stoppedPids,
    remainingStreams: Object.keys(state.streams).length,
    hubStopped,
  };
}
