import { createServer,             } from 'node:http';
                                       
                                          
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetupRunner } from '../cli/setup.js';
import { loadProjectConfig,                             } from '../config/project.js';
import {
  pruneDeadProcesses,
  readState,
  stopPid,
  writeState,
                            
} from '../config/state.js';
                                                             
                                                    
import { HubCredentials,               } from '../skydive/credentials.js';
import { SkyDiveEngine } from '../skydive/engine.js';
import { withAgentActivity } from '../drivers/activity.js';
import { AgentActivityFeed,                         } from './agent-activity.js';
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
import { SharedStreamHub } from './stream-hub.js';
import { VideoStreamHub } from './video-hub.js';
import { LocalWebRtcManager } from './webrtc.js';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 21;

                                    
                      
                
                
                           
                      
                       
                                                                        
                                                                                               
                                 
                                                                                        
                        
                                                                                                 
                        
                                                                                                         
                          
                              
 

                                   
               
               
                  
                 
                                                                                            
                                             
                                                            
                                                                    
                                                     
                         
 

const ROUTE_HANDLERS                             = [
  handlePreviewRoutes,
  handleAdminRoutes,
  handleSkyDiveRoutes,
  handleDeviceRoutes,
  handleInputRoutes,
];

export async function startPreviewHub(options                    = {})                            {
  // Enforce loopback-only binding for security
  const host = DEFAULT_HUB_HOST;
  const port = options.port ?? Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  let actualPort = port;
  let baseUrl = `http://${host}:${port}`;
  const upstreams                                                            = {
    ...(options.upstreams ?? {}),
  };
  let projectRoot = options.projectRoot;
  const setupRunner = options.setup ?? new SetupRunner(options.drivers);
  const streamHub = new SharedStreamHub(options.drivers);
  const webrtcManager = new LocalWebRtcManager(streamHub);
  const videoHub = new VideoStreamHub(options.drivers);
  const activityFeed = new AgentActivityFeed();
  const reportActivity = (activity                    ) => { activityFeed.publish(activity); };
  // SkyDive watches the screen continuously. Announce what it does, not every look.
  const skydiveDrivers = options.drivers && withAgentActivity(options.drivers, reportActivity, { observations: false });
  const skydiveEngine = new SkyDiveEngine({ drivers: skydiveDrivers, streamHub });
  skydiveEngine.subscribe((event) => {
    if (event.kind !== 'session') return;
    const { platform, deviceId, status } = skydiveEngine.getSnapshot();
    if (!platform || !deviceId) return;
    const active = status === 'running' || status === 'connecting';
    reportActivity({ platform, deviceId, id: 'skydive', action: active ? 'think' : 'done', state: 'start' });
  });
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
  let videoClients = 0;
  let eventClients = 0;

  const hubDir = dirname(fileURLToPath(import.meta.url));
  const uiDir = join(hubDir, 'ui');
  const uiHtmlPath = join(uiDir, 'index.html');

  const resolveProject = ()                                                          => {
    try {
      return loadProjectConfig(projectRoot);
    } catch {
      return { path: null, config: {} };
    }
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
        activeKeys.length === 0 &&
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

  let routeCtx                  ;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      if (pathname !== '/api/health') lastActivityAt = Date.now();
      const authority = req.headers.host;
      if (
        pathname.startsWith('/api/') &&
        ((authority !== `${host}:${actualPort}` && authority !== `localhost:${actualPort}`) ||
          (req.headers.origin && req.headers.origin !== `http://${authority}`) ||
          req.headers['sec-fetch-site'] === 'cross-site')
      ) {
        sendJson(res, 403, { ok: false, error: 'Local requests only.' });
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
    apiVersion: HUB_API_VERSION,
    hubDir,
    uiDir,
    uiHtmlPath,
    server,
    drivers: options.drivers,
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
    getProjectRoot: () => projectRoot,
    resolveProject,
    publicSettings,
    stopManagedPreviewProcesses,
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
  actualPort = typeof addr === 'object' && addr ? addr.port : port;
  baseUrl = `http://${host}:${actualPort}`;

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
      const stoppedVideo = videoHub.stopDevice(platform, deviceId);
      return stoppedWebRtc || stoppedStream || stoppedVideo;
    },
    reportActivity,
    async close() {
      if (maintenanceTimer) clearInterval(maintenanceTimer);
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
