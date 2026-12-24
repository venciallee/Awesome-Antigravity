import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { AndroidDriver } from '../src/drivers/android.ts';
import type { LogQueryOptions } from '../src/drivers/types.ts';
import { UiTreeCache } from '../src/drivers/ui-tree.ts';
import { runAssertion } from '../src/testing/assert.ts';
import type { CommandRunner, ExecResult } from '../src/utils/exec.ts';

// The log lines below were recorded on an Android 15 emulator with `logcat -v time -v uid` and shortened.
const APP = 'com.example.logdemo';
const ID = 'emulator-5554';

const ANR = `
12-23 21:13:01.590 I/LogDemo (10207: 4121): do hang
12-23 21:13:08.033 I/WindowManager( 1000:  544): ANR in Window{98b6200 u0 com.example.logdemo/com.example.logdemo.MainActivity}. Reason:Input dispatching timed out (98b6200 com.example.logdemo/com.example.logdemo.MainActivity (server) is not responding. Waited 5005ms for KeyEvent).
12-23 21:13:08.273 I/example.logdemo(10207: 4121): Wrote stack traces to tombstoned
12-23 21:13:08.396 E/ActivityManager( 1000:  544): ANR in com.example.logdemo (com.example.logdemo/.MainActivity)
12-23 21:13:08.396 E/ActivityManager( 1000:  544): PID: 4121
12-23 21:13:08.396 E/ActivityManager( 1000:  544):   24% 4121/com.example.logdemo: 9.7% user + 14% kernel
12-23 21:13:08.468 D/CoreBackPreview( 1000:  544): Window{4c77fc1 u0 Application Not Responding: com.example.logdemo}: Setting back callback`;

const CRASH_AND_RESTART = `
--------- beginning of main
12-23 21:13:29.542 D/AndroidRuntime(10207: 4220): Shutting down VM
--------- beginning of crash
12-23 21:13:29.542 E/AndroidRuntime(10207: 4220): FATAL EXCEPTION: main
12-23 21:13:29.542 E/AndroidRuntime(10207: 4220): Process: com.example.logdemo, PID: 4220
12-23 21:13:29.542 E/AndroidRuntime(10207: 4220): java.lang.IllegalStateException: boom 4220
12-23 21:13:29.586 I/ActivityManager( 1000:  544): Process com.example.logdemo (pid 4220) has died: fg  TOP
12-23 21:13:33.079 I/ActivityManager( 1000:  544): Start proc 4378:com.example.logdemo/u0a207 for next-top-activity {com.example.logdemo/com.example.logdemo.MainActivity}
12-23 21:13:33.600 I/LogDemo (10207: 4378): Boot complete`;

const REMOTE_PROCESS_CRASH = `
12-23 21:13:51.704 E/AndroidRuntime(10207: 4432): FATAL EXCEPTION: main
12-23 21:13:51.704 E/AndroidRuntime(10207: 4432): Process: com.example.logdemo:remote, PID: 4432`;

const NATIVE_CRASH = `
12-23 21:13:58.527 F/libc    (10207: 4378): Fatal signal 6 (SIGABRT), code 0 (SI_USER) in tid 4378 (example.logdemo), pid 4378 (example.logdemo)
12-23 21:14:00.054 F/DEBUG   (10207: 4529): pid: 4378, tid: 4378, name: example.logdemo  >>> com.example.logdemo <<<
12-23 21:14:00.054 F/DEBUG   (10207: 4529): signal 6 (SIGABRT), code 0 (SI_USER), fault addr --------`;

/** Everything here is about com.example.logdemo.other, although some lines name com.example.logdemo. */
const OTHER_APP = `
12-23 21:13:54.317 I/AppsFilter( 1000:  544): interaction: PackageSetting{28f036e com.example.logdemo/10207} -> PackageSetting{87705c2 com.example.logdemo.other/10208} BLOCKED
12-23 21:13:55.696 E/AndroidRuntime(10208: 4473): FATAL EXCEPTION: main
12-23 21:13:55.696 E/AndroidRuntime(10208: 4473): Process: com.example.logdemo.other, PID: 4473
12-23 21:13:55.696 E/AndroidRuntime(10208: 4473): java.lang.SecurityException: com.example.logdemo is not allowed
12-23 21:13:58.100 E/ActivityManager( 1000:  544): ANR in com.example.logdemo.other (com.example.logdemo.other/com.example.logdemo.MainActivity)
12-23 21:13:58.100 E/ActivityManager( 1000:  544): Reason: Input dispatching timed out (83c80f com.example.logdemo.other/com.example.logdemo.MainActivity (server) is not responding)
12-23 21:13:58.100 E/ActivityManager( 1000:  544):   24% 4378/com.example.logdemo: 9.7% user + 14% kernel`;

