import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { AndroidDriver } from '../src/drivers/android.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

interface FakeEmulator {
  serial: string;
  avd: string;
  state?: string;
  /** How often Android still answers that it has not started. */
  unfinishedBootChecks?: number;
}

function fakeAndroid(running: FakeEmulator[], avds: string[]) {
  const devices = [...running];
  const launched: string[] = [];
  const commands: string[] = [];
  const bootChecks = new Map<string, number>();
  const runner: CommandRunner = async (cmd, args) => {
    const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
    commands.push([cmd, ...args].join(' '));
    if (cmd === 'emulator') return ok(`${avds.join('\n')}\n`);
    if (cmd === 'sh') {
      const avd = args.at(-1)!;
      launched.push(avd);
      devices.push({ serial: `emulator-${5554 + devices.length * 2}`, avd });
      return ok('');
    }
    if (args[0] === 'devices') {
      return ok(['List of devices attached', ...devices.map((d) => `${d.serial}\t${d.state ?? 'device'} model:sdk_phone`)].join('\n'));
    }
    if (args.slice(2).join(' ') === 'emu avd name') {
      return ok(`${devices.find((d) => d.serial === args[1])?.avd}\r\nOK\r\n`);
    }
    if (args.includes('sys.boot_completed')) {
      const serial = args[1]!;
      const checks = (bootChecks.get(serial) ?? 0) + 1;
      bootChecks.set(serial, checks);
      const unfinished = devices.find((d) => d.serial === serial)?.unfinishedBootChecks ?? 0;
      return ok(checks > unfinished ? '1\n' : '\n');
    }
    return ok('15\n');
  };
  return { driver: new AndroidDriver({ runner }), launched, devices, commands, bootChecks };
}

test('booting a named AVD never returns a different running emulator', async () => {
  const { driver, launched } = fakeAndroid([{ serial: 'emulator-5554', avd: 'Pixel_A' }], ['Pixel_A', 'Pixel_B']);
  assert.equal((await driver.bootDevice('Pixel_B', 5)).id, 'emulator-5556');
  assert.deepEqual(launched, ['Pixel_B']);
});

test('booting an AVD that already runs returns it without a second launch', async () => {
  const { driver, launched } = fakeAndroid(
    [{ serial: 'emulator-5554', avd: 'Pixel_A' }, { serial: 'emulator-5556', avd: 'Pixel_B' }],
    ['Pixel_A', 'Pixel_B'],
  );
  assert.equal((await driver.bootDevice('Pixel_B', 5)).id, 'emulator-5556');
  assert.deepEqual(launched, []);
});

test('an unknown Android device is an error that names the available AVDs', async () => {
  const { driver, launched } = fakeAndroid([{ serial: 'emulator-5554', avd: 'Pixel_A' }], ['Pixel_A', 'Pixel_B']);
  await assert.rejects(driver.bootDevice('No_Such_AVD', 5), /No_Such_AVD.*Pixel_A, Pixel_B/);
  assert.deepEqual(launched, []);
});

test('an offline device is awaited by its own serial, not replaced by another one', async () => {
  const { driver, launched, devices } = fakeAndroid(
    [{ serial: 'emulator-5554', avd: 'Pixel_A' }, { serial: 'emulator-5556', avd: 'Pixel_B', state: 'offline' }],
    ['Pixel_A', 'Pixel_B'],
  );
  setTimeout(() => { devices[1] = { serial: 'emulator-5556', avd: 'Pixel_B' }; }, 200);
  assert.equal((await driver.bootDevice('emulator-5556', 5)).id, 'emulator-5556');
  assert.deepEqual(launched, []);
});

test('without a device id, a running device is reused and otherwise the first AVD is launched', async () => {
  const reuse = fakeAndroid([{ serial: 'emulator-5554', avd: 'Pixel_A' }], ['Pixel_A']);
  assert.equal((await reuse.driver.bootDevice()).id, 'emulator-5554');
  const launch = fakeAndroid([], ['Pixel_A', 'Pixel_B']);
  await launch.driver.bootDevice(undefined, 5);
  assert.deepEqual(launch.launched, ['Pixel_A']);
});

