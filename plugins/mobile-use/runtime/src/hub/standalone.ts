import { parseArgs } from 'node:util';
import { DriverRegistry } from '../drivers/registry.ts';
import { sleep } from '../utils/exec.ts';
import { windowHeaders } from './access.ts';
import { findHub, HUB_API_VERSION, isSpareHub, resolveHubPort, type FoundHub } from './discovery.ts';
import { HUB_EXIT, startHubProcess } from './hub-process.ts';
import { startPreviewHub, type HubStopReason, type PreviewHubHandle } from './server.ts';

const DEFAULT_IDLE_MS = 5 * 60_000;
const BIND_TIMEOUT_MS = 2500;
const BIND_RETRY_MS = 50;
/** Longer than the time the old Hub gives input that is still running. */
const HANDOVER_TIMEOUT_MS = 7000;
const SHUTDOWN_TIMEOUT_MS = 2000;

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const onlyPort = values.port ? resolveHubPort(values.port) : undefined;
const basePort = resolveHubPort();

const drivers = new DriverRegistry();
let activeHub: PreviewHubHandle | null = null;
let shuttingDown = false;

/** 0 turns idle exit off. */
function idleTime(value = process.env.MOBILE_USE_HUB_IDLE_MS): number {
  const ms = value?.trim() ? Number(value) : DEFAULT_IDLE_MS;
  return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_IDLE_MS;
}

async function shutdown(reason?: HubStopReason): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  const port = activeHub?.port;
  const finish = () => {
    drivers.disposeAll();
    if (reason === 'restart') startHubProcess(basePort, port);
    process.exit(HUB_EXIT.ok);
  };
  setTimeout(finish, SHUTDOWN_TIMEOUT_MS).unref();
  try {
    await activeHub?.close();
  } catch (error) {
    console.error('The Preview Hub did not close cleanly:', error);
  }
  finish();
}

process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });

async function askToHandOver(hub: FoundHub): Promise<boolean> {
  try {
    const res = await fetch(`${hub.baseUrl}/api/handover`, {
      method: 'POST',
      headers: windowHeaders(hub.baseUrl),
      body: JSON.stringify({ apiVersion: HUB_API_VERSION }),
      signal: AbortSignal.timeout(HANDOVER_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Returns null when a running Hub should be used instead of this one. */
async function choosePort(): Promise<number | null> {
  const { shared, basePortHeldByWindow } = await findHub(basePort);
  if (shared) {
    if (shared.apiVersion >= HUB_API_VERSION) return null;
    return (await askToHandOver(shared)) ? shared.port : null;
  }
  // Only the window that hosts the old Hub may end it. Ending it here would end that window's tools.
  return basePortHeldByWindow ? basePort + 1 : basePort;
}

async function listenOn(port: number): Promise<boolean> {
  try {
    activeHub = await startPreviewHub({
      port,
      basePort,
      drivers,
      projectRoot: process.env.MOBILE_USE_PROJECT_ROOT || undefined,
      reapOrphans: true,
      idleShutdownMs: idleTime(),
      startClosed: true,
      onStop: (reason) => { void shutdown(reason); },
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    return false;
  }
}

/** Another Hub may be closing, or starting, on the same port. Returns the exit code if this one is not started. */
async function start(): Promise<number | null> {
  let port = onlyPort ?? (await choosePort());
  let deadline = Date.now() + BIND_TIMEOUT_MS;
  while (port !== null) {
    if (await listenOn(port)) {
      if (await isSpareHub(basePort, port)) {
        await shutdown();
        return HUB_EXIT.ok;
      }
      activeHub?.open();
      return null;
    }
    if (Date.now() >= deadline) return HUB_EXIT.portInUse;
    await sleep(BIND_RETRY_MS);
    const { shared, basePortHeldByWindow } = await findHub(basePort);
    if (shared || (basePortHeldByWindow && port === basePort)) {
      port = await choosePort();
      deadline = Date.now() + BIND_TIMEOUT_MS;
    }
  }
  return HUB_EXIT.ok;
}

start().then((exitCode) => {
  if (exitCode !== null) process.exit(exitCode);
}, (error: unknown) => {
  drivers.disposeAll();
  console.error('Failed to start the Preview Hub:', error);
  process.exit(HUB_EXIT.failed);
});
