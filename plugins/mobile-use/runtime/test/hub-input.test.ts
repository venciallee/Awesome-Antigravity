import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { withAgentActivity } from '../src/drivers/activity.ts';
import { overrideInput } from '../src/drivers/override.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { InputQueue } from '../src/hub/input-queue.ts';
import { parseInputSteps, runInputSteps, withAbsolutePaths } from '../src/hub/input-steps.ts';
import { queuedDrivers } from '../src/hub/queued-drivers.ts';
import { TouchGestures, type TouchPhase } from '../src/hub/touch-gestures.ts';
import { forwardInput } from '../src/mcp/forward-input.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import { waitFor } from './support/mcp-window.ts';

const point = { x: 0.5, y: 0.5 };

test('input steps run in order and return what the driver returned', async () => {
  const log: unknown[] = [];
  const driver = {
    async tapPoint(...args: unknown[]) { log.push(['tap', ...args]); },
    async typeText(...args: unknown[]) { log.push(['type', ...args]); },
    async pressKey(...args: unknown[]) { log.push(['key', ...args]); return 'pressed'; },
  } as unknown as MobileDriver;
  const steps = parseInputSteps([
    { type: 'tap', point },
    { type: 'text', text: '你好', submit: true },
    { type: 'key', key: 'home' },
  ]);
  assert.deepEqual(await runInputSteps(driver, 'phone', steps), [null, null, 'pressed']);
  assert.deepEqual(log, [
    ['tap', 'phone', point, { longPressMs: undefined, doubleTap: false }],
    ['type', 'phone', '你好', { clearFirst: false, submit: true }],
    ['key', 'phone', 'home', undefined],
  ]);
});

test('invalid input steps are refused before anything runs', () => {
  for (const [steps, message] of [
    [undefined, /1 to 10 steps/],
    [[], /1 to 10 steps/],
    [[{ type: 'tap', point: { x: 2, y: 0 } }], /normalized/],
    [[{ type: 'swipe', segment: { from: point, to: point, durationMs: -1 } }], /durationMs/],
    [[{ type: 'text' }], /text must be a string/],
    [[{ type: 'key', key: 'power' }], /key must be one of/],
    [[{ type: 'app', request: { action: 'format', target: 'x' } }], /action must be one of/],
    [[{ type: 'app', request: { action: 'launch', target: 'x', env: { A: 1 } } }], /env\.A/],
    [[{ type: 'fault', request: { fault: 'explode' } }], /fault must be one of/],
    [[{ type: 'shell' }], /Unknown input step/],
    [[null], /must be an object/],
  ] as const) assert.throws(() => parseInputSteps(steps), message);
});

test('only a relative install path is resolved against the window folder', () => {
  const app = (action: 'install' | 'launch', target: string) =>
    withAbsolutePaths({ type: 'app', request: { action, target } });
  assert.deepEqual(app('install', 'build/app.apk'), { type: 'app', request: { action: 'install', target: resolve('build/app.apk') } });
  assert.deepEqual(app('launch', 'com.example.app'), { type: 'app', request: { action: 'launch', target: 'com.example.app' } });
});

test('overridden drivers keep their other methods, and see later changes to them', async () => {
  const driver = {
    platform: 'ios',
    name: 'one',
    async getRawUiTree(this: { name: string }) { return this.name; },
    async tapPoint() { throw new Error('replaced'); },
  } as unknown as MobileDriver & { name: string };
  const taps: string[] = [];
  const wrapped = overrideInput(driver, { tapPoint: async (id: string) => { taps.push(id); } } as never);
  await wrapped.tapPoint('phone', point);
  driver.name = 'two';
  assert.deepEqual([taps, wrapped.platform, await wrapped.getRawUiTree('phone')], [['phone'], 'ios', 'two']);
  assert.equal(wrapped.startMjpegStream, undefined);
});

test('queued drivers announce an action when it runs, also with a signal, and have only the input of their driver', async () => {
  const log: string[] = [];
  const driver = {
    platform: 'ios',
    tapPoint: async () => { log.push('tap'); },
    async insertText(this: MobileDriver) { await this.tapPoint('phone', point); },
  } as unknown as MobileDriver;
  const queue = new InputQueue();
  const agent = withAgentActivity(new DriverRegistry([driver]), ({ state }) => { log.push(state); });
  const queued = queuedDrivers(agent, queue).get('ios');
  const release = await queue.acquire('phone');
  const tap = queued.withSignal!(new AbortController().signal).tapPoint('phone', point);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(log, []);
  release();
  await tap;
  assert.deepEqual(log, ['start', 'tap', 'end']);
  await queued.insertText!('phone', 'hi');
  assert.equal(log.length, 4, 'an input that uses another one takes one turn');
  assert.deepEqual([queued.sendKeys, queued.setDuoPosture], [undefined, undefined]);
});