test('a running emulator is not ready until Android has started, however it is selected', async () => {
  await Promise.all([undefined, 'emulator-5554', 'Pixel_A'].map(async (selector) => {
    const { driver, launched, bootChecks } = fakeAndroid(
      [{ serial: 'emulator-5554', avd: 'Pixel_A', unfinishedBootChecks: 2 }],
      ['Pixel_A'],
    );
    assert.equal((await driver.bootDevice(selector, 10)).id, 'emulator-5554');
    assert.equal(bootChecks.get('emulator-5554'), 3, `selected by ${selector}`);
    assert.deepEqual(launched, []);
  }));
});

test('without a device id, a device that is up is preferred to one that is still starting', async () => {
  const starting = { serial: 'emulator-5554', avd: 'Pixel_A', unfinishedBootChecks: Infinity };
  const { driver } = fakeAndroid([starting, { serial: 'emulator-5556', avd: 'Pixel_B' }], ['Pixel_A', 'Pixel_B']);
  assert.equal((await driver.bootDevice(undefined, 0)).id, 'emulator-5556');
});

test('waitReadySec limits the wait for a running emulator whose Android never starts', async () => {
  const { driver } = fakeAndroid(
    [{ serial: 'emulator-5554', avd: 'Pixel_A', unfinishedBootChecks: Infinity }],
    ['Pixel_A'],
  );
  await assert.rejects(driver.bootDevice('emulator-5554', 0.05), /Timed out after 0\.05s.*emulator-5554/);
});

test('a device that is already up is returned after one boot check, without waiting', async () => {
  const { driver, commands, bootChecks } = fakeAndroid([{ serial: 'emulator-5554', avd: 'Pixel_A' }], ['Pixel_A']);
  assert.equal((await driver.bootDevice('emulator-5554', 0)).id, 'emulator-5554');
  assert.equal(bootChecks.get('emulator-5554'), 1);
  assert.equal(commands.filter((command) => command.startsWith('adb devices')).length, 1);
});

test('Android deep links survive the device shell unchanged', async () => {
  let argv: string[] = [];
  const driver = new AndroidDriver({ runner: async (_, args) => {
    argv = args;
    return { stdout: '', stderr: '', exitCode: 0 };
  } });
  for (const url of ['demo://x?a=1&b=2', "demo://x?q=it's;echo $HOME `id` (1)#top"]) {
    await driver.appAction('emulator-5554', { action: 'open_url', target: url });
    // adb joins the arguments with spaces and lets the device shell parse the line.
    const command = argv.slice(argv.indexOf('shell') + 1).join(' ');
    const seen = execFileSync('sh', ['-c', `am() { printf '%s\\n' "$@"; }; ${command}`], { encoding: 'utf8' });
    assert.deepEqual(seen.trimEnd().split('\n'), ['start', '-a', 'android.intent.action.VIEW', '-d', url]);
  }
});

/** What the device shell runs: each command with the arguments that it sees. */
function runOnDeviceShell(calls: readonly string[][]): string[][] {
  return calls.filter((argv) => argv.includes('shell')).map((argv) => {
    const line = argv.slice(argv.indexOf('shell') + 1).join(' ');
    const programs = ['am', 'cmd', 'dumpsys', 'input', 'monkey', 'pidof', 'pm', 'wm', 'settings', 'injected'];
    const stubs = programs.map((name) => `${name}() { printf '%s\\0' ${name} "$@"; printf '\\n\\0'; };`).join(' ');
    return execFileSync('sh', ['-c', `${stubs} ${line}`], { encoding: 'utf8' }).split('\0').slice(0, -1);
  });
}

