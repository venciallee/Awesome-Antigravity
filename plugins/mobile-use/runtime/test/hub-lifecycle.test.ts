import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { findHub } from '../src/hub/discovery.ts';
import { startPreviewHub, type PreviewHubHandle } from '../src/hub/server.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { pageHeaders } from './support/hub-access.ts';
import { freePort, waitFor } from './support/mcp-window.ts';

const stateDir = mkdtempSync(join(tmpdir(), 'mobile-use-hub-'));
process.env.MOBILE_USE_STATE_DIR = stateDir;
process.env.HOME = stateDir;
after(() => rmSync(stateDir, { recursive: true, force: true }));

const keyStore = {
  available: false,
  has: async () => false,
  get: async () => undefined,
  set: async () => {},
  remove: async () => {},
};
const device = {
  id: 'SIM', name: 'Phone', platform: 'ios' as const, osVersion: 'iOS 18', state: 'booted' as const, isSimulator: true,
};
const driver = { platform: 'ios', listDevices: async () => [device] } as unknown as MobileDriver;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

async function closesWithin(hub: PreviewHubHandle, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  const closed = await Promise.race([hub.close().then(() => true), late]);
  clearTimeout(timer);
  return closed;
}

test('the Hub closes while a preview page still holds its event stream', async () => {
  const hub = await startPreviewHub({ port: 0, keyStore, drivers: new DriverRegistry([driver]) });
  const page = new AbortController();
  try {
    const events = await fetch(`${hub.baseUrl}/api/skydive/events`, { headers: pageHeaders(hub.baseUrl), signal: page.signal });
    assert.equal(events.status, 200);
    void events.text().catch(() => {});
    assert.equal(await closesWithin(hub, 1500), true);
  } finally {
    page.abort();
  }
});

test('the Hub closes while a proxied WebSocket is open', async () => {
  const upstream = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
  });
  const upstreamPort = await listen(upstream);
  const hub = await startPreviewHub({ port: 0, keyStore, upstreams: { ios: { host: '127.0.0.1', port: upstreamPort } } });
  const client = connect(hub.port, '127.0.0.1');
  client.on('error', () => {});
  try {
    client.write(`GET /ios/ws HTTP/1.1\r\nHost: 127.0.0.1:${hub.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    const [reply] = await new Promise<Buffer[]>((resolve) => client.once('data', (chunk) => resolve([chunk])));
    assert.match(String(reply), /101 Switching Protocols/);
    assert.equal(await closesWithin(hub, 1500), true);
  } finally {
    client.destroy();
    upstream.close();
  }
});

test('closing the Hub also ends the upstream side of a proxied stream', async () => {
  let ended!: () => void;
  const upstreamEnded = new Promise<string>((resolve) => { ended = () => resolve('ended'); });
  const upstream = createServer((socket) => {
    socket.on('error', () => {});
    socket.once('close', ended);
    socket.once('data', () => socket.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nfirst'));
  });
  const upstreamPort = await listen(upstream);
  const hub = await startPreviewHub({ port: 0, keyStore, upstreams: { ios: { host: '127.0.0.1', port: upstreamPort } } });
  try {
    const response = await fetch(`${hub.baseUrl}/ios/stream`);
    void response.text().catch(() => {});
    assert.equal(await closesWithin(hub, 1500), true);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve('still open'), 1500); });
    assert.equal(await Promise.race([upstreamEnded, late]), 'ended');
    clearTimeout(timer);
  } finally {
    upstream.close();
  }
});

function ensurePreview(window: ReturnType<typeof createMobileUseServer>) {
  return window.server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'mobile_ensure_preview', arguments: { platform: 'ios', deviceId: 'SIM' } },
  }) as Promise<{ result: { isError?: boolean; structuredContent: { ok: boolean; error?: string } } }>;
}

test('two windows that open the first preview together share one Hub', async () => {
  const port = await freePort();
  process.env.MOBILE_USE_HUB_PORT = String(port);
  const windows = [0, 1].map(() => createMobileUseServer({ drivers: new DriverRegistry([driver]) }));
  try {
    const replies = await Promise.all(windows.map(ensurePreview));
    for (const { result } of replies) assert.equal(result.structuredContent.ok, true, result.structuredContent.error);
    const { shared } = await findHub(port);
    assert.ok(shared?.pid && shared.pid !== process.pid, 'the Hub runs in its own process');
    assert.deepEqual(new Set(windows.map(({ context }) => context.hub.baseUrl)), new Set([shared.baseUrl]));
    const [first, second] = windows.map(({ context }) => context.hub);
    assert.deepEqual(await first!.release(), { hubStopped: false, otherWindows: 1, stoppedStreams: [] });
    assert.deepEqual(await second!.release(), { hubStopped: true, otherWindows: 0, stoppedStreams: [] });
    await waitFor('the Hub to exit', async () => !(await findHub(port)).shared);
  } finally {
    for (const { context } of windows) context.hub.dispose();
    delete process.env.MOBILE_USE_HUB_PORT;
  }
});

test('a port held by another program gives an error that says what to do', async () => {
  const other = createServer((socket) => socket.destroy());
  process.env.MOBILE_USE_HUB_PORT = String(await listen(other));
  try {
    const { result } = await ensurePreview(createMobileUseServer({ drivers: new DriverRegistry([driver]) }));
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.error ?? '', /in use by another program.*MOBILE_USE_HUB_PORT/);
  } finally {
    other.close();
    delete process.env.MOBILE_USE_HUB_PORT;
  }
});
