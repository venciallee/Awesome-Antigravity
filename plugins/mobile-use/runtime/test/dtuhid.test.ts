import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { DtuHid } from '../src/drivers/dtuhid.ts';
import { IosDriver } from '../src/drivers/ios.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
const id = 'SIM-1';

function fixture(version: string, script?: string) {
  const calls: string[] = [];
  const runner: CommandRunner = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === 'xcodebuild') return ok(version);
    if (cmd === 'xcode-select') return ok('/Developer');
    if (cmd !== 'xcrun' || !script) return { ...ok(), exitCode: 1 };
    writeFileSync(args.at(-1)!, '#!/bin/sh\n' + script + '\n', { mode: 0o700 });
    return ok();
  };
  const native = new DtuHid(runner);
  const legacy: string[] = [];
  const ios = new IosDriver({ runner: async (cmd, args) => {
    if (cmd === 'idb') legacy.push(args[1]!);
    return ok();
  } });
  Object.assign(ios, { native });
  return { native, calls, ios, legacy };
}

for (const version of ['Xcode 26.4', 'unknown', 'Xcode 27.3']) {
  test('Legacy input when probing ' + version + ' without a compiler', async t => {
    const { ios, calls, legacy } = fixture(version);
    t.after(() => ios.dispose());
    await ios.tapPoint(id, { x: .5, y: .2 });
    await ios.swipe(id, { from: { x: .5, y: .7 }, to: { x: .5, y: .3 }, durationMs: 120 });
    await ios.pressKey(id, 'home');
    assert.deepEqual(calls, version.startsWith('Xcode 27') ? ['xcodebuild', 'xcode-select', 'xcrun'] : ['xcodebuild']);
    assert.deepEqual(legacy, ['tap', 'swipe', 'button']);
  });
}

test('No readiness reply permits fallback', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('Xcode 27.1', 'exit 1');
  t.after(() => ios.dispose());
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
});

test('Explicit preflight rejection permits one fallback', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('Xcode 27.1', 'echo ready; read -r line; echo unsent');
  t.after(() => ios.dispose());
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
});

test('Dispatch failure never replays the submitted operation', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('Xcode 27.1', 'echo ready; read -r line; exit 1');
  t.after(() => ios.dispose());
  await assert.rejects(ios.pressKey(id, 'home'), /not repeated/);
  assert.deepEqual(legacy, []);
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
});

test('One connection orders controls and keeps a live gesture on its original device', { skip: process.platform === 'win32' }, async t => {
  const { ios, calls, legacy } = fixture('Xcode 28.0', [
    'echo ready', 'for expected in tap double swipe down move up home; do',
    'read -r op args || exit 1', 'test "$expected" = "$op" || exit 2', 'echo ok', 'done', 'read -r line',
  ].join('\n'));
  t.after(() => ios.dispose());
  const point = { x: .4, y: .5 };
  await Promise.all([ios.tapPoint(id, point), ios.tapPoint(id, point, { doubleTap: true })]);
  await ios.swipe(id, { from: point, to: { x: .8, y: .5 }, durationMs: 250 });
  assert.equal(await ios.sendTouch(id, 'down', point), true);
  assert.equal(await ios.sendTouch('SIM-2', 'move', point), false);
  assert.equal(await ios.sendTouch(id, 'move', point), true);
  assert.equal(await ios.sendTouch(id, 'up', point), true);
  await ios.pressKey(id, 'home');
  assert.equal(ios.getDiagnostics().lastControl?.mode, 'dtuhid');
  assert.deepEqual(legacy, []);
  assert.deepEqual(calls, ['xcodebuild', 'xcode-select', 'xcrun']);
});
