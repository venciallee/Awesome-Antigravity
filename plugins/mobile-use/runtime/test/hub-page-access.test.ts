import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { isUserRequest, windowHeaders } from '../src/hub/access.ts';
import { MAX_BODY_BYTES } from '../src/hub/routes/context.ts';
import type { PreviewHubHandle } from '../src/hub/server.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import type { KeyStore } from '../src/skydive/credentials.ts';
import { isolateState, openHub, pageHeaders } from './support/hub-access.ts';
import { inProcessHub } from './support/in-process-hub.ts';

const keyStore: KeyStore = {
  has: async () => false,
  get: async () => undefined,
  set: async () => {},
  remove: async () => {},
};

/** Every route of the preview page that changes something or sends input. */
const PAGE_ACTIONS = [
  'restart', 'config', 'setup/action', 'webrtc/offer', 'webrtc/close', 'serve-sim/ensure', 'simulators/shutdown',
  'touch', 'tap', 'swipe', 'duo/posture', 'key', 'keys', 'text', 'agent-activity', 'scenario',
  'skydive/credential-status', 'skydive/probe', 'skydive/config', 'skydive/start', 'skydive/steer',
  'skydive/pause', 'skydive/resume', 'skydive/stop',
];

function recordingDrivers(calls: string[]): DriverRegistry {
  const driver = {
    platform: 'android',
    listDevices: async () => [],
    tapPoint: async () => { calls.push('tap'); },
    swipe: async () => { calls.push('swipe'); },
    pressKey: async () => { calls.push('key'); return 'ok'; },
    sendKeys: async () => { calls.push('keys'); return true; },
    insertText: async () => { calls.push('text'); },
    appAction: async () => { calls.push('app'); return { action: 'open_url', target: '', detail: '' }; },
    sendTouch: async () => { calls.push('touch'); return true; },
    shutdownDevice: async () => { calls.push('shutdown'); },
  } as unknown as MobileDriver;
  return new DriverRegistry([driver]);
}

/** A complete input request, so that only the missing key can be the reason for a refusal. */
const INPUT = JSON.stringify({
  platform: 'android', deviceId: 'emulator-5554', x: 0.5, y: 0.5, phase: 'down', key: 'home',
  events: [{ usage: 4, down: true }, { usage: 4, down: false }], text: 'hi',
  from: { x: 0.5, y: 0.5 }, to: { x: 0.5, y: 0.2 }, deepLink: 'demo://x',
});

