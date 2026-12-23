import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { suite, test, type TestContext } from 'node:test';
import { HUB_API_VERSION } from '../src/hub/discovery.ts';
import { pageHeadersFromLink, signedPath } from './support/hub-access.ts';
import { EMULATOR, IsolatedMachine, isRunning, waitFor, type McpWindow, type ToolReply } from './support/mcp-window.ts';

const device = { platform: 'android', deviceId: EMULATOR };
const swipe = { ...device, from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 } };

async function machine(t: TestContext, env: NodeJS.ProcessEnv = {}): Promise<IsolatedMachine> {
  const host = await IsolatedMachine.create(env);
  t.after(() => host.destroy());
  return host;
}

function assertOk({ structuredContent }: ToolReply): ToolReply['structuredContent'] {
  assert.equal(structuredContent.ok, true, structuredContent.error);
  return structuredContent;
}

async function preview(window: McpWindow) {
  return assertOk(await window.call('mobile_ensure_preview', device));
}

async function tap(window: McpWindow) {
  return assertOk(await window.call('mobile_tap', { ...device, point: { x: 0.5, y: 0.5 } }));
}

async function runningHub(host: IsolatedMachine) {
  return waitFor('a Preview Hub', () => host.hub());
}

/** Both windows still work, and both hold a lease on the same Hub. */
async function assertShared(host: IsolatedMachine, windows: readonly [McpWindow, McpWindow]): Promise<void> {
  const { pid } = await runningHub(host);
  for (const window of windows) await tap(window);
  const released = assertOk(await windows[1].call('mobile_stop_preview'));
  assert.deepEqual([released.hubStopped, released.otherWindows], [false, 1]);
  assert.equal(await host.hubPid(), pid);
}

