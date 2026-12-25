import { randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import {
  buildRuntimeEnv,
  defaultCommandRunner,
  runChecked,
  sleep,
  type CommandRunner,
} from '../utils/exec.ts';
import { parseAndroidApp, parseAndroidLogs, selectAppLogs, type AndroidApp, type SharedUid } from './android-logs.ts';
import {
  assertNormalizedPoint,
  type AppActionRequest,
  type AppActionResult,
  type AppearanceMode,
  type DeviceInfo,
  type StartedSimulator,
  type DriverCapabilities,
  type FaultInjectRequest,
  type FaultInjectResult,
  type LogQueryOptions,
  type MobileDriver,
  type MobileKey,
  type NormalizedPoint,
  type RawUiNode,
  type ScreenSize,
  type SwipeSegment,
} from './types.ts';
import { parseAndroidUiAutomatorXml } from './ui-tree.ts';

const execFileBuffer = promisify(execFile);

export interface AndroidDriverOptions {
  runner?: CommandRunner;
}

const ANDROID_KEYCODES: Record<MobileKey, string> = {
  home: '3',
  back: '4',
  lock: '26',
  escape: '111',
  enter: '66',
  volume_up: '24',
  volume_down: '25',
  backspace: '67',
  tab: '61',
  up: '19',
  down: '20',
  left: '21',
  right: '22',
};

const ANDROID_PERMISSIONS: Record<string, string> = {
  camera: 'android.permission.CAMERA',
  microphone: 'android.permission.RECORD_AUDIO',
  photos: 'android.permission.READ_MEDIA_IMAGES',
  location: 'android.permission.ACCESS_FINE_LOCATION',
  notifications: 'android.permission.POST_NOTIFICATIONS',
  contacts: 'android.permission.READ_CONTACTS',
};

/** The device shell calculates with 32 bits, so a huge number would turn into a short time. No device keeps logs this long. */
const MAX_LOG_AGE_SEC = 365 * 24 * 3600;

function isAsciiPrintable(text: string): boolean {
  return /^[\x20-\x7e]+$/.test(text);
}

/** adb joins its arguments into one line that the device shell parses again. */
function quoteForDeviceShell(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Splits launch arguments at spaces and removes quotes, as the device shell would. Nothing is expanded or run. */
function splitLaunchArgs(line: string): string[] {
  const words = line.match(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*'|["'\\])+/gs) ?? [];
  return words.map((word) => word.replace(
    /\\(.)|"((?:[^"\\]|\\.)*)"|'([^']*)'/gs,
    (_, escaped?: string, double?: string, single?: string) =>
      escaped ?? single ?? double!.replace(/\\(["\\$`])/g, '$1'),
  ));
}

export class AndroidDriver implements MobileDriver {
  readonly platform = 'android' as const;
  readonly capabilities: DriverCapabilities = {
    streamProxy: true,
    nativeGfxInfo: true,
    animationHitchesTrace: false,
    networkFaultInjection: true,
    permissionFaultInjection: true,
    memoryWarningInjection: true,
    appearanceToggle: true,
  };

  private readonly runner: CommandRunner;

  constructor(options: AndroidDriverOptions = {}) {
    this.runner = options.runner ?? defaultCommandRunner;
  }

  async shutdownDevice(id: string): Promise<void> {
    if (!/^emulator-\d+$/.test(id)) throw new Error('Invalid emulator serial');
    await runChecked(this.runner, 'adb', ['-s', id, 'emu', 'kill']);
  }

  async listDevices(): Promise<DeviceInfo[]> {
    const stdout = await runChecked(this.runner, 'adb', ['devices', '-l']);
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('List of devices') && !l.startsWith('*'));

