import assert from 'node:assert/strict';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, NormalizedPoint, RawUiNode } from '../src/drivers/types.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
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

function openWindow(firstPage: RawUiNode[]) {
  const device = { page: firstPage, taps: [] as number[] };
  const driver = {
    platform: 'android' as const,
    getRawUiTree: async () => device.page,
    tapPoint: async (_id: string, point: NormalizedPoint) => { device.taps.push(point.y); },
    typeText: async () => {},
  } as unknown as MobileDriver;
  const drivers = new DriverRegistry([driver]);
  const { server } = createMobileUseServer({ drivers, hub: inProcessHub(drivers) });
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
