import assert from 'node:assert/strict';
import { suite, test, type TestContext } from 'node:test';
import { EMULATOR, IsolatedMachine, waitFor, type McpWindow } from './support/mcp-window.ts';

const device = { platform: 'android', deviceId: EMULATOR };

async function machine(t: TestContext, env: NodeJS.ProcessEnv = {}): Promise<IsolatedMachine> {
  const created = await IsolatedMachine.create(env);
  t.after(() => created.destroy());
  return created;
}

async function preview(window: McpWindow): Promise<void> {
  const { structuredContent } = await window.call('mobile_ensure_preview', device);
  assert.equal(structuredContent.ok, true, structuredContent.error);
}

async function assertWorks(host: IsolatedMachine, window: McpWindow): Promise<void> {
  assert.equal(window.alive, true, 'the other window is still running');
  const tap = await window.call('mobile_tap', { ...device, point: { x: 0.5, y: 0.5 } });
  assert.equal(tap.structuredContent.ok, true, tap.structuredContent.error);
  assert.ok(await waitFor('the preview to answer', () => host.hubPid()));
}

// Each test has its own HOME, port and processes, so they can run side by side.
suite('two windows', { concurrency: 3 }, () => {
  test('stopping the preview in one window leaves the other window working', async (t) => {
    const host = await machine(t);
    const [first, second] = [host.openWindow(), host.openWindow()];
    await preview(first);
    await preview(second);
    await second.call('mobile_stop_preview');
    await assertWorks(host, first);
  });

  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    test(`closing the window that opened the preview (${signal}) leaves the other window working`, async (t) => {
      const host = await machine(t);
      const [first, second] = [host.openWindow(), host.openWindow()];
      await preview(first);
      await preview(second);
      first.proc.kill(signal);
      await first.exited;
      await assertWorks(host, second);
    });
  }

  test('input from two windows for one device never overlaps', async (t) => {
    const host = await machine(t);
    const windows = [host.openWindow(), host.openWindow()];
    const swipe = { ...device, from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 } };
    const replies = await Promise.all(windows.flatMap((window) => [1, 2, 3].map(() => window.call('mobile_swipe', swipe))));
    for (const { structuredContent } of replies) assert.equal(structuredContent.ok, true, structuredContent.error);
    const phases = host.inputs().map(({ phase }) => phase);
    assert.deepEqual(phases, Array.from({ length: 6 }, () => ['start', 'end']).flat());
  });
});
