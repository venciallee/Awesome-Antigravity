import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DtuHid } from '../src/drivers/dtuhid.ts';
import { IosDriver } from '../src/drivers/ios.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
const id = 'SIM-1';

function fixture(script?: string) {
  const calls: string[] = [];
  const runner: CommandRunner = async (cmd, args) => {
    // The first start of a fresh helper, which gets the macOS scan over with.
    if (!args.length) return ok();
    calls.push(cmd);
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

test('Native CoreSimulator gate compares dotted versions numerically', { skip: process.platform !== 'darwin' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'digitizer-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'check');
  const drivers = fileURLToPath(new URL('../src/drivers/', import.meta.url));
  // Compile the real gate in isolation without connecting to a simulator or changing its bundle.
  execFileSync('xcrun', ['--sdk', 'macosx', 'clang', '-fobjc-arc',
    ...['Foundation', 'IOKit', 'IOSurface'].flatMap(name => ['-framework', name]),
    '-I', drivers, '-x', 'objective-c', '-', '-o', binary], { input: `
    #define main helperMain
    #include "dtuhid.m"
    #undef main
    int main(int argc, char **argv) {
      @autoreleasepool {
        puts(versionError(nil) ?: "supported");
        for (int i = 1; i < argc; i++) puts(versionError(@(argv[i])) ?: "supported");
      }
    }` });
  const versions = ['', 'unknown', '1155.x', '1155.4beta', '1154.99', '1155', '1155.3.9',
    '1155.4', '1155.4.1', '1155.10', '1215.3'];
  const result = execFileSync(binary, versions, { encoding: 'utf8' });
  assert.deepEqual(result.trim().split('\n'), [
    'unknown', 'unknown', 'unknown', 'unknown', 'unknown',
    'unsupported', 'unsupported', 'unsupported', 'supported', 'supported', 'supported', 'supported',
  ]);
});

for (const [script, reason] of [
  [undefined, 'Native helper build failed'],
  ['echo unsupported', 'CoreSimulator below 1155.4'],
  ['echo unknown', 'CoreSimulator version unavailable'],
] as const) {
  test('Legacy input on ' + reason, { skip: !!script && process.platform === 'win32' }, async t => {
    const { ios, calls, legacy } = fixture(script);
    t.after(() => ios.dispose());
    await ios.tapPoint(id, { x: .5, y: .2 });
    await ios.swipe(id, { from: { x: .5, y: .7 }, to: { x: .5, y: .3 }, durationMs: 120 });
    await ios.pressKey(id, 'home');
    assert.equal(ios.getDiagnostics().nativeFallback, reason);
    assert.deepEqual(calls, ['xcode-select', 'xcrun']);
    assert.deepEqual(legacy, ['tap', 'swipe', 'button']);
  });
}

test('No readiness reply permits fallback', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('exit 1');
  t.after(() => ios.dispose());
  await ios.pressKey(id, 'home');
  assert.equal(ios.getDiagnostics().nativeFallback, 'Digitizer handshake failed');
  assert.deepEqual(legacy, ['button']);
});

test('Explicit preflight rejection permits one fallback', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('echo ready; read -r line; echo unsent');
  t.after(() => ios.dispose());
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
});

test('Dispatch failure never replays the submitted operation', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture('echo ready; read -r line; exit 1');
  t.after(() => ios.dispose());
  await assert.rejects(ios.pressKey(id, 'home'), /not repeated/);
  assert.deepEqual(legacy, []);
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
});

