import { DriverRegistry } from '../drivers/registry.js';
import { DEFAULT_HUB_HOST, DEFAULT_HUB_PORT, startPreviewHub,                       } from './server.js';

const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
const projectRoot = process.env.MOBILE_USE_PROJECT_ROOT || undefined;
// Keep the lightweight HTTP listener alive by default so open browser tabs can always reconnect;
// heavy per-device helpers (idb_companion, bridge, dtuhid) are still reaped after 5 min idle.
// Opt-in via MOBILE_USE_HUB_IDLE_MS (>0) if auto-exit is explicitly desired.
const idleShutdownMs = Number(process.env.MOBILE_USE_HUB_IDLE_MS ?? 0);

const drivers = new DriverRegistry();
let activeHub                          = null;
let shuttingDown = false;

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceTimer = setTimeout(() => process.exit(code), 2000);
  forceTimer.unref();
  try {
    await activeHub?.close();
  } catch {
    // Ignore close errors during shutdown
  }
  drivers.disposeAll();
  process.exit(code);
}

process.on('SIGINT', () => { void shutdown(0); });
process.on('SIGTERM', () => { void shutdown(0); });

async function startWithRetry() {
  let lastErr         ;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      activeHub = await startPreviewHub({
        host: DEFAULT_HUB_HOST,
        port,
        drivers,
        projectRoot,
        reapOrphans: true,
        idleShutdownMs: Number.isFinite(idleShutdownMs) && idleShutdownMs > 0 ? idleShutdownMs : 0,
        onIdleShutdown: () => { void shutdown(0); },
      });
      return;
    } catch (err) {
      lastErr = err;
      const code = (err                         )?.code;
      if (code === 'EADDRINUSE' && attempt < 11) {
        await new Promise((r) => setTimeout(r, 180));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

startWithRetry().catch((err) => {
  drivers.disposeAll();
  console.error('Failed to start standalone mobile-use Preview Hub:', err);
  process.exit(1);
});
