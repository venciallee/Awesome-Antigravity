import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { pageUrl, windowHeaders } from '../src/hub/access.ts';
import type { PreviewHubHandle } from '../src/hub/server.ts';
import type { KeyStore } from '../src/skydive/credentials.ts';
import { isolateState, openHub, pageHeaders, signedPath } from './support/hub-access.ts';
import { openPreviewPage } from './support/preview-page.ts';

const DEVICE = { id: 'emulator-5554', name: 'Pixel', platform: 'android', osVersion: 'Android 15', state: 'booted', isSimulator: true };
const TARGET = `platform=android&device=${DEVICE.id}`;
/** Everything that can be read from the Hub. */
const READS = [
  `stream?${TARGET}`, 'stream/h264?platform=ios&device=SIM', `agent-activity?${TARGET}`, `snapshot?${TARGET}`, `snapshot?${TARGET}&preview=1`, 'devices', 'simulators', 'status', 'status?window=w',
  'config', 'doctor?platform=android', 'setup/status', 'webrtc/status', 'skydive/status', 'skydive/events',
].map((path) => `/api/${path}`);

/** A Hub whose driver records each use, so that a refused read can be seen to touch no device. */
async function openRecordingHub(t: TestContext): Promise<{ hub: PreviewHubHandle; calls: string[]; link: string }> {
  isolateState(t);
  const calls: string[] = [];
  const driver = new Proxy({ platform: 'android' }, {
    get: (target, name) => {
      if (name === 'platform') return target.platform;
      if (['listDevices', 'previewPng', 'takeScreenshot', 'startMjpegStream', 'getRawUiTree'].includes(String(name))) {
        return async () => {
          calls.push(String(name));
          if (name === 'listDevices') return [DEVICE];
          if (name === 'previewPng') return Buffer.from('screen');
          if (name === 'getRawUiTree') return [];
          throw new Error('no screen');
        };
      }
      return undefined;
    },
  }) as unknown as MobileDriver;
  const keyStore: KeyStore = {
    has: async () => { calls.push('keychain'); return false; },
    get: async () => undefined,
    set: async () => {},
    remove: async () => {},
  };
  const hub = await openHub(t, { port: 0, keyStore, maintenanceIntervalMs: 0, drivers: new DriverRegistry([driver]) });
  return { hub, calls, link: pageUrl(hub.baseUrl, {}).href };
}

/** The status and refusal code. It does not wait for the end, because streams have none. */
async function read(url: string, init: RequestInit = {}): Promise<[number, string | undefined]> {
  const abort = new AbortController();
  try {
    const res = await fetch(url, { ...init, signal: abort.signal });
    const { code } = res.status === 403 && init.method !== 'HEAD' ? ((await res.json()) as { code?: string }) : {};
    return [res.status, code];
  } finally {
    abort.abort();
  }
}

test('nothing can be read from the Hub without a key', async (t) => {
  const { hub, calls } = await openRecordingHub(t);
  const otherPort = pageHeaders('http://127.0.0.1:9').authorization!;
  for (const authorization of [undefined, 'Bearer null', `Bearer ${'0'.repeat(32)}`, otherPort]) {
    // Another program can send any Origin and header that the page sends.
    const headers = { origin: hub.baseUrl, 'sec-fetch-site': 'same-origin', ...(authorization ? { authorization } : {}) };
    for (const path of [...READS, '/api/a-route-added-later']) {
      assert.deepEqual([path, await read(hub.baseUrl + path, { headers })], [path, [403, 'PAGE_KEY_REQUIRED']]);
      assert.deepEqual([path, await read(hub.baseUrl + path, { headers, method: 'HEAD' })], [path, [403, undefined]]);
    }
  }
  assert.deepEqual(calls, [], 'no device or Keychain entry was touched');
});

test('windows recognize the Hub, and browsers load the page, without a key', async (t) => {
  const { hub } = await openRecordingHub(t);
  for (const path of ['/api/health', `/api/health?challenge=${'a'.repeat(32)}`, '/', '/ui/js/state.js']) {
    assert.deepEqual([path, await read(hub.baseUrl + path)], [path, [200, undefined]]);
  }
});

test('a window reads with its own key', async (t) => {
  const { hub } = await openRecordingHub(t);
  assert.deepEqual(await read(`${hub.baseUrl}/api/skydive/status`, { headers: windowHeaders(hub.baseUrl) }), [200, undefined]);
});

test('a signature opens one address, on one port, for a short time, and only for reading', async (t) => {
  const { hub, calls, link } = await openRecordingHub(t);
  const open = (path: string, init?: RequestInit) => read(hub.baseUrl + path, init);
  const snapshot = `/api/snapshot?${TARGET}&preview=1`;
  const signed = signedPath(link, snapshot);
  assert.deepEqual(await open(signed), [200, undefined]);
  calls.length = 0;

  const signature = signed.slice(signed.lastIndexOf('&sig='));
  const now = Date.now();
  const refused: Record<string, string> = {
    'another device': signed.replace(DEVICE.id, 'emulator-5556'),
    'another route': signed.replace('/api/snapshot', '/api/stream'),
    'another time': signed.replace(/&at=\d+/, `&at=${now + 1000}`),
    'something added in front': signed.replace('&at=', '&format=png&at='),
    'something added at the end': `${signed}&device=emulator-5556`,
    'a second signature': `${snapshot}&at=${now}${signature}${signature}`,
    'an empty signature': `${snapshot}&at=${now}&sig=`,
    'no time': `${snapshot}${signature}`,
    'too old': signedPath(link, snapshot, now - 90_000),
    'from the future': signedPath(link, snapshot, now + 90_000),
    'a time that is no number': signedPath(link, snapshot, 'soon'),
    'an empty time': signedPath(link, snapshot, ''),
    'another port': signedPath(pageUrl('http://127.0.0.1:9', {}).href, snapshot),
    'no key': signedPath(hub.baseUrl, snapshot),
  };
  for (const [name, path] of Object.entries(refused)) {
    assert.deepEqual([name, await open(path)], [name, [403, 'PAGE_KEY_REQUIRED']]);
  }
  assert.deepEqual(calls, []);
  const stop = signedPath(link, '/api/skydive/stop');
  assert.deepEqual(await open(stop, { method: 'POST', body: '{}' }), [403, 'PAGE_KEY_REQUIRED'], 'it changes nothing');
});

test('the Hub accepts every address that the page signs', async (t) => {
  const { hub, link } = await openRecordingHub(t);
  const page = await openPreviewPage(link.replace('/#', `/?platform=android&device=${encodeURIComponent("it's 100% ü&x")}&window=w#`), {
    '/api/devices': { ok: true, devices: [{ ...DEVICE, id: "it's 100% ü&x" }] },
    '/api/status': { ok: true, upstreams: {} },
  });
  await page.run(`document.getElementById('btn-shot').click()`);
  const reads = page.requests.filter(({ method }) => method === 'GET');
  const paths = new Set(reads.map(({ path }) => path));
  for (const path of ['devices', 'status', 'doctor', 'config', 'snapshot', 'skydive/status', 'skydive/events']) {
    assert.ok(paths.has(`/api/${path}`), `the page did not read ${path}`);
  }
  for (const { url, path } of reads) {
    const [status, code] = await read(hub.baseUrl + url);
    assert.deepEqual([path, status === 403, code], [path, false, undefined]);
  }
});
