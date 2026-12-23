import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import type { SetupRunner } from '../src/cli/setup.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { windowHeaders } from '../src/hub/access.ts';
import { HUB_API_VERSION } from '../src/hub/discovery.ts';
import { openLease } from '../src/hub/lease-connection.ts';
import type { PreviewTarget } from '../src/hub/leases.ts';
import { startPreviewHub, type HubStopReason, type PreviewHubOptions } from '../src/hub/server.ts';
import { encodePacket, VIDEO_PACKET } from '../src/hub/video-hub.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { isolateState, pageHeaders } from './support/hub-access.ts';
import { inProcessHub } from './support/in-process-hub.ts';
import { waitFor } from './support/mcp-window.ts';

const phone: PreviewTarget = { platform: 'ios', deviceId: 'PHONE' };
const point = { x: 0.5, y: 0.5 };
const keyStore = {
  available: false,
  has: async () => false,
  get: async () => undefined,
  set: async () => {},
  remove: async () => {},
};

function fakeStream(): ChildProcess {
  const stdout = new PassThrough();
  setImmediate(() => stdout.write(Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])));
  return Object.assign(new EventEmitter(), { stdout, kill: () => { stdout.destroy(); return true; } }) as unknown as ChildProcess;
}

function fakeVideo(): ChildProcess {
  const stdout = new PassThrough();
  // 100 x 200, then a key frame. The stream goes on until someone stops it.
  setImmediate(() => {
    stdout.write(encodePacket(VIDEO_PACKET.config, Buffer.from([0, 100, 0, 200, 1, 2, 3])));
    stdout.write(encodePacket(VIDEO_PACKET.key, Buffer.from([1, 2, 3])));
  });
  const stdin = Object.assign(new EventEmitter(), { writable: true, write: () => true });
  return Object.assign(new EventEmitter(), { stdout, stdin, kill: () => true }) as unknown as ChildProcess;
}

