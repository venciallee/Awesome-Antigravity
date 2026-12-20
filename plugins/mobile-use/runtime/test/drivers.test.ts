import assert from 'node:assert/strict';
import test from 'node:test';
import { AndroidDriver } from '../src/drivers/android.ts';
import { IosDriver } from '../src/drivers/ios.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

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
    if (args.includes('dump')) paths.push(args.at(-1)!);
    if (args.includes('rm')) removed.push(args.at(-1)!);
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

test('embedded iOS bridge compiles after JavaScript escape processing', async () => {
  const { readFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const source = readFileSync(new URL('../src/drivers/ios.ts', import.meta.url), 'utf8');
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
