import { createMobileUseServer } from './tools.js';

const { server, context } = createMobileUseServer();
let disposed = false;
const cleanup = () => {
  if (disposed) return;
  disposed = true;
  void context.hub?.close().catch(() => {});
  context.drivers.disposeAll();
};
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
server.listen(process.stdin, process.stdout, cleanup);