// Each test has its own HOME, port and processes, so they can run side by side.
suite('the Preview Hub process', { concurrency: 3 }, () => {
  test('a Hub stays while a window holds a lease, and exits once it is idle', async (t) => {
    const host = await machine(t, { MOBILE_USE_HUB_IDLE_MS: '300' });
    const window = host.openWindow();
    await tap(window);
    const { pid } = await runningHub(host);
    await new Promise((done) => setTimeout(done, 1000));
    assert.equal(await host.hubPid(), pid, 'the lease keeps the Hub running');
    window.proc.kill('SIGKILL');
    await window.exited;
    await waitFor('the idle Hub to exit', () => !isRunning(pid));
  });

  test('the last window that stops its preview ends the Hub, and a later call starts a new one', async (t) => {
    const host = await machine(t);
    const window = host.openWindow();
    await preview(window);
    const { pid } = await runningHub(host);
    assert.equal(assertOk(await window.call('mobile_stop_preview')).hubStopped, true);
    await waitFor('the Hub to exit', () => !isRunning(pid));
    await tap(window);
    assert.notEqual((await runningHub(host)).pid, pid);
  });

  test('stop and preview calls of one window that overlap run in order', async (t) => {
    const host = await machine(t);
    const window = host.openWindow();
    await preview(window);
    const [stopped] = await Promise.all([window.call('mobile_stop_preview'), preview(window)]);
    assert.equal(assertOk(stopped).hubStopped, true);
    const { baseUrl } = await runningHub(host);
    assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
    const again = assertOk(await window.call('mobile_stop_preview'));
    assert.equal(again.hubStopped, true, 'the later preview has its own lease');
  });

  test('a newer window upgrades the Hub, and the older window keeps working', async (t) => {
    const host = await machine(t);
    const older = host.openWindow(host.installOlderRelease());
    await preview(older);
    const before = await runningHub(host);
    assert.equal(before.apiVersion, HUB_API_VERSION - 1);
    const newer = host.openWindow();
    await preview(newer);
    const after = await runningHub(host);
    assert.deepEqual([after.apiVersion, after.port], [HUB_API_VERSION, before.port]);
    await waitFor('the old Hub to exit', () => !isRunning(before.pid));
    await assertShared(host, [older, newer]);
  });

  test('an upgrade waits while the older Hub is busy, and happens at a later preview', async (t) => {
    const host = await machine(t);
    const older = host.openWindow(host.installOlderRelease());
    await preview(older);
    const before = await runningHub(host);
    host.holdInput();
    const swiping = older.call('mobile_swipe', swipe);
    await waitFor('the swipe to start', () => host.inputs().length > 0);
    const newer = host.openWindow();
    await preview(newer);
    assert.equal(await host.hubPid(), before.pid, 'the busy Hub stays');
    host.releaseInput();
    assertOk(await swiping);
    await preview(newer);
    assert.equal((await runningHub(host)).apiVersion, HUB_API_VERSION);
  });

  test('the Hub shows devices only to someone who has the link from a window', async (t) => {
    const host = await machine(t);
    const link = String((await preview(host.openWindow())).previewUrl);
    const { origin } = new URL(link);
    const read = async (path: string) => {
      const res = await fetch(origin + path);
      return { status: res.status, body: (await res.json()) as { devices?: { id: string }[] } };
    };
    assert.equal((await read('/api/devices')).status, 403);
    const { status, body } = await read(signedPath(link, '/api/devices'));
    assert.deepEqual([status, body.devices?.some(({ id }) => id === EMULATOR)], [200, true]);
  });

  test('restarting the Hub leaves both windows working', async (t) => {
    const host = await machine(t);
    const windows = [host.openWindow(), host.openWindow()] as const;
    const [{ previewUrl }] = [await preview(windows[0]), await preview(windows[1])];
    const before = await runningHub(host);
    const res = await fetch(`${before.baseUrl}/api/restart`, { method: 'POST', headers: pageHeadersFromLink(String(previewUrl)) });
    assert.equal(res.status, 200);
    const after = await waitFor('the new Hub', async () => {
      const hub = await host.hub();
      return hub && hub.pid !== before.pid ? hub : null;
    });
    assert.equal(after.port, before.port, 'open preview pages keep their address');
    await waitFor('the old Hub to exit', () => !isRunning(before.pid));
    await assertShared(host, windows);
  });

  test('a Hub inside an older window is never stopped, and new windows share the next port', async (t) => {
    const host = await machine(t);
    const health = JSON.stringify({ ok: true, apiVersion: 20 });
    const embedded = spawn(process.execPath, ['-e', `
      require('node:http').createServer((req, res) => res.end(JSON.stringify({ ...${health}, pid: process.pid })))
        .listen(${host.port}, '127.0.0.1', () => console.log('ready'));
    `], { stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => { embedded.kill('SIGKILL'); });
    await new Promise((done) => embedded.stdout.once('data', done));
    const windows = [host.openWindow(), host.openWindow()] as const;
    for (const window of windows) {
      const { previewUrl, port } = await preview(window);
      assert.equal(port, host.port + 1);
      assert.ok(String(previewUrl).startsWith(`http://127.0.0.1:${host.port + 1}/`));
    }
    await assertShared(host, windows);
    assertOk(await windows[0].call('mobile_stop_preview'));
    await waitFor('the shared Hub to exit', async () => !(await host.hub()));
    assert.equal(embedded.exitCode ?? embedded.signalCode, null, 'the older window is still running');
  });

  test('input that a crash interrupts is reported and never repeated', async (t) => {
    const host = await machine(t);
    const window = host.openWindow();
    host.holdInput();
    const swiping = window.call('mobile_swipe', swipe);
    await waitFor('the swipe to start', () => host.inputs().length > 0);
    process.kill((await runningHub(host)).pid, 'SIGKILL');
    const { structuredContent } = await swiping;
    assert.deepEqual([structuredContent.ok, structuredContent.code], [false, 'INPUT_UNCERTAIN']);
    host.releaseInput();
    await tap(window);
    const started = host.inputs().filter(({ phase }) => phase === 'start').map(({ args }) => args.split(' shell ')[1]!.split(' ')[1]);
    assert.deepEqual(started, ['swipe', 'tap']);
  });

  test('closing a window drops its waiting input', async (t) => {
    const host = await machine(t);
    const [first, second] = [host.openWindow(), host.openWindow()];
    await tap(second);
    host.holdInput();
    const swiping = first.call('mobile_swipe', swipe);
    await waitFor('the swipe to start', () => host.inputs().some(({ args }) => args.includes('swipe')));
    void tap(second).catch(() => {});
    await new Promise((done) => setTimeout(done, 150));
    second.proc.kill('SIGKILL');
    await second.exited;
    await new Promise((done) => setTimeout(done, 150));
    host.releaseInput();
    assertOk(await swiping);
    await tap(first);
    assert.equal(host.inputs().filter(({ phase, args }) => phase === 'start' && args.includes(' tap ')).length, 2);
  });
});
