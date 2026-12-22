import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { answerHubChallenge, createHubChallenge, isWindowRequest, windowHeaders } from '../src/hub/access.ts';
import { findHub, HUB_API_VERSION, HUB_PROTOCOL, isSpareHub } from '../src/hub/discovery.ts';
import { startPreviewHub, type PreviewHubOptions } from '../src/hub/server.ts';
import { EMULATOR, freePort, IsolatedMachine } from './support/mcp-window.ts';

function isolateState(t: TestContext): string {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-access-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function openHub(t: TestContext, options: PreviewHubOptions) {
  const hub = await startPreviewHub(options);
  t.after(() => hub.close());
  return hub;
}

test('the key is private, and a signature is only good for its port and purpose', (t) => {
  const dir = isolateState(t);
  const challenge = createHubChallenge();
  const proof = answerHubChallenge(challenge.value, 4000);
  assert.equal(challenge.isAnsweredBy(proof, 4000), true);
  assert.equal(challenge.isAnsweredBy(proof, 4001), false, 'another port cannot pass the answer on');
  assert.equal(createHubChallenge().isAnsweredBy(proof, 4000), false, 'an old answer is no use');
  assert.equal(challenge.isAnsweredBy(undefined, 4000), false);
  assert.equal(answerHubChallenge('x:4000', 4000), undefined);

  const { authorization } = windowHeaders('http://127.0.0.1:4000');
  assert.equal(isWindowRequest(authorization, 4000), true);
  assert.equal(isWindowRequest(authorization, 4001), false);
  assert.equal(isWindowRequest(`Bearer ${proof}`, 4000), false);
  assert.equal(isWindowRequest(undefined, 4000), false);

  const key = join(dir, 'hub.key');
  assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal(authorization!.includes(readFileSync(key, 'utf8')), false);
  writeFileSync(key, 'damaged');
  assert.throws(() => windowHeaders('http://127.0.0.1:4000'), /hub\.key is damaged/);
});

test('only windows of the same user can hold leases, send input or end the Hub', async (t) => {
  isolateState(t);
  const hub = await openHub(t, { port: 0, onStop: () => assert.fail('the Hub must not stop') });
  for (const path of ['lease', 'lease/update', 'lease/release', 'input', 'handover']) {
    const res = await fetch(`${hub.baseUrl}/api/${path}`, { method: 'POST', body: JSON.stringify({ windowId: 'a', apiVersion: 999 }) });
    assert.deepEqual([path, res.status], [path, 403]);
  }
});

test('a program that poses as a Hub gets no input', async (t) => {
  const host = await IsolatedMachine.create();
  t.after(() => host.destroy());
  const requests: string[] = [];
  const poser = createServer((req, res) => {
    requests.push(req.url!.split('?')[0]!);
    res.end(JSON.stringify({ ok: true, apiVersion: 9999, protocol: HUB_PROTOCOL, basePort: host.port, proof: 'f'.repeat(64) }));
  });
  await new Promise<void>((done) => { poser.listen(host.port + 1, '127.0.0.1', done); });
  t.after(() => { poser.close(); });
  const window = host.openWindow();
  const { structuredContent } = await window.call('mobile_tap', { platform: 'android', deviceId: EMULATOR, point: { x: 0.5, y: 0.5 } });
  assert.equal(structuredContent.ok, true, structuredContent.error);
  assert.equal((await host.hub())?.port, host.port);
  assert.deepEqual([...new Set(requests)], ['/api/health']);
});

test('of two Hubs on neighbouring ports, only one stays', async (t) => {
  isolateState(t);
  const basePort = await freePort();
  const options = { basePort, startClosed: true };
  const [first, second] = [
    await openHub(t, { ...options, port: basePort }),
    await openHub(t, { ...options, port: basePort + 1 }),
  ];
  const spare = () => Promise.all([isSpareHub(basePort, first.port), isSpareHub(basePort, second.port)]);
  assert.equal((await findHub(basePort)).shared, null, 'windows wait until a Hub is open');
  assert.deepEqual(await spare(), [false, true]);
  second.open();
  assert.deepEqual(await spare(), [true, true], 'a Hub that windows already use stays');
  assert.equal((await findHub(basePort)).shared?.port, second.port);
  assert.equal((await findHub(basePort)).shared?.apiVersion, HUB_API_VERSION);
});

test('a malformed WebSocket request does not end the Hub', async (t) => {
  isolateState(t);
  const hub = await openHub(t, { port: 0 });
  const { port } = hub.server.address() as AddressInfo;
  await new Promise<void>((done) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    });
    socket.on('error', () => {});
    socket.once('close', () => done());
  });
  assert.equal((await fetch(`${hub.baseUrl}/api/health`)).status, 200);
});
