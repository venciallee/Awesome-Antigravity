import { createServer,                                                        } from 'node:http';
                                       
import { finished,             } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetupRunner } from '../cli/setup.js';
import { loadProjectConfig,                             } from '../config/project.js';
                                                               
                                                             
                                                    
import { HubCredentials,               } from '../skydive/credentials.js';
import { SkyDiveEngine } from '../skydive/engine.js';
import { withAgentActivity } from '../drivers/activity.js';
import { AgentActivityFeed,                         } from './agent-activity.js';
import { isSameOriginRequest, isSignedRead, isUserRequest } from './access.js';
import { DEFAULT_HUB_HOST, HUB_API_VERSION, resolveHubPort } from './discovery.js';
import { SimulatorLifecycle } from './simulator-lifecycle.js';
import { simulatorKey,                     } from './simulator-probe.js';
import { InputQueue } from './input-queue.js';
import { runInputSteps } from './input-steps.js';
import { KeyHolds } from './key-holds.js';
import { WindowLeases } from './leases.js';
import { queuedDrivers } from './queued-drivers.js';
import { reapOrphanIdbCompanions } from './resources.js';
import { handleAdminRoutes } from './routes/admin-routes.js';
import {
  maskLocalConfigForClient,
  sendHubError,
  sendJson,
                       
                       
} from './routes/context.js';
import { handleDeviceRoutes } from './routes/device-routes.js';
import { handleInputRoutes } from './routes/input-routes.js';
import { handlePreviewRoutes, proxyWebSocket } from './routes/preview-routes.js';
import { handleSkyDiveRoutes } from './routes/skydive-routes.js';
import { handleWindowRoutes, isWindowRoute } from './routes/window-routes.js';
import { SharedStreamHub } from './stream-hub.js';
import { TouchGestures } from './touch-gestures.js';
import { VideoStreamHub } from './video-hub.js';
import { LocalWebRtcManager } from './webrtc.js';

/** How long input that is already running may delay a stop. */
const STOP_DRAIN_MS = 2000;
const MAX_IDLE_CHECK_MS = 15_000;

/** idle: nobody has used the Hub for a while. unused: the last window released it. The others make room for a new Hub. */
                                                                       

                                    
                      
                
                
                                                                                                          
                    
                           
                      
                       
                                                                        
                                                                                               
                                 
                                                                                        
                        
                           
                                  
                                                                                                 
                        
                                                                                                                   
                          
                                                       
                        
                                                                                                  
                                           
 

                                   
               
               
                  
                 
                                                                                            
                                                     
               
                         
 

const ROUTE_HANDLERS                             = [
  handleWindowRoutes,
  handlePreviewRoutes,
  handleAdminRoutes,
  handleSkyDiveRoutes,
  handleDeviceRoutes,
  handleInputRoutes,
];

/** What a browser loads to show the page. Hosts open the page from their own address, often in a frame. */
function isPageFile(pathname        )          {
  return ['/', '/index.html', '/favicon.ico'].includes(pathname) || pathname.startsWith('/ui/');
}

/** Windows find and recognize the Hub with /api/health before they use their key. Their own routes check it. */
function needsPageKey(pathname        )          {
  return pathname.startsWith('/api/') && pathname !== '/api/health' && !isWindowRoute(pathname);
}

function hasPageKey({ method, url, headers }                 , port        )          {
  const isRead = method === 'GET' || method === 'HEAD';
  return (isRead && isSignedRead(url ?? '', port)) || isUserRequest(headers.authorization, port);
}