const installed = (name: string, id: string) => `
Key Set Manager:
  [${name}]
      Signing KeySets: 47

Packages:
  Package [${name}] (28f036e):
    ${id}
    pkg=Package{5b1a7d8 ${name}}
`;

type Answers = Record<'dumpsys' | 'pidof' | 'pm' | 'logcat', Partial<ExecResult>>;

function fakeAndroid(answers: Partial<Answers>): { driver: AndroidDriver; shellLines: string[] } {
  const shellLines: string[] = [];
  const all: Answers = {
    dumpsys: { stdout: installed(APP, 'appId=10207') },
    pidof: { exitCode: 1 },
    pm: {},
    logcat: {},
    ...answers,
  };
  const runner: CommandRunner = async (_cmd, args) => {
    const line = args.slice(args.indexOf('shell') + 1).join(' ');
    shellLines.push(line);
    const program = (['dumpsys', 'pidof', 'pm', 'logcat'] as const).find((name) => line.startsWith(name));
    return { stdout: '', stderr: '', exitCode: 0, ...(program && all[program]) };
  };
  return { driver: new AndroidDriver({ runner }), shellLines };
}

async function readLogs(logcat: string, answers: Partial<Answers> = {}, app = APP): Promise<string[]> {
  const { driver } = fakeAndroid({ logcat: { stdout: logcat }, ...answers });
  const logs = await driver.getRawLogs(ID, { packageOrBundleId: app });
  return logs.split('\n').filter(Boolean);
}

test('no_crash_logs finds an ANR of an app that still runs, and a crash of an app that was started again', async () => {
  const check = (logcat: string) => {
    const { driver } = fakeAndroid({ logcat: { stdout: logcat }, pidof: { stdout: '4378\n' } });
    const spec = { type: 'no_crash_logs', packageOrBundleId: APP } as const;
    return runAssertion(driver, new UiTreeCache(), ID, spec, { timeoutMs: 0 });
  };
  const cases = { ANR, CRASH_AND_RESTART, REMOTE_PROCESS_CRASH, NATIVE_CRASH };
  for (const [name, logcat] of Object.entries(cases)) {
    const result = await check(logcat);
    assert.equal(result.passed, false, name);
    assert.notDeepEqual(result.evidence?.fatalExcerpts, [], name);
  }
  assert.equal((await check(OTHER_APP)).passed, true, 'crashes and ANRs of another app');
  const quote = `${OTHER_APP}
12-23 21:13:59.000 I/CrashViewer(10208: 4473): Process: com.example.logdemo, PID: 4220`;
  assert.equal((await check(quote)).passed, true, 'another app that quotes a crash of this one');
  assert.equal((await check('')).passed, true, 'no lines at all');
});

test('Android logs of one app hold all of its processes and what the system reports about it', async () => {
  const lines = await readLogs(CRASH_AND_RESTART + OTHER_APP);
  assert.deepEqual(lines, [
    '12-23 21:13:29.542 D/AndroidRuntime( 4220): Shutting down VM',
    '12-23 21:13:29.542 E/AndroidRuntime( 4220): FATAL EXCEPTION: main',
    '12-23 21:13:29.542 E/AndroidRuntime( 4220): Process: com.example.logdemo, PID: 4220',
    '12-23 21:13:29.542 E/AndroidRuntime( 4220): java.lang.IllegalStateException: boom 4220',
    '12-23 21:13:29.586 I/ActivityManager(  544): Process com.example.logdemo (pid 4220) has died: fg  TOP',
    '12-23 21:13:33.079 I/ActivityManager(  544): Start proc 4378:com.example.logdemo/u0a207 for next-top-activity {com.example.logdemo/com.example.logdemo.MainActivity}',
    '12-23 21:13:33.600 I/LogDemo ( 4378): Boot complete',
    '12-23 21:13:58.100 E/ActivityManager(  544):   24% 4378/com.example.logdemo: 9.7% user + 14% kernel',
  ]);
});

