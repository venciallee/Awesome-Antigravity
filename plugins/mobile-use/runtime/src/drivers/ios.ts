import { DtuHid, type DigitizerCommand } from './dtuhid.ts';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultCommandRunner,
  runChecked,
  sleep,
  type CommandRunner,
  type ExecResult,
} from '../utils/exec.ts';
import { INPUT_TIMEOUT_MS, IosIdbBridge, type IdbBridgeResult, type IdbControlRecord } from './ios-bridge.ts';
import { sendHardwareKeys } from './ios-keyboard.ts';
import { FocusedTextWriter, insertAnyText, US_KEYBOARD_TEXT } from './ios-text.ts';
import { SimVideo } from './simvideo.ts';
import {
  assertNormalizedPoint,
  type AppActionRequest,
  type AppActionResult,
  type AppearanceMode,
  type DeviceInfo,
  type StartedSimulator,
  type DriverCapabilities,
  type DuoPosture,
  type FaultInjectRequest,
  type FaultInjectResult,
  type KeyEvent,
  type LogQueryOptions,
  type MobileDriver,
  type MobileKey,
  type NormalizedPoint,
  type RawUiNode,
  type ScreenSize,
  type SwipeSegment,
} from './types.ts';
import { parseIosAccessibilityTree } from './ui-tree.ts';

export interface IosDriverOptions {
  platform?: 'ios' | 'watchos';
  runner?: CommandRunner;
  /** Optional loopback base URL for a running serve-sim instance */
  serveSimUrl?: string;
}

interface SimctlDeviceEntry {
  udid: string;
  name: string;
  state: string;
  isAvailable?: boolean;
  deviceTypeIdentifier?: string;
}

interface SimctlDevicesPayload {
  devices: Record<string, SimctlDeviceEntry[]>;
}

/** Touches that start at or below this belong to the home indicator. Matches dtuhid.m. */
const HOME_EDGE = 0.975;

/** "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro" -> "iPhone 18 Pro" */
function deviceModel(typeIdentifier: string): string {
  return typeIdentifier.slice(typeIdentifier.lastIndexOf('.') + 1).replaceAll('-', ' ');
}

const IOS_PERMISSION_MAP: Record<string, string> = {
  camera: 'camera',
  microphone: 'microphone',
  photos: 'photos',
  location: 'location',
  notifications: 'notifications',
  contacts: 'contacts',
};

const SERVE_SIM_TIMEOUT_MS = 5000;

/** After an interrupt, idb waits up to 2 seconds for its own unfinished work. */
const IDB_EXIT_GRACE_MS = 5000;

/** Without a limit, a serve-sim that never answers would block the device for every window. */
async function postToServeSim(url: string, body: unknown, durationMs = 0): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SERVE_SIM_TIMEOUT_MS + durationMs),
    });
  } catch (error) {
    if ((error as Error).name !== 'TimeoutError') throw error;
    throw Object.assign(
      new Error('serve-sim did not answer in time. The input may have reached the device, so check the screen before retrying.'),
      { code: 'INPUT_UNCERTAIN' },
    );
  }
}

export class IosDriver implements MobileDriver {
  readonly platform: 'ios' | 'watchos';
  readonly capabilities: DriverCapabilities = {
    streamProxy: true,
    nativeGfxInfo: false,
    animationHitchesTrace: true,
    networkFaultInjection: false,
    permissionFaultInjection: true,
    memoryWarningInjection: true,
    appearanceToggle: true,
  };

  private readonly runner: CommandRunner;
  private readonly native?: DtuHid;
  private readonly textWriter?: FocusedTextWriter;
  private readonly video?: SimVideo;
  private readonly useCustomRunner: boolean;
  private readonly idbBridge: IosIdbBridge;
  private serveSimUrl?: string;
  private readonly previewSizes = new Map<string, { shape: number; seen: number }>();
  /** Devices with live video, which reports every size change by itself. */
  private readonly videoDevices = new Set<string>();
  private readonly touchSizes = new Map<string, ScreenSize>();
  private screenSizeCache = new Map<string, { size: ScreenSize; fetchedAt: number }>();
  private readonly accessibilityEnabledDevices = new Set<string>();

  constructor(options: IosDriverOptions = {}) {
    this.platform = options.platform ?? 'ios';
    this.runner = options.runner ?? defaultCommandRunner;
    this.useCustomRunner = Boolean(options.runner);
    this.serveSimUrl = options.serveSimUrl;
    this.idbBridge = new IosIdbBridge({
      disabled: this.useCustomRunner,
      onBridgeClosed: (deviceId) => this.invalidateScreenSize(deviceId),
    });
    if (
      this.platform === 'ios' &&
      process.platform === 'darwin' &&
      !this.useCustomRunner &&
      process.env.MOBILE_USE_DTUHID !== '0'
    ) {
      this.native = new DtuHid();
      this.textWriter = new FocusedTextWriter();
    }
    if (
      this.platform === 'ios' &&
      process.platform === 'darwin' &&
      !this.useCustomRunner &&
      process.env.MOBILE_USE_H264 !== '0'
    ) {
      this.video = new SimVideo();
    }
  }

  private get companions() {
    return this.idbBridge.companions;
  }

