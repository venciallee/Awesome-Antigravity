import type { DriverRegistry } from '../drivers/registry.ts';
import type { Platform, RawUiNode } from '../drivers/types.ts';
import { SharedStreamHub } from '../hub/stream-hub.ts';
import {
  matchSemanticUiTarget,
  SkyDiveActionExecutor,
  type SemanticTapResolution,
} from './action-executor.ts';
import { AxDiffTracker } from './ax-diff.ts';
import { DuplexSessionRunner } from './duplex-runner.ts';
import type { DuplexWorkerPool, GeminiDuplexSessionOptions } from './duplex-webrtc.ts';
import type { ModelTurnOutput } from './fast-stream-client.ts';
import { resolveOpenAiCompatibleEndpoint } from './fast-stream-client.ts';
import { preconnectFastStreamEndpoint } from './http-transport.ts';
import { runFastStreamLoop } from './fast-stream-runner.ts';
import { SkyDiveFrameBuffer } from './frame-buffer.ts';
import { disposeFastStreamImageResizer } from './image-prep.ts';
import {
  formatSkyDiveGoalWithPlan,
  resolveSkyDiveTransportMode,
  sanitizeSkyDiveConfig,
  type CapturedFrame,
  type SkyDiveConfig,
  type SkyDiveEvent,
  type SkyDiveEvidenceEntry,
  type SkyDiveSessionSnapshot,
  type SkyDiveSessionStatus,
  type SkyDiveStats,
  type SkyDiveTaskPlan,
  type SkyDiveTransportMode,
} from './types.ts';
import { UiTreeCache } from './ui-tree-cache.ts';

export { matchSemanticUiTarget, type SemanticTapResolution };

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
  /** Conditional compact AX diff piggybacking on Live WebRTC critical steps (default true) */
  duplexAxPiggyback?: boolean;
  /** Optional custom turn executor for testing */
  customTurnRunner?: (config: SkyDiveConfig, frame: CapturedFrame, goal: string) => Promise<ModelTurnOutput>;
}

const MAX_RECENT_EVENTS = 60;
const MAX_TIMELINE_EVIDENCE = 240;

export class SkyDiveEngine {
  private readonly drivers?: DriverRegistry;
  private readonly streamHub?: SharedStreamHub;
  private readonly fetchImpl?: typeof fetch;
  private readonly httpBurstSettleMs: number;
  private readonly customTurnRunner?: SkyDiveEngineOptions['customTurnRunner'];
  private readonly listeners = new Set<(event: SkyDiveEvent) => void>();

  private readonly uiTreeCache: UiTreeCache;
  private readonly axDiffTracker = new AxDiffTracker();
  private readonly actionExecutor: SkyDiveActionExecutor;
  private readonly duplexRunner: DuplexSessionRunner;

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
  private pendingSteers: string[] = [];
  private postActionBurstDue = false;
  private postActionCompletedAtMs = 0;

  private frameBuffer: SkyDiveFrameBuffer | null = null;
  private revision = 0;
  private revisionAbort = new AbortController();
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private maxActions = 30;
  private timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  private rttSum = 0;
  private rttCount = 0;
  private turnGapSum = 0;
  private turnGapCount = 0;
  private execSum = 0;
  private execCount = 0;
  private stats: SkyDiveStats = this.freshStats();

