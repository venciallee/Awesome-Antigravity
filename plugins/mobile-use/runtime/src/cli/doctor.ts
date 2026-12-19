import type { Platform } from '../drivers/types.ts';
import { defaultCommandRunner, type CommandRunner } from '../utils/exec.ts';

export type DoctorPlatform = Platform | 'all';

export interface DependencyCheck {
  name: string;
  platform: 'common' | Platform;
  required: boolean;
  available: boolean;
  version?: string;
  fixCommand?: string;
}

export interface DoctorReport {
  platform: DoctorPlatform;
  nodeVersion: string;
  os: string;
  ready: {
    ios: boolean;
    watchos: boolean;
    android: boolean;
  };
  interactiveReady: {
    ios: boolean;
    watchos: boolean;
    android: boolean;
  };
  recommendedPlatform: Platform | null;
  checks: DependencyCheck[];
  fixCommands: string[];
}

async function checkBinary(
  runner: CommandRunner,
  name: string,
  command: string,
  args: string[],
  meta: { platform: DependencyCheck['platform']; required: boolean; fixCommand: string },
): Promise<DependencyCheck> {
  const res = await runner(command, args, { timeoutMs: 6000 });
  if (res.exitCode === 0) {
    const firstLine = (res.stdout || res.stderr).split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
    return {
      name,
      platform: meta.platform,
      required: meta.required,
      available: true,
      version: firstLine?.slice(0, 120),
    };
  }
  return {
    name,
    platform: meta.platform,
    required: meta.required,
    available: false,
    fixCommand: meta.fixCommand,
  };
}

async function checkAppleRuntime(runner: CommandRunner, platform: 'ios' | 'watchos'): Promise<DependencyCheck> {
  const os = platform === 'ios' ? 'iOS' : 'watchOS';
  const res = await runner('xcrun', ['simctl', 'list', 'runtimes', 'available', '-j'], {
    timeoutMs: 10_000,
  });
  if (res.exitCode === 0 && res.stdout.trim()) {
    try {
      const parsed = JSON.parse(res.stdout) as {
        runtimes?: Array<{ name?: string; identifier?: string; isAvailable?: boolean }>;
      };
      const availableRuntimes = (parsed.runtimes ?? []).filter(
        (r) =>
          r.isAvailable !== false &&
          ((r.name ?? '').includes(os) || (r.identifier ?? '').includes(os)),
      );
      if (availableRuntimes.length > 0) {
        return {
          name: platform + '-simulator-runtime',
          platform,
          required: true,
          available: true,
          version: availableRuntimes.map((r) => r.name ?? r.identifier).slice(0, 3).join(', '),
        };
      }
    } catch {
      // Fall through to unavailable
    }
  }
  return {
    name: platform + '-simulator-runtime',
    platform,
    required: true,
    available: false,
    fixCommand: 'xcodebuild -downloadPlatform ' + os,
  };
}

async function checkAndroidTarget(runner: CommandRunner): Promise<DependencyCheck> {
  const devicesRes = await runner('adb', ['devices'], { timeoutMs: 6000 });
  const onlineDevices = devicesRes.exitCode === 0
    ? devicesRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('List of devices') && !l.startsWith('*'))
        .filter((l) => /\sdevice(\s|$)/.test(l))
    : [];

  if (onlineDevices.length > 0) {
    return {
      name: 'android-target',
      platform: 'android',
      required: true,
      available: true,
      version: `${onlineDevices.length} connected device(s)`,
    };
  }

  const avdRes = await runner('emulator', ['-list-avds'], { timeoutMs: 6000 });
  const avds = avdRes.exitCode === 0
    ? avdRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : [];

  if (avds.length > 0) {
    return {
      name: 'android-target',
      platform: 'android',
      required: true,
      available: true,
      version: `${avds.length} AVD(s): ${avds.slice(0, 2).join(', ')}`,
    };
  }

  return {
    name: 'android-target',
    platform: 'android',
    required: true,
    available: false,
    fixCommand: 'Connect an Android device with USB debugging enabled (adb devices), or install Android Studio SDK Emulator & create an AVD',
  };
}