  private get bridges() {
    return this.idbBridge.bridges;
  }

  private get lastUsedAt() {
    return this.idbBridge.lastUsedAt;
  }

  private async digitizer(deviceId: string, command: DigitizerCommand): Promise<boolean> {
    this.idbBridge.touchActivity(deviceId);
    const start = Date.now();
    if (!(await this.native?.send(deviceId, command))) return false;
    this.idbBridge.lastControl = {
      op: command.op,
      mode: 'dtuhid',
      latencyMs: Date.now() - start,
      at: new Date().toISOString(),
    };
    return true;
  }

  private async sendBridgeQuery(
    deviceId: string,
    payload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<IdbBridgeResult> {
    return this.idbBridge.sendQuery(deviceId, payload, timeoutMs);
  }

  /** False means that the input did not run, so a fallback is safe. An unknown outcome throws. */
  private async sendBridge(
    deviceId: string,
    payload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<boolean> {
    const res = await this.sendBridgeQuery(deviceId, payload, timeoutMs);
    if (res.uncertain) {
      throw new Error(
        `iOS ${String(payload.op)} input was interrupted. It may have reached the device, so it was not repeated. Check the screen before retrying.`,
      );
    }
    return res.ok;
  }

  reapIdleHelpers(
    idleMs = 5 * 60_000,
    activeDeviceIds: ReadonlySet<string> = new Set(),
    bootedDeviceIds?: ReadonlySet<string>,
  ): { reapedDevices: string[] } {
    return this.idbBridge.reapIdle(
      idleMs,
      activeDeviceIds,
      bootedDeviceIds,
      this.native?.connectedIds() ?? [],
      (deviceId) => {
        this.native?.disconnect(deviceId);
        this.invalidateScreenSize(deviceId);
      },
    );
  }

  dispose(): void {
    this.native?.dispose();
    this.textWriter?.dispose();
    this.idbBridge.dispose();
  }

  getDiagnostics(): {
    nativeFallback: string | null;
    videoFallback: string | null;
    activeCompanions: number;
    activeBridges: number;
    lastBridgeError: string | null;
    lastStreamError: string | null;
    lastControl: IdbControlRecord | null;
  } {
    return {
      nativeFallback: this.native ? this.native.reason : 'Disabled or unsupported',
      videoFallback: this.video ? this.video.reason : 'Disabled or unsupported',
      activeCompanions: this.companions.size,
      activeBridges: this.bridges.size,
      lastBridgeError: this.idbBridge.lastBridgeError,
      lastStreamError: this.idbBridge.lastStreamError,
      lastControl: this.idbBridge.lastControl,
    };
  }

  async ensureServeSim(deviceId: string): Promise<{ host: string; port: number; url: string } | null> {
    if (this.useCustomRunner) return null;
    // The external iframe handles input itself. Prefer Hub controls when native input and idb video are available.
    if (IosIdbBridge.findIdbPython() && (await this.native?.available(deviceId))) return null;
    const loopbackHost = '127.0.0.1';
    const makeEndpoint = (port: number) => ({
      host: loopbackHost,
      port,
      url: ['http:', '', `${loopbackHost}:${port}`].join('/'),
    });
    const parseServeSimEndpoint = (raw: string): { host: string; port: number; url: string } | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const urlStr = typeof rec.url === 'string' ? rec.url : undefined;
          if (urlStr) {
            const u = new URL(urlStr);
            const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
            if (port > 0) return makeEndpoint(port);
          }
          const portNum = Number(rec.port);
          if (Number.isFinite(portNum) && portNum > 0) {
            return makeEndpoint(portNum);
          }
        }
      } catch {
        // Fall through to regex extraction
      }
      const portMatch = /(?:127\.0\.0\.1|localhost):(\d{4,5})\b/i.exec(trimmed);
      if (portMatch?.[1]) {
        const port = Number(portMatch[1]);
        if (port > 0) return makeEndpoint(port);
      }
      return null;
    };

    const whichRes = await this.runner('which', ['serve-sim'], { timeoutMs: 3000 });
    if (whichRes.exitCode !== 0) return null;

    const listRes = await this.runner('serve-sim', ['--list'], { timeoutMs: 4000 });
    if (listRes.exitCode === 0) {
      const existing = parseServeSimEndpoint(listRes.stdout || listRes.stderr);
      if (existing) {
        this.serveSimUrl = existing.url;
        return existing;
      }
    }

