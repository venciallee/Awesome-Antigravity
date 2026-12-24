import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AndroidDriver } from '../src/drivers/android.ts';
import { IosDriver } from '../src/drivers/ios.ts';
import { defaultCommandRunner, runChecked, type CommandRunner, type ExecOptions, type ExecResult } from '../src/utils/exec.ts';

test('IosDriver lists available simulators and passes SIMCTL_CHILD env on launch', async () => {
  const calls: Array<{ cmd: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
  const runner: CommandRunner = async (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts?.env });
    if (args[0] === 'simctl' && args[1] === 'list') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          devices: {
            'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
              { udid: 'UDID-1', name: 'iPhone 16 Pro', state: 'Booted', isAvailable: true },
              { udid: 'UDID-2', name: 'iPhone 15', state: 'Shutdown', isAvailable: false },
            ],
          },
        }),
      };
    }
    return { exitCode: 0, stdout: 'com.example.demoapp: 999', stderr: '' };
  };

  const ios = new IosDriver({ runner });
  const devices = await ios.listDevices();
  assert.equal(devices.length, 1);
  assert.equal(devices[0]!.id, 'UDID-1');
  assert.equal(devices[0]!.osVersion, 'iOS 18.2');
  assert.equal(devices[0]!.state, 'booted');

  await ios.appAction('UDID-1', {
    action: 'launch',
    target: 'com.example.demoapp',
    args: ['--demo'],
    env: { FEATURE_FLAG: '1' },
  });

  const launchCall = calls.find((c) => c.args[1] === 'launch');
  assert.ok(launchCall);
  assert.equal(launchCall.env?.SIMCTL_CHILD_FEATURE_FLAG, '1');
});

test('AndroidDriver converts normalized coordinates using wm size and injects faults', async () => {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const runner: CommandRunner = async (cmd, args) => {
    calls.push({ cmd, args });
    if (args[0] === 'devices') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: 'List of devices attached\nemulator-5554\tdevice product:sdk model:Pixel_8\n',
      };
    }
    if (args.includes('ro.build.version.release')) {
      return { exitCode: 0, stdout: '15\n', stderr: '' };
    }
    if (args.includes('wm') && args.includes('size')) {
      return { exitCode: 0, stdout: 'Physical size: 1080x2400\n', stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  const android = new AndroidDriver({ runner });
  const devices = await android.listDevices();
  assert.equal(devices.length, 1);
  assert.equal(devices[0]!.name, 'Pixel 8');
  assert.equal(devices[0]!.osVersion, 'Android 15');

  await android.tapPoint('emulator-5554', { x: 0.5, y: 0.25 });
  const tapCall = calls.find((c) => c.args.includes('tap'));
  assert.ok(tapCall);
  assert.deepEqual(tapCall.args.slice(-2), ['540', '600']);

  const faultRes = await android.injectFault('emulator-5554', {
    fault: 'memory_warning',
    packageOrBundleId: 'com.example.demoapp',
    params: { level: 'critical' },
  });
  assert.equal(faultRes.applied, true);
  assert.ok(calls.some((c) => c.args.includes('send-trim-memory') && c.args.includes('RUNNING_CRITICAL')));
});

test('IosDriver discovers both iOS and watchOS simulators with accurate osVersion', async () => {
  const runner = async () => ({
    stdout: JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-27-3': [
          { udid: 'ios-1', name: 'iPhone 18 Pro', state: 'Booted', isAvailable: true },
        ],
        'com.apple.CoreSimulator.SimRuntime.watchOS-27-3': [
          { udid: 'watch-1', name: 'Apple Watch Ultra 3 (49mm)', state: 'Shutdown', isAvailable: true },
          { udid: 'watch-2', name: 'Apple Watch Series 11 (46mm)', state: 'Shutdown', isAvailable: true },
        ],
        'com.apple.CoreSimulator.SimRuntime.tvOS-27-3': [
          { udid: 'tv-1', name: 'Apple TV 4K', state: 'Shutdown', isAvailable: true },
        ],
      },
    }),
    stderr: '',
    exitCode: 0,
  });
  const driver = new IosDriver({ runner });
  const watches = await new IosDriver({ runner, platform: 'watchos' }).listDevices();
  assert.equal(watches.length, 2);
  assert.ok(watches.every(d => d.platform === 'watchos'));
  const devices = [...await driver.listDevices(), ...watches];
  assert.equal(devices.length, 3);
  assert.equal(devices[0].osVersion, 'iOS 27.3');
  assert.equal(devices[1].name, 'Apple Watch Ultra 3 (49mm)');
  assert.equal(devices[1].osVersion, 'watchOS 27.3');
  assert.equal(devices[2].osVersion, 'watchOS 27.3');
});

