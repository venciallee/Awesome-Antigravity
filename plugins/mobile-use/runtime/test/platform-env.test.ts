import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runDoctor } from '../src/cli/doctor.ts';
import { readLocalConfig, writeLocalConfig } from '../src/config/state.ts';
import { buildRuntimeEnv, type CommandRunner } from '../src/utils/exec.ts';

test('runDoctor auto-recommends iOS or Android when only one VM platform is installed', async () => {
  const iosOnlyRunner: CommandRunner = async (cmd, args) => {
    if (cmd === 'xcodebuild') return { stdout: 'Xcode 27.3', stderr: '', exitCode: 0 };
    if (cmd === 'xcrun' && args[0] === '--find') return { stdout: '/usr/bin/simctl', stderr: '', exitCode: 0 };
    if (cmd === 'xcrun' && args[0] === 'simctl') {
      return {
        stdout: JSON.stringify({ runtimes: [{ name: 'iOS 27.3', isAvailable: true }] }),
        stderr: '',
        exitCode: 0,
      };
    }
    return { stdout: '', stderr: 'not found', exitCode: 1 };
  };

  const iosReport = await runDoctor('all', iosOnlyRunner);
  assert.equal(iosReport.ready.ios, true);
  assert.equal(iosReport.ready.android, false);
  assert.equal(iosReport.recommendedPlatform, 'ios');

  const androidOnlyRunner: CommandRunner = async (cmd, args) => {
    if (cmd === 'adb' && args[0] === 'version') return { stdout: 'Android Debug Bridge 35.0', stderr: '', exitCode: 0 };
    if (cmd === 'adb' && args[0] === 'devices') return { stdout: 'List of devices attached\n', stderr: '', exitCode: 0 };
    if (cmd === 'emulator' && args[0] === '-list-avds') return { stdout: 'Pixel_9_API_35\n', stderr: '', exitCode: 0 };
    return { stdout: '', stderr: 'not found', exitCode: 1 };
  };

  const androidReport = await runDoctor('all', androidOnlyRunner);
  assert.equal(androidReport.ready.ios, false);
  assert.equal(androidReport.ready.android, true);
  assert.equal(androidReport.recommendedPlatform, 'android');
});

test('local config persists VM environment paths and buildRuntimeEnv injects them', () => {
  const prevStateDir = process.env.MOBILE_USE_STATE_DIR;
  const root = mkdtempSync(join(tmpdir(), 'mobile-use-env-'));
  const fakeSdk = join(root, 'android-sdk');
  mkdirSync(join(fakeSdk, 'platform-tools'), { recursive: true });
  mkdirSync(join(fakeSdk, 'emulator'), { recursive: true });

  try {
    process.env.MOBILE_USE_STATE_DIR = join(root, 'state');
    writeLocalConfig({
      preferredPlatform: 'android',
      androidSdkRoot: fakeSdk,
      androidAvdHome: join(root, 'avds'),
      xcodeDeveloperDir: '/Applications/Xcode.app/Contents/Developer',
    });

    const loaded = readLocalConfig();
    assert.equal(loaded.preferredPlatform, 'android');
    assert.equal(loaded.androidSdkRoot, fakeSdk);

    const env = buildRuntimeEnv({ PATH: '/usr/bin' });
    assert.equal(env.ANDROID_HOME, fakeSdk);
    assert.equal(env.ANDROID_SDK_ROOT, fakeSdk);
    assert.equal(env.ANDROID_AVD_HOME, join(root, 'avds'));
    assert.equal(env.DEVELOPER_DIR, '/Applications/Xcode.app/Contents/Developer');
    assert.ok(env.PATH?.includes(join(fakeSdk, 'platform-tools')));
    assert.ok(env.PATH?.includes(join(fakeSdk, 'emulator')));
  } finally {
    if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('watchOS readiness requires a Watch runtime and both idb components for input', async () => {
  const runner: CommandRunner = async (command, args) => ({
    stdout: command === 'xcrun' && args[0] === 'simctl'
      ? JSON.stringify({ runtimes: [{ name: 'watchOS 11', isAvailable: true }] })
      : 'available',
    stderr: '', exitCode: args.includes('idb_companion') ? 1 : 0,
  });
  const result = await runDoctor('watchos', runner);
  assert.equal(result.ready.watchos, true);
  assert.equal(result.ready.ios, false);
  assert.equal(result.interactiveReady.watchos, false);
  assert.equal(result.recommendedPlatform, 'watchos');
});
