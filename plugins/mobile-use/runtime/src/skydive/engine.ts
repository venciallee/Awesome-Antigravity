import { createHash } from 'node:crypto';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { MobileDriver, Platform, RawUiNode } from '../drivers/types.ts';
import { SharedStreamHub } from '../hub/stream-hub.ts';
import {
  AxDiffTracker,
  snapTapCoordinateToAxTree,
  type AxDiffUpdateResult,
} from './ax-diff.ts';
import { sleep } from '../utils/exec.ts';
import {
  DuplexWorkerPool,
  GeminiDuplexWebRtcSession,
  normalizeDuplexModelName,
  supportsLiveInteractionsTextTurns,
  synthesizeOpenAiLiveStartCuePcm,
  type GeminiDuplexCallbacks,
  type GeminiDuplexSessionOptions,
} from './duplex-webrtc.ts';
import { SkyDiveFrameBuffer } from './frame-buffer.ts';
import { disposeFastStreamImageResizer } from './image-prep.ts';
import {
  GeminiLiveSession,
  parseSkyDiveCommands,
  runFastStreamTurn,
  type FastStreamHistoryMessage,
  type ModelTurnOutput,
} from './providers.ts';
import {
  formatSkyDiveGoalWithPlan,
  isOpenAiLiveModel,
  resolveSkyDiveTransportMode,
  sanitizeSkyDiveConfig,
  type CapturedFrame,
  type SkyDiveCommand,
  type SkyDiveConfig,
  type SkyDiveEvent,
  type SkyDiveEvidenceEntry,
  type SkyDiveSessionSnapshot,
  type SkyDiveSessionStatus,
  type SkyDiveStats,
  type SkyDiveTaskPlan,
  type SkyDiveTransportMode,
} from './types.ts';

export interface SkyDiveEngineOptions {
  drivers?: DriverRegistry;
  streamHub?: SharedStreamHub;
  fetchImpl?: typeof fetch;
  /** Optional overrides for Gemini Live Duplex WebRTC session (used in offline tests) */
  duplexOptions?: GeminiDuplexSessionOptions;
  /** Optional shared warm Python aiortc worker pool */
  workerPool?: DuplexWorkerPool;
  /** Opt-in warm Live WebRTC session reuse across consecutive runs on same device+model+key (gemini-live-1 only) */
  keepWarmSession?: boolean;
  /** Idle timeout in ms before a parked warm Live WebRTC session is closed (default 60_000 when enabled) */
  warmSessionIdleMs?: number;
  /** Opt-in synchronous post-action screen verification in live-webrtc mode (default false) */
  verifyScreenChange?: boolean;
  /** Max time to wait for a post-action updated frame during opt-in Duplex screen verification */
  postActionVerifyMs?: number;
  /** TTL in ms for the background warm UI tree cache (default 500ms) */
  uiTreeCacheTtlMs?: number;
  /** Async settle delay in ms before pushing an urgent post-action frame to live-webrtc (default 90ms) */
  postActionSettleMs?: number;
  /** Short settle window in ms for event-driven post-action burst wakeup in fast-stream mode (default 100ms) */
  httpBurstSettleMs?: number;
  /** Optional custom turn executor for testing */
  customTurnRunner?: (config: SkyDiveConfig, frame: CapturedFrame, goal: string) => Promise<ModelTurnOutput>;
}

const MAX_RECENT_EVENTS = 60;
const MAX_TIMELINE_EVIDENCE = 240;
const DUPLICATE_TAP_RADIUS = 0.04;
const DUPLICATE_TAP_WINDOW_MS = 3000;
const STALE_ACTION_FRAME_LAG = 2;

export interface SemanticTapResolution {
  x: number;
  y: number;
  matchedBy: 'id' | 'exact_label' | 'substring_label';
}

/**
 * Resolves a semantic tap target (accessibility ID, label, or text) to a unique visible, enabled
 * RawUiNode center point in normalized [0, 1] coordinates. Returns null if zero or ambiguous matches.
 */
export function matchSemanticUiTarget(
  nodes: readonly RawUiNode[],
  rawTarget: string,
): SemanticTapResolution | null {
  const query = rawTarget.trim();
  if (!query) return null;
  const queryLower = query.toLowerCase();

  const actionable = nodes.filter(
    (n) =>
      n.visible !== false &&
      n.enabled !== false &&
      n.bounds &&
      Number.isFinite(n.bounds.x) &&
      Number.isFinite(n.bounds.y) &&
      n.bounds.width > 0 &&
      n.bounds.height > 0,
  );

  const toPoint = (
    node: RawUiNode,
    matchedBy: SemanticTapResolution['matchedBy'],
  ): SemanticTapResolution => ({
    x: Math.max(0, Math.min(1, node.bounds.x + node.bounds.width / 2)),
    y: Math.max(0, Math.min(1, node.bounds.y + node.bounds.height / 2)),
    matchedBy,
  });

  const exactId = actionable.filter((n) => n.testId === query || n.resourceId === query);
  if (exactId.length === 1) return toPoint(exactId[0]!, 'id');
  if (exactId.length > 1) return null;

  const ciId = actionable.filter(
    (n) =>
      (n.testId && n.testId.toLowerCase() === queryLower) ||
      (n.resourceId && n.resourceId.toLowerCase() === queryLower),
  );
  if (ciId.length === 1) return toPoint(ciId[0]!, 'id');
  if (ciId.length > 1) return null;

  const exactLabel = actionable.filter(
    (n) =>
      (n.label && n.label.trim().toLowerCase() === queryLower) ||
      (n.text && n.text.trim().toLowerCase() === queryLower),
  );
  if (exactLabel.length === 1) return toPoint(exactLabel[0]!, 'exact_label');
  if (exactLabel.length > 1) return null;

  if (queryLower.length >= 2) {
    const partial = actionable.filter(
      (n) =>
        (n.label && n.label.toLowerCase().includes(queryLower)) ||
        (n.text && n.text.toLowerCase().includes(queryLower)),
    );
    if (partial.length === 1) return toPoint(partial[0]!, 'substring_label');
  }
  return null;
}

export class SkyDiveEngine {
  private readonly drivers?: DriverRegistry;
  private readonly streamHub?: SharedStreamHub;
  private readonly fetchImpl?: typeof fetch;
  private readonly duplexOptions?: GeminiDuplexSessionOptions;
  private readonly injectedWorkerPool?: DuplexWorkerPool;
  private ownedWorkerPool: DuplexWorkerPool | null = null;
  private readonly defaultKeepWarmSession: boolean;
  private readonly defaultWarmSessionIdleMs?: number;
  private readonly verifyScreenChange: boolean;
  private readonly postActionVerifyMs: number;
  private readonly uiTreeCacheTtlMs: number;
  private readonly postActionSettleMs: number;
  private readonly httpBurstSettleMs: number;
  private readonly customTurnRunner?: SkyDiveEngineOptions['customTurnRunner'];
  private readonly listeners = new Set<(event: SkyDiveEvent) => void>();

  private sessionId: string | null = null;
  private status: SkyDiveSessionStatus = 'idle';
  private platform: Platform | null = null;
  private deviceId: string | null = null;
  private goal = '';
  private config: SkyDiveConfig = sanitizeSkyDiveConfig();
  private transportMode: SkyDiveTransportMode = resolveSkyDiveTransportMode(this.config);
  private lastThought: string | null = null;
  private lastError: string | null = null;
  private recentEvents: SkyDiveEvent[] = [];
  private timelineEvidence: SkyDiveEvidenceEntry[] = [];
  private lastMonotonicUs = 0n;
  private recentExecSummary: string[] = [];
  private pendingSteers: string[] = [];
  private seenToolCallIds = new Set<string>();
  private lastTapGuard: { x: number; y: number; frameSeq: number; atMs: number } | null = null;
  private readonly uiTreeCache = new Map<string, { nodes: RawUiNode[]; fetchedAtMs: number }>();
  private readonly uiTreeInFlight = new Map<string, Promise<RawUiNode[] | null>>();
  private uiTreeGeneration = 0;
  private uiTreeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private postActionPushTimer: ReturnType<typeof setTimeout> | null = null;
  private postActionBurstDue = false;
  private postActionCompletedAtMs = 0;
  private axDiffTracker = new AxDiffTracker();