test('Android refuses stale or incomplete UI dumps and cleans each temporary path', async () => {
  const paths: string[] = [];
  const removed: string[] = [];
  const runner: CommandRunner = async (_cmd, args) => {
    const shellCmd = args.at(-1) ?? '';
    const dumpMatch = /uiautomator dump ([^\s;]+)/.exec(shellCmd);
    const rmMatch = /rm -f ([^\s;]+)/.exec(shellCmd);
    if (dumpMatch) paths.push(dumpMatch[1]!);
    if (rmMatch) removed.push(rmMatch[1]!);
    const stdout = args.includes('wm') ? 'Physical size: 1080x2400' : '<hierarchy>';
    return { stdout, stderr: '', exitCode: 0 };
  };
  const driver = new AndroidDriver({ runner });
  for (let i = 0; i < 2; i++) await assert.rejects(driver.getRawUiTree('sim'), /Incomplete/);
  assert.equal(new Set(paths).size, 4);
  assert.deepEqual(removed, paths);
});

test('Apple process checks exclude sibling bundles and stopped services', async () => {
  const driver = new IosDriver({ runner: async () => ({
    exitCode: 0, stderr: '',
    stdout: '-  0 UIKitApplication:com.example.app[1]\n51 0 UIKitApplication:com.example.app.watch[2]',
  }) });
  assert.equal(await driver.isAppRunning('sim', 'com.example.app'), false);
  assert.equal(await driver.isAppRunning('sim', 'com.example.app.watch'), true);
});

test('a failed process check is an error, not a stopped app', async () => {
  const answer = (result: Partial<ExecResult>): CommandRunner => async () => ({ stdout: '', stderr: '', exitCode: 1, ...result });
  const ios = (result: Partial<ExecResult>) => new IosDriver({ runner: answer(result) }).isAppRunning('sim', 'com.example.app');
  await assert.rejects(ios({ stderr: 'Timed out after 30000 ms' }), /launchctl list .*Timed out after 30000 ms/);
  assert.equal(await ios({ exitCode: 0 }), false);

  const android = (result: Partial<ExecResult>) => (
    new AndroidDriver({ runner: answer(result) }).isAppRunning('emulator-5554', 'com.example.app')
  );
  await assert.rejects(android({ stderr: "adb: device 'emulator-5554' not found" }), /pidof .*device 'emulator-5554' not found/);
  await assert.rejects(android({ exitCode: 127, stderr: 'pidof: not found' }), /pidof: not found/);
  // pidof itself reports a missing process with exit code 1 and no output.
  assert.equal(await android({}), false);
  assert.equal(await android({ exitCode: 0, stdout: '4242\n' }), true);
});

test('logs that could not be read are an error, not an empty log', async () => {
  // A command that runs out of time can still have printed a part of the logs.
  const timedOut = { stdout: 'I/DemoApp: Boot complete', stderr: 'Timed out after 20000 ms\n', exitCode: 1 };
  const answer = (result: ExecResult): CommandRunner => async () => result;
  const ios = (result: ExecResult) => new IosDriver({ runner: answer(result) }).getRawLogs('sim', {});
  const android = (result: ExecResult) => new AndroidDriver({ runner: answer(result) }).getRawLogs('emulator-5554', {});

  await assert.rejects(ios(timedOut), /log show .*Timed out after 20000 ms/);
  await assert.rejects(android(timedOut), /logcat .*Timed out after 20000 ms/);
  const empty = { stdout: '', stderr: 'a warning', exitCode: 0 };
  assert.equal(await ios(empty), '');
  assert.equal(await android(empty), '');
});