  constructor(options: SkyDiveEngineOptions = {}) {
    this.drivers = options.drivers;
    this.streamHub =
      options.streamHub ?? (options.drivers ? new SharedStreamHub(options.drivers, { graceMs: 0 }) : undefined);
    this.fetchImpl = options.fetchImpl;
    this.httpBurstSettleMs = Math.max(10, options.httpBurstSettleMs ?? 60);
    this.customTurnRunner = options.customTurnRunner;

    this.uiTreeCache = new UiTreeCache({
      ttlMs: options.uiTreeCacheTtlMs,
      postActionSettleMs: options.postActionSettleMs,
    });

    this.actionExecutor = new SkyDiveActionExecutor(
      {
        getRevision: () => this.revision,
        getRevisionSignal: () => this.revisionAbort.signal,
        getStatus: () => this.status,
        getPlatform: () => this.platform,
        getTransportMode: () => this.transportMode,
        getLastThought: () => this.lastThought,
        getMaxActions: () => this.maxActions,
        getActionsExecuted: () => this.stats.actionsExecuted,
        getFrameBuffer: () => this.frameBuffer,
        getAxDiffTracker: () => this.axDiffTracker,
        getUiTreeCache: () => this.uiTreeCache,
        nextMonotonicUs: () => this.nextMonotonicUs(),
        recordEvidence: (entry) => this.recordEvidence(entry),
        emit: (event) => this.emit(event),
        recordActionStats: (latencyMs) => {
          this.stats.actionsExecuted += 1;
          this.stats.lastExecMs = latencyMs;
          this.execSum += latencyMs;
          this.execCount += 1;
          this.stats.avgExecMs = Math.round(this.execSum / this.execCount);
        },
        onMutatingAction: (driver, deviceId, rev) => {
          this.uiTreeCache.invalidateAndRefresh(
            driver,
            this.platform,
            deviceId,
            () => rev === this.revision && this.status === 'running',
          );
          this.postActionBurstDue = true;
          this.postActionCompletedAtMs = Date.now();
          this.duplexRunner.schedulePostActionUrgentFramePush(rev);
        },
        onDoneCommand: (doneReason, meta) => {
          this.frameBuffer?.stop();
          this.duplexRunner.handleDone(doneReason, meta);
          this.lastThought = doneReason;
          this.setStatus('completed');
        },
        onMaxActionsReached: (limit) => {
          this.abortController?.abort();
          this.frameBuffer?.stop();
          this.duplexRunner.closeActive({ preserveWarmSession: true });
          this.setStatus('error', `Reached maxActions limit (${limit}) before stop condition was met.`);
        },
      },
      { postActionVerifyMs: options.postActionVerifyMs },
    );

    this.duplexRunner = new DuplexSessionRunner(
      {
        getConfig: () => this.config,
        getPlatform: () => this.platform,
        getUiTreeCache: () => this.uiTreeCache,
        getStatus: () => this.status,
        getRevision: () => this.revision,
        getLastThought: () => this.lastThought,
        setLastThought: (thought) => {
          this.lastThought = thought;
        },
        setStatus: (status, error) => this.setStatus(status, error),
        getFrameBuffer: () => this.frameBuffer,
        stopFrameBuffer: () => this.frameBuffer?.stop(),
        nextMonotonicUs: () => this.nextMonotonicUs(),
        recordRtt: (rttMs) => this.recordRtt(rttMs),
        recordFrameSent: (frame, detail) => this.recordFrameSent(frame, detail),
        recordEvidence: (entry) => this.recordEvidence(entry),
        emit: (event) => this.emit(event),
        recordTurnGap: (turnGapMs) => this.recordTurnGap(turnGapMs),
        warmUiTreeAsync: (driver, deviceId, options) => {
          const rev = this.revision;
          this.uiTreeCache.warmAsync(
            driver,
            this.platform,
            deviceId,
            () => rev === this.revision && (this.status === 'running' || this.status === 'connecting'),
            options,
          );
        },
        executeBatch: (driver, deviceId, commands, meta) =>
          this.actionExecutor.executeBatch(driver, deviceId, commands, meta),
      },
      {
        fetchImpl: options.fetchImpl,
        duplexOptions: options.duplexOptions,
        workerPool: options.workerPool,
        defaultKeepWarmSession: options.keepWarmSession,
        defaultWarmSessionIdleMs: options.warmSessionIdleMs,
        verifyScreenChange: options.verifyScreenChange,
        postActionSettleMs: options.postActionSettleMs,
        duplexAxPiggyback: options.duplexAxPiggyback,
      },
    );
  }