test('Android recognizes an app in a second user or a work profile, and on versions that call the id userId', async () => {
  const workProfile = '12-23 21:13:29.542 E/AndroidRuntime(1010207: 4220): FATAL EXCEPTION: main';
  assert.equal((await readLogs(workProfile)).length, 1);
  const older = { dumpsys: { stdout: installed(APP, 'userId=10207') } };
  assert.deepEqual(await readLogs(CRASH_AND_RESTART, older), await readLogs(CRASH_AND_RESTART));
});

test('Android recognizes the uids that logcat prints as a name', async () => {
  // logcat prints names of up to five characters instead of the number. That affects the first ten apps.
  const dumpsys = { stdout: installed(APP, 'appId=10007') };
  const crash = '12-23 21:13:58.527 F/libc    (u0_a7: 4378): Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR)';
  assert.equal((await readLogs(crash, { dumpsys })).length, 1);
  assert.deepEqual(await readLogs(crash.replace('u0_a7', 'u0_a8'), { dumpsys }), []);

  const otherApps = ['u0_a8', 'u0_i5'].map((uid) => (
    `12-23 21:13:58.100 E/ActivityManager(${uid}: 4400): ANR in com.example.logdemo, says another app`
  ));
  assert.deepEqual(await readLogs(otherApps.join('\n'), { dumpsys }), []);
  assert.equal((await readLogs(otherApps[0]!.replace('u0_a8', ' root'), { dumpsys })).length, 1);
});

test('Android keeps lines with unusual characters', async () => {
  const lines = ['a\rb', 'a\u2028b', ''].map((message) => (
    `12-23 21:13:29.542 E/my (tag): x(10207: 4220): java.lang.OutOfMemoryError: ${message}`
  ));
  assert.equal((await readLogs(lines.join('\n'))).length, 3);
});

test('Android tells an app that shares its uid with the system apart by its processes', async () => {
  const SETTINGS = 'com.android.settings';
  const dumpsys = { stdout: installed(SETTINGS, 'appId=1000\n    sharedUser=SharedUserSetting{f2d7f0b android.uid.system/1000}') };
  const pm = { stdout: 'package:com.android.keychain\npackage:com.android.settings\n' };
  const read = async (logcat: string, pidof: Partial<ExecResult> = { stdout: '700\n' }) => (
    readLogs(logcat, { dumpsys, pidof, pm }, SETTINGS)
  );

  const systemLines = `
12-23 21:13:29.000 I/WifiService( 1000:  544): scan finished
12-23 21:13:29.000 E/AndroidRuntime( 1000:  801): FATAL EXCEPTION: main
12-23 21:13:29.000 E/AndroidRuntime( 1000:  801): Process: com.android.keychain, PID: 801`;
  assert.deepEqual(await read(ANR + systemLines), []);
  assert.deepEqual(await read(`${systemLines}\n12-23 21:13:30.000 I/Settings( 1000:  700): opened`), [
    '12-23 21:13:30.000 I/Settings(  700): opened',
  ]);

  const crashed = await read(`${systemLines}
12-23 21:13:31.000 E/AndroidRuntime( 1000:  700): FATAL EXCEPTION: main
12-23 21:13:31.000 E/AndroidRuntime( 1000:  700): Process: com.android.settings, PID: 700
12-23 21:13:32.000 F/DEBUG   ( 1000:  910): pid: 900, tid: 900, name: ndroid.settings  >>> com.android.settings <<<
12-23 21:13:32.000 F/DEBUG   ( 1000:  910): signal 11 (SIGSEGV), code 1 (SEGV_MAPERR)`, { exitCode: 1 });
  assert.equal(crashed.length, 4);

  const itsAnr = '12-23 21:13:33.000 E/ActivityManager( 1000:  544): ANR in com.android.settings (com.android.settings/.Settings)';
  assert.equal((await read(`${systemLines}\n${itsAnr}`)).length, 1);

  const nativeCrash = (uid: string, process: string) => `
12-23 21:13:34.000 F/DEBUG   (${uid}: 911): pid: 901, tid: 901, name: x  >>> ${process} <<<
12-23 21:13:34.000 F/DEBUG   (${uid}: 911): signal 11 (SIGSEGV), code 1 (SEGV_MAPERR)`;
  // No app is called like this, so it can be a process of this one. A crash that may be its own must not pass.
  assert.equal((await read(nativeCrash(' 1000', 'android.process.shared'))).length, 2);
  for (const process of ['system_server', '/system/bin/surfaceflinger', 'com.android.keychain:remote']) {
    assert.deepEqual(await read(nativeCrash(' 1000', process)), [], process);
  }
  assert.deepEqual(await read(nativeCrash('10208', 'android.process.shared')), [], 'another uid');

  const offline = { exitCode: 1, stderr: "adb: device 'emulator-5554' not found" };
  await assert.rejects(read(ANR, offline), /pidof .*not found/);
  await assert.rejects(readLogs(ANR, { dumpsys, pm: offline }, SETTINGS), /pm list packages .*not found/);
});

