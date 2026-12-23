import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SetupRunner } from '../cli/setup.ts';
import { loadProjectConfig, type MobileUseProjectConfig } from '../config/project.ts';
import {
  pruneDeadProcesses,
  readState,
  stopPid,
  writeState,
  type MobileUseLocalConfig,
} from '../config/state.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { Platform } from '../drivers/types.ts';
import { HubCredentials, type KeyStore } from '../skydive/credentials.ts';
import { SkyDiveEngine } from '../skydive/engine.ts';
import { withAgentActivity } from '../drivers/activity.ts';
import { AgentActivityFeed, type AgentActivityInput } from './agent-activity.ts';
import { reapOrphanIdbCompanions } from './resources.ts';
import { handleAdminRoutes } from './routes/admin-routes.ts';
import {
  maskLocalConfigForClient,
  sendHubError,
  sendJson,
  type HubRouteContext,
  type HubRouteHandler,
} from './routes/context.ts';
import { handleDeviceRoutes } from './routes/device-routes.ts';
import { handleInputRoutes } from './routes/input-routes.ts';
import { handlePreviewRoutes, proxyWebSocket } from './routes/preview-routes.ts';
import { handleSkyDiveRoutes } from './routes/skydive-routes.ts';
import { SharedStreamHub } from './stream-hub.ts';
import { VideoStreamHub } from './video-hub.ts';
import { LocalWebRtcManager } from './webrtc.ts';

export const DEFAULT_HUB_HOST = '127.0.0.1';
export const DEFAULT_HUB_PORT = 3847;
export const HUB_API_VERSION = 21;

export interface PreviewHubOptions {
  keyStore?: KeyStore;
  host?: string;
  port?: number;
  drivers?: DriverRegistry;
  setup?: SetupRunner;
  projectRoot?: string;
  upstreams?: Partial<Record<Platform, { host: string; port: number }>>;
  /** Interval for periodic idle-helper & orphan-companion sweeps (default 60s; 0 disables). */
  maintenanceIntervalMs?: number;
  /** Reap idle per-device driver helpers after this much inactivity (default 5 min). */
  helperIdleMs?: number;
  /** Whether to sweep detached PID-1 orphan idb_companion processes on macOS (default false). */
  reapOrphans?: boolean;
  /** Auto-exit callback invoked when hub has zero streams/SkyDive and no requests for idleShutdownMs. */
  idleShutdownMs?: number;
  onIdleShutdown?: () => void;
}

export interface PreviewHubHandle {
  host: string;
  port: number;
  baseUrl: string;
  server: Server;
  setUpstream(platform: Platform, target: { host: string; port: number } | undefined): void;
  setProjectRoot(projectRoot?: string): void;
  stopDevice(platform: Platform, deviceId: string): boolean;
  /** Shows an agent action in every open preview of that device. */
  reportActivity(activity: AgentActivityInput): void;
  close(): Promise<void>;
}

const ROUTE_HANDLERS: readonly HubRouteHandler[] = [
  handlePreviewRoutes,
  handleAdminRoutes,
  handleSkyDiveRoutes,
  handleDeviceRoutes,
  handleInputRoutes,
];

export async function startPreviewHub(options: PreviewHubOptions = {}): Promise<PreviewHubHandle> {
  // Enforce loopback-only binding for security
  const host = DEFAULT_HUB_HOST;
  const port = options.port ?? Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
  let actualPort = port;
  let baseUrl = `http://${host}:${port}`;
  const upstreams: Partial<Record<Platform, { host: string; port: number }>> = {
    ...(options.upstreams ?? {}),
  };
  let projectRoot = options.projectRoot;
  const setupRunner = options.setup ?? new SetupRunner(options.drivers);
  const streamHub = new SharedStreamHub(options.drivers);
  const webrtcManager = new LocalWebRtcManager(streamHub);
  const videoHub = new VideoStreamHub(options.drivers);
  const activityFeed = new AgentActivityFeed();
  const reportActivity = (activity: AgentActivityInput) => { activityFeed.publish(activity); };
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
  const publicSettings = async (cfg: MobileUseLocalConfig) =>
    maskLocalConfigForClient(cfg, await credentials.status());
  const maintenanceDiag = {
    lastSweepAt: null as string | null,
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

  const resolveProject = (): { path: string | null; config: MobileUseProjectConfig } => {
    try {
      return loadProjectConfig(projectRoot);
    } catch {
      return { path: null, config: {} };
    }
  };

  const runMaintenanceSweep = async (): Promise<void> => {
    if (sweeping || !options.drivers) return;
    sweeping = true;
    try {
      const activeByPlatform = new Map<Platform, Set<string>>();
      const activeKeys = [...new Set([...streamHub.getActiveStreamKeys(), ...videoHub.getActiveStreamKeys()])];
      for (const key of activeKeys) {
        const sep = key.indexOf(':');
        if (sep <= 0) continue;
        const p = key.slice(0, sep) as Platform;
        const id = key.slice(sep + 1);
        if (!activeByPlatform.has(p)) activeByPlatform.set(p, new Set());
        activeByPlatform.get(p)!.add(id);
      }
      const sd = skydiveEngine.getSnapshot();
      if (sd.status === 'running' || sd.status === 'connecting' || sd.status === 'paused') {
        if (sd.platform && sd.deviceId) {
          if (!activeByPlatform.has(sd.platform)) activeByPlatform.set(sd.platform, new Set());
          activeByPlatform.get(sd.platform)!.add(sd.deviceId);
        }
        lastActivityAt = Date.now();
      }
      if (activeKeys.length > 0 || eventClients > 0) {
        lastActivityAt = Date.now();
      }

      const bootedAppleIds = new Set<string>();
      const bootedByPlatform = new Map<Platform, Set<string>>();
      const platforms = options.drivers.listPlatforms();
      const shouldQueryDevices =
        Boolean(options.reapOrphans) ||
        platforms.some((p) => typeof options.drivers!.get(p).reapIdleHelpers === 'function');
      if (shouldQueryDevices) {
        await Promise.all(
          platforms.map(async (p) => {
            try {
              const list = await options.drivers!.get(p).listDevices();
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

  let routeCtx!: HubRouteContext;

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

  const upgradedSockets = new Set<Duplex>();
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
      await new Promise<void>((resolveClose) => {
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
