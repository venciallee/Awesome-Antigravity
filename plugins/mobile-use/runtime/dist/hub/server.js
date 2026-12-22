import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
                       
              
                      
} from 'node:http';
import { connect as netConnect,             } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../cli/doctor.js';
import {
  SETUP_ALLOWED_ACTIONS,
  SetupRunner,
                     
} from '../cli/setup.js';
import { loadProjectConfig,                             } from '../config/project.js';
import {
  isProcessAlive,
  getLocalConfigFilePath,
  pruneDeadProcesses,
  readLocalConfig,
  readState,
  stopPid,
  writeLocalConfig,
  writeState,
                            
} from '../config/state.js';
                                                             
                                                                               
import { probeSkyDiveModel } from '../skydive/providers.js';
import { SkyDiveEngine } from '../skydive/engine.js';
                                                               
import { CredentialError, HubCredentials,                              } from '../skydive/credentials.js';
import { reapOrphanIdbCompanions, sampleResources } from './resources.js';
import { sleep } from '../utils/exec.js';
import { buildRuntimeEnv } from '../utils/exec.js';
import {
  attachMjpegHttpStream,
  serveSnapshotHttp,
  SharedStreamHub,
} from './stream-hub.js';
import {
  LocalWebRtcManager,
  validateLocalSignalingRequest,
} from './webrtc.js';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 20;

function maskLocalConfigForClient(cfg                      , skydive                     ) {
  return {
    executionMode: cfg.executionMode ?? 'auto',
    preferredPlatform: cfg.preferredPlatform,
    androidSdkRoot: cfg.androidSdkRoot,
    androidAvdHome: cfg.androidAvdHome,
    xcodeDeveloperDir: cfg.xcodeDeveloperDir,
    skydive,
  };
}

                                    
                      
                
                
                           
                      
                       
                                                                        
                                                                                               
                                 
                                                                                        
                        
                                                                                                 
                        
                                                                                                         
                          
                              
 

                                   
               
               
                  
                 
                                                                                            
                                             
                                                            
                         
 

