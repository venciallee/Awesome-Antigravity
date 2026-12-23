import { createMobileUseServer } from './tools.ts';

const REAP_INTERVAL_MS = 60_000;
const HELPER_IDLE_MS = 5 * 60_000;

const { server, context } = createMobileUseServer();
// This window reads UI trees and screenshots through its own helper processes.
setInterval(() => {
  for (const platform of context.localDrivers.listPlatforms()) {
    context.localDrivers.get(platform).reapIdleHelpers?.(HELPER_IDLE_MS);
  }
}, REAP_INTERVAL_MS).unref();
let disposed = false;
const cleanup = () => {
  if (disposed) return;
  disposed = true;
  context.hub.dispose();
  context.drivers.disposeAll();
};
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
server.listen(process.stdin, process.stdout, cleanup);