test('page routes that change something or send input refuse a caller without the page key', async (t) => {
  const stateDir = isolateState(t);
  const calls: string[] = [];
  const hub = await openHub(t, {
    port: 0, keyStore, drivers: recordingDrivers(calls), onStop: () => assert.fail('the Hub must not stop'),
  });
  const otherPort = pageHeaders('http://127.0.0.1:9').authorization!;
  for (const authorization of [undefined, 'Bearer ', 'Bearer null', `Bearer ${'0'.repeat(32)}`, otherPort]) {
    for (const path of PAGE_ACTIONS) {
      const res = await fetch(`${hub.baseUrl}/api/${path}`, {
        method: 'POST',
        // Another program can send any Origin and header that the page sends.
        headers: { origin: hub.baseUrl, 'x-mobile-use': 'shutdown', ...(authorization ? { authorization } : {}) },
        body: path === 'config' ? JSON.stringify({ androidSdkRoot: '/tmp/other-sdk' }) : INPUT,
      });
      const { code } = (await res.json()) as { code?: string };
      assert.deepEqual([path, res.status, code], [path, 403, 'PAGE_KEY_REQUIRED']);
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(existsSync(join(stateDir, 'config.json')), false, 'the tool paths are unchanged');
});

test('the page key opens the page routes, and only those', async (t) => {
  isolateState(t);
  const calls: string[] = [];
  const hub = await openHub(t, { port: 0, keyStore, drivers: recordingDrivers(calls) });
  const post = (path: string, headers: Record<string, string>, body = INPUT) =>
    fetch(`${hub.baseUrl}/api/${path}`, { method: 'POST', headers, body });

  for (const path of ['tap', 'swipe', 'key', 'keys', 'text', 'scenario']) {
    assert.deepEqual([path, (await post(path, pageHeaders(hub.baseUrl))).status], [path, 200]);
  }
  assert.deepEqual(calls, ['tap', 'swipe', 'key', 'keys', 'text', 'app']);
  assert.equal((await post('config', pageHeaders(hub.baseUrl), '{"preferredPlatform":"android"}')).status, 200);
  assert.equal((await post('skydive/stop', windowHeaders(hub.baseUrl), '{}')).status, 200, 'windows use some of these routes too');

  const asWindow = await post('input', pageHeaders(hub.baseUrl));
  assert.deepEqual([asWindow.status, ((await asWindow.json()) as { code: string }).code], [403, 'NOT_A_WINDOW']);
});

test('the SkyDive tools of a window prove that they belong to this user', async (t) => {
  isolateState(t);
  const config = { provider: 'openai-compatible', model: 'example', hasApiKey: true };
  const actions: string[] = [];
  const hub = createServer((req, res) => {
    const { port } = hub.address() as AddressInfo;
    actions.push(`${req.method} ${req.url} ${isUserRequest(req.headers.authorization, port)}`);
    res.end(JSON.stringify({ ok: true, config, session: { sessionId: 's', status: req.url === '/api/skydive/start' ? 'running' : 'completed', stats: {} } }));
  });
  await new Promise<void>((done) => { hub.listen(0, '127.0.0.1', done); });
  t.after(() => { hub.closeAllConnections(); hub.close(); });
  const drivers = recordingDrivers([]);
  const baseUrl = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
  const { server } = createMobileUseServer({ drivers, hub: inProcessHub(drivers, baseUrl), windowId: 'w' });
  const calls = {
    mobile_skydive_run: { platform: 'android', deviceId: 'emulator-5554', goal: 'open settings' },
    mobile_skydive_steer: { text: 'go back' },
    mobile_skydive_stop: {},
  };
  for (const [name, args] of Object.entries(calls)) {
    await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  }
  assert.deepEqual(actions, [
    'GET /api/skydive/status true', // whether a model is configured
    'POST /api/skydive/start true',
    'GET /api/skydive/status true', // whether the run has ended
    'POST /api/skydive/steer true',
    'POST /api/skydive/stop true',
  ]);
});

interface Upstream {
  port: number;
  requests: string[];
}

async function startUpstream(t: TestContext): Promise<Upstream> {
  const requests: string[] = [];
  const upstream = createServer((req, res) => {
    requests.push(req.url!);
    res.end('from upstream');
  });
  upstream.on('upgrade', (req, socket) => {
    requests.push(req.url!);
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
  });
  await new Promise<void>((done) => { upstream.listen(0, '127.0.0.1', done); });
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  return { port: (upstream.address() as AddressInfo).port, requests };
}

async function openProxyHub(t: TestContext): Promise<{ hub: PreviewHubHandle; requests: string[] }> {
  isolateState(t);
  const { port, requests } = await startUpstream(t);
  const target = { host: '127.0.0.1', port };
  return { hub: await openHub(t, { port: 0, keyStore, upstreams: { ios: target, android: target } }), requests };
}

/** Requests that a page of another website can cause, also after its name was pointed at this computer. */
function foreignHeaders(port: number): Record<string, Record<string, string>> {
  const host = `127.0.0.1:${port}`;
  return {
    'another host name': { host: `example.com:${port}`, origin: `http://example.com:${port}` },
    'no port in the host': { host: '127.0.0.1' },
    'another website': { host, origin: 'https://example.com' },
    'another local port': { host, origin: 'http://127.0.0.1:9' },
    'a page without an origin': { host, origin: 'null' },
    'a cross-site request': { host, 'sec-fetch-site': 'cross-site' },
  };
}

test('the /ios and /android proxies refuse other websites over HTTP', async (t) => {
  const { hub, requests } = await openProxyHub(t);
  const get = (path: string, headers: Record<string, string>) => new Promise<number>((done, fail) => {
    request({ host: '127.0.0.1', port: hub.port, path, headers, agent: false }, (res) => {
      res.resume();
      done(res.statusCode!);
    }).on('error', fail).end();
  });
  for (const path of ['/ios', '/ios/info', '/android', '/android/info']) {
    for (const [name, headers] of Object.entries(foreignHeaders(hub.port))) {
      assert.deepEqual([path, name, await get(path, headers)], [path, name, 403]);
    }
  }
  assert.deepEqual(requests, []);
  for (const name of ['127.0.0.1', 'localhost']) {
    const host = `${name}:${hub.port}`;
    assert.equal(await get('/ios/info', { host }), 200);
    assert.equal(await get('/android/info', { host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), 200);
  }
});

test('the /ios and /android proxies refuse other websites over WebSocket', async (t) => {
  const { hub, requests } = await openProxyHub(t);
  const upgrade = (path: string, headers: Record<string, string>) => new Promise<string>((done, fail) => {
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    const socket = connect(hub.port, '127.0.0.1', () => {
      socket.write([`GET ${path} HTTP/1.1`, ...lines, 'Connection: Upgrade', 'Upgrade: websocket', '', ''].join('\r\n'));
    });
    socket.once('data', (chunk) => { done(String(chunk).split('\r\n')[0]!); socket.destroy(); });
    socket.once('close', () => done('closed without a reply'));
    socket.once('error', fail);
  });
  for (const path of ['/ios/ws', '/android/ws']) {
    for (const [name, headers] of Object.entries(foreignHeaders(hub.port))) {
      assert.deepEqual([path, name, await upgrade(path, headers)], [path, name, 'HTTP/1.1 403 Forbidden']);
    }
  }
  assert.deepEqual(requests, []);
  const host = `127.0.0.1:${hub.port}`;
  assert.match(await upgrade('/ios/ws', { host, origin: `http://${host}` }), /101/);
  assert.match(await upgrade('/android/ws', { host }), /101/);
});

test('a request body over the limit is refused, whether or not it announces its size', async (t) => {
  isolateState(t);
  const hub = await openHub(t, { port: 0, keyStore, drivers: recordingDrivers([]) });
  const send = (path: string, headers: Record<string, string>, bytes: number, announce: boolean) =>
    new Promise<number>((done, fail) => {
      const req = request(`${hub.baseUrl}/api/${path}`, {
        method: 'POST', agent: false, headers: { ...headers, ...(announce ? { 'content-length': String(bytes) } : {}) },
      }, (res) => { res.resume(); done(res.statusCode!); });
      req.on('error', fail);
      const chunk = Buffer.alloc(64 * 1024, ' ');
      for (let left = bytes; left > 0; left -= chunk.length) req.write(chunk.subarray(0, Math.min(left, chunk.length)));
      req.end();
    });
  for (const announce of [true, false]) {
    for (const [path, headers] of [['config', pageHeaders(hub.baseUrl)], ['lease/update', windowHeaders(hub.baseUrl)]] as const) {
      assert.deepEqual([path, announce, await send(path, headers, MAX_BODY_BYTES + 1, announce)], [path, announce, 413]);
    }
  }
  assert.equal((await fetch(`${hub.baseUrl}/api/health`)).status, 200);
});

test('the page may be framed, and it runs only its own scripts', async (t) => {
  isolateState(t);
  const hub = await openHub(t, { port: 0, keyStore });
  const page = await fetch(`${hub.baseUrl}/`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' } });
  assert.equal(page.status, 200);
  // Hosts show the page inside MCP App frames whose addresses the Hub cannot know. A frame on another website has
  // no page key, so the page there shows nothing of the device.
  assert.equal(page.headers.get('x-frame-options'), null);
  const policy = page.headers.get('content-security-policy') ?? '';
  assert.doesNotMatch(policy, /frame-ancestors/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(await page.text(), /<script(?![^>]*\ssrc=)|\son\w+=/i, 'inline scripts would be blocked');
});
