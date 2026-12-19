import { DriverRegistry } from '../drivers/registry.ts';
import { DEFAULT_HUB_HOST, DEFAULT_HUB_PORT, startPreviewHub } from './server.ts';

const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
const projectRoot = process.env.MOBILE_USE_PROJECT_ROOT || undefined;

const drivers = new DriverRegistry();

async function startWithRetry() {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      await startPreviewHub({
        host: DEFAULT_HUB_HOST,
        port,
        drivers,
        projectRoot,
      });
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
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
  console.error('Failed to start standalone mobile-use Preview Hub:', err);
  process.exit(1);
});