  private freshStats(): SkyDiveStats {
    this.rttSum = 0;
    this.rttCount = 0;
    this.turnGapSum = 0;
    this.turnGapCount = 0;
    this.execSum = 0;
    this.execCount = 0;
    return {
      framesObserved: 0,
      framesSent: 0,
      modelTurns: 0,
      actionsExecuted: 0,
      lastRttMs: null,
      avgRttMs: null,
      lastTurnGapMs: null,
      avgTurnGapMs: null,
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

  /**
   * Pre-warms the per-device UI tree cache asynchronously (e.g. from Preview Hub preview/selection)
   * so consecutive SkyDive start() calls on the same device hit cache (~0ms) without a cold fetch.
   */
  async warmUiTree(platform: Platform, deviceId: string): Promise<RawUiNode[] | null> {
    return await this.uiTreeCache.warm(this.drivers, platform, deviceId);
  }

  subscribe(listener: (event: SkyDiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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

  async start(
    params: {
      platform: Platform;
      deviceId: string;
      goal: string;
      config: Partial<SkyDiveConfig>;
    } & SkyDiveTaskPlan,
  ): Promise<SkyDiveSessionSnapshot> {
    const targetUiTreeKey = this.uiTreeCache.key(params.platform, params.deviceId);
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
    this.pendingSteers = [];
    this.postActionBurstDue = false;
    this.postActionCompletedAtMs = 0;
    this.actionExecutor.reset();
    this.axDiffTracker.reset();
    this.duplexRunner.resetForNewRun(params.platform, params.deviceId, this.config, this.transportMode);
    this.stats = this.freshStats();
    this.stats.startedAt = new Date().toISOString();
    this.abortController = new AbortController();

    const driver = this.drivers.get(params.platform);
    const startedMs = Date.now();
    this.setStatus('connecting');
    const rev = this.revision;
    if (
      !this.uiTreeCache.hasFresh(params.platform, params.deviceId) &&
      !this.uiTreeCache.hasInFlight(params.platform, params.deviceId)
    ) {
      this.uiTreeCache.warmAsync(
        driver,
        params.platform,
        params.deviceId,
        () => rev === this.revision && (this.status === 'running' || this.status === 'connecting'),
      );
    }

    const sessionSignal = this.abortController.signal;
    const transportMode = this.transportMode;
    if (transportMode === 'fast-stream' && !this.fetchImpl && !this.customTurnRunner) {
      preconnectFastStreamEndpoint(resolveOpenAiCompatibleEndpoint(this.config));
    }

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

        const sent = this.duplexRunner.sendFrame(frame, transportMode);
        if (sent) {
          this.recordFrameSent(frame);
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
        this.interruptActions();
        this.abortController?.abort();
        this.frameBuffer?.stop();
        this.duplexRunner.closeActive({ preserveWarmSession: false });
        this.setStatus('error', `SkyDive timed out after ${timeoutSec}s.`);
      }
    }, timeoutSec * 1000);

    if (transportMode === 'live-webrtc') {
      this.duplexRunner.startWebRtc(driver, params.deviceId, effectiveGoal, sessionSignal);
    } else if (transportMode === 'live-ws') {
      this.duplexRunner.startLiveWs(driver, params.deviceId, effectiveGoal, sessionSignal);
    } else {
      this.duplexRunner.invalidateWarmSession();
      this.setStatus('running');
      this.loopPromise = runFastStreamLoop(
        {
          getConfig: () => this.config,
          getStatus: () => this.status,
          getPlatform: () => this.platform,
          getRevision: () => this.revision,
          getRevisionSignal: () => this.revisionAbort.signal,
          getLastRttMs: () => this.stats.lastRttMs,
          getHttpBurstSettleMs: () => this.httpBurstSettleMs,
          getFrameBuffer: () => this.frameBuffer,
          getUiTreeCache: () => this.uiTreeCache,
          getAxDiffTracker: () => this.axDiffTracker,
          getFetchImpl: () => this.fetchImpl,
          getCustomTurnRunner: () => this.customTurnRunner,
          getRecentExecSummary: () => this.actionExecutor.getRecentSummary(),
          hasPendingSteers: () => this.pendingSteers.length > 0,
          drainPendingSteers: () => this.pendingSteers.splice(0, this.pendingSteers.length),
          isPostActionBurstDue: () => this.postActionBurstDue,
          getPostActionCompletedAtMs: () => this.postActionCompletedAtMs,
          clearPostActionBurstDue: () => {
            this.postActionBurstDue = false;
          },
          recordFrameSent: (frame, detail) => this.recordFrameSent(frame, detail),
          recordRtt: (rttMs) => this.recordRtt(rttMs),
          recordTtft: (frameSeq, ttftMs) => {
            this.stats.ttftMs = ttftMs;
            this.recordEvidence({ kind: 'ttft', frameSeq, ttftMs });
          },
          recordFirstAction: (frameSeq, actionType, firstActionMs) => {
            this.stats.firstActionMs = firstActionMs;
            this.recordEvidence({ kind: 'first_action', frameSeq, actionType, firstActionMs });
          },
          recordAxUpdate: (frameSeq, axUpdate) => {
            if (axUpdate.kind === 'keyframe') this.stats.axKeyframes += 1;
            else this.stats.axDiffs += 1;
            this.recordEvidence({
              kind: 'ax_update',
              frameSeq,
              axKind: axUpdate.kind,
              axVersion: axUpdate.version,
              axNodes: axUpdate.nodeCount,
              axChanged: axUpdate.changedCount,
            });
          },
          recordUsage: (frameSeq, usage) => {
            if (usage.promptTokens !== undefined) this.stats.promptTokens += usage.promptTokens;
            if (usage.cachedTokens !== undefined) this.stats.cachedTokens += usage.cachedTokens;
            this.recordEvidence({
              kind: 'usage',
              frameSeq,
              promptTokens: usage.promptTokens,
              cachedTokens: usage.cachedTokens,
            });
          },
          setLastThought: (thought) => {
            this.lastThought = thought;
          },
          getLastThought: () => this.lastThought,
          emit: (event) => this.emit(event),
          executeBatch: (d, devId, cmds, meta) => this.actionExecutor.executeBatch(d, devId, cmds, meta),
          onError: (message) => {
            this.frameBuffer?.stop();
            this.setStatus('error', message);
          },
        },
        driver,
        params.deviceId,
        effectiveGoal,
        sessionSignal,
      );
    }

    return this.getSnapshot();
  }

  steer(text: string): boolean {
    const clean = text.trim();
    if (!clean || (this.status !== 'running' && this.status !== 'paused')) return false;
    this.interruptActions();
    this.emit({ kind: 'steer', at: new Date().toISOString(), text: clean });
    if (!this.duplexRunner.steer(clean, this.config)) {
      this.pendingSteers.push(clean);
    }
    if (this.status === 'paused') {
      this.resume();
    }
    return true;
  }

  pause(reason?: string): SkyDiveSessionSnapshot {
    if (this.status === 'running') {
      this.interruptActions();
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

  stop(): SkyDiveSessionSnapshot {
    this.stopActiveRun({ preserveWarmSession: false });
    return this.getSnapshot();
  }

  dispose(): void {
    this.stop();
    this.duplexRunner.dispose();
    disposeFastStreamImageResizer();
  }

  private clearTimers(): void {
    if (this.timeoutHandle) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
    this.duplexRunner.clearTimers();
    this.uiTreeCache.clearTimer();
  }

  /** Drops actions of the current plan, also those that still wait for the device. */
  private interruptActions(): void {
    this.revision++;
    this.revisionAbort.abort(new Error('SkyDive was interrupted.'));
    this.revisionAbort = new AbortController();
  }

  private stopActiveRun(opts?: { preserveWarmSession?: boolean; preserveUiTreeKey?: string }): void {
    this.interruptActions();
    this.clearTimers();
    this.abortController?.abort();
    this.abortController = null;
    this.frameBuffer?.stop();
    this.frameBuffer = null;
    this.duplexRunner.closeActive({ preserveWarmSession: opts?.preserveWarmSession });
    this.loopPromise = null;
    this.postActionBurstDue = false;
    this.axDiffTracker.reset();
    this.uiTreeCache.clearOnStop(opts?.preserveUiTreeKey);
    if (this.status !== 'idle' && this.status !== 'completed') {
      this.setStatus('idle');
    }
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

  private setStatus(next: SkyDiveSessionStatus, error?: string): void {
    this.status = next;
    if (error !== undefined) this.lastError = error;
    if (next === 'completed' || next === 'error' || next === 'idle') {
      this.clearTimers();
      this.abortController?.abort();
      this.config.apiKey = undefined;
    }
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

  private recordTurnGap(turnGapMs: number): void {
    this.stats.lastTurnGapMs = turnGapMs;
    this.turnGapSum += turnGapMs;
    this.turnGapCount += 1;
    this.stats.avgTurnGapMs = Math.round(this.turnGapSum / this.turnGapCount);
  }

  private recordFrameSent(frame: CapturedFrame, detail?: string): void {
    this.stats.framesSent += 1;
    this.recordEvidence({
      kind: 'frame_sent',
      frameSeq: frame.seq,
      streamSeq: frame.streamSeq,
      bytes: frame.bytes.length,
      diffRatio: frame.diffRatio,
      ...(detail ? { detail } : {}),
    });
  }
}
