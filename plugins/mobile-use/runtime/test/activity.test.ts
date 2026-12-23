import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import { withAgentActivity } from '../src/drivers/activity.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import type { AgentActivityInput } from '../src/hub/agent-activity.ts';
import type { PreviewHubHandle } from '../src/hub/server.ts';
import { createActivityReporter } from '../src/mcp/activity-reporter.ts';

const id = 'SIM-1';

function fakeRegistry(calls: string[]): DriverRegistry {
  const driver = {
    platform: 'ios',
    label: 'fake',
    async tapPoint(this: MobileDriver, deviceId: string) {
      calls.push(`tap ${deviceId}`);
      await this.swipe(deviceId, { from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, durationMs: 1 });
    },
    async swipe() { calls.push('swipe'); },
    async typeText(_deviceId: string, text: string) { throw new Error(`cannot type ${text}`); },
    async getRawUiTree() { return 'tree'; },
    async listDevices() { return []; },
  };
  return new DriverRegistry([driver as unknown as MobileDriver]);
}

test('Each action is announced once, with its position and result', async () => {
  const calls: string[] = [];
  const reports: AgentActivityInput[] = [];
  const driver = withAgentActivity(fakeRegistry(calls), (activity) => reports.push(activity)).get('ios');
  await driver.tapPoint(id, { x: .25, y: .5 });
  assert.deepEqual(calls, ['tap SIM-1', 'swipe']);
  assert.deepEqual(reports.map(({ action, state, x, y, ok }) => [action, state, x, y, ok]), [
    ['tap', 'start', .25, .5, undefined], ['tap', 'end', .25, .5, true],
  ]);
  assert.equal(reports[0]!.id, reports[1]!.id);

  await driver.tapPoint(id, { x: 0, y: 0 }, { longPressMs: 700 });
  assert.deepEqual([reports[2]!.action, reports[2]!.durationMs], ['press', 700]);
  assert.equal((driver as unknown as { label: string }).label, 'fake');
  await driver.listDevices();
  assert.equal(reports.length, 4, 'listing devices is not an action');
});

test('A failure is announced and passed on, and typed text is never part of a report', async () => {
  const reports: AgentActivityInput[] = [];
  const driver = withAgentActivity(fakeRegistry([]), (activity) => reports.push(activity)).get('ios');
  await assert.rejects(driver.typeText(id, 'my secret'), /cannot type/);
  assert.deepEqual(reports.map(({ action, state, ok }) => [action, state, ok]), [['type', 'start', undefined], ['type', 'end', false]]);
  assert.doesNotMatch(JSON.stringify(reports), /secret/);
});

test('Reading the screen can be left out', async () => {
  const actions: string[] = [];
  const report = ({ action }: AgentActivityInput) => { actions.push(action); };
  await withAgentActivity(fakeRegistry([]), report, { observations: false }).get('ios').getRawUiTree(id);
  assert.deepEqual(actions, []);
  await withAgentActivity(fakeRegistry([]), report).get('ios').getRawUiTree(id);
  assert.deepEqual(actions, ['read', 'read']);
});

function useHubPort(t: TestContext, port: number): void {
  const before = process.env.MOBILE_USE_HUB_PORT;
  process.env.MOBILE_USE_HUB_PORT = String(port);
  t.after(() => {
    if (before === undefined) delete process.env.MOBILE_USE_HUB_PORT;
    else process.env.MOBILE_USE_HUB_PORT = before;
  });
}

const activity = (state: 'start' | 'end'): AgentActivityInput => ({ platform: 'ios', deviceId: id, id: '1', action: 'tap', state });

test('A Hub in this process is told directly, another one over HTTP and in order', async (t) => {
  const direct: string[] = [];
  const hub = { reportActivity: ({ state }: AgentActivityInput) => { direct.push(state); } } as unknown as PreviewHubHandle;
  createActivityReporter(() => hub)(activity('start'));
  assert.deepEqual(direct, ['start']);

  const received: string[] = [];
  let finish: () => void = () => {};
  const both = new Promise<void>((resolve) => { finish = resolve; });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { state } = JSON.parse(body) as AgentActivityInput;
    // The start takes longer, and must still come first.
    if (state === 'start') await new Promise((resolve) => setTimeout(resolve, 40));
    received.push(`${req.url} ${state}`);
    res.end('{}');
    if (received.length === 2) finish();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  useHubPort(t, (server.address() as AddressInfo).port);
  const report = createActivityReporter(() => undefined);
  report(activity('start'));
  report(activity('end'));
  await both;
  assert.deepEqual(received, ['/api/agent-activity start', '/api/agent-activity end']);
});

test('Without a Hub the reporter stops asking for a while and never throws', async (t) => {
  let requests = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { requests += 1; throw new Error('refused'); };
  t.after(() => { globalThis.fetch = original; });
  const report = createActivityReporter(() => undefined);
  report(activity('start'));
  await new Promise((resolve) => setImmediate(resolve));
  report(activity('end'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 1);
});
