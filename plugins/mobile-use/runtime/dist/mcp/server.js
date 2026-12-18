import { createMobileUseServer } from './tools.js';

const { server } = createMobileUseServer();
server.listen(process.stdin, process.stdout);
