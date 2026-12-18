import { DriverRegistry } from '../drivers/registry.js';
import { DEFAULT_HUB_HOST, DEFAULT_HUB_PORT, startPreviewHub } from './server.js';

const port = Number(process.env.MOBILE_USE_HUB_PORT ?? DEFAULT_HUB_PORT);
const projectRoot = process.env.MOBILE_USE_PROJECT_ROOT || undefined;

const drivers = new DriverRegistry();

startPreviewHub({
  host: DEFAULT_HUB_HOST,
  port,
  drivers,
  projectRoot,
}).catch((err) => {
  console.error('Failed to start standalone mobile-use Preview Hub:', err);
  process.exit(1);
});