/** A Hub in this process with a driver that records what it was asked to do. */
async function openHub(t: TestContext, options: Partial<PreviewHubOptions> = {}) {
  isolateState(t);
  const log: string[] = [];
  const record = (name: string, ms = 0) => async () => {
    log.push(`${name} start`);
    await new Promise((done) => setTimeout(done, ms));
    log.push(`${name} end`);
  };
  const driver = {
    platform: 'ios',
    listDevices: async () => [],
    startMjpegStream: async () => fakeStream(),
    tapPoint: record('tap', 20),
    swipe: record('swipe', 150),
    typeText: async () => { throw Object.assign(new Error('Keyboard is hidden.'), { code: 'NO_KEYBOARD' }); },
    sendTouch: async (_id: string, phase: string) => { log.push(phase); return true; },
    sendKeys: async (_id: string, events: Array<{ down: boolean }>) => { log.push(`keys ${events.map(({ down }) => (down ? 'down' : 'up'))}`); return true; },
    insertText: async (_id: string, text: string) => { log.push(`insert ${text}`); },
    setDuoPosture: async (_id: string, posture: string) => { log.push(posture); return true; },
    startVideoStream: async () => fakeVideo(),
  } as unknown as MobileDriver;
  const stops: HubStopReason[] = [];
  const hub = await startPreviewHub({
    port: 0,
    keyStore,
    drivers: new DriverRegistry([driver]),
    onStop: (reason) => { stops.push(reason); },
    ...options,
  });
  t.after(() => hub.close());
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${hub.baseUrl}/api/${path}`, { method: 'POST', headers: windowHeaders(hub.baseUrl), body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const join = (windowId: string, previews: PreviewTarget[] = [], projectRoot?: string) =>
    openLease(hub.baseUrl, { windowId, previews, projectRoot }, { onReplacing() {}, onClosed() {} });
  return { hub, log, stops, post, join };
}

const send = (step: object) => ({ ...phone, windowId: 'a', steps: [step] });
const swipeStep = { type: 'swipe', segment: { from: point, to: point } };

test('stopping one device ends its stream only if no other window previews it', async (t) => {
  const { hub, post, join } = await openHub(t);
  await join('a', [phone]);
  const other = await join('b', [phone]);
  const page = await fetch(`${hub.baseUrl}/api/stream?platform=ios&device=PHONE`, { headers: pageHeaders(hub.baseUrl) });
  void page.arrayBuffer().catch(() => {});
  const stop = async () => (await post('lease/release', { windowId: 'a', ...phone })).body;
  assert.deepEqual(await stop(), { ok: true, hubStopped: false, otherWindows: 1, stoppedStreams: [] });
  other.close();
  const last = await waitFor('the other lease to end', async () => {
    const reply = await stop();
    return reply.otherWindows === 0 ? reply : null;
  });
  assert.deepEqual(last.stoppedStreams, [phone]);
});

test('stopping the whole preview ends the streams that only this window previews', async (t) => {
  const { hub, post, join } = await openHub(t);
  const tablet: PreviewTarget = { platform: 'ios', deviceId: 'TABLET' };
  await join('a', [phone, tablet]);
  await join('b', [tablet]);
  for (const { deviceId } of [phone, tablet]) {
    void fetch(`${hub.baseUrl}/api/stream?platform=ios&device=${deviceId}`, { headers: pageHeaders(hub.baseUrl) }).then((page) => page.arrayBuffer()).catch(() => {});
  }
  await waitFor('both streams', async () => {
    const status = await (await fetch(`${hub.baseUrl}/api/status`, { headers: pageHeaders(hub.baseUrl) })).json() as { diagnostics: { stream: { activeStreams: number } } };
    return status.diagnostics.stream.activeStreams === 2;
  });
  const { body } = await post('lease/release', { windowId: 'a' });
  assert.deepEqual([body.otherWindows, body.stoppedStreams], [1, [phone]]);
});

test('a Hub that closes answers waiting input first, so its window can use the next Hub', async (t) => {
  const { hub, log, post } = await openHub(t);
  const running = post('input', send(swipeStep)).catch(() => 'connection closed');
  await waitFor('the swipe to start', () => log.length === 1);
  const waiting = post('input', send({ type: 'tap', point }));
  await new Promise((done) => setTimeout(done, 30));
  await hub.close();
  const { status, body } = await waiting;
  assert.deepEqual([status, body.code], [503, 'HUB_REPLACED']);
  await running;
  assert.equal(log.includes('tap start'), false);
});

test('a click that waits is dropped when its page goes away', async (t) => {
  const { hub, log, post } = await openHub(t);
  const swiping = post('input', send(swipeStep));
  await waitFor('the swipe to start', () => log.length === 1);
  const page = new AbortController();
  const click = fetch(`${hub.baseUrl}/api/tap`, {
    method: 'POST', headers: pageHeaders(hub.baseUrl), body: JSON.stringify({ ...phone, ...point }), signal: page.signal,
  });
  setTimeout(() => page.abort(), 40);
  await assert.rejects(click);
  await swiping;
  await post('input', send(swipeStep));
  assert.equal(log.includes('tap start'), false);
});

test('releasing the last lease stops the Hub, but not while a setup job runs', async (t) => {
  let running = true;
  const setup = { listJobs: () => (running ? [{ status: 'running' }] : []) } as unknown as SetupRunner;
  const { post, stops } = await openHub(t, { setup });
  assert.equal((await post('lease/release', { windowId: 'a' })).body.hubStopped, false);
  running = false;
  assert.equal((await post('lease/release', { windowId: 'a' })).body.hubStopped, true);
  await waitFor('the Hub to stop', () => stops.length > 0);
  assert.deepEqual(stops, ['unused']);
  assert.deepEqual((await post('input', send({ type: 'tap', point }))).body.code, 'HUB_REPLACED');
});

test('only a newer Hub can take over, and not while work is running', async (t) => {
  let running = true;
  const setup = { listJobs: () => (running ? [{ status: 'running' }] : []) } as unknown as SetupRunner;
  const { post, stops, log } = await openHub(t, { setup });
  const handOver = async (apiVersion: unknown) => (await post('handover', { apiVersion })).body.code;
  assert.equal(await handOver(HUB_API_VERSION), 'NOT_NEWER');
  assert.equal(await handOver(undefined), 'NOT_NEWER');
  assert.equal(await handOver(HUB_API_VERSION + 1), 'HUB_BUSY');
  assert.equal((await post('input', send({ type: 'tap', point }))).status, 200, 'a refused handover changes nothing');
  running = false;
  const swiping = post('input', send(swipeStep));
  await waitFor('the swipe to start', () => log.includes('swipe start'));
  assert.equal(log.includes('swipe end'), false);
  assert.equal(await handOver(HUB_API_VERSION + 1), undefined);
  assert.equal(log.includes('swipe end'), true, 'running input finished first');
  assert.equal((await swiping).status, 200);
  assert.deepEqual(stops, ['handover']);
});

test('a Hub without a process of its own refuses to stop or restart', async (t) => {
  const { hub, post } = await openHub(t, { onStop: undefined });
  assert.equal((await post('restart', {})).status, 409);
  assert.equal((await post('handover', { apiVersion: HUB_API_VERSION + 1 })).status, 409);
  assert.equal((await post('lease/release', { windowId: 'a' })).body.hubStopped, false);
  assert.equal((await fetch(`${hub.baseUrl}/api/health`)).status, 200);
});

test('input from a window waits for a drag and for taps on the preview page', async (t) => {
  const { log, post } = await openHub(t);
  const touch = (phase: string) => post('touch', { ...phone, gestureId: 'g', phase, ...point });
  assert.equal((await touch('down')).status, 200);
  const swiping = post('input', send(swipeStep));
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await touch('move')).status, 200);
  assert.equal((await touch('up')).status, 200);
  const tapping = post('tap', { ...phone, ...point });
  await Promise.all([swiping, tapping]);
  assert.deepEqual(log, ['down', 'move', 'up', 'swipe start', 'swipe end', 'tap start', 'tap end']);
});

test('live keys, inserted text and folding wait for the input of a window', async (t) => {
  const { log, post } = await openHub(t);
  const swiping = post('input', send(swipeStep));
  await waitFor('the swipe to start', () => log.length === 1);
  const key = { usage: 4 };
  const replies = [
    post('keys', { ...phone, events: [{ ...key, down: true }, { ...key, down: false }] }),
    post('text', { ...phone, text: '你好' }),
    post('duo/posture', { deviceId: phone.deviceId, posture: 'folded' }),
  ];
  assert.deepEqual((await Promise.all(replies)).map(({ status }) => status), [200, 200, 200]);
  await swiping;
  assert.deepEqual(log.slice(0, 2), ['swipe start', 'swipe end']);
  assert.deepEqual(log.slice(2).sort(), ['folded', 'insert 你好', 'keys down,up']);
});

test('nothing comes between a key press and its release, except more keys of the same keyboard', async (t) => {
  const { log, post } = await openHub(t);
  const keys = (keyboardId: string, ...events: Array<[usage: number, down: boolean]>) =>
    post('keys', { ...phone, keyboardId, events: events.map(([usage, down]) => ({ usage, down })) });
  const shift = 225;
  await keys('page 1', [shift, true]);
  const waiting = [
    post('input', send({ type: 'tap', point })),
    post('text', { ...phone, text: 'hi' }),
    keys('page 2', [5, true], [5, false]),
  ];
  await new Promise((done) => setTimeout(done, 60));
  await keys('page 1', [4, true], [4, false]);
  assert.deepEqual(log, ['keys down', 'keys down,up']);
  await keys('page 1', [shift, false]);
  assert.deepEqual((await Promise.all(waiting)).map(({ status }) => status), [200, 200, 200]);
  assert.equal(log[2], 'keys up');
  assert.deepEqual(log.slice(3).sort(), ['insert hi', 'keys down,up', 'tap end', 'tap start']);
});

test('a Hub that closes lifts the keys that are down', async (t) => {
  const { hub, log, post } = await openHub(t);
  await post('keys', { ...phone, keyboardId: 'page', events: [{ usage: 4, down: true }] });
  await hub.close();
  assert.deepEqual(log, ['keys down', 'keys up']);
});

test('a key goes up at once, and also when the press it was sent with is dropped', async (t) => {
  const { hub, log, post } = await openHub(t);
  const swiping = post('input', send(swipeStep));
  await waitFor('the swipe to start', () => log.length === 1);
  assert.equal((await post('keys', { ...phone, events: [{ usage: 4, down: false }] })).status, 200);
  const page = new AbortController();
  const events = [{ usage: 5, down: true }, { usage: 4, down: false }];
  const typing = fetch(`${hub.baseUrl}/api/keys`, {
    method: 'POST', headers: windowHeaders(hub.baseUrl), body: JSON.stringify({ ...phone, events }), signal: page.signal,
  });
  setTimeout(() => page.abort(), 40);
  await assert.rejects(typing);
  await swiping;
  await post('input', send({ type: 'tap', point }));
  assert.deepEqual(log, ['swipe start', 'keys up', 'keys up', 'swipe end', 'tap start', 'tap end']);
});

test('input of a window is announced once, when its turn comes, and input of a person is not', async (t) => {
  const { hub, log, post } = await openHub(t);
  const announced = async () => {
    const res = await fetch(`${hub.baseUrl}/api/agent-activity?platform=ios&device=PHONE&since=0`, { headers: pageHeaders(hub.baseUrl) });
    return ((await res.json()) as { activities: Array<{ action: string; state: string }> }).activities.map(({ action, state }) => `${action} ${state}`);
  };
  const swiping = post('swipe', { ...phone, from: point, to: point });
  await waitFor('the swipe to start', () => log.length === 1);
  const tapping = post('input', send({ type: 'tap', point }));
  await new Promise((done) => setTimeout(done, 40));
  assert.deepEqual(await announced(), []);
  await Promise.all([swiping, tapping]);
  assert.deepEqual(await announced(), ['tap start', 'tap end']);
});

test('stopping a preview also ends its H.264 video', async (t) => {
  const { hub, post, join } = await openHub(t);
  await join('a', [phone]);
  await join('b');
  const page = await fetch(`${hub.baseUrl}/api/stream/h264?platform=ios&device=PHONE`, { headers: pageHeaders(hub.baseUrl) });
  assert.equal(page.status, 200);
  let ended = false;
  void page.arrayBuffer().catch(() => {}).then(() => { ended = true; });
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(ended, false);
  assert.deepEqual((await post('lease/release', { windowId: 'a', ...phone })).body.stoppedStreams, [phone]);
  await waitFor('the video to end', () => ended);
});

test('what an agent reads in a window is announced, with single tools and in a test flow', async (t) => {
  const { hub } = await openHub(t);
  const drivers = new DriverRegistry([{
    platform: 'ios',
    listDevices: async () => [{ id: phone.deviceId, platform: 'ios', name: 'Phone', state: 'booted', isSimulator: true }],
    getRawUiTree: async () => [],
  } as unknown as MobileDriver]);
  const { server } = createMobileUseServer({ drivers, hub: inProcessHub(drivers, hub.baseUrl) });
  const reads = async () => {
    const res = await fetch(`${hub.baseUrl}/api/agent-activity?platform=ios&device=PHONE&since=0`, { headers: pageHeaders(hub.baseUrl) });
    return ((await res.json()) as { activities: Array<{ action: string; state: string }> }).activities.filter(({ action, state }) => action === 'read' && state === 'end').length;
  };
  const call = (name: string, args: object) =>
    server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...phone, ...args } } });
  await call('mobile_ui_tree', {});
  await waitFor('the first read', async () => (await reads()) === 1);
  await call('mobile_skydive_run', { mode: 'agent', goal: 'check', testSteps: [{ action: 'assert', timeoutMs: 0, assertion: { type: 'text_present', text: 'Hello' } }] });
  await waitFor('the read of the flow', async () => (await reads()) > 1);
});

test('input reports what the driver said, and refuses unknown requests', async (t) => {
  const { post } = await openHub(t);
  const typed = await post('input', send({ type: 'text', text: 'hi' }));
  assert.deepEqual([typed.status, typed.body], [500, { ok: false, code: 'NO_KEYBOARD', error: 'Keyboard is hidden.' }]);
  for (const [path, body] of [
    ['input', { ...phone, steps: [] }],
    ['input', { ...send({ type: 'tap', point }), platform: 'windows' }],
    ['input', { ...send({ type: 'tap', point }), deviceId: '' }],
    ['lease', { windowId: '../x' }],
    ['lease', { windowId: 'a', previews: [{ platform: 'ios' }] }],
    ['lease/release', {}],
  ] as const) assert.equal((await post(path, body)).status, 400, JSON.stringify([path, body]));
  assert.equal((await post('lease/update', { windowId: 'nobody' })).status, 404);
});

test('each window sees its own project settings', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-projects-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const projects = ['shop', 'news'].map((projectName) => {
    mkdirSync(join(dir, projectName, '.agents'), { recursive: true });
    writeFileSync(join(dir, projectName, '.agents', 'mobile-use.json'), JSON.stringify({ projectName }));
    return projectName;
  });
  const { hub, join: joinHub } = await openHub(t);
  for (const name of projects) await joinHub(name, [], join(dir, name));
  for (const name of projects) {
    const status = (await (await fetch(`${hub.baseUrl}/api/status?window=${name}`, { headers: pageHeaders(hub.baseUrl) })).json()) as { projectName: string };
    assert.equal(status.projectName, name);
  }
});

test('typing into an element is sent as one item, so nothing can come between the tap and the text', async () => {
  const drivers = new DriverRegistry([{
    platform: 'ios',
    getRawUiTree: async () => [{
      role: 'textfield', label: 'Name', visible: true, enabled: true, interactive: true,
      bounds: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
    }],
  } as unknown as MobileDriver]);
  const items: string[][] = [];
  const hub = {
    ...inProcessHub(drivers),
    input: async (_platform: string, _id: string, steps: readonly { type: string }[]) => {
      items.push(steps.map(({ type }) => type));
      return [];
    },
  };
  const { server } = createMobileUseServer({ drivers, hub });
  const call = async (name: string, args: object) => {
    const reply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...phone, ...args } } });
    return (reply?.result as { structuredContent: { ok: boolean; nodes?: { ref: string }[] } }).structuredContent;
  };
  const ref = (await call('mobile_ui_tree', {})).nodes?.[0]?.ref;
  assert.equal((await call('mobile_type', { ref, text: 'Ada' })).ok, true);
  assert.equal((await call('mobile_type', { text: 'Ada' })).ok, true);
  assert.deepEqual(items, [['tap', 'text'], ['text']]);
});
