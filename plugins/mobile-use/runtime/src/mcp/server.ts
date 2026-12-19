import { createMobileUseServer } from './tools.ts';

const { server, context } = createMobileUseServer();
server.listen(process.stdin, process.stdout, () => {
  for (const platform of context.drivers.listPlatforms()) context.drivers.get(platform).dispose?.();
});
