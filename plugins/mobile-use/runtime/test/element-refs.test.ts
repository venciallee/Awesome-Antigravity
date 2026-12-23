import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, NormalizedPoint, RawUiNode } from '../src/drivers/types.ts';
import type { HubConnection } from '../src/hub/client.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { encodePng } from '../src/utils/png.ts';
import { inProcessHub } from './support/in-process-hub.ts';

const DEVICE = { platform: 'android', deviceId: 'emulator-5554' };

interface ToolReply {
  isError?: boolean;
  structuredContent: Record<string, unknown>;
}

/** One button per label, from top to bottom. The first one has its center at y = 0.05, the next at 0.15. */
function page(...labels: string[]): RawUiNode[] {
  return labels.map((label, index) => ({
    role: 'Button',
    label,
    testId: label.toLowerCase().replace(/ /g, '-'),
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x: 0, y: index / 10, width: 1, height: 0.1 },
  }));
}

const LIST = page('Search', 'Open settings', 'Help');
const SETTINGS = page('Back', 'Delete account', 'Sign out');

function openWindow(firstPage: RawUiNode[], connection: { address?: string; input?: HubConnection['input'] } = {}) {
  const device = { page: firstPage, taps: [] as number[] };
  const driver = {
    platform: 'android' as const,
    getRawUiTree: async () => device.page,
    tapPoint: async (_id: string, point: NormalizedPoint) => { device.taps.push(point.y); },
    swipe: async () => {},
    typeText: async () => {},
    takeScreenshot: async (_id: string, path: string) => {
      writeFileSync(path, encodePng({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) }));
    },
  } as unknown as MobileDriver;
  const drivers = new DriverRegistry([driver]);
  const shared = inProcessHub(drivers, connection.address);
  const { server } = createMobileUseServer({ drivers, hub: { ...shared, input: connection.input ?? shared.input } });
  const call = async (name: string, args: Record<string, unknown>): Promise<ToolReply> => {
    const reply = await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...DEVICE, ...args } },
    });
    return reply?.result as ToolReply;
  };
  const refOf = async (label: string, args: Record<string, unknown> = {}): Promise<string> => {
    const { nodes } = (await call('mobile_ui_tree', args)).structuredContent as { nodes: Array<{ ref: string; label: string }> };
    return nodes.find((node) => node.label === label)!.ref;
  };
  const assertText = async (text: string): Promise<ToolReply> => {
    const reply = await call('mobile_assert', { assertion: { type: 'text_present', text }, timeoutMs: 0 });
    assert.equal(reply.structuredContent.ok, true);
    return reply;
  };
  return { device, call, refOf, assertText };
}

test('a ref from before a tap stays stale after mobile_assert has read the new page', async () => {
  const { device, call, refOf, assertText } = openWindow(LIST);
  const ref = await refOf('Open settings');
  await call('mobile_tap', { ref });
  device.page = SETTINGS;
  await assertText('Delete account');

  for (const [tool, args] of [['mobile_tap', { ref }], ['mobile_type', { ref, text: 'hello' }]] as const) {
    const reply = await call(tool, args);
    assert.equal(reply.isError, true, tool);
    assert.equal(reply.structuredContent.code, 'STALE_REF', tool);
  }
  assert.deepEqual(device.taps, [0.15], 'only the first tap reached the device');
});

test('a ref from an older mobile_ui_tree result never means an element of a newer one', async () => {
  const { device, call, refOf } = openWindow(LIST);
  const beforeTap = await refOf('Open settings');
  await call('mobile_tap', { ref: beforeTap });
  device.page = SETTINGS;
  const replaced = await refOf('Sign out', { filter: 'sign' });
  const current = await refOf('Sign out');

  for (const ref of [beforeTap, replaced]) {
    assert.equal((await call('mobile_tap', { ref })).structuredContent.code, 'STALE_REF', ref);
  }
  await call('mobile_tap', { ref: current });
  assert.deepEqual(device.taps, [0.15, 0.25]);
});

test('mobile_assert does not renumber the refs of the tree that the agent has', async () => {
  const { device, call, refOf, assertText } = openWindow(LIST);
  const ref = await refOf('Help', { filter: 'help' });
  assert.equal(ref, '@e1');
  await assertText('Search');
  await call('mobile_tap', { ref });
  assert.deepEqual(device.taps, [0.25]);
});

test('mobile_assert reports no ref, and its page can be tapped by testId and text', async () => {
  const { device, call, refOf, assertText } = openWindow(LIST);
  for (const selector of [{ testId: 'sign-out' }, { text: 'Sign out' }]) {
    device.page = LIST;
    await call('mobile_tap', { ref: await refOf('Open settings') });
    device.page = SETTINGS;
    const reply = await assertText('Sign out');
    assert.doesNotMatch(JSON.stringify(reply), /@e\d/);
    await call('mobile_tap', selector);
  }
  assert.deepEqual(device.taps, [0.15, 0.25, 0.15, 0.25]);
});

test('refs are stale after input that ends in an error, because it may have reached the device', async () => {
  const { call, refOf } = openWindow(LIST, {
    input: async () => { throw Object.assign(new Error('No reply.'), { code: 'INPUT_UNCERTAIN' }); },
  });
  const start = { x: 0.5, y: 0.8 };
  for (const [tool, args] of [
    ['mobile_tap', { point: start }],
    ['mobile_type', { text: 'hello' }],
    ['mobile_swipe', { from: start, to: { x: 0.5, y: 0.2 } }],
    ['mobile_press_key', { key: 'back' }],
    ['mobile_app_action', { action: 'launch', target: 'com.example.app' }],
    ['mobile_fault_inject', { fault: 'orientation' }],
  ] as const) {
    const ref = await refOf('Help');
    assert.equal((await call(tool, args)).structuredContent.code, 'INPUT_UNCERTAIN', tool);
    assert.equal((await call('mobile_tap', { ref })).structuredContent.code, 'STALE_REF', tool);
  }
});

test('refs are stale after a scroll benchmark', async (t) => {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-refs-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const { call, refOf } = openWindow(LIST);
  const ref = await refOf('Help');
  const swipes = [{ from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 }, durationMs: 100 }];
  const bench = await call('mobile_perf_scroll_bench', { packageOrBundleId: 'com.example.app', swipes });
  assert.ok(bench.structuredContent.frameChecks, 'the benchmark ran');
  assert.equal((await call('mobile_tap', { ref })).structuredContent.code, 'STALE_REF');
});

test('refs are stale after a SkyDive run that another session replaced', async (t) => {
  // Stands in for a Hub with a configured model. It never reports the session that this window started.
  const hub = createServer((req, res) => {
    const sessionId = req.url === '/api/skydive/start' ? 'mine' : 'replacement';
    res.end(JSON.stringify({ ok: true, config: { hasApiKey: true }, session: { sessionId, status: 'running' } }));
  });
  await new Promise<void>((done) => hub.listen(0, '127.0.0.1', done));
  t.after(() => hub.close());
  const { call, refOf } = openWindow(LIST, { address: `http://127.0.0.1:${(hub.address() as AddressInfo).port}` });
  const ref = await refOf('Help');
  const run = await call('mobile_skydive_run', { goal: 'Open the settings page' });
  assert.equal(run.structuredContent.error, 'SkyDive session replaced.');
  assert.equal((await call('mobile_tap', { ref })).structuredContent.code, 'STALE_REF');
});