function sendJson(res                , status        , body         )       {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody   (req                 )             {
  const chunks           = [];
  for await (const chunk of req) chunks.push(chunk          );
  const raw = Buffer.concat(chunks).toString('utf8');
  return (raw ? JSON.parse(raw) : {})     ;
}

function proxyHttp(
  req                 ,
  res                ,
  upstream                                ,
  strippedPath        ,
)       {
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
  req                 ,
  clientSocket        ,
  head        ,
  upstream                                ,
  strippedPath        ,
)       {
  const upstreamSocket = netConnect(upstream.port, upstream.host, () => {
    const headers           = [];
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

export async function startPreviewHub(options                    = {})                            {
  // Enforce loopback-only binding for security
  const host = DEFAULT_HUB_HOST;
  const port = options.port ?? Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  let listeningPort = port;
  const upstreams                                                            = {
    ...(options.upstreams ?? {}),
  };
  let projectRoot = options.projectRoot;
  const setupRunner = options.setup ?? new SetupRunner(options.drivers);
  const streamHub = new SharedStreamHub(options.drivers);
  const webrtcManager = new LocalWebRtcManager(streamHub);
  const skydiveEngine = new SkyDiveEngine({ drivers: options.drivers, streamHub });
  const credentials = new HubCredentials(options.keyStore);
  const publicSettings = async (cfg                      ) =>
    maskLocalConfigForClient(cfg, await credentials.status());
  const maintenanceDiag = {
    lastSweepAt: null                 ,
    reapedIdleHelpers: 0,
    reapedOrphanCompanions: 0,
  };
  let lastActivityAt = Date.now();
  let sweeping = false;

  const runMaintenanceSweep = async ()                => {
    if (sweeping || !options.drivers) return;
    sweeping = true;
    try {
      const activeByPlatform = new Map                       ();
      const activeKeys = streamHub.getActiveStreamKeys();
      for (const key of activeKeys) {
        const sep = key.indexOf(':');
        if (sep <= 0) continue;
        const p = key.slice(0, sep)            ;
        const id = key.slice(sep + 1);
        if (!activeByPlatform.has(p)) activeByPlatform.set(p, new Set());
        activeByPlatform.get(p) .add(id);
      }
      const sd = skydiveEngine.getSnapshot();
      if (sd.status === 'running' || sd.status === 'connecting' || sd.status === 'paused') {
        if (sd.platform && sd.deviceId) {
          if (!activeByPlatform.has(sd.platform)) activeByPlatform.set(sd.platform, new Set());
          activeByPlatform.get(sd.platform) .add(sd.deviceId);
        }
        lastActivityAt = Date.now();
      }
      if (activeKeys.length > 0 || eventClients > 0) {
        lastActivityAt = Date.now();
      }

      const bootedAppleIds = new Set        ();
      const bootedByPlatform = new Map                       ();
      const platforms = options.drivers.listPlatforms();
      const shouldQueryDevices =
        Boolean(options.reapOrphans) ||
        platforms.some((p) => typeof options.drivers .get(p).reapIdleHelpers === 'function');
      if (shouldQueryDevices) {
        await Promise.all(
          platforms.map(async (p) => {
            try {
              const list = await options.drivers .get(p).listDevices();
              const booted = new Set(list.filter((d) => d.state === 'booted').map((d) => d.id));
              bootedByPlatform.set(p, booted);
              if (p === 'ios' || p === 'watchos') {
                for (const id of booted) bootedAppleIds.add(id);
              }
            } catch {
              // Ignore transient device enumeration failures
            }
          }),
        );
      }

      const helperIdleMs = options.helperIdleMs ?? 5 * 60_000;
      for (const p of platforms) {
        const driver = options.drivers.get(p);
        if (typeof driver.reapIdleHelpers === 'function') {
          const res = driver.reapIdleHelpers(
            helperIdleMs,
            activeByPlatform.get(p) ?? new Set(),
            bootedByPlatform.get(p),
          );
          maintenanceDiag.reapedIdleHelpers += res.reapedDevices.length;
        }
      }

      if (options.reapOrphans) {
        const reaped = await reapOrphanIdbCompanions(bootedAppleIds);
        maintenanceDiag.reapedOrphanCompanions += reaped.length;
      }

      maintenanceDiag.lastSweepAt = new Date().toISOString();

      if (
        options.idleShutdownMs &&
        options.idleShutdownMs > 0 &&
        streamHub.getActiveStreamCount() === 0 &&
        eventClients === 0 &&
        sd.status !== 'running' &&
        sd.status !== 'connecting' &&
        sd.status !== 'paused' &&
        Date.now() - lastActivityAt >= options.idleShutdownMs
      ) {
        options.onIdleShutdown?.();
      }
    } finally {
      sweeping = false;
    }
  };

  const uiHtmlPath = join(dirname(fileURLToPath(import.meta.url)), 'ui', 'index.html');

  const resolveProject = ()                                                          => {
    try {
      return loadProjectConfig(projectRoot);
    } catch {
      return { path: null, config: {} };
    }
  };

  // Leave a connection available for navigation, snapshots and controls even
  // when embedded browsers keep every background view marked visible.
  let videoClients = 0;
  let eventClients = 0;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      if (pathname !== '/api/health') lastActivityAt = Date.now();
      const authority = req.headers.host;
      if (pathname.startsWith('/api/') &&
          (authority !== host + ':' + actualPort && authority !== 'localhost:' + actualPort ||
           req.headers.origin && req.headers.origin !== 'http://' + authority ||
           req.headers['sec-fetch-site'] === 'cross-site')) {
        sendJson(res, 403, { ok: false, error: 'Local requests only.' });
        return;
      }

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
          // Force-stop active MJPEG/WebRTC streams & managed processes so server.close() completes immediately
          skydiveEngine.dispose();
          webrtcManager.close();
          streamHub.close();
          options.drivers?.disposeAll();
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
        const platform = (url.searchParams.get('platform')                           ) ?? 'all';
        const report = await runDoctor(platform);
        sendJson(res, 200, { ok: true, report });
        return;
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const env = buildRuntimeEnv();
        sendJson(res, 200, {
          ok: true,
          configPath: getLocalConfigFilePath(),
          config: await publicSettings(readLocalConfig()),
          effectiveEnv: {
            ANDROID_HOME: env.ANDROID_HOME ?? null,
            ANDROID_AVD_HOME: env.ANDROID_AVD_HOME ?? null,
            DEVELOPER_DIR: env.DEVELOPER_DIR ?? null,
          },
        });
        return;
      }

      if (pathname === '/api/config' && req.method === 'POST') {
        const body = await readJsonBody                      (req);
        if (body.skydive?.apiKey !== undefined) {
          sendJson(res, 400, { ok: false, error: 'Use the dedicated credential endpoint.' });
          return;
        }
        const { skydive, ...settings } = body;
        if (skydive) await credentials.save(skydive);
        const saved = writeLocalConfig(settings);
        sendJson(res, 200, { ok: true, config: await publicSettings(saved) });
        return;
      }

      if (pathname === '/api/skydive/status' && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          session: skydiveEngine.getSnapshot(),
          config: await credentials.status(),
        });
        return;
      }

      if (pathname === '/api/skydive/events' && req.method === 'GET') {
        if (eventClients >= 1) {
          res.writeHead(204);
          res.end();
          return;
        }
        eventClients++;
        res.once('close', () => { eventClients--; });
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

      if (pathname === '/api/skydive/credential-status' && req.method === 'POST') {
        const patch = await readJsonBody          (req);
        sendJson(res, 200, { ok: true, config: await credentials.status(patch) });
        return;
      }

      if (pathname === '/api/skydive/probe' && req.method === 'POST') {
        const patch = await readJsonBody          (req);
        const config = await credentials.resolve(patch);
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
        const body = await readJsonBody          (req);
        if (body.clearApiKey && ['connecting', 'running', 'paused'].includes(skydiveEngine.getSnapshot().status)) {
          sendJson(res, 409, { ok: false, error: 'Stop the active task before deleting a credential.' });
          return;
        }
        sendJson(res, 200, { ok: true, config: await credentials.save(body) });
        return;
      }

      if (pathname === '/api/skydive/start' && req.method === 'POST') {
        const body = await readJsonBody  
                              
                            
                        
                           
                                 
                                
                              
                              
                            
          (req);
        if (!body.platform || !body.deviceId || !body.goal?.trim()) {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, and goal are required.' });
          return;
        }
        const merged = await credentials.resolve(body.config);
        if (!merged.apiKey) {
          sendJson(res, 400, { ok: false, error: 'This endpoint needs its own API key. For keyless tests use MCP agent mode.' });
          return;
        }
        if (['connecting', 'running', 'paused'].includes(skydiveEngine.getSnapshot().status)) {
          sendJson(res, 409, { ok: false, error: 'Stop the active SkyDive session first.' });
          return;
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
        sendJson(res, 200, { ok: true, session, config: await credentials.status(body.config) });
        return;
      }

      if (pathname === '/api/skydive/steer' && req.method === 'POST') {
        const body = await readJsonBody                   (req);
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
        const body = await readJsonBody                     (req);
        sendJson(res, 200, { ok: true, session: skydiveEngine.pause(body.reason) });
        return;
      }

      if (pathname === '/api/skydive/resume' && req.method === 'POST') {
        sendJson(res, 200, { ok: true, session: skydiveEngine.resume() });
        return;
      }

      if (pathname === '/api/skydive/stop' && req.method === 'POST') {
        const { sessionId } = await readJsonBody                        (req);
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
        const body = await readJsonBody  
                                 
                              
                            
          (req);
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
          ? (options.drivers.get('ios')                                                 ).getDiagnostics?.() ?? null
          : null;
        sendJson(res, 200, {
          ok: true,
          projectConfigPath: proj.path,
          projectName: proj.config.projectName ?? null,
          defaultPlatform: proj.config.defaultPlatform ?? null,
          localConfig: await publicSettings(readLocalConfig()),
          scenarios: proj.config.scenarios ?? [],
          upstreams: {
            ios: Boolean(upstreams.ios),
            iosUrl: upstreams.ios ? ['http:', '', `${upstreams.ios.host}:${upstreams.ios.port}`].join('/') : null,
            android: Boolean(upstreams.android),
          },
          lastPerf: state.lastPerf ?? {},
          diagnostics: {
            stream: streamHub.getDiagnostics(),
            webrtc: webrtcManager.getDiagnostics(),
            ios: iosDiag,
            maintenance: maintenanceDiag,
          },
        });
        return;
      }

      if (pathname === '/api/simulators/shutdown' && options.drivers) {
        if (req.method !== 'POST' || req.headers.origin !== baseUrl || req.headers['x-mobile-use'] !== 'shutdown') {
          sendJson(res, 403, { ok: false });
          return;
        }
        const { platform, id } = await readJsonBody                                    (req);
        const driver = options.drivers.listPlatforms().includes(platform) && options.drivers.get(platform);
        const device = driver && (await driver.listDevices()).find(d =>
          d.platform === platform && d.id === id && d.isSimulator && d.state === 'booted');
        if (!driver || !driver.shutdownDevice || !device) {
          sendJson(res, 409, { ok: false });
          return;
        }
        const processes = (await sampleResources([device]))[0]?.usage?.processes;
        const session = skydiveEngine.getSnapshot();
        if (session.platform === platform && session.deviceId === id) skydiveEngine.stop();
        webrtcManager.stopDevice(platform, id);
        streamHub.stopDevice(platform, id);
        await driver.shutdownDevice(id);
        for (let i = 0; i < 12; i++) {
          const current = (await driver.listDevices()).find(d => d.id === id);
          if ((!current || current.state === 'shutdown') && !processes?.some(p => isProcessAlive(p.pid))) {
            sendJson(res, 200, { ok: true, processesVerified: Boolean(processes) });
            return;
          }
          await sleep(500);
        }
        sendJson(res, 504, { ok: false });
        return;
      }

      if ((pathname === '/api/simulators' || pathname === '/api/devices') && options.drivers) {
        const results = await Promise.allSettled(
          options.drivers.listPlatforms().map((p) => options.drivers .get(p).listDevices()),
        );
        const devices = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
        if (pathname === '/api/simulators') {
          sendJson(res, 200, { ok: true, devices: await sampleResources(devices),
            unavailable: options.drivers.listPlatforms().filter((_, i) => results[i]?.status === 'rejected') });
          return;
        }
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/api/stream' && options.drivers) {
        const platform = url.searchParams.get('platform')                   ;
        const deviceId = url.searchParams.get('device');
        if ((platform !== 'ios' && platform !== 'watchos' && platform !== 'android') || !deviceId) {
          sendJson(res, 400, { ok: false, error: 'Live MJPEG stream requires a simulator and device.' });
          return;
        }
        if (videoClients >= 4) {
          sendJson(res, 429, { ok: false, error: 'Preview streams busy. Use snapshot polling.' });
          return;
        }
        void skydiveEngine.warmUiTree(platform, deviceId);
        videoClients++;
        res.once('close', () => { videoClients--; });
        await attachMjpegHttpStream(streamHub, platform, deviceId, req, res);
        return;
      }

      if (pathname === '/api/webrtc/status' && req.method === 'GET') {
        const check = validateLocalSignalingRequest(req, listeningPort, { requireOrigin: false });
        if (!check.ok) {
          sendJson(res, check.status, { ok: false, error: check.error });
          return;
        }
        sendJson(res, 200, { ok: true, ...(await webrtcManager.getStatus()) });
        return;
      }

      if (pathname === '/api/webrtc/offer' && req.method === 'POST' && options.drivers) {
        const check = validateLocalSignalingRequest(req, listeningPort, { requireOrigin: true });
        if (!check.ok) {
          sendJson(res, check.status, { ok: false, error: check.error, fallback: 'mjpeg' });
          return;
        }
        const body = await readJsonBody  
                              
                            
                       
                         
                            
          (req);
        if (
          (body.platform !== 'ios' && body.platform !== 'watchos' && body.platform !== 'android') ||
          !body.deviceId ||
          !body.sdp
        ) {
          sendJson(res, 400, {
            ok: false,
            error: 'platform, deviceId, and sdp are required.',
            fallback: 'mjpeg',
          });
          return;
        }
        void skydiveEngine.warmUiTree(body.platform, body.deviceId);
        const result = await webrtcManager.createOfferAnswer({
          platform: body.platform,
          deviceId: body.deviceId,
          sdp: body.sdp,
          type: body.type ?? 'offer',
          clientId: body.clientId,
        });
        sendJson(res, result.ok ? 200 : result.status, result);
        return;
      }

      if (pathname === '/api/webrtc/close' && req.method === 'POST') {
        const check = validateLocalSignalingRequest(req, listeningPort, { requireOrigin: true });
        if (!check.ok) {
          sendJson(res, check.status, { ok: false, error: check.error });
          return;
        }
        const body = await readJsonBody                                           (req);
        let closed = false;
        if (body.sessionId) {
          closed = webrtcManager.closeSession(body.sessionId, 'Client closed') || closed;
        }
        if (body.clientId) {
          closed = webrtcManager.closeSessionsByClient(body.clientId, 'Client closed') > 0 || closed;
        }
        sendJson(res, 200, { ok: true, closed });
        return;
      }

      if (pathname === '/api/snapshot' && options.drivers) {
        const platform = url.searchParams.get('platform')                   ;
        const deviceId = url.searchParams.get('device');
        if (!platform || !deviceId || (platform !== 'ios' && platform !== 'watchos' && platform !== 'android')) {
          sendJson(res, 400, { ok: false, error: 'Missing platform or device query parameter.' });
          return;
        }
        await serveSnapshotHttp(streamHub, options.drivers, platform, deviceId, url, res);
        return;
      }

      if (pathname === '/api/serve-sim/ensure' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody                       (req);
        if (!body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'deviceId is required.' });
          return;
        }
        void skydiveEngine.warmUiTree('ios', body.deviceId);
        const iosDriver = options.drivers.get('ios')                
                                                                                                       
         ;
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
        const body = await readJsonBody  
                              
                            
                                                    
                     
                     
          (req);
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
        const driver = options.drivers.get(body.platform)                
                                                                                                                               
         ;
        const ok = driver.sendTouch ? await driver.sendTouch(body.deviceId, body.phase, { x: body.x, y: body.y }) : false;
        sendJson(res, ok ? 200 : 503, ok ? { ok: true } : { ok: false, error: 'Live touch unavailable.' });
        return;
      }

      if (pathname === '/api/tap' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody                                                                    (req);
        if (!body.platform || !body.deviceId || typeof body.x !== 'number' || typeof body.y !== 'number') {
          sendJson(res, 400, { ok: false, error: 'platform, deviceId, x, and y are required.' });
          return;
        }
        await options.drivers.get(body.platform).tapPoint(body.deviceId, { x: body.x, y: body.y });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/api/swipe' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody  
                              
                            
                                          
                                        
                              
          (req);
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
        const body = await readJsonBody                       (req);
        if (!body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'deviceId is required.' });
          return;
        }
        const iosDriver = options.drivers.get('ios')                
                              
                       
                                                                                                     
         ;
        const result = iosDriver.toggleDuoPosture
          ? await iosDriver.toggleDuoPosture(body.deviceId)
          : { ok: false, toggled: false, detail: 'Duo posture toggle unavailable.' };
        sendJson(res, result.ok ? 200 : 202, result);
        return;
      }

      if (pathname === '/api/key' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody  
                              
                            
                          
                                      
          (req);
        if (!body.platform || !body.deviceId) {
          sendJson(res, 400, { ok: false, error: 'platform and deviceId are required.' });
          return;
        }
        const detail = await options.drivers.get(body.platform).pressKey(body.deviceId, body.key, body.appearance);
        sendJson(res, 200, { ok: true, detail });
        return;
      }

      if (pathname === '/api/scenario' && req.method === 'POST' && options.drivers) {
        const body = await readJsonBody                                                               (req);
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
      const sensitive = req.url?.startsWith('/api/skydive') || req.url?.startsWith('/api/config');
      sendJson(res, error instanceof CredentialError ? 400 : 500, {
        ok: false,
        error: error instanceof CredentialError ? error.message :
          sensitive ? 'Unable to process settings. Check the model and Keychain.' :
          error instanceof Error ? error.message : String(error),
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
      proxyWebSocket(req, socket          , head, upstream, `${stripped}${url.search}`);
      return;
    }
    if (url.pathname === '/android' || url.pathname.startsWith('/android/')) {
      const upstream = upstreams.android;
      if (!upstream) {
        socket.destroy();
        return;
      }
      const stripped = url.pathname.slice('/android'.length) || '/';
      proxyWebSocket(req, socket          , head, upstream, `${stripped}${url.search}`);
      return;
    }
    socket.destroy();
  });

  await new Promise      ((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  listeningPort = actualPort;
  const baseUrl = `http://${host}:${actualPort}`;

  try {
    const state = pruneDeadProcesses(readState());
    state.hub = {
      pid: process.pid,
      port: actualPort,
      host,
      startedAt: new Date().toISOString(),
    };
    writeState(state);
  } catch (err) {
    server.close();
    throw err;
  }

  const maintenanceIntervalMs = options.maintenanceIntervalMs ?? 60_000;
  const maintenanceTimer =
    maintenanceIntervalMs > 0 && options.drivers
      ? setInterval(() => {
          void runMaintenanceSweep();
        }, maintenanceIntervalMs)
      : null;
  maintenanceTimer?.unref();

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
    stopDevice(platform, deviceId) {
      const stoppedWebRtc = webrtcManager.stopDevice(platform, deviceId) > 0;
      const stoppedStream = streamHub.stopDevice(platform, deviceId);
      return stoppedWebRtc || stoppedStream;
    },
    async close() {
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      credentials.clear();
      skydiveEngine.dispose();
      webrtcManager.close();
      streamHub.close();
      if (options.drivers) {
        for (const p of options.drivers.listPlatforms()) {
          try { options.drivers.get(p).reapIdleHelpers?.(0); } catch {}
        }
      }
      await new Promise      ((resolveClose) => server.close(() => resolveClose()));
      const current = pruneDeadProcesses(readState());
      if (current.hub?.pid === process.pid) {
        current.hub = undefined;
        writeState(current);
      }
    },
  };
}

                                
              
                     
               
 

export async function getHubHealth(
  host = DEFAULT_HUB_HOST,
  port = DEFAULT_HUB_PORT,
)                                {
  try {
    const res = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({})))                          ;
    return {
      ok: Boolean(data.ok ?? true),
      apiVersion: typeof data.apiVersion === 'number' ? data.apiVersion : 1,
      pid: typeof data.pid === 'number' ? data.pid : undefined,
    };
  } catch {
    return null;
  }
}

export async function checkHubHealth(host = DEFAULT_HUB_HOST, port = DEFAULT_HUB_PORT)                   {
  const info = await getHubHealth(host, port);
  return Boolean(info?.ok);
}

export function stopManagedPreviewProcesses(options   
                      
                    
                
 )                                                                           {
  const state = pruneDeadProcesses(readState());
  const stoppedPids           = [];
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