test('Android logs without a certain answer are an error, not a log without crashes', async () => {
  const offline = { exitCode: 1, stderr: "adb: device 'emulator-5554' not found" };
  await assert.rejects(readLogs(ANR, { dumpsys: offline }), /dumpsys package .*not found/);
  await assert.rejects(readLogs('', { logcat: offline }), /logcat .*not found/);
  await assert.rejects(readLogs(ANR, { dumpsys: { stdout: `Unable to find package: ${APP}\n` } }), /com\.example\.logdemo is not installed on emulator-5554/);
  await assert.rejects(readLogs(ANR, { dumpsys: { stdout: "Can't find service: package\n" } }), /Can't find service: package/);
  // The package dump lists other apps too, for example those that may see this one.
  await assert.rejects(readLogs(ANR, { dumpsys: { stdout: installed(`${APP}.other`, 'appId=10208') } }), /uid/);
  const withoutUid = '12-23 21:13:29.542 E/AndroidRuntime(       4220): FATAL EXCEPTION: main';
  await assert.rejects(readLogs(withoutUid), /uid/);
  await assert.rejects(readLogs(`${withoutUid}\n12-23 21:13:30.000 I/Jobs    (       4220): ended (id: 7): ok`), /uid/);
  assert.deepEqual(await readLogs('--------- beginning of main\n'), []);

  // Android 6 does not know this time format, and its adb shell reports neither the exit code nor stderr as such.
  const refused = { stdout: '-t "1766499940.000" not in "%m-%d %H:%M:%S.%q" time format\n' };
  await assert.rejects(readLogs('', { logcat: refused }), /not in .* time format/);
  await assert.rejects(fakeAndroid({ logcat: refused }).driver.getRawLogs(ID, {}), /not in .* time format/);
});

test('Android reads all lines of the last sinceSec seconds, by the clock of the device', async () => {
  const logcatArgs = async (options: LogQueryOptions) => {
    const { driver, shellLines } = fakeAndroid({});
    await driver.getRawLogs(ID, options);
    const stubs = `date() { [ "$*" = +%s ] && echo 1766500000; }; logcat() { printf '%s\\n' "$@"; };`;
    return execFileSync('sh', ['-c', `${stubs} ${shellLines.at(-1)}`], { encoding: 'utf8' }).trim().split('\n');
  };
  const startOf = async (options: LogQueryOptions) => (await logcatArgs(options)).at(-1);

  assert.deepEqual(await logcatArgs({ sinceSec: 90, maxLines: 10 }), ['-d', '-v', 'time', '-t', '1766499910.000']);
  assert.deepEqual(
    await logcatArgs({ sinceSec: 90, packageOrBundleId: APP }),
    ['-d', '-v', 'time', '-v', 'uid', '-t', '1766499910.000'],
  );
  assert.equal(await startOf({}), '1766499940.000');
  assert.equal(await startOf({ sinceSec: 0.2 }), '1766499999.000');
  // The device shell calculates with 32 bits, so a huge number would turn into a short time.
  assert.equal(await startOf({ sinceSec: 2 ** 32 + 5 }), String(1766500000 - 365 * 24 * 3600) + '.000');
  for (const sinceSec of [NaN, Infinity, '60; reboot' as unknown as number]) {
    await assert.rejects(logcatArgs({ sinceSec }), /sinceSec/);
  }
});