    const detachRes = await this.runner('serve-sim', ['--detach', deviceId], { timeoutMs: 12_000 });
    const started = parseServeSimEndpoint(detachRes.stdout || detachRes.stderr);
    if (started) {
      this.serveSimUrl = started.url;
      return started;
    }
    const retryList = await this.runner('serve-sim', ['--list'], { timeoutMs: 4000 });
    const fallback = parseServeSimEndpoint(retryList.stdout || retryList.stderr);
    if (fallback) {
      this.serveSimUrl = fallback.url;
      return fallback;
    }
    return null;
  }

  async sendTouch(
    deviceId: string,
    phase: 'down' | 'move' | 'up' | 'cancel',
    point: NormalizedPoint,
  ): Promise<boolean> {
    assertNormalizedPoint(point);
    if (await this.digitizer(deviceId, { op: phase, x: point.x, y: point.y })) return true;
    // idb has no system edge gestures, so the caller sends a whole swipe instead.
    if (phase === 'down' && point.y >= HOME_EDGE) return false;
    if (phase !== 'down' && !this.touchSizes.has(deviceId)) return false;
    // Keep a single coordinate space throughout a gesture, even across cache expiry.
    const screen = (phase !== 'down' && this.touchSizes.get(deviceId)) || (await this.getScreenSize(deviceId));
    if (phase === 'down') this.touchSizes.set(deviceId, screen);
    if (phase === 'up' || phase === 'cancel') this.touchSizes.delete(deviceId);
    const x = Math.round(point.x * screen.width);
    const y = Math.round(point.y * screen.height);
    if (phase === 'move') {
      return this.idbBridge.sendTouchMove(deviceId, x, y);
    }
    const t0 = Date.now();
    const ok = await this.sendBridge(deviceId, { op: 'touch', phase, x, y });
    if (ok) {
      this.idbBridge.lastControl = {
        op: `touch:${phase}`,
        mode: 'bridge',
        latencyMs: Date.now() - t0,
        at: new Date().toISOString(),
      };
    }
    return ok;
  }

  async startMjpegStream(deviceId: string, fps = 45): Promise<ChildProcess | null> {
    return this.idbBridge.startMjpegStream(deviceId, fps, () => {
      void this.native?.available(deviceId);
    });
  }

  async startVideoStream(deviceId: string): Promise<ChildProcess | null> {
    if (!this.video) return null;
    void this.native?.available(deviceId);
    const helper = await this.video.start(deviceId);
    if (!helper) return null;
    this.videoDevices.add(deviceId);
    helper.once('exit', () => this.videoDevices.delete(deviceId));
    return helper;
  }

  observePreviewSize(deviceId: string, width: number, height: number): void {
    this.recordPreviewShape(deviceId, height * 0x10000 + width);
  }

  async sendKeys(deviceId: string, events: readonly KeyEvent[]): Promise<boolean> {
    return sendHardwareKeys((command) => this.digitizer(deviceId, command), events);
  }

  async insertText(deviceId: string, text: string): Promise<void> {
    if (!(await this.insertAnyText(deviceId, text))) await this.typeText(deviceId, text);
  }

  private async insertAnyText(deviceId: string, text: string): Promise<boolean> {
    if (!this.textWriter || !(await this.native?.available(deviceId))) return false;
    return insertAnyText({
      run: this.runner,
      writer: this.textWriter,
      send: (command) => this.digitizer(deviceId, command),
      enableAccessibility: (id) => this.ensureSimulatorAccessibility(id),
    }, deviceId, text);
  }

  setServeSimUrl(url: string | undefined): void {
    this.serveSimUrl = url;
  }

  async shutdownDevice(id: string): Promise<void> {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new Error('Invalid UDID');
    await runChecked(this.runner, 'xcrun', ['simctl', 'shutdown', id]);
    this.native?.disconnect(id);
    this.textWriter?.disconnect(id);
    this.idbBridge.stopDevice(id);
    this.invalidateScreenSize(id);
  }

  async listDevices(): Promise<DeviceInfo[]> {
    const stdout = await runChecked(this.runner, 'xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
    const parsed = JSON.parse(stdout) as SimctlDevicesPayload;
    const devices: DeviceInfo[] = [];

    for (const [runtimeKey, list] of Object.entries(parsed.devices ?? {})) {
      const isWatch = runtimeKey.includes('watchOS');
      const isIos = runtimeKey.includes('iOS');
      if (this.platform === 'watchos' ? !isWatch : !isIos) continue;
      const prefix = isWatch ? 'watchOS' : 'iOS';
      const versionMatch = /(?:iOS|watchOS)[- ](\d+[-.]\d+(?:[-.]\d+)?)/.exec(runtimeKey);
      const osVersion = versionMatch?.[1]?.replace(/-/g, '.') ?? runtimeKey;

      for (const item of list) {
        if (item.isAvailable === false) continue;
        const lower = item.state.toLowerCase();
        const state: DeviceInfo['state'] =
          lower === 'booted' ? 'booted' : lower === 'shutdown' ? 'shutdown' : 'unknown';
        devices.push({
          id: item.udid,
          name: item.name,
          platform: this.platform,
          osVersion: `${prefix} ${osVersion}`,
          state,
          isSimulator: true,
          ...(item.deviceTypeIdentifier ? { model: deviceModel(item.deviceTypeIdentifier) } : {}),
        });
      }
    }

    return devices;
  }

  async bootDevice(deviceId?: string, waitReadySec = 60, started?: StartedSimulator): Promise<DeviceInfo> {
    const devices = await this.listDevices();
    const target = deviceId
      ? devices.find((d) => d.id === deviceId || d.name.toLowerCase() === deviceId.toLowerCase())
      : devices.find((d) => d.state === 'booted') ?? devices.find((d) => d.name.includes('iPhone')) ?? devices[0];

    if (!target) {
      throw new Error(deviceId ? `iOS Simulator "${deviceId}" not found.` : 'No available iOS Simulators found.');
    }

    if (target.state !== 'booted') {
      const at = Date.now();
      // Creating the first process of a fresh simulator can itself take longer than 20 seconds.
      const timeoutMs = Math.max(20_000, waitReadySec * 1000);
      let bootRes = await this.runner('xcrun', ['simctl', 'boot', target.id], { timeoutMs });
      if (bootRes.exitCode !== 0 && /Shutting Down/i.test(bootRes.stderr + bootRes.stdout)) {
        await sleep(1800);
        bootRes = await this.runner('xcrun', ['simctl', 'boot', target.id], { timeoutMs });
      }
      if (
        bootRes.exitCode !== 0 &&
        !/Unable to boot device in current state:\s*Booted/i.test(bootRes.stderr + bootRes.stdout)
      ) {
        throw new Error(`xcrun simctl boot failed: ${(bootRes.stderr || bootRes.stdout).trim()}`);
      }
      if (bootRes.exitCode === 0 && target.state === 'shutdown') {
        // Track this boot even if the later readiness check times out.
        await started?.({ ...target, state: 'booted' }, { at, readyBy: Date.now() + 2000 });
      }
    }
    await runChecked(this.runner, 'xcrun', ['simctl', 'bootstatus', target.id, '-b'], {
      timeoutMs: waitReadySec * 1000,
    });

    this.invalidateScreenSize(target.id);
    return { ...target, state: 'booted' };
  }

  // Track the encoded dimensions without decoding the JPEG or treating pixels as points.
  observePreviewFrame(deviceId: string, frame: Buffer): void {
    for (let i = 2; i + 8 < frame.length && frame[i] === 0xff; ) {
      const marker = frame[i + 1];
      const length = frame.readUInt16BE(i + 2);
      if (length < 2 || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc2) {
        this.recordPreviewShape(deviceId, frame.readUInt32BE(i + 5));
        return;
      }
      i += length + 2;
    }
  }

  private recordPreviewShape(deviceId: string, shape: number): void {
    if (this.previewSizes.get(deviceId)?.shape !== shape) {
      this.invalidateScreenSize(deviceId);
      if (this.idbBridge.hasBridge(deviceId)) void this.getScreenSize(deviceId).catch(() => {});
    }
    this.previewSizes.set(deviceId, { shape, seen: Date.now() });
  }

  private invalidateScreenSize(deviceId: string): void {
    this.screenSizeCache.delete(deviceId);
    this.touchSizes.delete(deviceId);
  }

  async getScreenSize(deviceId: string): Promise<ScreenSize> {
    if (this.serveSimUrl) {
      try {
        const res = await fetch(`${this.serveSimUrl}/info`, { signal: AbortSignal.timeout(SERVE_SIM_TIMEOUT_MS) });
        if (res.ok) {
          const info = (await res.json()) as { width?: number; height?: number };
          if (info.width && info.height) {
            return { width: info.width, height: info.height };
          }
        }
      } catch {
        // Fall through to idb / cached logical dimensions
      }
    }

    const cached = this.screenSizeCache.get(deviceId);
    const now = Date.now();
    const preview = this.previewSizes.get(deviceId);
    const live = this.videoDevices.has(deviceId) || (preview && now - preview.seen < 1000);
    if (cached && now - cached.fetchedAt < (live ? 30_000 : 2500)) {
      return cached.size;
    }

    if (!this.useCustomRunner) {
      const q = await this.sendBridgeQuery(deviceId, { op: 'describe' });
      const d = q.data as { width?: number; height?: number } | undefined;
      if (q.ok && d && d.width && d.height && d.width > 0 && d.height > 0) {
        const size = { width: d.width, height: d.height };
        this.screenSizeCache.set(deviceId, { size, fetchedAt: Date.now() });
        return size;
      }

      try {
        const res = await this.execIdb(['describe', '--udid', deviceId, '--json'], 2500);
        if (res.exitCode === 0 && res.stdout.trim()) {
          const parsed = JSON.parse(res.stdout) as {
            screen_dimensions?: {
              width_points?: number;
              height_points?: number;
              width?: number;
              height?: number;
              density?: number;
            };
          };
          const sd = parsed.screen_dimensions;
          let w = sd?.width_points ?? 0;
          let h = sd?.height_points ?? 0;
          if ((w <= 0 || h <= 0) && sd?.width && sd?.height) {
            const density = sd.density && sd.density > 0 ? sd.density : 1;
            w = Math.round(sd.width / density);
            h = Math.round(sd.height / density);
          }
          if (w > 0 && h > 0) {
            const size = { width: w, height: h };
            this.screenSizeCache.set(deviceId, { size, fetchedAt: Date.now() });
            return size;
          }
        }
      } catch {
        // Fall back to cached or default size
      }
    }

    if (this.platform === 'watchos' && !cached) throw new Error('Cannot determine Watch screen dimensions. Check idb.');
    return cached?.size ?? { width: 393, height: 852 };
  }

  /** Moves the hinge of a foldable. Without a posture it goes to the other one. */
  async setDuoPosture(deviceId: string, posture?: DuoPosture): Promise<boolean> {
    const moved = await this.digitizer(
      deviceId,
      posture ? { op: 'hinge', x: posture === 'unfolded' ? 1 : 0 } : { op: 'flip' },
    );
    if (moved) this.invalidateScreenSize(deviceId);
    return moved;
  }

  async appAction(deviceId: string, request: AppActionRequest): Promise<AppActionResult> {
    switch (request.action) {
      case 'install':
        await runChecked(this.runner, 'xcrun', ['simctl', 'install', deviceId, request.target]);
        return { action: 'install', target: request.target, detail: 'Installed app bundle on iOS Simulator.' };
      case 'uninstall':
        await runChecked(this.runner, 'xcrun', ['simctl', 'uninstall', deviceId, request.target]);
        return { action: 'uninstall', target: request.target, detail: 'Uninstalled app from iOS Simulator.' };
      case 'terminate':
        await this.runner('xcrun', ['simctl', 'terminate', deviceId, request.target]);
        return { action: 'terminate', target: request.target, detail: 'Terminated app process.' };
      case 'open_url':
        await runChecked(this.runner, 'xcrun', ['simctl', 'openurl', deviceId, request.target]);
        return { action: 'open_url', target: request.target, detail: `Opened URL ${request.target}` };
      case 'clear_data': {
        await this.runner('xcrun', ['simctl', 'terminate', deviceId, request.target]);
        await this.runner('xcrun', ['simctl', 'privacy', deviceId, 'reset', 'all', request.target]);
        return {
          action: 'clear_data',
          target: request.target,
          detail:
            'Terminated app and reset simulator privacy grants. Reinstall or pass a clean-launch arg if container wipe is required.',
        };
      }
      case 'launch': {
        // Proactively enable Simulator accessibility once per device so third-party SwiftUI/UIKit
        // apps populate their accessibility tree on first launch instead of exposing an empty 0x0 root.
        await this.ensureSimulatorAccessibility(deviceId);
        const env: NodeJS.ProcessEnv = { ...process.env };
        if (request.env) {
          for (const [k, v] of Object.entries(request.env)) {
            env[`SIMCTL_CHILD_${k}`] = v;
          }
        }
        const args = ['simctl', 'launch', deviceId, request.target, ...(request.args ?? [])];
        const out = await runChecked(this.runner, 'xcrun', args, { env });
        return { action: 'launch', target: request.target, detail: out.trim() || 'Launched iOS app.' };
      }
    }
  }

  async isAppRunning(deviceId: string, packageOrBundleId: string): Promise<boolean> {
    const stdout = await runChecked(this.runner, 'xcrun', ['simctl', 'spawn', deviceId, 'launchctl', 'list']);
    return stdout.split('\n').some((line) => {
      const [pid, , label] = line.trim().split(/\s+/);
      return (
        /^[1-9]\d*$/.test(pid ?? '') &&
        (label === packageOrBundleId ||
          label?.startsWith('UIKitApplication:' + packageOrBundleId + '[') ||
          label?.startsWith('application.' + packageOrBundleId + '.'))
      );
    });
  }

  async previewJpeg(deviceId: string): Promise<Buffer | null> {
    const result = await this.sendBridgeQuery(deviceId, { op: 'preview' });
    if (!result.ok || typeof result.data !== 'string') return null;
    const bytes = Buffer.from(result.data, 'base64');
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    this.observePreviewFrame(deviceId, bytes);
    return bytes;
  }

  async takeScreenshot(deviceId: string, outputPath: string): Promise<void> {
    const type = /\.jpe?g$/i.test(outputPath) ? 'jpeg' : 'png';
    await runChecked(this.runner, 'xcrun', ['simctl', 'io', deviceId, 'screenshot', `--type=${type}`, outputPath]);
  }

  private isEmptyApplicationTree(nodes: readonly RawUiNode[]): boolean {
    if (nodes.length !== 1) return false;
    const only = nodes[0]!;
    return only.role === 'AXApplication' && only.bounds.width === 0 && only.bounds.height === 0;
  }

  /**
   * Enables UI Automation & Application Accessibility inside an iOS Simulator once per device.
   * Third-party SwiftUI/UIKit apps leave their AX hierarchy dormant (returning a single 0x0
   * AXApplication node) until these simulator defaults and status notification are set.
   */
  private async ensureSimulatorAccessibility(deviceId: string): Promise<boolean> {
    if (this.accessibilityEnabledDevices.has(deviceId)) return false;
    try {
      const r1 = await this.runner(
        'xcrun',
        ['simctl', 'spawn', deviceId, 'defaults', 'write', 'com.apple.Accessibility', 'AutomationEnabled', '-int', '1'],
        { timeoutMs: 10_000 },
      );
      const r2 = await this.runner(
        'xcrun',
        ['simctl', 'spawn', deviceId, 'defaults', 'write', 'com.apple.Accessibility', 'ApplicationAccessibilityEnabled', '-int', '1'],
        { timeoutMs: 10_000 },
      );
      const r3 = await this.runner(
        'xcrun',
        ['simctl', 'spawn', deviceId, 'defaults', 'write', 'com.apple.Accessibility', 'AccessibilityEnabled', '-int', '1'],
        { timeoutMs: 10_000 },
      );
      await this.runner(
        'xcrun',
        ['simctl', 'spawn', deviceId, 'notifyutil', '-p', 'com.apple.accessibility.status'],
        { timeoutMs: 10_000 },
      );
      const ok = r1.exitCode === 0 && r2.exitCode === 0 && r3.exitCode === 0;
      if (ok) {
        this.accessibilityEnabledDevices.add(deviceId);
      }
      return ok;
    } catch {
      return false;
    }
  }

  private async fetchRawUiTreeOnce(deviceId: string, screen: ScreenSize): Promise<RawUiNode[]> {
    if (this.serveSimUrl) {
      const res = await fetch(`${this.serveSimUrl}/ui-tree`);
      if (res.ok) {
        const payload = await res.json();
        return parseIosAccessibilityTree(payload, screen);
      }
    }
    const bridgeRes = await this.idbBridge.sendQuery(deviceId, { op: 'ui_tree' }, 6000);
    if (bridgeRes.ok && bridgeRes.data != null) {
      return parseIosAccessibilityTree(bridgeRes.data, screen);
    }
    const stdout = await this.runIdb(['ui', 'describe-all', '--udid', deviceId, '--json']);
    if (stdout.trim()) {
      const parsed = JSON.parse(stdout);
      return parseIosAccessibilityTree(parsed, screen);
    }
    throw new Error(
      'Unable to read iOS UI tree: neither serve-sim (/ui-tree) nor idb is available. Run mobile_doctor or mobile_ensure_preview.',
    );
  }

  async getRawUiTree(deviceId: string): Promise<RawUiNode[]> {
    const screen = await this.getScreenSize(deviceId);
    const nodes = await this.fetchRawUiTreeOnce(deviceId, screen);
    if (this.isEmptyApplicationTree(nodes) && !this.accessibilityEnabledDevices.has(deviceId)) {
      const enabled = await this.ensureSimulatorAccessibility(deviceId);
      if (enabled) {
        await sleep(250);
        return this.fetchRawUiTreeOnce(deviceId, screen);
      }
    }
    return nodes;
  }

  /**
   * idb guards its state with a lock file, which it removes after SIGINT but not after SIGTERM.
   * A lock that stays makes every later idb command on this Mac fail.
   */
  private execIdb(args: string[], timeoutMs?: number): Promise<ExecResult> {
    return this.runner('idb', args, { timeoutMs, interruptGraceMs: IDB_EXIT_GRACE_MS });
  }

  private async runIdb(args: string[]): Promise<string> {
    const res = await this.execIdb(args);
    if (res.exitCode !== 0) {
      const detail = (res.stderr || res.stdout).trim();
      if (!detail || /ENOENT|not found|No such file/i.test(detail)) {
        throw new Error('iOS 触控与按键需安装 idb，请在底部设置 → 环境检测中一键安装');
      }
      throw new Error(`idb ${args.join(' ')} failed (${res.exitCode}): ${detail}`);
    }
    return res.stdout;
  }

  async tapPoint(
    deviceId: string,
    point: NormalizedPoint,
    options: { longPressMs?: number; doubleTap?: boolean } = {},
  ): Promise<void> {
    assertNormalizedPoint(point);
    if (
      await this.digitizer(deviceId, {
        op: options.doubleTap && !options.longPressMs ? 'double' : 'tap',
        x: point.x,
        y: point.y,
        ms: Math.round(options.longPressMs || 60),
      })
    ) {
      return;
    }
    if (this.serveSimUrl) {
      const payload = options.longPressMs
        ? { type: 'long_press', x: point.x, y: point.y, durationMs: options.longPressMs }
        : options.doubleTap
          ? { type: 'double_tap', x: point.x, y: point.y }
          : { type: 'tap', x: point.x, y: point.y };
      const res = await postToServeSim(`${this.serveSimUrl}/gesture`, payload, options.longPressMs);
      if (!res.ok) {
        throw new Error(`serve-sim /gesture tap failed (${res.status}): ${await res.text()}`);
      }
      return;
    }

    const screen = await this.getScreenSize(deviceId);
    const px = Math.round(point.x * screen.width);
    const py = Math.round(point.y * screen.height);
    const duration = options.longPressMs ? options.longPressMs / 1000 : 0.06;
    const timeoutMs = INPUT_TIMEOUT_MS + (options.longPressMs ?? 0);
    if (await this.sendBridge(deviceId, { op: 'tap', x: px, y: py, duration }, timeoutMs)) {
      if (options.doubleTap && !options.longPressMs) {
        await sleep(80);
        await this.sendBridge(deviceId, { op: 'tap', x: px, y: py, duration: 0.06 });
      }
      return;
    }
    if (options.longPressMs) {
      await this.runIdb([
        'ui', 'tap', '--udid', deviceId, '--duration', String(options.longPressMs / 1000), String(px), String(py),
      ]);
    } else {
      await this.runIdb(['ui', 'tap', '--udid', deviceId, String(px), String(py)]);
      if (options.doubleTap) {
        await sleep(80);
        await this.runIdb(['ui', 'tap', '--udid', deviceId, String(px), String(py)]);
      }
    }
  }

  async swipe(deviceId: string, segment: SwipeSegment): Promise<void> {
    assertNormalizedPoint(segment.from);
    assertNormalizedPoint(segment.to);
    const durationMs = Math.max(50, segment.durationMs || 300);
    if (
      await this.digitizer(deviceId, {
        op: 'swipe',
        x: segment.from.x,
        y: segment.from.y,
        ex: segment.to.x,
        ey: segment.to.y,
        ms: Math.round(durationMs),
      })
    ) {
      return;
    }

    if (this.serveSimUrl) {
      const steps = Math.max(4, segment.steps ?? Math.ceil(durationMs / 16));
      const res = await postToServeSim(`${this.serveSimUrl}/gesture`, {
        type: 'swipe',
        from: segment.from,
        to: segment.to,
        durationMs,
        steps,
      }, durationMs);
      if (!res.ok) {
        throw new Error(`serve-sim /gesture swipe failed (${res.status}): ${await res.text()}`);
      }
      return;
    }

    const screen = await this.getScreenSize(deviceId);
    const x1 = Math.round(segment.from.x * screen.width);
    const y1 = Math.round(segment.from.y * screen.height);
    const x2 = Math.round(segment.to.x * screen.width);
    const y2 = Math.round(segment.to.y * screen.height);
    const payload = { op: 'swipe', x1, y1, x2, y2, duration: durationMs / 1000 };
    if (await this.sendBridge(deviceId, payload, INPUT_TIMEOUT_MS + durationMs)) {
      return;
    }
    await this.runIdb([
      'ui', 'swipe', '--udid', deviceId,
      '--duration', String(durationMs / 1000),
      String(x1), String(y1), String(x2), String(y2),
    ]);
  }

  async typeText(
    deviceId: string,
    text: string,
    options: { clearFirst?: boolean; submit?: boolean } = {},
  ): Promise<void> {
    if (this.serveSimUrl) {
      const res = await postToServeSim(`${this.serveSimUrl}/paste`, { text, clearFirst: Boolean(options.clearFirst), submit: Boolean(options.submit) });
      if (res.ok) return;
    }

    if (options.clearFirst) throw new Error('Clearing text requires the preview paste driver.');
    const typed = !US_KEYBOARD_TEXT.test(text) && (await this.insertAnyText(deviceId, text));
    if (!typed) await this.typeWithIdb(deviceId, text);
    if (options.submit) {
      await this.pressKey(deviceId, 'enter');
    }
  }

  private async typeWithIdb(deviceId: string, text: string): Promise<void> {
    // Prefer the persistent idb gRPC bridge to avoid cold-spawning the `idb` CLI subprocess per type call.
    const bridgeTimeoutMs = Math.max(INPUT_TIMEOUT_MS, text.length * 120 + 2000);
    if (await this.sendBridge(deviceId, { op: 'text', text }, bridgeTimeoutMs)) return;
    // idb key-sequence accepts numeric HID codes only. Text uses the text command.
    await this.runIdb(['ui', 'text', '--udid', deviceId, '--', text]);
  }

  async pressKey(
    deviceId: string,
    key?: MobileKey,
    appearance?: AppearanceMode,
  ): Promise<string> {
    const actions: string[] = [];
    if (appearance) {
      await runChecked(this.runner, 'xcrun', ['simctl', 'ui', deviceId, 'appearance', appearance]);
      actions.push(`appearance=${appearance}`);
    }
    if (key) {
      if (key === 'home' && (await this.digitizer(deviceId, { op: 'home' }))) {
        actions.push('key=home');
        return actions.join(', ');
      }
      if (this.serveSimUrl) {
        const res = await postToServeSim(`${this.serveSimUrl}/key`, { key });
        if (res.ok) {
          actions.push(`key=${key}`);
          return actions.join(', ');
        }
      }
      if (key === 'home' || key === 'lock') {
        const btn = key === 'home' ? 'HOME' : 'LOCK';
        if (!(await this.sendBridge(deviceId, { op: 'button', button: btn }))) {
          await this.runIdb(['ui', 'button', '--udid', deviceId, btn]);
        }
      } else {
        const keyMap: Record<string, string> = {
          enter: '40',
          escape: '41',
          back: '41',
          volume_up: '128',
          volume_down: '129',
          backspace: '42',
          tab: '43',
          right: '79',
          left: '80',
          down: '81',
          up: '82',
        };
        const hidCode = keyMap[key] ?? '40';
        if (!(await this.sendBridge(deviceId, { op: 'key', code: Number(hidCode) }))) {
          await this.runIdb(['ui', 'key', '--udid', deviceId, hidCode]);
        }
      }
      actions.push(`key=${key}`);
    }
    return actions.join(', ') || 'no-op';
  }

  async getRawLogs(deviceId: string, options: LogQueryOptions): Promise<string> {
    const sinceSec = Math.max(1, Math.min(options.sinceSec ?? 60, 3600));
    const args = [
      'simctl', 'spawn', deviceId, 'log', 'show',
      '--style', 'compact',
      '--last', `${sinceSec}s`,
    ];
    if (options.packageOrBundleId) {
      const procHint = options.packageOrBundleId.split('.').pop() ?? options.packageOrBundleId;
      args.push('--predicate', `subsystem CONTAINS "${options.packageOrBundleId}" OR processImagePath CONTAINS "${procHint}"`);
    }
    return runChecked(this.runner, 'xcrun', args, { timeoutMs: 20_000 });
  }

  async injectFault(deviceId: string, request: FaultInjectRequest): Promise<FaultInjectResult> {
    switch (request.fault) {
      case 'permission': {
        const perm = IOS_PERMISSION_MAP[request.params?.permission ?? ''] ?? request.params?.permission;
        const state = request.params?.state ?? 'revoke';
        if (!perm || !request.packageOrBundleId) {
          throw new Error('iOS permission fault requires packageOrBundleId and params.permission.');
        }
        await runChecked(this.runner, 'xcrun', [
          'simctl', 'privacy', deviceId, state, perm, request.packageOrBundleId,
        ]);
        return {
          fault: 'permission',
          applied: true,
          supported: true,
          detail: `Set iOS privacy ${perm} -> ${state} for ${request.packageOrBundleId}.`,
        };
      }
      case 'memory_warning': {
        await runChecked(this.runner, 'xcrun', [
          'simctl', 'spawn', deviceId, 'notifyutil', '-p', 'com.apple.system.memorystatus',
        ]);
        return {
          fault: 'memory_warning',
          applied: true,
          supported: true,
          detail: 'Posted simulated low-memory notification on iOS Simulator.',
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
            ? `Force-terminated and cold-relaunched ${request.packageOrBundleId}.`
            : `Force-terminated ${request.packageOrBundleId}.`,
        };
      }
      case 'orientation': {
        const orientation = request.params?.orientation ?? 'portrait';
        if (this.serveSimUrl) {
          const res = await postToServeSim(`${this.serveSimUrl}/orientation`, { orientation });
          if (res.ok) {
            return {
              fault: 'orientation',
              applied: true,
              supported: true,
              detail: `Set iOS Simulator orientation to ${orientation}.`,
            };
          }
        }
        return {
          fault: 'orientation',
          applied: false,
          supported: false,
          detail: 'iOS Simulator orientation rotation requires serve-sim /orientation support.',
          warnings: ['Start serve-sim via mobile_ensure_preview to enable orientation control.'],
        };
      }
      case 'network_profile': {
        return {
          fault: 'network_profile',
          applied: false,
          supported: false,
          detail:
            'iOS Simulator shares the macOS host network stack; simctl cannot isolate per-simulator offline/3G profiles without Network Link Conditioner or an app-level mock bridge.',
          warnings: [
            'Use Network Link Conditioner on macOS or configure a project-level mock bridge in .agents/mobile-use.json for iOS offline/lossy tests.',
          ],
        };
      }
      case 'reset_all': {
        await this.runner('xcrun', ['simctl', 'ui', deviceId, 'appearance', 'light']);
        return {
          fault: 'reset_all',
          applied: true,
          supported: true,
          detail: 'Restored default iOS Simulator appearance state.',
        };
      }
    }
  }

  async recordAnimationHitches(
    deviceId: string,
    durationSec: number,
    work: () => Promise<void>,
  ): Promise<{ hitchTimeRatioMsPerSec: number | null; tracePath: string; detail: string }> {
    const tracePath = join(tmpdir(), `mobile-use-hitches-${Date.now()}.trace`);
    const recordPromise = this.runner(
      'xcrun',
      [
        'xctrace', 'record',
        '--template', 'Animation Hitches',
        '--device', deviceId,
        '--time-limit', `${Math.max(3, Math.round(durationSec))}s`,
        '--output', tracePath,
      ],
      { timeoutMs: (durationSec + 20) * 1000 },
    );

    await sleep(600);
    await work();
    const recordRes = await recordPromise;
    if (recordRes.exitCode !== 0 || !existsSync(tracePath)) {
      return {
        hitchTimeRatioMsPerSec: null,
        tracePath,
        detail: `xctrace failed (${recordRes.exitCode}): ${recordRes.stderr.trim() || recordRes.stdout.trim()}`,
      };
    }

    const exportPath = `${tracePath}.xml`;
    const exportRes = await this.runner('xcrun', [
      'xctrace', 'export', '--input', tracePath,
      '--xpath', '/trace-toc/run[@number="1"]/data/table[@schema="hitches"]',
      '--output', exportPath,
    ]);

    let hitchRatio: number | null = null;
    if (exportRes.exitCode === 0 && existsSync(exportPath)) {
      const xml = readFileSync(exportPath, 'utf8');
      const durations = [...xml.matchAll(/<duration[^>]*>(\d+)<\/duration>/g)]
        .map((m) => Number(m[1]))
        .filter((n) => Number.isFinite(n));
      const totalHitchMs = durations.reduce((acc, ns) => acc + ns / 1_000_000, 0);
      hitchRatio = Math.round((totalHitchMs / Math.max(1, durationSec)) * 100) / 100;
      try {
        unlinkSync(exportPath);
      } catch {
        // Ignore cleanup failure
      }
    }

    return {
      hitchTimeRatioMsPerSec: hitchRatio,
      tracePath,
      detail:
        hitchRatio !== null
          ? `Animation Hitches trace exported: ${hitchRatio} ms/s`
          : 'Animation Hitches trace captured; no hitch rows exported.',
    };
  }
}