test('One connection orders controls and keeps a live gesture on its original device', { skip: process.platform === 'win32' }, async t => {
  const { ios, calls, legacy } = fixture([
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
  assert.deepEqual(calls, ['xcode-select', 'xcrun']);
});

test('Failed handshake backs off while idb handles input', { skip: process.platform === 'win32' }, async t => {
  const { native, ios, legacy } = fixture([
    'if [ ! -f "$0.first" ]; then touch "$0.first"; exit 1; fi',
    'echo ready; while read -r line; do echo ok; done',
  ].join('\n'));
  t.after(() => ios.dispose());
  assert.equal(await native.available(id), false);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.timers.tick(6000);
  assert.equal(await native.available(id), false);
  await ios.pressKey(id, 'home');
  assert.deepEqual(legacy, ['button']);
  t.mock.timers.tick(23000);
  assert.equal(await native.send(id, { op: 'down' }), false);
  t.mock.timers.tick(1500);
  assert.equal(await native.send(id, { op: 'up' }), false);
  t.mock.timers.tick(3100);
  assert.equal(await native.available(id), true);
  await ios.pressKey(id, 'home');
  assert.equal(ios.getDiagnostics().lastControl?.mode, 'dtuhid');
  assert.deepEqual(legacy, ['button']);
});

test('Cached native helper skips recompilation across DtuHid instances', { skip: process.platform === 'win32' }, async t => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'digitizer-cache-'));
  t.after(() => rmSync(cacheDir, { recursive: true, force: true }));
  const calls: string[] = [];
  const runner: CommandRunner = async (cmd, args) => {
    // The first start of a fresh helper, which gets the macOS scan over with.
    if (!args.length) return ok();
    calls.push(cmd);
    if (cmd === 'xcode-select') return ok('/Developer');
    if (cmd === 'xcrun') {
      writeFileSync(args.at(-1)!, '#!/bin/sh\necho ready\nwhile read -r line; do echo ok; done\n', { mode: 0o700 });
      return ok();
    }
    return { ...ok(), exitCode: 1 };
  };
  const first = new DtuHid(runner, { cacheDir });
  t.after(() => first.dispose());
  assert.equal(await first.available(id), true);
  assert.deepEqual(calls, ['xcode-select', 'xcrun']);

  const second = new DtuHid(runner, { cacheDir });
  t.after(() => second.dispose());
  assert.equal(await second.available(id), true);
  assert.deepEqual(calls, ['xcode-select', 'xcrun', 'xcode-select']);
});

test('Folding goes to a posture or flips, and a device without a hinge keeps its touches', { skip: process.platform === 'win32' }, async t => {
  const { ios, native, legacy } = fixture([
    'echo ready', 'read -r a; test "$a" = "down 0.5 0.5 0 0 0" || exit 2; echo ok',
    'read -r a; test "$a" = "hinge 1 0 0 0 0" || exit 2; echo ok',
    'read -r a; test "$a" = "hinge 0 0 0 0 0" || exit 2; echo ok',
    'read -r a; test "$a" = "flip 0 0 0 0 0" || exit 2; echo refused',
    'read -r a; test "$a" = "up 0.5 0.6 0 0 0" || exit 2; echo ok', 'read -r a',
  ].join('\n'));
  t.after(() => ios.dispose());
  assert.equal(await ios.sendTouch(id, 'down', { x: .5, y: .5 }), true);
  assert.equal(await ios.setDuoPosture(id, 'unfolded'), true);
  assert.equal(await ios.setDuoPosture(id, 'folded'), true);
  assert.equal(await ios.setDuoPosture(id), false);
  assert.equal(await ios.sendTouch(id, 'up', { x: .5, y: .6 }), true);
  assert.equal(await native.available(id), true);
  assert.deepEqual(legacy, []);
});

test('A fold does not wait for an idle moment once the cooldown is over', { skip: process.platform === 'win32' }, async t => {
  const { native, ios } = fixture([
    'if [ ! -f "$0.first" ]; then touch "$0.first"; exit 1; fi',
    'echo ready; while read -r line; do echo ok; done',
  ].join('\n'));
  t.after(() => ios.dispose());
  assert.equal(await native.available(id), false);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  assert.equal(await ios.setDuoPosture(id, 'unfolded'), false);
  t.mock.timers.tick(30_001);
  assert.equal(await ios.setDuoPosture(id, 'unfolded'), true);
});

test('Keys arrive in order', { skip: process.platform === 'win32' }, async t => {
  const { ios, legacy } = fixture([
    'echo ready', 'read -r a; test "$a" = "key 1 0 0 0 4" || exit 2; echo ok',
    'read -r a; test "$a" = "key 0 0 0 0 4" || exit 2; echo ok', 'read -r a',
  ].join('\n'));
  t.after(() => ios.dispose());
  assert.equal(await ios.sendKeys(id, [{ usage: 4, down: true }, { usage: 4, down: false }]), true);
  assert.deepEqual(legacy, []);
});

test('A helper that is stopped gets to lift what is still pressed', { skip: process.platform === 'win32' }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'digitizer-stop-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'log');
  const { ios, native } = fixture(['echo ready', 'read -r a; echo ok', `read -r a || echo lifted > '${log}'`].join('\n'));
  t.after(() => ios.dispose());
  await ios.sendKeys(id, [{ usage: 4, down: true }]);
  native.disconnect(id);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(readFileSync(log, 'utf8').trim(), 'lifted');
});