test('Android narrows logs to a running app, and reads all of them for an app that has no process', async () => {
  const read = async (pidof: Partial<ExecResult>) => {
    const logcats: string[][] = [];
    const runner: CommandRunner = async (_cmd, args) => {
      if (args.includes('pidof')) return { stdout: '', stderr: '', exitCode: 0, ...pidof };
      logcats.push(args);
      return { stdout: 'E/AndroidRuntime(4242): FATAL EXCEPTION: main', stderr: '', exitCode: 0 };
    };
    const logs = await new AndroidDriver({ runner }).getRawLogs('emulator-5554', { packageOrBundleId: 'com.example.app' });
    return { logs, pidFilter: logcats[0]?.filter((arg) => arg.startsWith('--pid')) };
  };

  assert.deepEqual((await read({ stdout: '4242 4243\n' })).pidFilter, ['--pid=4242']);
  const crashed = await read({ exitCode: 1 });
  assert.deepEqual(crashed.pidFilter, []);
  assert.match(crashed.logs, /FATAL EXCEPTION/);
  // Without an answer, the logs of other apps would pass for the logs of this one.
  await assert.rejects(read({ exitCode: 1, stderr: "adb: device 'emulator-5554' not found" }), /pidof .*not found/);
});

test('a command that runs out of time says so', async () => {
  const result = await defaultCommandRunner('sleep', ['30'], { timeoutMs: 100 });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /Timed out after 100 ms/);
});

test('a command that is missing, is killed or prints too much says so', async () => {
  const missing = await defaultCommandRunner('no-such-command-here', []);
  assert.notEqual(missing.exitCode, 0);
  assert.match(missing.stderr, /no-such-command-here ENOENT/);

  const killed = await defaultCommandRunner('sh', ['-c', 'kill -KILL $$']);
  assert.notEqual(killed.exitCode, 0);
  assert.match(killed.stderr, /Ended by SIGKILL/);

  // Without a reason, runChecked would put everything that was printed into its message.
  const tooMuch = runChecked(defaultCommandRunner, 'sh', ['-c', 'yes | head -c 5000'], { maxBuffer: 1000 });
  await assert.rejects(tooMuch, (error: Error) => /maxBuffer/.test(error.message) && error.message.length < 300);
});

test('an interrupted command can remove its lock file, and one that ignores that is killed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-lock-'));
  const lock = join(dir, 'state.lock');
  const holdLock = 'touch "$1" "$2"; while :; do sleep 0.05; done';
  /** A busy Mac starts commands late, so the limit grows until the command held the lock before it was over. */
  const runWithLock = async (trap: string, interruptGraceMs: number) => {
    for (const timeoutMs of [500, 2000, 8000, 30_000]) {
      const held = join(dir, `held-${interruptGraceMs}-${timeoutMs}`);
      const start = performance.now();
      const result = await defaultCommandRunner('sh', ['-c', `${trap}; ${holdLock}`, 'sh', lock, held], { timeoutMs, interruptGraceMs });
      if (existsSync(held)) return { result, extraMs: performance.now() - start - timeoutMs };
    }
    throw new Error('The command never held the lock.');
  };
  try {
    const cleaned = await runWithLock(`trap 'rm -f "$1"; exit 1' INT`, 20_000);
    assert.match(cleaned.result.stderr, /Timed out/);
    assert.equal(existsSync(lock), false, 'the command removed the lock');

    const stuck = await runWithLock(`trap '' INT`, 300);
    assert.match(stuck.result.stderr, /Timed out/);
    assert.ok(stuck.extraMs > 250, `the command got only ${stuck.extraMs} ms to clean up`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every idb command is interrupted, so that it never leaves its lock behind', async () => {
  const calls: Array<{ args: string[]; options?: ExecOptions }> = [];
  const runner: CommandRunner = async (cmd, args, options) => {
    if (cmd === 'idb') calls.push({ args, options });
    return { stdout: '[]', stderr: '', exitCode: 0 };
  };
  await new IosDriver({ runner }).getRawUiTree('sim');
  const driver = new IosDriver();
  Object.assign(driver, { runner, sendBridgeQuery: async () => ({ ok: false }) });
  await driver.getScreenSize('sim');
  assert.deepEqual(calls.map(({ args }) => args.slice(0, 2)), [['ui', 'describe-all'], ['describe', '--udid']]);
  // idb itself can take 2 seconds to finish after an interrupt.
  for (const { args, options } of calls) assert.ok(options?.interruptGraceMs! > 2000, args.join(' '));
});

test('embedded iOS bridge compiles after JavaScript escape processing', async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const source = readFileSync(new URL('../src/drivers/ios-idb-scripts.ts', import.meta.url), 'utf8');
  const literal = /const IDB_BRIDGE_PY = (`[\s\S]*?`);/.exec(source);
  assert.ok(literal);
  const input = new Function('return ' + literal[1])();
  execFileSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "bridge", "exec")'], { input });
});