test('a window has no way to send live keys, text or folds around the Hub', () => {
  const live = async () => true;
  const driver = { platform: 'ios', sendKeys: live, insertText: live, setDuoPosture: live } as unknown as MobileDriver;
  const forwarded = forwardInput(driver, { input: async () => [] });
  assert.deepEqual([forwarded.sendKeys, forwarded.insertText, forwarded.setDuoPosture], [undefined, undefined, undefined]);
});

function touchLog(result: (phase: TouchPhase) => boolean = () => true) {
  const log: TouchPhase[] = [];
  return { log, send: async (phase: TouchPhase) => { log.push(phase); return result(phase); } };
}

test('a drag keeps its turn from down to up, and other drags cannot join it', async () => {
  const queue = new InputQueue();
  const gestures = new TouchGestures(queue);
  const { log, send } = touchLog();
  const touch = (phase: TouchPhase, gestureId = 'mine') => gestures.handle({ deviceId: 'phone', gestureId, phase, point }, send);
  assert.equal(await touch('move'), false);
  assert.equal(await touch('down'), true);
  let tapped = false;
  const tap = queue.run('phone', async () => { tapped = true; });
  assert.equal(await touch('move'), true);
  assert.equal(await touch('move', 'other page'), false);
  assert.equal(await touch('up', 'other page'), false);
  assert.equal(tapped, false);
  assert.equal(await touch('up'), true);
  await tap;
  assert.deepEqual(log, ['down', 'move', 'up']);
});

test('a drag that stops moving is cancelled and gives up its turn', async () => {
  const queue = new InputQueue();
  const gestures = new TouchGestures(queue, { idleMs: 20 });
  const { log, send } = touchLog();
  await gestures.handle({ deviceId: 'phone', gestureId: 'a', phase: 'down', point }, send);
  assert.equal(await queue.run('phone', async () => 'ran', AbortSignal.timeout(1000)), 'ran');
  assert.deepEqual(log, ['down', 'cancel']);
});

test('a touch-down that fails gives up its turn', async () => {
  const queue = new InputQueue();
  const gestures = new TouchGestures(queue);
  const down = { deviceId: 'phone', gestureId: 'a', phase: 'down', point } as const;
  assert.equal(await gestures.handle(down, touchLog(() => false).send), false);
  await assert.rejects(gestures.handle(down, async () => { throw new Error('interrupted'); }), /interrupted/);
  assert.equal(queue.busy, false);
});

for (const [name, interrupt] of [
  ['stop', (engine: SkyDiveEngine) => { engine.stop(); }],
  ['pause', (engine: SkyDiveEngine) => { engine.pause(); }],
  ['steer', (engine: SkyDiveEngine) => { engine.steer('Do something else'); }],
] as const) {
  test(`SkyDive ${name} drops an action that still waits for the device`, async () => {
    const taps: string[] = [];
    let shots = 0;
    const driver = {
      platform: 'ios',
      capabilities: {},
      listDevices: async () => [],
      getScreenSize: async () => ({ width: 100, height: 200 }),
      takeScreenshot: async (deviceId: string, path: string) => {
        writeFileSync(path, Buffer.alloc(1024, ++shots));
        return { platform: 'ios', deviceId, path, bytes: 1024, capturedAt: new Date().toISOString() };
      },
      getRawUiTree: async () => [],
      tapPoint: async (id: string) => { taps.push(id); },
    } as unknown as MobileDriver;
    const queue = new InputQueue();
    let turns = 0;
    const engine = new SkyDiveEngine({
      drivers: queuedDrivers(new DriverRegistry([driver]), queue),
      customTurnRunner: async () => ({
        thought: 'Tap',
        commands: turns++ === 0 ? [{ type: 'tap', x: 0.5, y: 0.5 }] : [{ type: 'done', reason: 'Done' }],
        rttMs: 1,
      }),
    });
    const waits: string[] = [];
    const acquire = queue.acquire.bind(queue);
    queue.acquire = (id, signal) => { waits.push(id); return acquire(id, signal); };
    const release = await queue.acquire('phone');
    try {
      await engine.start({
        platform: 'ios', deviceId: 'phone', goal: 'Tap', config: { provider: 'openai-compatible', model: 'test', fps: 4 },
      });
      await waitFor('the tap to wait for its turn', () => waits.length === 2);
      interrupt(engine);
      release();
      await new Promise((done) => setTimeout(done, 50));
    } finally {
      release();
      engine.dispose();
    }
    assert.deepEqual(taps, []);
  });
}