  private frameBuffer: SkyDiveFrameBuffer | null = null;
  private geminiLive: GeminiLiveSession | null = null;
  private geminiDuplex: GeminiDuplexWebRtcSession | null = null;
  private warmDuplexSession: {
    key: string;
    session: GeminiDuplexWebRtcSession;
    idleTimer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private activeWarmSessionKey: string | null = null;
  private activeWarmSessionIdleMs = 0;
  private revision = 0;
  private actionQueue: Promise<void> = Promise.resolve();
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private maxActions = 30;
  private timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  private rttSum = 0;
  private rttCount = 0;
  private execSum = 0;
  private execCount = 0;
  private stats: SkyDiveStats = this.freshStats();

  constructor(options: SkyDiveEngineOptions = {}) {
    this.drivers = options.drivers;
    this.streamHub = options.streamHub ?? (options.drivers ? new SharedStreamHub(options.drivers, { graceMs: 0 }) : undefined);
    this.fetchImpl = options.fetchImpl;
    this.duplexOptions = options.duplexOptions;
    this.injectedWorkerPool = options.workerPool;
    this.defaultKeepWarmSession = Boolean(options.keepWarmSession);
    this.defaultWarmSessionIdleMs = options.warmSessionIdleMs;
    this.verifyScreenChange = Boolean(options.verifyScreenChange);
    this.postActionVerifyMs = Math.max(0, options.postActionVerifyMs ?? 250);
    this.uiTreeCacheTtlMs = Math.max(0, options.uiTreeCacheTtlMs ?? 500);
    this.postActionSettleMs = Math.max(0, options.postActionSettleMs ?? 60);
    this.httpBurstSettleMs = Math.max(10, options.httpBurstSettleMs ?? 60);
    this.customTurnRunner = options.customTurnRunner;
  }

  private getOrCreateWorkerPool(): DuplexWorkerPool | undefined {
    if (this.duplexOptions?.workerPool) return this.duplexOptions.workerPool;
    if (this.injectedWorkerPool) return this.injectedWorkerPool;
    // When tests inject a custom single-use spawnHelper without an explicit workerPool,
    // avoid spawning a background replenishment process against that test double.
    if (this.duplexOptions?.spawnHelper) return undefined;
    if (!this.ownedWorkerPool) {
      this.ownedWorkerPool = new DuplexWorkerPool({
        pythonBin: this.duplexOptions?.pythonBin,
      });
    }
    return this.ownedWorkerPool;
  }

  private resolveWarmSessionIdleMs(config: SkyDiveConfig): number {
    if (!supportsLiveInteractionsTextTurns(config.model)) return 0;
    if (config.keepWarmSession === false) return 0;
    if (config.warmSessionIdleMs !== undefined) {
      return Math.max(0, config.warmSessionIdleMs);
    }
    if (config.keepWarmSession === true || this.defaultKeepWarmSession) {
      return Math.max(0, this.defaultWarmSessionIdleMs ?? 60_000);
    }
    if (this.defaultWarmSessionIdleMs !== undefined && this.defaultWarmSessionIdleMs > 0) {
      return this.defaultWarmSessionIdleMs;
    }
    return 0;
  }

  private buildWarmSessionKey(platform: Platform, deviceId: string, config: SkyDiveConfig): string {
    const keyHash = createHash('sha256')
      .update(config.apiKey ?? '')
      .digest('hex');
    return `${platform}:${deviceId}:${config.provider}:${normalizeDuplexModelName(config.model)}:${keyHash}`;
  }

  private invalidateWarmSession(): void {
    const parked = this.warmDuplexSession;
    this.warmDuplexSession = null;
    if (!parked) return;
    if (parked.idleTimer) {
      clearTimeout(parked.idleTimer);
    }
    parked.session.close();
  }

  private parkWarmDuplexSession(session: GeminiDuplexWebRtcSession, key: string, idleMs: number): void {
    this.invalidateWarmSession();
    if (!session.isReusable() || idleMs <= 0) {
      session.close();
      return;
    }
    session.rebindCallbacks({
      onReady: () => {},
      onToolCall: async () => ({ ok: false, dropped: true, reason: 'session_parked' }),
      onComplete: () => {
        if (this.warmDuplexSession?.session === session) this.invalidateWarmSession();
      },
      onError: () => {
        if (this.warmDuplexSession?.session === session) this.invalidateWarmSession();
      },
      onClose: () => {
        if (this.warmDuplexSession?.session === session) this.invalidateWarmSession();
      },
    });
    const idleTimer = setTimeout(() => {
      if (this.warmDuplexSession?.session === session) {
        this.invalidateWarmSession();
      }
    }, idleMs);
    idleTimer.unref?.();
    this.warmDuplexSession = { key, session, idleTimer };
  }

  private freshStats(): SkyDiveStats {
    this.rttSum = 0;
    this.rttCount = 0;
    this.execSum = 0;
    this.execCount = 0;
    return {
      framesObserved: 0,
      framesSent: 0,
      modelTurns: 0,
      actionsExecuted: 0,
      lastRttMs: null,
      avgRttMs: null,
      lastExecMs: null,
      avgExecMs: null,
      ttftMs: null,
      firstActionMs: null,
      effectiveFps: 0,
      startedAt: null,
      promptTokens: 0,
      cachedTokens: 0,
      axKeyframes: 0,
      axDiffs: 0,
    };
  }

  private uiTreeKey(platform: Platform | null, deviceId: string): string {
    return `${platform ?? 'unknown'}:${deviceId}`;
  }

  private hasFreshUiTree(platform: Platform | null, deviceId: string): boolean {
    if (this.uiTreeCacheTtlMs <= 0) return false;
    const cached = this.uiTreeCache.get(this.uiTreeKey(platform, deviceId));
    return Boolean(cached && Date.now() - cached.fetchedAtMs <= this.uiTreeCacheTtlMs);
  }

  /**
   * Pre-warms the per-device UI tree cache asynchronously (e.g. from Preview Hub preview/selection)
   * so consecutive SkyDive start() calls on the same device hit cache (~0ms) without a cold fetch.
   */
  async warmUiTree(platform: Platform, deviceId: string): Promise<RawUiNode[] | null> {
    if (!this.drivers || this.uiTreeCacheTtlMs <= 0) return null;
    let driver: MobileDriver;
    try {
      driver = this.drivers.get(platform);
    } catch {
      return null;
    }
    if (typeof driver.getRawUiTree !== 'function') return null;
    const key = this.uiTreeKey(platform, deviceId);
    const cached = this.uiTreeCache.get(key);
    if (cached && Date.now() - cached.fetchedAtMs <= this.uiTreeCacheTtlMs) {
      return cached.nodes;
    }
    const existing = this.uiTreeInFlight.get(key);
    if (existing) {
      return await existing;
    }
    const gen = this.uiTreeGeneration;
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
        if (gen === this.uiTreeGeneration) {
          this.uiTreeCache.set(key, { nodes, fetchedAtMs: Date.now() });
        }
        return nodes;
      })
      .catch(() => null)
      .finally(() => {
        if (this.uiTreeInFlight.get(key) === promise) {
          this.uiTreeInFlight.delete(key);
        }
      });
    this.uiTreeInFlight.set(key, promise);
    return await promise;
  }

  private warmUiTreeAsync(driver: MobileDriver, deviceId: string, revision = this.revision): void {
    if (this.uiTreeCacheTtlMs <= 0 || typeof driver.getRawUiTree !== 'function') return;
    if (this.hasFreshUiTree(this.platform, deviceId)) return;
    const key = this.uiTreeKey(this.platform, deviceId);
    if (this.uiTreeInFlight.has(key)) return;
    const gen = this.uiTreeGeneration;
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
        if (
          gen === this.uiTreeGeneration &&
          revision === this.revision &&
          (this.status === 'running' || this.status === 'connecting')
        ) {
          this.uiTreeCache.set(key, { nodes, fetchedAtMs: Date.now() });
        }
        return nodes;
      })
      .catch(() => null)
      .finally(() => {
        if (this.uiTreeInFlight.get(key) === promise) {
          this.uiTreeInFlight.delete(key);
        }
      });
    this.uiTreeInFlight.set(key, promise);
  }

  private invalidateAndRefreshUiTree(driver: MobileDriver, deviceId: string): void {
    const key = this.uiTreeKey(this.platform, deviceId);
    this.uiTreeGeneration += 1;
    this.uiTreeCache.delete(key);
    this.uiTreeInFlight.delete(key);
    if (this.uiTreeRefreshTimer) {
      clearTimeout(this.uiTreeRefreshTimer);
      this.uiTreeRefreshTimer = null;
    }
    const revision = this.revision;
    const gen = this.uiTreeGeneration;
    const delayMs = this.postActionSettleMs;
    if (delayMs <= 0) {
      this.warmUiTreeAsync(driver, deviceId, revision);
      return;
    }
    this.uiTreeRefreshTimer = setTimeout(() => {
      this.uiTreeRefreshTimer = null;
      if (gen !== this.uiTreeGeneration || revision !== this.revision || this.status !== 'running') return;
      this.warmUiTreeAsync(driver, deviceId, revision);
    }, delayMs);
    this.uiTreeRefreshTimer.unref?.();
  }

  /**
   * Triggers an immediate async background UI tree refresh (cancelling any deferred timer)
   * so Fast-Stream overlaps UI tree perception with the httpBurstSettleMs animation window.
   */
  private triggerImmediateUiTreeRefresh(driver: MobileDriver, deviceId: string): void {
    if (this.status !== 'running') return;
    if (this.uiTreeRefreshTimer) {
      clearTimeout(this.uiTreeRefreshTimer);
      this.uiTreeRefreshTimer = null;
    }
    this.warmUiTreeAsync(driver, deviceId, this.revision);
  }

  private async getCachedOrFetchUiTree(driver: MobileDriver, deviceId: string): Promise<RawUiNode[]> {
    const key = this.uiTreeKey(this.platform, deviceId);
    const cached = this.uiTreeCache.get(key);
    if (cached && this.uiTreeCacheTtlMs > 0 && Date.now() - cached.fetchedAtMs <= this.uiTreeCacheTtlMs) {
      return cached.nodes;
    }
    const inFlight = this.uiTreeInFlight.get(key);
    if (inFlight) {
      const nodes = await inFlight;
      if (nodes) return nodes;
    }
    const gen = this.uiTreeGeneration;
    const nodes = await driver.getRawUiTree(deviceId);
    if (this.uiTreeCacheTtlMs > 0 && gen === this.uiTreeGeneration) {
      this.uiTreeCache.set(key, { nodes, fetchedAtMs: Date.now() });
    }
    return nodes;
  }

  private schedulePostActionUrgentFramePush(revision: number): void {
    if (!this.geminiDuplex) return;
    if (this.postActionPushTimer) {
      clearTimeout(this.postActionPushTimer);
      this.postActionPushTimer = null;
    }
    this.postActionPushTimer = setTimeout(() => {
      this.postActionPushTimer = null;
      if (revision !== this.revision || this.status !== 'running' || !this.geminiDuplex) return;
      const fresh = this.frameBuffer?.grabLatestSharedFrame() ?? this.frameBuffer?.getLatest();
      if (fresh && this.geminiDuplex.sendFrame(fresh, { urgent: true })) {
        this.stats.framesSent += 1;
        this.recordEvidence({
          kind: 'frame_sent',
          frameSeq: fresh.seq,
          streamSeq: fresh.streamSeq,
          bytes: fresh.bytes.length,
          diffRatio: fresh.diffRatio,
          detail: 'post_action_urgent',
        });
      }
    }, this.postActionSettleMs);
    this.postActionPushTimer.unref?.();
  }

  private nextMonotonicUs(): string {
    const raw = process.hrtime.bigint() / 1000n;
    const next = raw > this.lastMonotonicUs ? raw : this.lastMonotonicUs + 1n;
    this.lastMonotonicUs = next;
    return String(next);
  }

  private recordEvidence(entry: Omit<SkyDiveEvidenceEntry, 'monotonicUs' | 'at'>): void {
    this.timelineEvidence.push({
      monotonicUs: this.nextMonotonicUs(),
      at: new Date().toISOString(),
      ...entry,
    });
    if (this.timelineEvidence.length > MAX_TIMELINE_EVIDENCE) {
      this.timelineEvidence.shift();
    }
  }

  subscribe(listener: (event: SkyDiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: SkyDiveEvent): void {
    this.recentEvents.push(event);
    if (this.recentEvents.length > MAX_RECENT_EVENTS) {
      this.recentEvents.shift();
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore broken SSE subscriber
      }
    }
  }

  getSnapshot(): SkyDiveSessionSnapshot {
    return {
      sessionId: this.sessionId,
      status: this.status,
      platform: this.platform,
      deviceId: this.deviceId,
      goal: this.goal,
      provider: this.config.provider,
      model: this.config.model,
      transportMode: this.transportMode,
      lastThought: this.lastThought,
      lastError: this.lastError,
      stats: { ...this.stats },
      recentEvents: [...this.recentEvents],
      timelineEvidence: [...this.timelineEvidence],
    };
  }

  async start(params: {
    platform: Platform;
    deviceId: string;
    goal: string;
    config: Partial<SkyDiveConfig>;
  } & SkyDiveTaskPlan): Promise<SkyDiveSessionSnapshot> {
    const targetUiTreeKey = this.uiTreeKey(params.platform, params.deviceId);
    this.stopActiveRun({ preserveWarmSession: true, preserveUiTreeKey: targetUiTreeKey });

    if (!this.drivers) {
      throw new Error('Mobile device drivers are unavailable in this hub instance.');
    }
    const goal = params.goal.trim();
    if (!goal) {
      throw new Error('SkyDive requires a non-empty task goal.');
    }

    this.config = sanitizeSkyDiveConfig(params.config);
    this.transportMode = resolveSkyDiveTransportMode(this.config);
    if (!this.config.apiKey && !this.customTurnRunner) {
      throw new Error(
        this.config.provider === 'gemini-live'
          ? 'Please configure a Gemini API Key in SkyDive settings first.'
          : 'Please configure an API Key (e.g. DeepSeek / Gemini / OpenRouter / OpenAI) in SkyDive settings first.',
      );
    }

    this.sessionId = `sd-${Date.now()}`;
    this.platform = params.platform;
    this.deviceId = params.deviceId;
    this.goal = goal;
    const effectiveGoal = formatSkyDiveGoalWithPlan(goal, params);
    this.maxActions = Math.max(1, Math.min(100, Math.round(params.maxActions ?? 30)));
    const timeoutSec = Math.max(5, Math.min(300, Math.round(params.timeoutSec ?? 90)));
    this.lastThought = null;
    this.lastError = null;
    this.recentEvents = [];
    this.timelineEvidence = [];
    this.lastMonotonicUs = 0n;
    this.recentExecSummary = [];
    this.pendingSteers = [];
    this.seenToolCallIds.clear();
    this.lastTapGuard = null;
    this.postActionBurstDue = false;
    this.postActionCompletedAtMs = 0;
    this.axDiffTracker.reset();
    this.stats = this.freshStats();
    this.stats.startedAt = new Date().toISOString();
    this.abortController = new AbortController();

    const warmIdleMs = this.transportMode === 'live-webrtc' ? this.resolveWarmSessionIdleMs(this.config) : 0;
    const warmKey =
      this.transportMode === 'live-webrtc' && warmIdleMs > 0
        ? this.buildWarmSessionKey(params.platform, params.deviceId, this.config)
        : null;
    this.activeWarmSessionKey = warmKey;
    this.activeWarmSessionIdleMs = warmIdleMs;

    const driver = this.drivers.get(params.platform);
    const startedMs = Date.now();
    this.setStatus('connecting');
    // Preserve a fresh pre-warmed UI tree for this device across sessions; otherwise warm asynchronously.
    if (!this.hasFreshUiTree(params.platform, params.deviceId) && !this.uiTreeInFlight.has(targetUiTreeKey)) {
      this.warmUiTreeAsync(driver, params.deviceId, this.revision);
    }

    const sessionSignal = this.abortController.signal;
    const transportMode = this.transportMode;

    this.frameBuffer = new SkyDiveFrameBuffer({
      driver,
      platform: params.platform,
      deviceId: params.deviceId,
      fps: this.config.fps ?? (transportMode === 'live-webrtc' ? 1 : 2),
      streamHub: this.streamHub,
      onFrame: (frame) => {
        if (sessionSignal.aborted) return;
        this.stats.framesObserved += 1;
        const elapsedSec = Math.max(0.5, (Date.now() - startedMs) / 1000);
        this.stats.effectiveFps = Math.round((this.stats.framesObserved / elapsedSec) * 10) / 10;

        let sent = false;
        if (transportMode === 'live-webrtc' && this.status === 'running' && this.geminiDuplex) {
          sent = this.geminiDuplex.sendFrame(frame);
          if (sent) {
            this.stats.framesSent += 1;
            this.recordEvidence({
              kind: 'frame_sent',
              frameSeq: frame.seq,
              streamSeq: frame.streamSeq,
              bytes: frame.bytes.length,
              diffRatio: frame.diffRatio,
            });
          }
        } else if (transportMode === 'live-ws' && this.status === 'running' && this.geminiLive) {
          if (frame.seq === 1 || frame.diffRatio >= 0.015 || frame.seq % 4 === 0) {
            sent = this.geminiLive.sendFrame(frame);
            if (sent) {
              this.stats.framesSent += 1;
              this.recordEvidence({
                kind: 'frame_sent',
                frameSeq: frame.seq,
                streamSeq: frame.streamSeq,
                bytes: frame.bytes.length,
                diffRatio: frame.diffRatio,
              });
            }
          }
        }
        this.emit({
          kind: 'frame',
          at: new Date().toISOString(),
          seq: frame.seq,
          diffRatio: frame.diffRatio,
          bytes: frame.bytes.length,
          sentToModel: sent,
        });
      },
      onError: (err) => {
        if (sessionSignal.aborted) return;
        this.emit({
          kind: 'log',
          at: new Date().toISOString(),
          level: 'warn',
          message: `Frame capture warning: ${err.message}`,
        });
      },
    });
    this.frameBuffer.start();

    this.timeoutHandle = setTimeout(() => {
      if (this.status === 'running' || this.status === 'connecting' || this.status === 'paused') {
        this.abortController?.abort();
        this.frameBuffer?.stop();
        this.geminiLive?.close();
        this.geminiDuplex?.close();
        this.geminiDuplex = null;
        this.invalidateWarmSession();
        this.setStatus('error', `SkyDive timed out after ${timeoutSec}s.`);
      }
    }, timeoutSec * 1000);

    if (transportMode === 'live-webrtc') {
      if (
        warmKey &&
        this.warmDuplexSession &&
        this.warmDuplexSession.key === warmKey &&
        this.warmDuplexSession.session.isReusable()
      ) {
        this.reuseWarmGeminiDuplex(driver, params.deviceId, effectiveGoal, sessionSignal);
      } else {
        this.invalidateWarmSession();
        this.startGeminiDuplex(driver, params.deviceId, effectiveGoal);
      }
    } else if (transportMode === 'live-ws') {
      this.invalidateWarmSession();
      this.startGeminiLive(driver, params.deviceId, effectiveGoal);
    } else {
      this.invalidateWarmSession();
      this.setStatus('running');
      this.loopPromise = this.runPipelinedHttpLoop(driver, params.deviceId, effectiveGoal, this.abortController.signal);
    }

    return this.getSnapshot();
  }

  steer(text: string): boolean {
    const clean = text.trim();
    if (!clean || (this.status !== 'running' && this.status !== 'paused')) return false;
    this.revision++;
    this.emit({ kind: 'steer', at: new Date().toISOString(), text: clean });
    if (this.geminiDuplex) {
      if (supportsLiveInteractionsTextTurns(this.config.model) || isOpenAiLiveModel(this.config.model)) {
        this.geminiDuplex.sendTextTurn(`Live user steering: ${clean}`);
      } else {
        // Duplex Live Interactions runs purely on live video + tool calls; do not inject text turns.
        this.emit({
          kind: 'log',
          at: new Date().toISOString(),
          level: 'info',
          message: 'Steering recorded; Gemini Live Duplex does not use text turns.',
        });
      }
    } else if (this.config.provider === 'gemini-live' && this.geminiLive) {
      this.geminiLive.sendText(`Live user steering: ${clean}`);
    } else {
      this.pendingSteers.push(clean);
    }
    if (this.status === 'paused') {
      this.resume();
    }
    return true;
  }

  pause(reason?: string): SkyDiveSessionSnapshot {
    if (this.status === 'running') {
      this.revision++;
      this.frameBuffer?.setPaused(true);
      this.setStatus('paused');
      if (reason) {
        this.emit({ kind: 'log', at: new Date().toISOString(), level: 'info', message: reason });
      }
    }
    return this.getSnapshot();
  }

  resume(): SkyDiveSessionSnapshot {
    if (this.status === 'paused') {
      this.frameBuffer?.setPaused(false);
      this.setStatus('running');
    }
    return this.getSnapshot();
  }

  private clearTimers(): void {
    if (this.timeoutHandle) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
    if (this.postActionPushTimer) {
      clearTimeout(this.postActionPushTimer);
      this.postActionPushTimer = null;
    }
    if (this.uiTreeRefreshTimer) {
      clearTimeout(this.uiTreeRefreshTimer);
      this.uiTreeRefreshTimer = null;
    }
  }

  private stopActiveRun(opts?: { preserveWarmSession?: boolean; preserveUiTreeKey?: string }): void {
    this.revision++;
    this.clearTimers();
    this.abortController?.abort();
    this.abortController = null;
    this.frameBuffer?.stop();
    this.frameBuffer = null;
    this.geminiLive?.close();
    this.geminiLive = null;
    this.geminiDuplex?.close();
    this.geminiDuplex = null;
    this.loopPromise = null;
    this.postActionBurstDue = false;
    this.axDiffTracker.reset();
    if (!opts?.preserveWarmSession) {
      this.invalidateWarmSession();
    }
    const preserveKey = opts?.preserveUiTreeKey;
    if (preserveKey) {
      const cached = this.uiTreeCache.get(preserveKey);
      const isFresh = Boolean(cached && this.uiTreeCacheTtlMs > 0 && Date.now() - cached.fetchedAtMs <= this.uiTreeCacheTtlMs);
      const hasInFlight = this.uiTreeInFlight.has(preserveKey);
      for (const key of [...this.uiTreeCache.keys()]) {
        if (key !== preserveKey) this.uiTreeCache.delete(key);
      }
      for (const key of [...this.uiTreeInFlight.keys()]) {
        if (key !== preserveKey) this.uiTreeInFlight.delete(key);
      }
      if (!isFresh && !hasInFlight) {
        this.uiTreeGeneration += 1;
        this.uiTreeCache.delete(preserveKey);
        this.uiTreeInFlight.delete(preserveKey);
      }
    } else {
      this.uiTreeGeneration += 1;
      this.uiTreeCache.clear();
      this.uiTreeInFlight.clear();
    }
    if (this.status !== 'idle' && this.status !== 'completed') {
      this.setStatus('idle');
    }
  }

  stop(): SkyDiveSessionSnapshot {
    this.stopActiveRun({ preserveWarmSession: false });
    return this.getSnapshot();
  }

  dispose(): void {
    this.stop();
    this.invalidateWarmSession();
    disposeFastStreamImageResizer();
    if (this.ownedWorkerPool) {
      this.ownedWorkerPool.dispose();
      this.ownedWorkerPool = null;
    }
  }

  private setStatus(next: SkyDiveSessionStatus, error?: string): void {
    if (next === 'completed' || next === 'error' || next === 'idle') {
      this.clearTimers();
      this.abortController?.abort();
      this.config.apiKey = undefined;
    }
    this.status = next;
    if (error !== undefined) this.lastError = error;
    this.recordEvidence({
      kind: 'session',
      detail: error ? `${next}: ${error}` : next,
    });
    this.emit({
      kind: 'session',
      at: new Date().toISOString(),
      status: next,
      goal: this.goal,
      provider: this.config.provider,
      model: this.config.model,
      error,
    });
  }

  private recordRtt(rttMs: number): void {
    this.stats.modelTurns += 1;
    this.stats.lastRttMs = rttMs;
    this.rttSum += rttMs;
    this.rttCount += 1;
    this.stats.avgRttMs = Math.round(this.rttSum / this.rttCount);
  }

  private buildGeminiDuplexCallbacks(
    driver: MobileDriver,
    deviceId: string,
    goal: string,
    signal: AbortSignal,
  ): GeminiDuplexCallbacks {
    return {
      onReady: () => {
        if (signal.aborted) return;
        if (this.status === 'connecting') {
          this.setStatus('running');
          this.emit({
            kind: 'log',
            at: new Date().toISOString(),
            level: 'info',
            message: `Gemini Live Duplex WebRTC connected (${this.config.model}).`,
          });
          const latest = this.frameBuffer?.getLatest();
          if (latest && this.geminiDuplex?.sendFrame(latest)) {
            this.stats.framesSent += 1;
            this.recordEvidence({
              kind: 'frame_sent',
              frameSeq: latest.seq,
              streamSeq: latest.streamSeq,
              bytes: latest.bytes.length,
              diffRatio: latest.diffRatio,
            });
          }
          if (supportsLiveInteractionsTextTurns(this.config.model)) {
            this.geminiDuplex?.sendTextTurn(
              `Begin task now using mobile_act based on the live screen. Goal: ${goal}`,
            );
          } else if (isOpenAiLiveModel(this.config.model) && !this.duplexOptions?.spawnHelper) {
            const cuePcm = synthesizeOpenAiLiveStartCuePcm();
            if (cuePcm) {
              this.geminiDuplex?.sendSyntheticAudioPcm(cuePcm);
            }
          }
          // Re-warm UI tree once WebRTC is running so Tap #1 never hits a TTL-expired connect-time cache.
          this.warmUiTreeAsync(driver, deviceId, this.revision);
        }
      },
      onStageTiming: (stage, ms, meta) => {
        if (signal.aborted) return;
        this.recordEvidence({
          kind: 'stage_timing',
          detail: stage,
          latencyMs: ms,
          ...(meta?.workerReused !== undefined ? { workerReused: meta.workerReused } : {}),
        });
      },
      onDcSummary: (summary) => {
        this.recordEvidence({
          kind: 'dc_diagnostics',
          detail: JSON.stringify(summary),
        });
      },
      onRtpStats: (rtp) => {
        if (signal.aborted) return;
        this.recordEvidence({
          kind: 'rtp_stats',
          packetsSent: rtp.packetsSent,
          bytesSent: rtp.bytesSent,
          framesSent: rtp.framesSent,
          framesEncoded: rtp.framesEncoded,
        });
      },
      onToolCall: async (callId, name, args, rttMs) => {
        if (name !== 'mobile_act' || signal.aborted || this.status !== 'running') {
          this.recordEvidence({
            kind: 'tool_result',
            callId,
            toolName: name,
            ok: false,
            droppedReason: signal.aborted || this.status !== 'running' ? 'session_not_running' : 'unsupported_tool',
          });
          return { ok: false, dropped: true, reason: 'session_not_running' };
        }

        if (this.seenToolCallIds.has(callId)) {
          this.recordEvidence({
            kind: 'tool_result',
            callId,
            toolName: name,
            ok: true,
            skippedReason: 'duplicate_call_id',
          });
          return { ok: true, skipped: true, reason: 'duplicate_call_id' };
        }
        this.seenToolCallIds.add(callId);

        const enqueuedFrameSeq = this.frameBuffer?.getLatest()?.seq ?? 0;
        this.recordEvidence({
          kind: 'tool_call',
          callId,
          toolName: name,
          frameSeq: enqueuedFrameSeq,
        });
        this.recordRtt(rttMs);

        const parsed = parseSkyDiveCommands(JSON.stringify(args), this.config.maxActionsPerBatch ?? 2);
        this.lastThought = parsed.thought || this.lastThought;
        this.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought: parsed.thought,
          commands: parsed.commands,
        });

        const shouldParkWarm = Boolean(
          this.activeWarmSessionKey &&
          this.activeWarmSessionIdleMs > 0 &&
          supportsLiveInteractionsTextTurns(this.config.model),
        );

        const execResults = await this.executeBatch(driver, deviceId, parsed.commands, {
          callId,
          enqueuedFrameSeq,
          verifyScreenChange: Boolean(this.config.verifyScreenChange ?? this.verifyScreenChange),
          deferDuplexComplete: true,
          parkWarmDuplex: shouldParkWarm,
        });
        const allOk = execResults.length > 0 && execResults.every((r) => r.ok);
        const doneResult = execResults.find((r) => r.type === 'done' && r.ok);
        const doneCmd = parsed.commands.find((c) => c.type === 'done');
        const doneReason =
          (doneCmd && doneCmd.type === 'done' ? doneCmd.reason : undefined) || this.lastThought || 'Goal completed';
        this.recordEvidence({
          kind: 'tool_result',
          callId,
          toolName: name,
          ok: allOk,
          frameSeq: this.frameBuffer?.getLatest()?.seq ?? enqueuedFrameSeq,
        });
        return {
          ok: allOk,
          executed: execResults,
          latestFrameSeq: this.frameBuffer?.getLatest()?.seq ?? enqueuedFrameSeq,
          monotonicUs: this.nextMonotonicUs(),
          ...(doneResult && !shouldParkWarm ? { _duplexCompleteReason: doneReason } : {}),
        };
      },
      onComplete: (reason) => {
        if (signal.aborted) return;
        this.recordEvidence({
          kind: 'interaction_complete',
          detail: reason,
        });
        this.frameBuffer?.stop();
        this.geminiDuplex = null;
        if (this.status === 'running' || this.status === 'connecting' || this.status === 'paused') {
          this.lastThought = reason || this.lastThought || 'Goal completed';
          this.setStatus('completed');
        }
      },
      onError: (err) => {
        if (signal.aborted) return;
        this.frameBuffer?.stop();
        this.geminiDuplex = null;
        this.invalidateWarmSession();
        this.setStatus('error', err.message);
      },
      onClose: (reason) => {
        if (signal.aborted) return;
        this.geminiDuplex = null;
        this.invalidateWarmSession();
        if (this.status === 'running' || this.status === 'connecting') {
          this.frameBuffer?.stop();
          this.setStatus('error', `Gemini Live Duplex WebRTC closed: ${reason}`);
        }
      },
    };
  }

  private reuseWarmGeminiDuplex(
    driver: MobileDriver,
    deviceId: string,
    goal: string,
    signal: AbortSignal,
  ): void {
    const parked = this.warmDuplexSession;
    this.warmDuplexSession = null;
    if (!parked) {
      this.startGeminiDuplex(driver, deviceId, goal);
      return;
    }
    if (parked.idleTimer) {
      clearTimeout(parked.idleTimer);
    }
    const reused = parked.session;
    this.geminiDuplex = reused;
    reused.rebindCallbacks(this.buildGeminiDuplexCallbacks(driver, deviceId, goal, signal));
    this.recordEvidence({
      kind: 'stage_timing',
      detail: 'warmSessionReused',
      latencyMs: 0,
      workerReused: true,
      sessionReused: true,
    });
    this.setStatus('running');
    this.emit({
      kind: 'log',
      at: new Date().toISOString(),
      level: 'info',
      message: `Reused warm Gemini Live WebRTC session (${this.config.model}).`,
    });
    const latest = this.frameBuffer?.getLatest();
    if (latest && reused.sendFrame(latest, { urgent: true })) {
      this.stats.framesSent += 1;
      this.recordEvidence({
        kind: 'frame_sent',
        frameSeq: latest.seq,
        streamSeq: latest.streamSeq,
        bytes: latest.bytes.length,
        diffRatio: latest.diffRatio,
      });
    }
    reused.sendTextTurn(`Begin task now using mobile_act based on the live screen. Goal: ${goal}`);
    this.warmUiTreeAsync(driver, deviceId, this.revision);
  }

  private startGeminiDuplex(driver: MobileDriver, deviceId: string, goal: string): void {
    const signal = this.abortController!.signal;
    this.geminiDuplex = new GeminiDuplexWebRtcSession(
      this.config,
      this.buildGeminiDuplexCallbacks(driver, deviceId, goal, signal),
      {
        fetchImpl: this.duplexOptions?.fetchImpl ?? this.fetchImpl,
        pythonBin: this.duplexOptions?.pythonBin,
        targetFps: this.duplexOptions?.targetFps ?? 1,
        handshakeTimeoutMs: this.duplexOptions?.handshakeTimeoutMs,
        gracefulCloseTimeoutMs: this.duplexOptions?.gracefulCloseTimeoutMs,
        toolsOverride: this.duplexOptions?.toolsOverride,
        systemInstructionOverride: this.duplexOptions?.systemInstructionOverride,
        thinkingLevel: this.duplexOptions?.thinkingLevel,
        workerPool: this.getOrCreateWorkerPool(),
        probeAvailability: this.duplexOptions?.probeAvailability,
        spawnHelper: this.duplexOptions?.spawnHelper,
      },
    );
    void this.geminiDuplex.connect(goal);
  }

  private startGeminiLive(driver: MobileDriver, deviceId: string, goal: string): void {
    const signal = this.abortController!.signal;
    this.geminiLive = new GeminiLiveSession(this.config, {
      onReady: () => {
        if (signal.aborted) return;
        if (this.status === 'connecting') {
          this.setStatus('running');
          this.emit({
            kind: 'log',
            at: new Date().toISOString(),
            level: 'info',
            message: `Gemini Live WebSocket connected (${this.config.model}).`,
          });
          const latest = this.frameBuffer?.getLatest();
          if (latest && this.geminiLive?.sendFrame(latest)) {
            this.stats.framesSent += 1;
          }
        }
      },
      onToolCall: async (callId, name, args, rttMs) => {
        if (name !== 'mobile_act' || signal.aborted || this.status !== 'running') return { ok: false };
        if (this.seenToolCallIds.has(callId)) {
          return { ok: true, skipped: true, reason: 'duplicate_call_id' };
        }
        this.seenToolCallIds.add(callId);
        this.recordRtt(rttMs);
        const parsed = parseSkyDiveCommands(JSON.stringify(args), this.config.maxActionsPerBatch ?? 2);
        this.lastThought = parsed.thought || this.lastThought;
        this.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought: parsed.thought,
          commands: parsed.commands,
        });
        const execResults = await this.executeBatch(driver, deviceId, parsed.commands, { callId });
        return {
          ok: execResults.length > 0 && execResults.length === parsed.commands.length && execResults.every((r) => r.ok),
          executed: execResults,
          monotonicUs: this.nextMonotonicUs(),
        };
      },
      onText: (text, rttMs) => {
        if (signal.aborted || this.status !== 'running') return;
        this.recordRtt(rttMs);
        const parsed = parseSkyDiveCommands(text, this.config.maxActionsPerBatch ?? 2);
        this.lastThought = parsed.thought || text.slice(0, 160);
        this.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought: this.lastThought,
          commands: parsed.commands,
        });
        // Only typed function calls can actuate the device.
      },
      onError: (err) => {
        if (signal.aborted) return;
        this.frameBuffer?.stop();
        this.setStatus('error', err.message);
      },
      onClose: (code, reason) => {
        if (signal.aborted) return;
        if (this.status === 'running' || this.status === 'connecting') {
          this.frameBuffer?.stop();
          this.setStatus('error', `Gemini Live WebSocket closed (${code}): ${reason}`);
        }
      },
    });
    this.geminiLive.connect(goal);
  }

  private async runPipelinedHttpLoop(
    driver: MobileDriver,
    deviceId: string,
    goal: string,
    signal: AbortSignal,
  ): Promise<void> {
    let lastSentSeq = 0;
    let lastModelAt = 0;
    const turnHistory: FastStreamHistoryMessage[] = [];
    const MAX_APPEND_ONLY_HISTORY = 24;
    let forceImageNextTurn = false;
    let lastErrorNote: string | undefined;

    try {
      while (!signal.aborted && (this.status === 'running' || this.status === 'paused')) {
        if (this.status === 'paused') {
          await sleep(160);
          continue;
        }

        // Event-driven post-action burst wakeup: start background UI tree refresh immediately
        // so it overlaps with the httpBurstSettleMs animation settle window.
        let burstWake = false;
        if (this.postActionBurstDue) {
          this.triggerImmediateUiTreeRefresh(driver, deviceId);
          const elapsedSinceAction = Date.now() - this.postActionCompletedAtMs;
          const remainingSettle = this.httpBurstSettleMs - elapsedSinceAction;
          if (remainingSettle > 0) {
            await sleep(remainingSettle);
          }
          if (signal.aborted || this.status !== 'running') continue;
          this.postActionBurstDue = false;
          burstWake = true;
        }

        const frame = burstWake
          ? (this.frameBuffer?.grabLatestSharedFrame() ?? (await this.frameBuffer?.captureNow()))
          : (this.frameBuffer?.getLatest() ?? (await this.frameBuffer?.captureNow()));
        if (!frame) {
          await sleep(150);
          continue;
        }

        const hasSteer = this.pendingSteers.length > 0;
        const isFresh = frame.seq > lastSentSeq;
        const screenChanged = frame.diffRatio >= 0.015;
        const heartbeatDue = Date.now() - lastModelAt >= 1800;

        if (!burstWake && !hasSteer && (!isFresh || (!screenChanged && !heartbeatDue && lastSentSeq > 0))) {
          await sleep(90);
          continue;
        }

        lastSentSeq = frame.seq;
        lastModelAt = Date.now();
        this.stats.framesSent += 1;
        this.recordEvidence({
          kind: 'frame_sent',
          frameSeq: frame.seq,
          streamSeq: frame.streamSeq,
          bytes: frame.bytes.length,
          diffRatio: frame.diffRatio,
          ...(burstWake ? { detail: 'post_action_burst' } : {}),
        });
        const revision = this.revision;
        const steers = this.pendingSteers.splice(0, this.pendingSteers.length);

        if (this.customTurnRunner) {
          const turn = await this.customTurnRunner(this.config, frame, goal);
          if (signal.aborted) break;
          if (revision !== this.revision) continue;
          this.recordRtt(turn.rttMs);
          this.lastThought = turn.thought || this.lastThought;
          this.emit({
            kind: 'model',
            at: new Date().toISOString(),
            rttMs: turn.rttMs,
            thought: turn.thought,
            commands: turn.commands,
          });
          if (turn.commands.length === 0) {
            await sleep(220);
            continue;
          }
          await this.executeBatch(driver, deviceId, turn.commands);
          continue;
        }

        // Gather compact visible UI elements from warm cache / in-flight post-action refresh
        // and emit incremental [AX_KEYFRAME] / [AX_DIFF] updates for append-only KV caching.
        let axUpdate: AxDiffUpdateResult | null = null;
        const shouldResetHistory = turnHistory.length >= MAX_APPEND_ONLY_HISTORY;
        if (typeof driver.getRawUiTree === 'function' && this.platform) {
          try {
            const rawNodes = await this.getCachedOrFetchUiTree(driver, deviceId);
            if (rawNodes.length > 0) {
              axUpdate = this.axDiffTracker.update(rawNodes, {
                platform: this.platform,
                deviceId,
                maxNodes: 40,
                forceKeyframe: forceImageNextTurn || shouldResetHistory,
              });
              if (axUpdate.kind === 'keyframe') {
                this.stats.axKeyframes += 1;
                if (shouldResetHistory) {
                  turnHistory.length = 0;
                }
              } else {
                this.stats.axDiffs += 1;
              }
              this.recordEvidence({
                kind: 'ax_update',
                frameSeq: frame.seq,
                axKind: axUpdate.kind,
                axVersion: axUpdate.version,
                axNodes: axUpdate.nodeCount,
                axChanged: axUpdate.changedCount,
              });
            }
          } catch {
            // Fall back cleanly to pixel vision
          }
        }
        if (signal.aborted || revision !== this.revision) continue;

        const streamedExecPromises: Array<Promise<Array<{ type: string; ok: boolean; latencyMs: number; error?: string }>>> = [];
        const batchTapPoints = new Map<string, { x: number; y: number }>();
        let firstActionRecorded = false;
        const turn = await runFastStreamTurn(
          this.config,
          {
            goal,
            frame,
            frameAgeMs: Math.max(0, Date.now() - frame.capturedAtMs),
            lastRttMs: this.stats.lastRttMs,
            recentExecSummary: this.recentExecSummary,
            steeringNotes: steers,
            maxActionsPerBatch: this.config.maxActionsPerBatch ?? 3,
            uiTreeLines: axUpdate?.lines ?? [],
            axBlock: axUpdate?.text,
            axNodeCount: axUpdate?.nodeCount,
            appendOnly: true,
            lastErrorNote,
            turnHistory,
            forceImage: forceImageNextTurn,
          },
          {
            onFirstToken: (ttftMs) => {
              if (signal.aborted || revision !== this.revision) return;
              this.stats.ttftMs = ttftMs;
              this.recordEvidence({
                kind: 'ttft',
                frameSeq: frame.seq,
                ttftMs,
              });
            },
            onThought: (thought) => {
              if (signal.aborted || revision !== this.revision) return;
              if (thought) this.lastThought = thought;
            },
            onCommand: (cmd, _index, elapsedMs) => {
              if (signal.aborted || revision !== this.revision || this.status !== 'running') return;
              if (!firstActionRecorded) {
                firstActionRecorded = true;
                this.stats.firstActionMs = elapsedMs;
                this.recordEvidence({
                  kind: 'first_action',
                  frameSeq: frame.seq,
                  actionType: cmd.type,
                  firstActionMs: elapsedMs,
                });
              }
              // Dispatch each streamed command immediately while subsequent lines are still arriving.
              streamedExecPromises.push(this.executeBatch(driver, deviceId, [cmd], { batchTapPoints }));
            },
          },
          signal,
          this.fetchImpl,
        );

        if (turn.usage && revision === this.revision) {
          if (turn.usage.promptTokens !== undefined) {
            this.stats.promptTokens += turn.usage.promptTokens;
          }
          if (turn.usage.cachedTokens !== undefined) {
            this.stats.cachedTokens += turn.usage.cachedTokens;
          }
          this.recordEvidence({
            kind: 'usage',
            frameSeq: frame.seq,
            promptTokens: turn.usage.promptTokens,
            cachedTokens: turn.usage.cachedTokens,
          });
        }

        if (signal.aborted) break;
        if (revision !== this.revision) continue;

        this.recordRtt(turn.rttMs);
        this.lastThought = turn.thought || this.lastThought;
        this.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs: turn.rttMs,
          thought: turn.thought,
          commands: turn.commands,
        });

        if (streamedExecPromises.length > 0) {
          const batchResults = (await Promise.all(streamedExecPromises)).flat();
          const anyFailed = batchResults.some((r) => !r.ok);
          forceImageNextTurn = anyFailed;
          lastErrorNote = anyFailed
            ? batchResults
                .filter((r) => !r.ok)
                .map((r) => `${r.type}: ${r.error ?? 'failed'}`)
                .join('; ')
            : undefined;
          const cmdLines = turn.commands.map((c) => {
            if (c.type === 'tap') {
              if (c.target) {
                return c.target.startsWith('@') ? `tap ${c.target}` : `tap @"${c.target}"`;
              }
              return `tap ${c.x ?? 0} ${c.y ?? 0}`;
            }
            if (c.type === 'swipe') {
              return `swipe ${c.from.x} ${c.from.y} -> ${c.to.x} ${c.to.y} ${c.durationMs ?? 180}`;
            }
            if (c.type === 'done') return `done "${c.reason ?? 'completed'}"`;
            if (c.type === 'type') return `type "${c.text}"${c.submit ? ' submit' : ''}`;
            if (c.type === 'key') return `key ${c.key}`;
            if (c.type === 'wait') return `wait ${c.ms ?? 250}`;
            return c.type;
          });
          // Append-only: never mutate or shift earlier messages mid-sequence.
          turnHistory.push({
            role: 'user',
            content: turn.userMessageText ?? axUpdate?.text ?? `Frame #${frame.seq}`,
          });
          turnHistory.push({
            role: 'assistant',
            content: cmdLines.join('\n'),
          });
          // Immediately kick off background UI tree refresh while animation settles
          // (only when session is still running after the batch).
          if (this.status === 'running' && this.postActionBurstDue) {
            this.triggerImmediateUiTreeRefresh(driver, deviceId);
          }
        } else if (turn.commands.length === 0) {
          forceImageNextTurn = true;
          lastErrorNote = 'No actionable command returned.';
          await sleep(220);
        }
      }
    } catch (err) {
      if (signal.aborted) return;
      this.frameBuffer?.stop();
      this.setStatus('error', err instanceof Error ? err.message : String(err));
    }
  }

  private async waitForUpdatedFrame(
    beforeSeq: number,
    revision: number,
  ): Promise<{ afterFrameSeq: number; screenChanged: boolean }> {
    const deadline = Date.now() + this.postActionVerifyMs;
    while (Date.now() < deadline && revision === this.revision && this.status === 'running') {
      const latest = this.frameBuffer?.getLatest();
      if (latest && latest.seq > beforeSeq) {
        return {
          afterFrameSeq: latest.seq,
          screenChanged: latest.diffRatio >= 0.005,
        };
      }
      await sleep(20);
    }
    const latest = this.frameBuffer?.getLatest();
    const afterSeq = latest?.seq ?? beforeSeq;
    return {
      afterFrameSeq: afterSeq,
      screenChanged: Boolean(latest && latest.seq > beforeSeq && latest.diffRatio >= 0.005),
    };
  }

  private executeBatch(
    driver: MobileDriver,
    deviceId: string,
    commands: SkyDiveCommand[],
    meta?: {
      callId?: string;
      enqueuedFrameSeq?: number;
      verifyScreenChange?: boolean;
      deferDuplexComplete?: boolean;
      parkWarmDuplex?: boolean;
      batchTapPoints?: Map<string, { x: number; y: number }>;
    },
  ) {
    const revision = this.revision;
    const result = this.actionQueue.then(() => this.executeSerial(revision, driver, deviceId, commands, meta));
    this.actionQueue = result.then(() => {}, () => {});
    return result;
  }

  private async executeSerial(
    revision: number,
    driver: MobileDriver,
    deviceId: string,
    commands: SkyDiveCommand[],
    meta?: {
      callId?: string;
      enqueuedFrameSeq?: number;
      verifyScreenChange?: boolean;
      deferDuplexComplete?: boolean;
      parkWarmDuplex?: boolean;
      batchTapPoints?: Map<string, { x: number; y: number }>;
    },
  ): Promise<
    Array<{
      type: string;
      ok: boolean;
      latencyMs: number;
      error?: string;
      skipped?: boolean;
      dropped?: boolean;
      beforeFrameSeq?: number;
      afterFrameSeq?: number;
      screenChanged?: boolean;
    }>
  > {
    const batchTapPoints = meta?.batchTapPoints ?? new Map<string, { x: number; y: number }>();
    const results: Array<{
      type: string;
      ok: boolean;
      latencyMs: number;
      error?: string;
      skipped?: boolean;
      dropped?: boolean;
      beforeFrameSeq?: number;
      afterFrameSeq?: number;
      screenChanged?: boolean;
    }> = [];

    for (const cmd of commands) {
      if (revision !== this.revision || this.status !== 'running') {
        this.recordEvidence({
          kind: 'action_end',
          callId: meta?.callId,
          actionType: cmd.type,
          ok: false,
          droppedReason: 'interrupted_by_revision',
        });
        results.push({ type: cmd.type, ok: false, latencyMs: 0, dropped: true, error: 'interrupted' });
        break;
      }

      const currentFrame = this.frameBuffer?.getLatest();
      const beforeFrameSeq = currentFrame?.seq ?? 0;

      // Drop stale actions queued against a superseded screen state
      if (
        meta?.enqueuedFrameSeq !== undefined &&
        meta.enqueuedFrameSeq > 0 &&
        cmd.type !== 'done' &&
        beforeFrameSeq - meta.enqueuedFrameSeq >= STALE_ACTION_FRAME_LAG
      ) {
        this.recordEvidence({
          kind: 'action_end',
          callId: meta.callId,
          actionType: cmd.type,
          ok: false,
          beforeFrameSeq,
          droppedReason: 'stale_frame',
        });
        results.push({
          type: cmd.type,
          ok: false,
          latencyMs: 0,
          dropped: true,
          beforeFrameSeq,
          error: 'stale_frame',
        });
        continue;
      }

      // Prevent duplicate tap on the same unchanged frame (when explicit coords are provided)
      if (
        cmd.type === 'tap' &&
        typeof cmd.x === 'number' &&
        typeof cmd.y === 'number' &&
        !cmd.target &&
        this.lastTapGuard &&
        this.lastTapGuard.frameSeq === beforeFrameSeq &&
        Date.now() - this.lastTapGuard.atMs < DUPLICATE_TAP_WINDOW_MS &&
        Math.hypot(cmd.x - this.lastTapGuard.x, cmd.y - this.lastTapGuard.y) <= DUPLICATE_TAP_RADIUS
      ) {
        this.recordEvidence({
          kind: 'action_end',
          callId: meta?.callId,
          actionType: cmd.type,
          ok: true,
          beforeFrameSeq,
          skippedReason: 'duplicate_tap_same_frame',
        });
        results.push({
          type: cmd.type,
          ok: true,
          latencyMs: 0,
          skipped: true,
          beforeFrameSeq,
        });
        continue;
      }

      const t0 = Date.now();
      let ok = true;
      let error: string | undefined;
      let resolvedTapPoint: { x: number; y: number } | undefined;

      this.recordEvidence({
        kind: 'action_start',
        callId: meta?.callId,
        actionType: cmd.type,
        beforeFrameSeq,
      });

      try {
        if (cmd.type === 'done') {
          const doneReason = cmd.reason || this.lastThought || 'Goal completed';
          this.frameBuffer?.stop();
          this.geminiLive?.close();
          if (this.geminiDuplex) {
            if (meta?.parkWarmDuplex && this.activeWarmSessionKey && this.activeWarmSessionIdleMs > 0) {
              const duplexToPark = this.geminiDuplex;
              this.geminiDuplex = null;
              this.parkWarmDuplexSession(duplexToPark, this.activeWarmSessionKey, this.activeWarmSessionIdleMs);
            } else {
              this.recordEvidence({
                kind: 'interaction_complete',
                callId: meta?.callId,
                detail: doneReason,
              });
              if (!meta?.deferDuplexComplete) {
                this.geminiDuplex.complete(doneReason);
                this.geminiDuplex = null;
              }
            }
          }
          this.lastThought = doneReason;
          this.setStatus('completed');
          const monotonicUs = this.nextMonotonicUs();
          this.recordEvidence({
            kind: 'action_end',
            callId: meta?.callId,
            actionType: 'done',
            ok: true,
            latencyMs: 0,
            beforeFrameSeq,
          });
          this.emit({
            kind: 'exec',
            at: new Date().toISOString(),
            command: cmd,
            ok: true,
            latencyMs: 0,
            monotonicUs,
          });
          results.push({ type: 'done', ok: true, latencyMs: 0, beforeFrameSeq });
          break;
        } else if (cmd.type === 'tap') {
          let tapPt: { x: number; y: number } | null = null;
          if (cmd.target) {
            const normTarget = cmd.target.trim().toLowerCase();
            const reusedPoint = normTarget ? batchTapPoints.get(normTarget) : undefined;
            if (reusedPoint) {
              tapPt = reusedPoint;
            } else {
              // Resolve stable @<ref> directly against the latest authoritative AX map (~0ms).
              if (normTarget.startsWith('@')) {
                const axNode = this.axDiffTracker.resolveRef(normTarget);
                if (axNode) {
                  tapPt = { x: axNode.center[0], y: axNode.center[1] };
                  batchTapPoints.set(normTarget, tapPt);
                }
              }
              if (!tapPt) {
                try {
                  const uiNodes = await this.getCachedOrFetchUiTree(driver, deviceId);
                  const matched = matchSemanticUiTarget(uiNodes, cmd.target);
                  if (matched) {
                    tapPt = { x: matched.x, y: matched.y };
                    if (normTarget) {
                      batchTapPoints.set(normTarget, tapPt);
                    }
                  }
                } catch {
                  // Fall back to explicit coordinates if provided
                }
              }
            }
          }
          if (!tapPt && typeof cmd.x === 'number' && typeof cmd.y === 'number') {
            tapPt = { x: cmd.x, y: cmd.y };
            if (!cmd.target && this.transportMode === 'live-webrtc') {
              const cachedTree = this.uiTreeCache.get(this.uiTreeKey(this.platform, deviceId));
              if (
                cachedTree &&
                cachedTree.nodes.length > 0 &&
                (this.uiTreeCacheTtlMs <= 0 || Date.now() - cachedTree.fetchedAtMs <= this.uiTreeCacheTtlMs)
              ) {
                const snapped = snapTapCoordinateToAxTree(cachedTree.nodes, tapPt);
                if (snapped.snapped) {
                  tapPt = { x: snapped.x, y: snapped.y };
                }
              }
            }
          }
          if (!tapPt) {
            throw new Error(
              cmd.target
                ? `Could not uniquely resolve tap target "${cmd.target}" in UI tree and no fallback coordinates were provided.`
                : 'Tap action missing valid coordinates or semantic target.',
            );
          }
          if (
            this.lastTapGuard &&
            this.lastTapGuard.frameSeq === beforeFrameSeq &&
            Date.now() - this.lastTapGuard.atMs < DUPLICATE_TAP_WINDOW_MS &&
            Math.hypot(tapPt.x - this.lastTapGuard.x, tapPt.y - this.lastTapGuard.y) <= DUPLICATE_TAP_RADIUS
          ) {
            this.recordEvidence({
              kind: 'action_end',
              callId: meta?.callId,
              actionType: cmd.type,
              ok: true,
              beforeFrameSeq,
              skippedReason: 'duplicate_tap_same_frame',
            });
            results.push({
              type: cmd.type,
              ok: true,
              latencyMs: 0,
              skipped: true,
              beforeFrameSeq,
            });
            continue;
          }
          resolvedTapPoint = tapPt;
          await driver.tapPoint(deviceId, tapPt);
          this.lastTapGuard = { x: tapPt.x, y: tapPt.y, frameSeq: beforeFrameSeq, atMs: Date.now() };
        } else if (cmd.type === 'swipe') {
          await driver.swipe(deviceId, {
            from: cmd.from,
            to: cmd.to,
            durationMs: cmd.durationMs ?? 180,
          });
        } else if (cmd.type === 'type') {
          await driver.typeText(deviceId, cmd.text, { submit: Boolean(cmd.submit) });
        } else if (cmd.type === 'key') {
          await driver.pressKey(deviceId, cmd.key);
        } else if (cmd.type === 'wait') {
          await sleep(cmd.ms ?? 250);
          // Explicit wait between actions allows an intentional follow-up tap on the same target.
          this.lastTapGuard = null;
        }
      } catch (err) {
        ok = false;
        error = err instanceof Error ? err.message : String(err);
      }

      if (revision !== this.revision) {
        this.recordEvidence({
          kind: 'action_end',
          callId: meta?.callId,
          actionType: cmd.type,
          ok: false,
          latencyMs: Date.now() - t0,
          beforeFrameSeq,
          droppedReason: 'interrupted_by_revision',
        });
        results.push({ type: cmd.type, ok: false, latencyMs: Date.now() - t0, dropped: true, beforeFrameSeq });
        break;
      }

      const isMutatingAction = ok && (cmd.type === 'tap' || cmd.type === 'swipe' || cmd.type === 'type' || cmd.type === 'key');
      if (isMutatingAction) {
        // Invalidate warm UI tree cache and trigger async background refresh for the next semantic tap.
        this.invalidateAndRefreshUiTree(driver, deviceId);
        this.postActionBurstDue = true;
        this.postActionCompletedAtMs = Date.now();
        // Schedule event-driven urgent post-action frame push in live-webrtc mode.
        if (this.geminiDuplex) {
          this.schedulePostActionUrgentFramePush(revision);
        }
      }

      let afterFrameSeq: number | undefined;
      let screenChanged: boolean | undefined;
      if (ok && meta?.verifyScreenChange && cmd.type !== 'wait' && this.postActionVerifyMs > 0) {
        const verified = await this.waitForUpdatedFrame(beforeFrameSeq, revision);
        afterFrameSeq = verified.afterFrameSeq;
        screenChanged = verified.screenChanged;
      }

      const latencyMs = Date.now() - t0;
      const monotonicUs = this.nextMonotonicUs();
      if (cmd.type !== 'wait') {
        this.stats.actionsExecuted += 1;
        this.stats.lastExecMs = latencyMs;
        this.execSum += latencyMs;
        this.execCount += 1;
        this.stats.avgExecMs = Math.round(this.execSum / this.execCount);
      }

      const tapDesc =
        cmd.type === 'tap'
          ? resolvedTapPoint
            ? `(${resolvedTapPoint.x.toFixed(2)},${resolvedTapPoint.y.toFixed(2)}${cmd.target ? ` target="${cmd.target}"` : ''})`
            : cmd.target
              ? `(target="${cmd.target}")`
              : ''
          : '';
      const summary = `${cmd.type}${tapDesc} -> ${ok ? `ok ${latencyMs}ms` : `err: ${error}`}`;
      this.recentExecSummary.push(summary);

      this.recordEvidence({
        kind: 'action_end',
        callId: meta?.callId,
        actionType: cmd.type,
        ok,
        latencyMs,
        beforeFrameSeq,
        afterFrameSeq,
        screenChanged,
        detail: error,
      });

      if (this.stats.actionsExecuted >= this.maxActions && this.status === 'running') {
        this.abortController?.abort();
        this.frameBuffer?.stop();
        this.geminiLive?.close();
        this.geminiDuplex?.close();
        this.setStatus('error', `Reached maxActions limit (${this.maxActions}) before stop condition was met.`);
        break;
      }
      if (this.recentExecSummary.length > 10) this.recentExecSummary.shift();

      this.emit({
        kind: 'exec',
        at: new Date().toISOString(),
        command: cmd.type === 'tap' && resolvedTapPoint ? { ...cmd, x: resolvedTapPoint.x, y: resolvedTapPoint.y } : cmd,
        ok,
        latencyMs,
        monotonicUs,
        error,
      });
      results.push({
        type: cmd.type,
        ok,
        latencyMs,
        error,
        beforeFrameSeq,
        afterFrameSeq,
        screenChanged,
      });
      if (!ok) break;
    }

    return results;
  }
}