test('live JPEG dimensions invalidate cached points only on resize', async () => {
  const driver = new IosDriver();
  let calls = 0;
  const query = async () => ({ ok: true, data: { width: ++calls * 100, height: 400 } });
  Object.assign(driver, { sendBridgeQuery: query });
  const image = Buffer.from('ffd8ffc0000b080320019001011100ffd9', 'hex');
  driver.observePreviewFrame('sim', image);
  assert.equal((await driver.getScreenSize('sim')).width, 100);
  driver.observePreviewFrame('sim', image);
  assert.equal((await driver.getScreenSize('sim')).width, 100);
  image.writeUInt16BE(800, 9);
  driver.observePreviewFrame('sim', image);
  assert.equal((await driver.getScreenSize('sim')).width, 200);
});

test('Android live drag uses one size lookup and releases on failure', async () => {
  const calls: string[][] = [];
  const driver = new AndroidDriver({ runner: async (_, args) => {
    calls.push(args);
    const stdout = args.includes('help') ? 'motionevent' : 'Physical size: 400x800';
    return { stdout, stderr: '', exitCode: args.includes('MOVE') ? 1 : 0 };
  } });
  const point = { x: 1, y: 0.5 };
  const id = 'emulator-5554';
  assert.equal(await driver.sendTouch(id, 'down', point), true);
  assert.equal(await driver.sendTouch(id, 'move', point), false);
  assert.equal(await driver.sendTouch(id, 'up', point), false);
  assert.equal(calls.filter(c => c.includes('size')).length, 1);
  assert.deepEqual(calls.filter(c => c.includes('motionevent')).map(c => c.slice(-3)), [
    ['DOWN', '399', '400'], ['MOVE', '399', '400'], ['CANCEL', '0', '0'],
  ]);
});

test('Android live input falls back on older emulators and leaves physical devices alone', async () => {
  const calls: string[][] = [];
  const driver = new AndroidDriver({ runner: async (_, args) => {
    calls.push(args);
    return { stdout: 'swipe', stderr: '', exitCode: 0 };
  } });
  const point = { x: 0, y: 0 };
  assert.equal(await driver.sendTouch('physical', 'down', point), false);
  assert.equal(await driver.sendTouch('emulator-5554', 'down', point), false);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.includes('help'));
});

test('IosDriver auto-enables Simulator Accessibility once when a third-party app returns an empty 0x0 AXApplication tree', async () => {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  let describeCount = 0;
  const runner: CommandRunner = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'idb' && args[0] === 'ui' && args[1] === 'describe-all') {
      describeCount += 1;
      if (describeCount === 1) {
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify([
            { role: 'AXApplication', frame: { x: 0, y: 0, width: 0, height: 0 }, enabled: true },
          ]),
        };
      }
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify([
          { role: 'AXApplication', AXLabel: 'DemoApp', frame: { x: 0, y: 0, width: 393, height: 852 }, enabled: true },
          { role: 'AXButton', AXUniqueId: 'btn-open', AXLabel: 'Open', frame: { x: 20, y: 80, width: 80, height: 44 }, enabled: true },
        ]),
      };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };

  const ios = new IosDriver({ runner });
  const nodes1 = await ios.getRawUiTree('SIM-3P');
  assert.equal(describeCount, 2, 'Expected immediate re-fetch after enabling Simulator accessibility');
  assert.equal(nodes1.length, 2);
  assert.equal(nodes1[1]!.testId, 'btn-open');
  assert.ok(calls.some((c) => c.args.includes('AutomationEnabled')));
  assert.ok(calls.some((c) => c.args.includes('ApplicationAccessibilityEnabled')));
  assert.ok(calls.some((c) => c.args.includes('AccessibilityEnabled')));
  assert.ok(calls.some((c) => c.args.includes('com.apple.accessibility.status')));

  // Subsequent getRawUiTree calls must not re-run simctl spawn defaults write
  const spawnCountBefore = calls.filter((c) => c.args.includes('AutomationEnabled')).length;
  const nodes2 = await ios.getRawUiTree('SIM-3P');
  assert.equal(nodes2.length, 2);
  assert.equal(calls.filter((c) => c.args.includes('AutomationEnabled')).length, spawnCountBefore);
});