function recordingDriver(): { driver: AndroidDriver; seen: () => string[][] } {
  const calls: string[][] = [];
  const driver = new AndroidDriver({ runner: async (_, args) => {
    calls.push(args);
    return { stdout: '', stderr: '', exitCode: 0 };
  } });
  return { driver, seen: () => runOnDeviceShell(calls) };
}

const HOSTILE = "a;injected $(injected) `injected` && injected | injected > /dev/null 'q' \"d\" {a,b} [x] \\ * ? ~ # $HOME";

test('typed text reaches Android as one argument, whatever characters it has', async () => {
  // Letters outside ASCII, and line breaks, take the clipboard path.
  const cases: Array<[string, string[]]> = [
    [HOSTILE, ['input', 'text', HOSTILE.replace(/ /g, '%s')]],
    [`中文 ${HOSTILE}`, ['cmd', 'clipboard', 'set', 'text', `中文 ${HOSTILE}`]],
    ["first line\ninjected 'x'", ['cmd', 'clipboard', 'set', 'text', "first line\ninjected 'x'"]],
  ];
  for (const [text, expected] of cases) {
    const { driver, seen } = recordingDriver();
    await driver.typeText('emulator-5554', text);
    const typed = seen().filter(([name, next]) => name === 'cmd' || next === 'text');
    assert.deepEqual(typed, [[...expected, '\n']]);
  }
});

test('app names and permissions reach Android as one argument', async () => {
  const id = 'emulator-5554';
  const cases: Array<[(driver: AndroidDriver) => Promise<unknown>, string[]]> = [
    [(d) => d.appAction(id, { action: 'terminate', target: HOSTILE }), ['am', 'force-stop', HOSTILE]],
    [(d) => d.appAction(id, { action: 'clear_data', target: HOSTILE }), ['pm', 'clear', HOSTILE]],
    [(d) => d.appAction(id, { action: 'launch', target: 'a;injected' }),
      ['monkey', '-p', 'a;injected', '-c', 'android.intent.category.LAUNCHER', '1']],
    [(d) => d.appAction(id, { action: 'launch', target: 'com.example/.Main$Inner;injected' }),
      ['am', 'start', '-W', '-n', 'com.example/.Main$Inner;injected']],
    [(d) => d.isAppRunning(id, HOSTILE), ['pidof', HOSTILE]],
    [(d) => assert.rejects(d.getRawLogs(id, { packageOrBundleId: HOSTILE })), ['dumpsys', 'package', HOSTILE]],
    [(d) => d.resetPerfCounters(id, HOSTILE), ['dumpsys', 'gfxinfo', HOSTILE, 'reset']],
    [(d) => d.collectGfxInfo(id, HOSTILE), ['dumpsys', 'gfxinfo', HOSTILE, 'framestats']],
    [(d) => d.injectFault(id, { fault: 'permission', packageOrBundleId: HOSTILE, params: { permission: 'x;injected' as 'camera' } }),
      ['pm', 'revoke', HOSTILE, 'x;injected']],
    [(d) => d.injectFault(id, { fault: 'memory_warning', packageOrBundleId: HOSTILE }),
      ['am', 'send-trim-memory', HOSTILE, 'RUNNING_CRITICAL']],
  ];
  for (const [act, expected] of cases) {
    const { driver, seen } = recordingDriver();
    await act(driver);
    assert.deepEqual(seen(), [[...expected, '\n']]);
  }
});

test('launch arguments for Android keep their quoting and run nothing', async () => {
  const { driver, seen } = recordingDriver();
  await driver.appAction('emulator-5554', {
    action: 'launch',
    target: 'com.example/.Main',
    args: ['--es greeting "hello big world"', "--es name 'it is'", '--ez', 'debug true', '--es x $(injected);injected'],
  });
  assert.deepEqual(seen(), [[
    'am', 'start', '-W', '-n', 'com.example/.Main', '--es', 'greeting', 'hello big world', '--es', 'name', 'it is',
    '--ez', 'debug', 'true', '--es', 'x', '$(injected);injected', '\n',
  ]]);
});