export async function runDoctor(
  platform: DoctorPlatform = 'all',
  runner: CommandRunner = defaultCommandRunner,
): Promise<DoctorReport> {
  const tasks: Array<Promise<DependencyCheck>> = [];

  if (platform !== 'android') {
    const apple = platform === 'watchos' ? 'watchos' : 'ios';
    tasks.push(
      checkBinary(runner, 'xcodebuild', 'xcodebuild', ['-version'], {
        platform: apple,
        required: true,
        fixCommand: 'xcode-select --install && open -a Xcode',
      }),
      checkBinary(runner, 'simctl', 'xcrun', ['--find', 'simctl'], {
        platform: apple,
        required: true,
        fixCommand: 'sudo xcode-select -s /Applications/Xcode.app/Contents/Developer',
      }),
      checkAppleRuntime(runner, apple),
      checkBinary(runner, 'xctrace', 'xcrun', ['xctrace', 'version'], {
        platform: apple,
        required: false,
        fixCommand: 'Open Xcode once to finish installing Instruments / xctrace command-line tools',
      }),
      checkBinary(runner, 'serve-sim', 'which', ['serve-sim'], {
        platform: apple,
        required: false,
        fixCommand: 'npm install -g serve-sim',
      }),
      checkBinary(runner, 'idb', 'which', ['idb'], {
        platform: apple,
        required: false,
        fixCommand: 'brew tap facebook/fb && brew install idb-companion && pipx install fb-idb',
      }),
    );
  }

  if (platform === 'all') tasks.push(checkAppleRuntime(runner, 'watchos'));
  if (platform === 'all' || platform === 'watchos') {
    tasks.push(checkBinary(runner, 'idb_companion', 'which', ['idb_companion'], {
      platform: 'watchos', required: false, fixCommand: 'Install idb-companion for Watch input',
    }));
  }

  if (platform === 'all' || platform === 'android') {
    tasks.push(
      checkBinary(runner, 'adb', 'adb', ['version'], {
        platform: 'android',
        required: true,
        fixCommand: 'brew install --cask android-platform-tools',
      }),
      checkAndroidTarget(runner),
      checkBinary(runner, 'emulator', 'which', ['emulator'], {
        platform: 'android',
        required: false,
        fixCommand: 'Add $ANDROID_HOME/emulator to PATH (install via Android Studio SDK Manager)',
      }),
      checkBinary(runner, 'scrcpy', 'scrcpy', ['--version'], {
        platform: 'android',
        required: false,
        fixCommand: 'brew install scrcpy',
      }),
      checkBinary(runner, 'ws-scrcpy', 'which', ['ws-scrcpy'], {
        platform: 'android',
        required: false,
        fixCommand: 'Install ws-scrcpy for low-latency browser streaming on /android',
      }),
    );
  }

  const checks = await Promise.all(tasks);

  const iosChecks = checks.filter((c) => c.platform === 'ios' && c.required);
  const androidChecks = checks.filter((c) => c.platform === 'android' && c.required);

  const fixCommands = checks
    .filter((c) => !c.available && c.fixCommand)
    .map((c) => `[${c.platform}${c.required ? ':required' : ':optional'}] ${c.name}: ${c.fixCommand}`);

  const iosReady = iosChecks.length > 0 && iosChecks.every((c) => c.available);
  const androidReady = androidChecks.length > 0 && androidChecks.every((c) => c.available);
  const hasIosTouch = checks.some((c) => (c.name === 'idb' || c.name === 'serve-sim') && c.available);
  const present = (name: string) => checks.some(c => c.name === name && c.available);
  const watchReady = present('watchos-simulator-runtime') && present('xcodebuild') && present('simctl');
  const recommendedPlatform: Platform | null =
    platform === 'watchos' && watchReady ? 'watchos' : iosReady && !androidReady ? 'ios' : androidReady && !iosReady ? 'android' : null;

  return {
    platform,
    nodeVersion: process.version,
    os: `${process.platform}/${process.arch}`,
    ready: {
      ios: iosReady,
      watchos: watchReady,
      android: androidReady,
    },
    interactiveReady: {
      ios: iosReady && hasIosTouch,
      watchos: watchReady && present('idb') && present('idb_companion'),
      android: androidReady,
    },
    recommendedPlatform,
    checks,
    fixCommands,
  };
}

// Direct CLI invocation
const isMain = process.argv[1]?.endsWith('doctor.js') || process.argv[1]?.endsWith('doctor.ts');
if (isMain) {
  const arg = (process.argv[2] as DoctorPlatform | undefined) ?? 'all';
  runDoctor(arg).then((report) => {
    console.log(JSON.stringify(report, null, 2));
  });
}