export async function startPreviewHub(options                    = {})                            {
  // Enforce loopback-only binding for security
  const host = DEFAULT_HUB_HOST;
  const port = options.port ?? resolveHubPort();
  let actualPort = port;
  let baseUrl = `http://${host}:${port}`;
  const upstreams                                                            = {
    ...(options.upstreams ?? {}),
  };
  const inputQueue = new InputQueue();
  const keyHolds = new KeyHolds(inputQueue);
  const leases = new WindowLeases();
  const drivers = options.drivers && queuedDrivers(options.drivers, inputQueue);
  const streamHub = new SharedStreamHub(drivers);
  const webrtcManager = new LocalWebRtcManager(streamHub);
  const videoHub = new VideoStreamHub(drivers);
  const activityFeed = new AgentActivityFeed();
  const reportActivity = (activity                    ) => { activityFeed.publish(activity); };
  // Agents act through these drivers, people do not. SkyDive watches the screen all the time, so looks are left out.
  const agentDrivers = options.drivers && withAgentActivity(options.drivers, reportActivity, { observations: false });
  // The queue is outside, so an action is announced when its turn comes and not while it waits.
  const skydiveEngine = new SkyDiveEngine({ drivers: agentDrivers && queuedDrivers(agentDrivers, inputQueue), streamHub });
  skydiveEngine.subscribe((event) => {
    if (event.kind !== 'session') return;
    const { platform, deviceId, status } = skydiveEngine.getSnapshot();
    if (!platform || !deviceId) return;
    const active = status === 'running' || status === 'connecting';
    reportActivity({ platform, deviceId, id: 'skydive', action: active ? 'think' : 'done', state: 'start' });
  });
  const lifecycle                                 = options.drivers && new SimulatorLifecycle({
    drivers: options.drivers, idleMs: options.simulatorIdleMs, probe: options.simulatorProbe,
    busy: device => {
      if (starting || stopping || hasActiveSetup()) return 'setup';
      const key = simulatorKey(device);
      const session = skydiveEngine.getSnapshot();
      if (inputQueue.inUse(device.id) || leases.isWorking(device.platform, device.id) ||
          (session.platform === device.platform && session.deviceId === device.id &&
            ['running', 'connecting', 'paused'].includes(session.status))) return 'agent';
      if (streamHub.getActiveStreamKeys().includes(key) || videoHub.getActiveStreamKeys().includes(key)) return 'preview';
      return undefined;
    },
  });
  const setupRunner              = options.setup ?? new SetupRunner(options.drivers, lifecycle?.boot);
  inputQueue.onUse = id => lifecycle?.touch(id);
  activityFeed.subscribe(activity => lifecycle?.touch(activity.deviceId));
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
  let stopping = false;
  let starting = options.startClosed ?? false;
  let videoClients = 0;
  let eventClients = 0;

  const hubDir = dirname(fileURLToPath(import.meta.url));
  const uiDir = join(hubDir, 'ui');
  const uiHtmlPath = join(uiDir, 'index.html');

  const resolveProject = (windowId               )                                                          => {
    try {
      return loadProjectConfig(leases.projectRoot(windowId) ?? options.projectRoot);
    } catch {
      return { path: null, config: {} };
    }
  };

  const hasActiveSetup = ()          => Boolean(lifecycle?.working) || setupRunner.listJobs().some((job) => job.status === 'running');
  const hasActiveWork = ()          =>
    hasActiveSetup() || ['running', 'connecting', 'paused'].includes(skydiveEngine.getSnapshot().status);

  const isInUse = ()          =>
    lifecycle?.pending || leases.size > 0 || inputQueue.busy || videoClients > 0 || eventClients > 0 ||
    streamHub.getActiveStreamCount() > 0 || hasActiveWork();

  const stopWhenIdle = (idleMs        )       => {
    if (stopping) return;
    if (isInUse()) lastActivityAt = Date.now();
    if (Date.now() - lastActivityAt < idleMs) return;
    stopping = true;
    options.onStop?.('idle');
  };

  const stopAfter = (res                , reason               )       => {
    stopping = true;
    finished(res, () => {
      void inputQueue.drain(STOP_DRAIN_MS).then(() => options.onStop?.(reason));
    });
  };

  const runMaintenanceSweep = async ()                => {
    if (sweeping || !options.drivers) return;
    sweeping = true;
    try {
      const activeByPlatform = new Map                       ();
      const activeKeys = [...new Set([...streamHub.getActiveStreamKeys(), ...videoHub.getActiveStreamKeys()])];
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
      }

      const bootedAppleIds = new Set        ();
      const bootedByPlatform = new Map                       ();
      const platforms = options.drivers.listPlatforms();
      const shouldQueryDevices =
        Boolean(lifecycle?.pending) || Boolean(options.reapOrphans) ||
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

      if (!stopping && !starting) await lifecycle?.sweep(bootedByPlatform);
      maintenanceDiag.lastSweepAt = new Date().toISOString();
    } finally {
      sweeping = false;
    }
  };

  let routeCtx                  ;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      if (pathname !== '/api/health') lastActivityAt = Date.now();
      if (!isPageFile(pathname) && !isSameOriginRequest(req.headers, actualPort)) {
        sendJson(res, 403, { ok: false, error: 'Local requests only.' });
        return;
      }
      if (needsPageKey(pathname) && !hasPageKey(req, actualPort)) {
        sendJson(res, 403, {
          ok: false,
          code: 'PAGE_KEY_REQUIRED',
          error: 'This needs the key of a preview link. Open the preview again with mobile_ensure_preview. Restart windows that run an older version first.',
        });
        return;
      }
      if (stopping && pathname.startsWith('/api/')) {
        sendJson(res, 503, { ok: false, code: 'HUB_REPLACED', error: 'The Preview Hub is stopping.' });
        return;
      }

      for (const handler of ROUTE_HANDLERS) {
        if (await handler(req, res, url, routeCtx)) {
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
    } catch (error) {
      sendHubError(req, res, error);
    }
  });

  routeCtx = {
    host,
    port,
    basePort: options.basePort ?? port,
    apiVersion: HUB_API_VERSION,
    hubDir,
    uiDir,
    uiHtmlPath,
    server,
    drivers,
    lifecycle,
    inputQueue,
    leases,
    touches: new TouchGestures(inputQueue),
    setupRunner,
    streamHub,
    videoHub,
    activityFeed,
    webrtcManager,
    skydiveEngine,
    credentials,
    upstreams,
    maintenanceDiag,
    getActualPort: () => actualPort,
    getBaseUrl: () => baseUrl,
    resolveProject,
    publicSettings,
    runInput: async (platform, deviceId, steps, signal) => {
      if (!agentDrivers) throw new Error('This Preview Hub has no device drivers.');
      const driver = agentDrivers.get(platform);
      return inputQueue.run(deviceId, () => runInputSteps(driver, deviceId, steps), signal);
    },
    sendKeys: async (platform, input, signal) => {
      const driver = options.drivers?.get(platform);
      if (!driver?.sendKeys) return false;
      return keyHolds.handle(input, (events) => driver.sendKeys (input.deviceId, events), signal);
    },
    hasActiveSetup,
    hasActiveWork,
    canStop: Boolean(options.onStop),
    isStarting: () => starting,
    isStopping: () => stopping,
    stopAfter,
    getVideoClients: () => videoClients,
    incrementVideoClients: () => { videoClients++; },
    decrementVideoClients: () => { videoClients--; },
    getEventClients: () => eventClients,
    incrementEventClients: () => { eventClients++; },
    decrementEventClients: () => { eventClients--; },
  };

  const upgradedSockets = new Set        ();
  server.on('upgrade', (req, socket, head) => {
    upgradedSockets.add(socket);
    socket.once('close', () => upgradedSockets.delete(socket));
    let url     ;
    try {
      url = new URL(req.url ?? '/', `http://${host}:${port}`);
    } catch {
      // A target such as "//" is no URL. An error thrown here would end the Hub for all windows.
      socket.destroy();
      return;
    }
    if (!isSameOriginRequest(req.headers, actualPort)) {
      socket.on('error', () => socket.destroy());
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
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
  actualPort = typeof addr === 'object' && addr ? addr.port : port;
  baseUrl = `http://${host}:${actualPort}`;

  const maintenanceIntervalMs = options.maintenanceIntervalMs ?? 60_000;
  const maintenanceTimer =
    maintenanceIntervalMs > 0 && options.drivers
      ? setInterval(() => {
          void runMaintenanceSweep().catch(() => console.warn('Simulator maintenance did not complete.'));
        }, maintenanceIntervalMs)
      : null;
  maintenanceTimer?.unref();
  const idleMs = options.idleShutdownMs ?? 0;
  const idleTimer = idleMs > 0
    ? setInterval(() => stopWhenIdle(idleMs), Math.min(MAX_IDLE_CHECK_MS, Math.ceil(idleMs / 4)))
    : null;
  idleTimer?.unref();

  return {
    host,
    port: actualPort,
    baseUrl,
    server,
    setUpstream(platform, target) {
      if (target) upstreams[platform] = target;
      else delete upstreams[platform];
    },
    open() {
      starting = false;
    },
    async close() {
      stopping = true;
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      if (idleTimer) clearInterval(idleTimer);
      inputQueue.close();
      // Waiting input was just refused. Its senders need that answer before the connections close.
      await new Promise((answered) => { setImmediate(answered); });
      await keyHolds.close();
      credentials.clear();
      skydiveEngine.dispose();
      webrtcManager.close();
      videoHub.close();
      streamHub.close();
      if (options.drivers) {
        for (const p of options.drivers.listPlatforms()) {
          try { options.drivers.get(p).reapIdleHelpers?.(0); } catch {}
        }
      }
      await new Promise      ((resolveClose) => {
        server.close(() => resolveClose());
        // Open pages hold an event stream, and server.close() would wait for them to leave.
        server.closeAllConnections();
        for (const socket of upgradedSockets) socket.destroy();
      });
    },
  };
}
