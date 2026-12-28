import type { ChildProcess } from 'node:child_process';

export type Platform = 'ios' | 'android' | 'watchos';

export interface NormalizedPoint {
  /** Normalized horizontal ratio in [0.0, 1.0] */
  x: number;
  /** Normalized vertical ratio in [0.0, 1.0] */
  y: number;
}

export interface NormalizedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenSize {
  width: number;
  height: number;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: Platform;
  osVersion: string;
  state: 'booted' | 'shutdown' | 'offline' | 'unknown';
  isSimulator: boolean;
  /** Hardware model, such as "iPhone 18 Pro". The name can be anything the user chose. */
  model?: string;
}

export type AppActionType =
  | 'install'
  | 'launch'
  | 'terminate'
  | 'open_url'
  | 'clear_data'
  | 'uninstall';

export interface AppActionRequest {
  action: AppActionType;
  target: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface AppActionResult {
  action: AppActionType;
  target: string;
  detail: string;
}

export interface RawUiNode {
  role: string;
  label?: string;
  text?: string;
  testId?: string;
  resourceId?: string;
  visible: boolean;
  enabled: boolean;
  interactive: boolean;
  bounds: NormalizedBounds;
}

export interface PrunedUiNode {
  ref: string;
  role: string;
  label?: string;
  text?: string;
  testId?: string;
  bounds: NormalizedBounds;
  center: [number, number];
}

export interface UiTreeSnapshot {
  platform: Platform;
  deviceId: string;
  treeVersion: number;
  capturedAt: string;
  totalRawNodes: number;
  returnedNodes: number;
  truncated: boolean;
  nodes: PrunedUiNode[];
  formattedLines: string[];
}

export interface SwipeSegment {
  from: NormalizedPoint;
  to: NormalizedPoint;
  durationMs: number;
  steps?: number;
  label?: string;
}

export type MobileKey =
  | 'home'
  | 'back'
  | 'lock'
  | 'escape'
  | 'enter'
  | 'volume_up'
  | 'volume_down'
  | 'backspace'
  | 'tab'
  | 'up'
  | 'down'
  | 'left'
  | 'right';

/** One hardware key transition, identified by its USB HID keyboard usage (4-231). */
export type DuoPosture = 'folded' | 'unfolded';

export interface KeyEvent {
  usage: number;
  down: boolean;
}

export type AppearanceMode = 'dark' | 'light';

export type FaultType =
  | 'network_profile'
  | 'permission'
  | 'memory_warning'
  | 'background_resume'
  | 'orientation'
  | 'kill_process'
  | 'reset_all';

export interface FaultInjectRequest {
  fault: FaultType;
  packageOrBundleId?: string;
  params?: {
    profile?: 'offline' | '3g' | 'lossy' | 'online';
    permission?: 'camera' | 'microphone' | 'photos' | 'location' | 'notifications' | 'contacts';
    state?: 'grant' | 'revoke' | 'reset';
    level?: 'moderate' | 'critical';
    durationMs?: number;
    orientation?: 'portrait' | 'landscape_left' | 'landscape_right';
    relaunch?: boolean;
  };
}

export interface FaultInjectResult {
  fault: FaultType;
  applied: boolean;
  supported: boolean;
  detail: string;
  warnings?: string[];
}

export interface LogQueryOptions {
  sinceSec?: number;
  filter?: string;
  level?: 'error' | 'warn' | 'info' | 'all';
  packageOrBundleId?: string;
  maxLines?: number;
}

export interface DriverCapabilities {
  streamProxy: boolean;
  nativeGfxInfo: boolean;
  animationHitchesTrace: boolean;
  networkFaultInjection: boolean;
  permissionFaultInjection: boolean;
  memoryWarningInjection: boolean;
  appearanceToggle: boolean;
}

/** Called only by a driver that actually started a new simulator, never on attach. */
export interface SimulatorLaunch {
  at: number;
  pid?: number;
  readyBy?: number;
}
export type StartedSimulator = (device: DeviceInfo, launch: SimulatorLaunch) => Promise<void>;

export interface MobileDriver {
  dispose?(): void;
  /** The same driver, except that input still waiting for its turn is dropped when the signal aborts. */
  withSignal?(signal: AbortSignal): MobileDriver;
  reapIdleHelpers?(
    idleMs: number,
    activeDeviceIds?: ReadonlySet<string>,
    bootedDeviceIds?: ReadonlySet<string>,
  ): { reapedDevices: string[] };
  readonly platform: Platform;
  readonly capabilities: DriverCapabilities;

