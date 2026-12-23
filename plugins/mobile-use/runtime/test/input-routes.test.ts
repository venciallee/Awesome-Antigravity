import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { AgentActivityFeed, parseAgentActivity } from '../src/hub/agent-activity.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { pageHeaders } from './support/hub-access.ts';

interface Calls { keys: unknown[]; text: string[]; postures: unknown[] }

async function openHub(t: TestContext, options: { live: boolean }) {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const directory = mkdtempSync(join(tmpdir(), 'input-routes-'));
  process.env.MOBILE_USE_STATE_DIR = directory;
  const calls: Calls = { keys: [], text: [], postures: [] };
  const driver = {
    platform: 'ios',
    listDevices: async () => [],
    typeText: async (_id: string, text: string) => { calls.text.push(`typed ${text}`); },
    ...(options.live ? {
      sendKeys: async (_id: string, events: unknown) => { calls.keys.push(events); return true; },
      insertText: async (_id: string, text: string) => { calls.text.push(text); },
      setDuoPosture: async (id: string, posture?: string) => { calls.postures.push(posture); return id === 'DUO'; },
    } : {}),
  } as unknown as MobileDriver;
  const hub = await startPreviewHub({ port: 0, drivers: new DriverRegistry([driver]) });
  t.after(async () => {
    await hub.close();
    rmSync(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
  });
  const post = async (path: string, body: object) => {
    const response = await fetch(hub.baseUrl + path, {
      method: 'POST', headers: pageHeaders(hub.baseUrl), body: JSON.stringify(body),
    });
    return response.status;
  };
  return { hub, calls, post };
}

const device = { platform: 'ios', deviceId: 'SIM-1' };

test('Keys and text reach the device, and bad input does not', async (t) => {
  const { calls, post } = await openHub(t, { live: true });
  const events = [{ usage: 4, down: true }, { usage: 4, down: false }];
  assert.equal(await post('/api/keys', { ...device, events }), 200);
  assert.deepEqual(calls.keys, [events]);
  for (const bad of [
    [], 'a', [{ usage: 3, down: true }], [{ usage: 232, down: true }], [{ usage: 4.5, down: true }],
    [{ usage: 4 }], [null], Array.from({ length: 129 }, () => events[0]),
  ]) assert.equal(await post('/api/keys', { ...device, events: bad }), 400);
  assert.equal(await post('/api/keys', { ...device, platform: 'tv', events }), 400);
  assert.equal(calls.keys.length, 1);

  assert.equal(await post('/api/text', { ...device, text: '你好 👋' }), 200);
  assert.deepEqual(calls.text, ['你好 👋']);
  assert.equal(await post('/api/text', { ...device, text: '' }), 400);
  assert.equal(await post('/api/text', { ...device, text: 'x'.repeat(20_001) }), 413);
  assert.equal(calls.text.length, 1);
});

test('A device without a live keyboard says so and still takes text', async (t) => {
  const { calls, post } = await openHub(t, { live: false });
  assert.equal(await post('/api/keys', { ...device, events: [{ usage: 4, down: true }] }), 503);
  assert.equal(await post('/api/text', { ...device, text: 'hello' }), 200);
  assert.deepEqual(calls.text, ['typed hello']);
  assert.equal(await post('/api/duo/posture', { deviceId: 'DUO', posture: 'folded' }), 409);
});

test('Folding takes a posture, or flips without one', async (t) => {
  const { calls, post } = await openHub(t, { live: true });
  assert.equal(await post('/api/duo/posture', { deviceId: 'DUO', posture: 'unfolded' }), 200);
  assert.equal(await post('/api/duo/posture', { deviceId: 'DUO' }), 200);
  assert.deepEqual(calls.postures, ['unfolded', undefined]);
  assert.equal(await post('/api/duo/posture', { deviceId: 'DUO', posture: 'half' }), 400);
  assert.equal(await post('/api/duo/posture', { posture: 'folded' }), 400);
  assert.equal(calls.postures.length, 2);
  assert.equal(await post('/api/duo/posture', { deviceId: 'SIM-1', posture: 'folded' }), 409);
});

test('Agent activity is kept per device and read from where the caller left off', async (t) => {
  const { hub, post } = await openHub(t, { live: true });
  const tap = { ...device, id: 'a', action: 'tap', state: 'start', x: 0.5, y: 0.25 };
  assert.equal(await post('/api/agent-activity', tap), 200);
  assert.equal(await post('/api/agent-activity', { ...tap, deviceId: 'SIM-2' }), 200);
  assert.equal(await post('/api/agent-activity', { ...tap, action: 'explode' }), 400);
  const read = async (query: string) => {
    const response = await fetch(`${hub.baseUrl}/api/agent-activity?${query}`, { headers: pageHeaders(hub.baseUrl) });
    return { status: response.status, body: await response.json() as { seq: number; activities: Array<{ x: number }> } };
  };
  const all = await read('platform=ios&device=SIM-1&since=0');
  assert.equal(all.body.seq, 2);
  assert.deepEqual(all.body.activities.map(({ x }) => x), [0.5]);
  assert.deepEqual((await read('platform=ios&device=SIM-1')).body.activities, []);
  assert.equal((await read('platform=ios')).status, 400);
});

test('Activity keeps known fields only', () => {
  const parsed = parseAgentActivity({
    ...device, id: 'a', action: 'type', state: 'start', x: 4, y: -1, durationMs: 1e9, detail: 'My password!', text: 'secret', ok: 'yes',
  });
  assert.deepEqual(parsed, { ...device, id: 'a', action: 'type', state: 'start' });
  for (const bad of [null, 'tap', {}, { ...device, id: 'a', action: 'tap', state: 'middle' }, { ...device, id: '', action: 'tap', state: 'end' }]) {
    assert.equal(parseAgentActivity(bad), null);
  }
});

test('One broken listener does not hide activity from the others', () => {
  const feed = new AgentActivityFeed();
  const seen: number[] = [];
  feed.subscribe(() => { throw new Error('closed'); });
  const stop = feed.subscribe(({ seq }) => seen.push(seq));
  const activity = { platform: 'ios', deviceId: 'SIM-1', id: 'a', action: 'tap', state: 'start' } as const;
  feed.publish(activity);
  stop();
  feed.publish(activity);
  assert.deepEqual(seen, [1]);
  for (let i = 0; i < 100; i += 1) feed.publish(activity);
  assert.equal(feed.since(0, 'ios', 'SIM-1').length, 64);
});
