import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { withAgentActivity } from '../src/drivers/activity.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { isWindowRequest } from '../src/hub/access.ts';
import type { AgentActivityInput } from '../src/hub/agent-activity.ts';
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

function useOwnState(t: TestContext): void {
  const before = process.env.MOBILE_USE_STATE_DIR;
  const directory = mkdtempSync(join(tmpdir(), 'activity-'));
  process.env.MOBILE_USE_STATE_DIR = directory;
  t.after(() => {
    if (before === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = before;
    rmSync(directory, { recursive: true, force: true });
  });
}

const activity = (state: 'start' | 'end'): AgentActivityInput => ({ platform: 'ios', deviceId: id, id: '1', action: 'tap', state });

test('The Hub is told in order, with the key of its windows', async (t) => {
  useOwnState(t);
  const received: string[] = [];
  let finish: () => void = () => {};
  const both = new Promise<void>((resolve) => { finish = resolve; });
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { state } = JSON.parse(body) as AgentActivityInput;
    // The start takes longer, and must still come first.
    if (state === 'start') await new Promise((resolve) => setTimeout(resolve, 40));
    received.push(`${req.url} ${state} ${isWindowRequest(req.headers.authorization, port)}`);
    res.end('{}');
    if (received.length === 2) finish();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const report = createActivityReporter({ locate: async () => `http://127.0.0.1:${port}` });
  report(activity('start'));
  report(activity('end'));
  await both;
  assert.deepEqual(received, ['/api/agent-activity start true', '/api/agent-activity end true']);
});

test('Without a Hub the reporter stops asking for a while and never throws', async () => {
  let searches = 0;
  for (const locate of [async () => null, async () => { throw new Error('refused'); }]) {
    searches = 0;
    const report = createActivityReporter({ locate: () => { searches += 1; return locate(); } });
    report(activity('start'));
    report(activity('end'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    report(activity('start'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(searches, 1);
  }
});