  shutdownDevice?(id: string): Promise<void>;
  listDevices(): Promise<DeviceInfo[]>;
  bootDevice(deviceId?: string, waitReadySec?: number, started?: StartedSimulator): Promise<DeviceInfo>;
  getScreenSize(deviceId: string): Promise<ScreenSize>;

  appAction(deviceId: string, request: AppActionRequest): Promise<AppActionResult>;
  /** Throws if the device gave no answer. */
  isAppRunning(deviceId: string, packageOrBundleId: string): Promise<boolean>;

  observePreviewFrame?(deviceId: string, frame: Buffer): void;
  previewJpeg?(deviceId: string): Promise<Buffer | null>;
  previewPng?(deviceId: string): Promise<Buffer>;
  startMjpegStream?(deviceId: string, fps?: number): Promise<ChildProcess | null>;
  /** Native low-latency H.264 packets on stdout. Null when this device cannot provide them. */
  startVideoStream?(deviceId: string): Promise<ChildProcess | null>;
  /** Reports the pixel size of the live picture, which changes when the device rotates or folds. */
  observePreviewSize?(deviceId: string, width: number, height: number): void;
  takeScreenshot(deviceId: string, outputPath: string): Promise<void>;
  getRawUiTree(deviceId: string): Promise<RawUiNode[]>;

  tapPoint(
    deviceId: string,
    point: NormalizedPoint,
    options?: { longPressMs?: number; doubleTap?: boolean },
  ): Promise<void>;
  swipe(deviceId: string, segment: SwipeSegment): Promise<void>;
  typeText(
    deviceId: string,
    text: string,
    options?: { clearFirst?: boolean; submit?: boolean },
  ): Promise<void>;
  pressKey(
    deviceId: string,
    key?: MobileKey,
    appearance?: AppearanceMode,
  ): Promise<string>;
  /** Live hardware keyboard. False when the device has no such channel. */
  sendKeys?(deviceId: string, events: readonly KeyEvent[]): Promise<boolean>;
  /** Inserts text of any script at the focused field. */
  insertText?(deviceId: string, text: string): Promise<void>;
  /** Moves the hinge of a foldable, or flips it when no posture is given. False when it cannot. */
  setDuoPosture?(deviceId: string, posture?: DuoPosture): Promise<boolean>;

  /** Throws if the logs could not be read. */
  getRawLogs(deviceId: string, options: LogQueryOptions): Promise<string>;
  injectFault(deviceId: string, request: FaultInjectRequest): Promise<FaultInjectResult>;

  /** Optional native frame metrics hooks (Android gfxinfo, iOS xctrace). */
  resetPerfCounters?(deviceId: string, packageOrBundleId: string): Promise<void>;
  collectGfxInfo?(deviceId: string, packageOrBundleId: string): Promise<string>;
  recordAnimationHitches?(
    deviceId: string,
    durationSec: number,
    work: () => Promise<void>,
  ): Promise<{ hitchTimeRatioMsPerSec: number | null; tracePath: string; detail: string }>;
}

export function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function assertNormalizedPoint(point: NormalizedPoint): NormalizedPoint {
  if (
    !point ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    point.x < 0 ||
    point.x > 1 ||
    point.y < 0 ||
    point.y > 1
  ) {
    throw new Error(
      `Coordinates must be normalized within [0.0, 1.0]. Received (${String(point?.x)}, ${String(point?.y)}).`,
    );
  }
  return point;
}
