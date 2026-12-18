import { createMobileUseServer } from './tools.ts';

const { server } = createMobileUseServer();
server.listen(process.stdin, process.stdout);