    const devices: DeviceInfo[] = [];
    for (const line of lines) {
      const parts = line.split(/\s+/);
      const id = parts[0];
      const rawState = parts[1];
      if (!id || !rawState) continue;

      const modelMatch = /model:([^\s]+)/.exec(line);
      const state: DeviceInfo['state'] =
        rawState === 'device' ? 'booted' : rawState === 'offline' ? 'offline' : 'unknown';

      let osVersion = 'Android';
      if (state === 'booted') {
        const verRes = await this.runner('adb', ['-s', id, 'shell', 'getprop', 'ro.build.version.release']);
        if (verRes.exitCode === 0 && verRes.stdout.trim()) {
          osVersion = `Android ${verRes.stdout.trim()}`;
        }
      }

      devices.push({
        id,
        name: modelMatch?.[1]?.replace(/_/g, ' ') ?? id,
        platform: 'android',
        osVersion,
        state,
        isSimulator: id.startsWith('emulator-'),
      });
    }

    return devices;
  }

  async bootDevice(deviceId?: string, waitReadySec = 90, started?: StartedSimulator): Promise<DeviceInfo> {
    const existing = await this.listDevices();
    const named = deviceId
      ? (existing.find((d) => d.id === deviceId || d.name.toLowerCase() === deviceId.toLowerCase()) ??
        (await this.findRunningAvd(existing, deviceId)))
      : undefined;
    const matches = deviceId ? (named ? [named] : []) : existing.filter((d) => d.state === 'booted');
    for (const match of matches) {
      if (match.state === 'booted' && (await this.hasStarted(match.id))) return match;
    }
    if (matches.length > 0) {
      const ids = matches.map((d) => d.id);
      return this.waitForBoot(ids.join(', '), waitReadySec, async (d) => ids.includes(d.id));
    }

    const avdsRes = await this.runner('emulator', ['-list-avds']);
    const avds = avdsRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (deviceId && !avds.includes(deviceId)) {
      throw new Error(
        `No Android device or AVD named "${deviceId}". Available AVDs: ${avds.join(', ') || 'none'}.`,
      );
    }
    const avdName = deviceId ?? avds[0];
    if (!avdName) {
      throw new Error('No booted Android device and no AVD found via `emulator -list-avds`.');
    }

    // Start emulator detached via sh so it does not block
    const at = Date.now();
    const launch = await this.runner('sh', [
      '-c',
      'nohup emulator -avd "$1" -no-snapshot-save >/dev/null 2>&1 & echo $!',
      '--',
      avdName,
    ]);

    const known = new Set(existing.map((d) => d.id));
    const pid = Number(launch.stdout.trim());
    let reported = false;
    return this.waitForBoot(avdName, waitReadySec, async (d) => {
      const running = await this.runningAvdName(d.id);
      // Emulators that cannot report their name are recognized by their new serial.
      const match = running ? running === avdName : d.isSimulator && !known.has(d.id);
      if (match && !reported && !launch.exitCode && !known.has(d.id) && d.isSimulator && Number.isSafeInteger(pid) && pid > 1) {
        await started?.(d, { at, pid });
        reported = true;
      }
      return match;
    });
  }

  private async waitForBoot(
    name: string,
    waitReadySec: number,
    isTarget: (device: DeviceInfo) => Promise<boolean>,
  ): Promise<DeviceInfo> {
    const deadline = Date.now() + waitReadySec * 1000;
    while (Date.now() < deadline) {
      for (const device of await this.listDevices()) {
        if (device.state !== 'booted' || !(await isTarget(device))) continue;
        if (await this.hasStarted(device.id)) return device;
      }
      await sleep(1500);
    }
    throw new Error(`Timed out after ${waitReadySec}s waiting for Android device "${name}" to boot.`);
  }

  /** adb reports `device` as soon as its daemon runs, long before Android can install or open an app. */
  private async hasStarted(deviceId: string): Promise<boolean> {
    const res = await this.runner('adb', ['-s', deviceId, 'shell', 'getprop', 'sys.boot_completed']);
    return res.stdout.trim() === '1';
  }

  private async runningAvdName(deviceId: string): Promise<string | null> {
    if (!/^emulator-\d+$/.test(deviceId)) return null;
    const res = await this.runner('adb', ['-s', deviceId, 'emu', 'avd', 'name'], { timeoutMs: 3000 });
    const name = res.stdout.split(/\r?\n/)[0]?.trim();
    return res.exitCode === 0 && name && name !== 'OK' ? name : null;
  }

  private async findRunningAvd(devices: DeviceInfo[], avdName: string): Promise<DeviceInfo | undefined> {
    for (const device of devices) {
      if (device.state === 'booted' && (await this.runningAvdName(device.id)) === avdName) return device;
    }
    return undefined;
  }

  async getScreenSize(deviceId: string): Promise<ScreenSize> {
    const out = await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'wm', 'size']);
    const overrideMatch = /Override size:\s*(\d+)x(\d+)/i.exec(out);
    const physicalMatch = /Physical size:\s*(\d+)x(\d+)/i.exec(out);
    const match = overrideMatch ?? physicalMatch;
    if (!match || !match[1] || !match[2]) {
      return { width: 1080, height: 2400 };
    }
    return { width: Number(match[1]), height: Number(match[2]) };
  }

  private readonly motionDevices = new Map<string, boolean>();
  private readonly touches = new Map<string, { size: ScreenSize; timer?: NodeJS.Timeout }>();

  private async cancelTouch(deviceId: string): Promise<void> {
    const touch = this.touches.get(deviceId);
    if (!touch) return;
    clearTimeout(touch.timer);
    this.touches.delete(deviceId);
    await this.runner('adb', ['-s', deviceId, 'shell', 'cmd', 'input', 'motionevent', 'CANCEL', '0', '0'], { timeoutMs: 1500 });
  }

  private async supportsMotion(deviceId: string): Promise<boolean> {
    const cached = this.motionDevices.get(deviceId);
    if (cached !== undefined) return cached;
    const help = await this.runner('adb', ['-s', deviceId, 'shell', 'cmd', 'input', 'help']);
    const supported = (help.stdout + help.stderr).includes('motionevent');
    if (help.exitCode === 0) this.motionDevices.set(deviceId, supported);
    return supported;
  }

  async sendTouch(
    deviceId: string,
    phase: 'down' | 'move' | 'up' | 'cancel',
    point: NormalizedPoint,
  ): Promise<boolean> {
    assertNormalizedPoint(point);
    if (!/^emulator-\d+$/.test(deviceId)) return false;
    if (phase === 'down') {
      if (!await this.supportsMotion(deviceId)) return false;
      await this.cancelTouch(deviceId);
      this.touches.set(deviceId, { size: await this.getScreenSize(deviceId) });
    }
    const touch = this.touches.get(deviceId);
    if (!touch) return false;
    clearTimeout(touch.timer);
    const { size } = touch;
    const x = Math.min(size.width - 1, Math.round(point.x * size.width));
    const y = Math.min(size.height - 1, Math.round(point.y * size.height));
    const result = await this.runner('adb', [
      '-s', deviceId, 'shell', 'cmd', 'input', 'motionevent', phase.toUpperCase(), String(x), String(y),
    ], { timeoutMs: 1500 });
    if (result.exitCode !== 0) {
      await this.cancelTouch(deviceId);
      return false;
    }
    if (phase === 'up' || phase === 'cancel') {
      this.touches.delete(deviceId);
    } else {
      // Release an interrupted drag even if the browser closes before pointerup.
      touch.timer = setTimeout(() => void this.cancelTouch(deviceId), 3000);
      touch.timer.unref();
    }
    return true;
  }

  async startMjpegStream(deviceId: string): Promise<ChildProcess | null> {
    if (this.runner !== defaultCommandRunner || !/^emulator-\d+$/.test(deviceId)) return null;
    void this.supportsMotion(deviceId).catch(() => {});
    const env = buildRuntimeEnv();
    const { width, height } = await this.getScreenSize(deviceId);
    const scale = Math.min(1, 1200 / Math.max(width, height));
    const even = (n: number) => Math.max(2, 2 * Math.round(n * scale / 2));
    // ADB emits raw AVC. Keep the existing Hub transport and use snapshots without FFmpeg.
    const encoder = spawn('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-probesize', '32', '-analyzeduration', '0',
      '-flags', 'low_delay', '-threads', '1', '-f', 'h264', '-i', 'pipe:0',
      '-fps_mode', 'passthrough', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'mjpeg', 'pipe:1',
    ], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    if (!encoder.pid) {
      // spawn emits an asynchronous error when the optional executable is absent.
      encoder.once('error', () => {});
      return null;
    }
    const source = spawn('adb', [
      '-s', deviceId, 'exec-out', 'screenrecord', '--output-format=h264',
      '--size', `${even(width)}x${even(height)}`, '--bit-rate', '4000000', '-',
    ], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    source.on('error', () => encoder.kill());
    encoder.once('error', () => source.kill());
    encoder.stdin.on('error', () => source.kill());
    encoder.once('exit', () => source.kill());
    source.stdout.pipe(encoder.stdin);
    return encoder;
  }

  async appAction(deviceId: string, request: AppActionRequest): Promise<AppActionResult> {
    switch (request.action) {
      case 'install':
        await runChecked(this.runner, 'adb', ['-s', deviceId, 'install', '-r', request.target], {
          timeoutMs: 120_000,
        });
        return { action: 'install', target: request.target, detail: 'Installed APK via adb install -r.' };
      case 'uninstall':
        await runChecked(this.runner, 'adb', ['-s', deviceId, 'uninstall', request.target]);
        return { action: 'uninstall', target: request.target, detail: 'Uninstalled package.' };
      case 'terminate':
        await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'am', 'force-stop', quoteForDeviceShell(request.target)]);
        return { action: 'terminate', target: request.target, detail: 'Force-stopped Android package.' };
      case 'clear_data':
        await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'pm', 'clear', quoteForDeviceShell(request.target)]);
        return { action: 'clear_data', target: request.target, detail: 'Cleared package data and cache via pm clear.' };
      case 'open_url':
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'am', 'start',
          '-a', 'android.intent.action.VIEW',
          '-d', quoteForDeviceShell(request.target),
        ]);
        return { action: 'open_url', target: request.target, detail: `Opened deep link ${request.target}` };
      case 'launch': {
        if (request.target.includes('/')) {
          const extras = (request.args ?? []).flatMap(splitLaunchArgs);
          await runChecked(this.runner, 'adb', [
            '-s', deviceId, 'shell', 'am', 'start', '-W', '-n', ...[request.target, ...extras].map(quoteForDeviceShell),
          ]);
        } else {
          await runChecked(this.runner, 'adb', [
            '-s', deviceId, 'shell', 'monkey', '-p', quoteForDeviceShell(request.target),
            '-c', 'android.intent.category.LAUNCHER', '1',
          ]);
        }
        return { action: 'launch', target: request.target, detail: `Launched ${request.target}` };
      }
    }
  }

  async isAppRunning(deviceId: string, packageOrBundleId: string): Promise<boolean> {
    return (await this.findPids(deviceId, packageOrBundleId)).length > 0;
  }

  /** Returns nothing if the app has no process, and throws if the device gave no answer. */
  private async findPids(deviceId: string, packageOrBundleId: string): Promise<string[]> {
    const args = ['-s', deviceId, 'shell', 'pidof', quoteForDeviceShell(packageOrBundleId)];
    const res = await this.runner('adb', args);
    const errorText = res.stderr.trim();
    // pidof ends with 1 and prints nothing if there is no such process. adb also ends with 1, but says why.
    if (res.exitCode !== 0 && (res.exitCode !== 1 || errorText)) {
      throw new Error(`adb ${args.join(' ')} exited with code ${res.exitCode}: ${errorText}`);
    }
    return res.stdout.split(/\s+/).filter(Boolean);
  }

  private async findApp(deviceId: string, packageOrBundleId: string): Promise<AndroidApp> {
    const dump = await runChecked(this.runner, 'adb', [
      '-s', deviceId, 'shell', 'dumpsys', 'package', quoteForDeviceShell(packageOrBundleId),
    ]);
    const app = parseAndroidApp(dump, packageOrBundleId);
    if (!app) throw new Error(`App ${packageOrBundleId} is not installed on ${deviceId}.`);
    return app;
  }

  private async findSharedUid(deviceId: string, app: AndroidApp): Promise<SharedUid> {
    // Without --user, newer versions list the apps of every user, and the shell may not see all of them.
    const list = await runChecked(this.runner, 'adb', [
      '-s', deviceId, 'shell', 'pm', 'list', 'packages', '--user', '0', '--uid', String(app.appId),
    ]);
    const packages = [...list.matchAll(/^package:(\S+)/gm)].map((match) => match[1]!);
    return { livePids: await this.findPids(deviceId, app.packageName), packages };
  }

  async takeScreenshot(deviceId: string, outputPath: string): Promise<void> {
    if (this.runner !== defaultCommandRunner) {
      // Allow mocked runner in tests to write or simulate screencap
      await runChecked(this.runner, 'adb', ['-s', deviceId, 'exec-out', 'screencap', '-p', outputPath]);
      return;
    }
    writeFileSync(outputPath, await this.previewPng(deviceId));
  }

  async previewPng(deviceId: string): Promise<Buffer> {
    const { stdout } = await execFileBuffer('adb', ['-s', deviceId, 'exec-out', 'screencap', '-p'], {
      env: buildRuntimeEnv(),
      encoding: 'buffer',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 20_000,
    });
    if (stdout.length < 24 || stdout.toString('ascii', 1, 4) !== 'PNG') throw new Error('Invalid Android screenshot');
    return stdout;
  }

  async getRawUiTree(deviceId: string): Promise<RawUiNode[]> {
    const screen = await this.getScreenSize(deviceId);
    // A failed dump can leave a previous XML file in place even with exit code zero.
    for (let attempt = 0; attempt < 2; attempt++) {
      const rows = await this.dumpUiTree(deviceId, screen);
      if (rows) return rows;
      if (!attempt) await sleep(300);
    }
    throw new Error('Incomplete Android UI hierarchy. Wait for the foreground window to settle.');
  }

  private async dumpUiTree(deviceId: string, screen: ScreenSize): Promise<RawUiNode[] | null> {
    const path = '/data/local/tmp/mobile-use-' + randomUUID() + '.xml';
    const shell = ['-s', deviceId, 'shell'];
    // Collapse dump + cat + cleanup into a single adb shell invocation to eliminate 2 subprocess spawns (~80-150ms/turn).
    const cmd = `uiautomator dump ${path} >/dev/null 2>&1 && cat ${path}; rc=$?; rm -f ${path}; exit $rc`;
    const read = await this.runner('adb', [...shell, cmd]);
    if (read.exitCode !== 0 || !read.stdout.includes('</hierarchy>')) return null;
    return parseAndroidUiAutomatorXml(read.stdout, screen);
  }

  async tapPoint(
    deviceId: string,
    point: NormalizedPoint,
    options: { longPressMs?: number; doubleTap?: boolean } = {},
  ): Promise<void> {
    assertNormalizedPoint(point);
    const screen = await this.getScreenSize(deviceId);
    const px = Math.round(point.x * screen.width);
    const py = Math.round(point.y * screen.height);

    if (options.longPressMs) {
      await runChecked(this.runner, 'adb', [
        '-s', deviceId, 'shell', 'input', 'swipe',
        String(px), String(py), String(px), String(py), String(Math.round(options.longPressMs)),
      ]);
      return;
    }

    await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'input', 'tap', String(px), String(py)]);
    if (options.doubleTap) {
      await sleep(80);
      await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'input', 'tap', String(px), String(py)]);
    }
  }

  async swipe(deviceId: string, segment: SwipeSegment): Promise<void> {
    assertNormalizedPoint(segment.from);
    assertNormalizedPoint(segment.to);
    const screen = await this.getScreenSize(deviceId);
    const x1 = Math.round(segment.from.x * screen.width);
    const y1 = Math.round(segment.from.y * screen.height);
    const x2 = Math.round(segment.to.x * screen.width);
    const y2 = Math.round(segment.to.y * screen.height);
    const durationMs = Math.max(50, Math.round(segment.durationMs || 300));

    await runChecked(this.runner, 'adb', [
      '-s', deviceId, 'shell', 'input', 'swipe',
      String(x1), String(y1), String(x2), String(y2), String(durationMs),
    ]);
  }

  async typeText(
    deviceId: string,
    text: string,
    options: { clearFirst?: boolean; submit?: boolean } = {},
  ): Promise<void> {
    if (options.clearFirst) {
      // Select all (Ctrl+A via keycombination) + delete
      await this.runner('adb', ['-s', deviceId, 'shell', 'input', 'keyevent', 'KEYCODE_MOVE_END']);
      await this.runner('adb', ['-s', deviceId, 'shell', 'input', 'keycombination', '113', '29']);
      await this.runner('adb', ['-s', deviceId, 'shell', 'input', 'keyevent', '67']);
    }

    if (isAsciiPrintable(text)) {
      // "input text" types a space for each %s.
      const typed = quoteForDeviceShell(text.replace(/ /g, '%s'));
      await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'input', 'text', typed]);
    } else {
      // Unicode / CJK safe path: try ADBKeyboard broadcast first, then Android cmd clipboard paste
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const adbKb = await this.runner('adb', [
        '-s', deviceId, 'shell', 'am', 'broadcast',
        '-a', 'ADB_INPUT_B64', '--es', 'msg', b64,
      ]);
      if (adbKb.exitCode !== 0 || !adbKb.stdout.includes('result=0')) {
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'cmd', 'clipboard', 'set', 'text', quoteForDeviceShell(text),
        ]);
        await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'input', 'keyevent', '279']);
      }
    }

    if (options.submit) {
      await this.pressKey(deviceId, 'enter');
    }
  }

  async pressKey(
    deviceId: string,
    key?: MobileKey,
    appearance?: AppearanceMode,
  ): Promise<string> {
    const actions: string[] = [];
    if (appearance) {
      const nightVal = appearance === 'dark' ? 'yes' : 'no';
      await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'cmd', 'uimode', 'night', nightVal]);
      actions.push(`appearance=${appearance}`);
    }
    if (key) {
      const code = ANDROID_KEYCODES[key] ?? '66';
      await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'input', 'keyevent', code]);
      actions.push(`key=${key}`);
    }
    return actions.join(', ') || 'no-op';
  }

  async getRawLogs(deviceId: string, options: LogQueryOptions): Promise<string> {
    const requestedSec = Math.ceil(options.sinceSec ?? 60);
    // The device shell would read any other text as a part of the command.
    if (!Number.isFinite(requestedSec)) throw new Error('sinceSec must be a number of seconds.');
    const sinceSec = Math.min(Math.max(1, requestedSec), MAX_LOG_AGE_SEC);
    const app = options.packageOrBundleId ? await this.findApp(deviceId, options.packageOrBundleId) : undefined;
    // The device computes the start, because its clock can differ from the one of this computer.
    const logs = await runChecked(this.runner, 'adb', [
      '-s', deviceId, 'shell', 'logcat', '-d', '-v', 'time', ...(app ? ['-v', 'uid'] : []),
      '-t', `"$(($(date +%s) - ${sinceSec})).000"`,
    ]);
    const entries = parseAndroidLogs(logs);
    if (!app) return logs;
    return selectAppLogs(entries, app, app.sharesUid ? await this.findSharedUid(deviceId, app) : undefined);
  }

  async resetPerfCounters(deviceId: string, packageOrBundleId: string): Promise<void> {
    await runChecked(this.runner, 'adb', ['-s', deviceId, 'shell', 'dumpsys', 'gfxinfo', quoteForDeviceShell(packageOrBundleId), 'reset']);
  }

  async collectGfxInfo(deviceId: string, packageOrBundleId: string): Promise<string> {
    return runChecked(this.runner, 'adb', [
      '-s', deviceId, 'shell', 'dumpsys', 'gfxinfo', quoteForDeviceShell(packageOrBundleId), 'framestats',
    ]);
  }

  async injectFault(deviceId: string, request: FaultInjectRequest): Promise<FaultInjectResult> {
    switch (request.fault) {
      case 'network_profile': {
        const profile = request.params?.profile ?? 'offline';
        if (profile === 'offline') {
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'wifi', 'disable']);
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'data', 'disable']);
        } else if (profile === 'online') {
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'wifi', 'enable']);
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'data', 'enable']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'speed', 'full']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'delay', 'none']);
        } else if (profile === '3g') {
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'wifi', 'enable']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'speed', 'umts']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'delay', 'umts']);
        } else if (profile === 'lossy') {
          await this.runner('adb', ['-s', deviceId, 'shell', 'svc', 'wifi', 'enable']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'speed', 'edge']);
          await this.runner('adb', ['-s', deviceId, 'emu', 'network', 'delay', 'gprs']);
        }
        return {
          fault: 'network_profile',
          applied: true,
          supported: true,
          detail: `Applied Android network profile: ${profile}.`,
        };
      }
      case 'permission': {
        const permKey = request.params?.permission ?? '';
        const androidPerm = ANDROID_PERMISSIONS[permKey] ?? permKey;
        const state = request.params?.state ?? 'revoke';
        if (!androidPerm || !request.packageOrBundleId) {
          throw new Error('Android permission fault requires packageOrBundleId and params.permission.');
        }
        const verb = state === 'grant' ? 'grant' : 'revoke';
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'pm', verb, ...[request.packageOrBundleId, androidPerm].map(quoteForDeviceShell),
        ]);
        return {
          fault: 'permission',
          applied: true,
          supported: true,
          detail: `Ran pm ${verb} ${androidPerm} on ${request.packageOrBundleId}.`,
        };
      }
      case 'memory_warning': {
        if (!request.packageOrBundleId) {
          throw new Error('Android memory_warning requires packageOrBundleId.');
        }
        const level = request.params?.level === 'moderate' ? 'RUNNING_MODERATE' : 'RUNNING_CRITICAL';
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'am', 'send-trim-memory', quoteForDeviceShell(request.packageOrBundleId), level,
        ]);
        return {
          fault: 'memory_warning',
          applied: true,
          supported: true,
          detail: `Sent ${level} trim-memory signal to ${request.packageOrBundleId}.`,
        };
      }
      case 'background_resume': {
        if (!request.packageOrBundleId) {
          throw new Error('background_resume requires packageOrBundleId.');
        }
        const durationMs = Math.max(500, request.params?.durationMs ?? 2500);
        await this.pressKey(deviceId, 'home');
        await sleep(durationMs);
        await this.appAction(deviceId, { action: 'launch', target: request.packageOrBundleId });
        return {
          fault: 'background_resume',
          applied: true,
          supported: true,
          detail: `Sent app to background for ${durationMs}ms and resumed ${request.packageOrBundleId}.`,
        };
      }
      case 'orientation': {
        const orientation = request.params?.orientation ?? 'portrait';
        const rotationVal =
          orientation === 'landscape_left' ? '1' : orientation === 'landscape_right' ? '3' : '0';
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0',
        ]);
        await runChecked(this.runner, 'adb', [
          '-s', deviceId, 'shell', 'settings', 'put', 'system', 'user_rotation', rotationVal,
        ]);
        return {
          fault: 'orientation',
          applied: true,
          supported: true,
          detail: `Locked Android orientation to ${orientation} (user_rotation=${rotationVal}).`,
        };
      }
      case 'kill_process': {
        if (!request.packageOrBundleId) {
          throw new Error('kill_process requires packageOrBundleId.');
        }
        await this.appAction(deviceId, { action: 'terminate', target: request.packageOrBundleId });
        if (request.params?.relaunch) {
          await sleep(400);
          await this.appAction(deviceId, { action: 'launch', target: request.packageOrBundleId });
        }
        return {
          fault: 'kill_process',
          applied: true,
          supported: true,
          detail: request.params?.relaunch
            ? `Force-stopped and relaunched ${request.packageOrBundleId}.`
            : `Force-stopped ${request.packageOrBundleId}.`,
        };
      }
      case 'reset_all': {
        await this.injectFault(deviceId, { fault: 'network_profile', params: { profile: 'online' } });
        await this.runner('adb', ['-s', deviceId, 'shell', 'settings', 'put', 'system', 'user_rotation', '0']);
        await this.runner('adb', ['-s', deviceId, 'shell', 'settings', 'put', 'system', 'accelerometer_rotation', '1']);
        await this.runner('adb', ['-s', deviceId, 'shell', 'cmd', 'uimode', 'night', 'no']);
        return {
          fault: 'reset_all',
          applied: true,
          supported: true,
          detail: 'Restored online network, portrait/auto-rotation, and light appearance.',
        };
      }
    }
  }
}
