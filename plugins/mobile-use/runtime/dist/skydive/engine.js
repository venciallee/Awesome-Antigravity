                                                             
                                                               
import { SharedStreamHub } from '../hub/stream-hub.js';
import {
  matchSemanticUiTarget,
  SkyDiveActionExecutor,
                             
} from './action-executor.js';
import { AxDiffTracker } from './ax-diff.js';
import { DuplexSessionRunner } from './duplex-runner.js';
                                                                                       
                                                               
import { resolveOpenAiCompatibleEndpoint } from './fast-stream-client.js';
import { preconnectFastStreamEndpoint } from './http-transport.js';
import { runFastStreamLoop } from './fast-stream-runner.js';
import { SkyDiveFrameBuffer } from './frame-buffer.js';
import { disposeFastStreamImageResizer } from './image-prep.js';
import {
  formatSkyDiveGoalWithPlan,
  resolveSkyDiveTransportMode,
  sanitizeSkyDiveConfig,
                     
                     
                    
                            
                              
                            
                    
                       
                            
} from './types.js';
import { UiTreeCache } from './ui-tree-cache.js';

export { matchSemanticUiTarget,                            };

                                       
                           
                              
                           
                                                                                         
                                             
                                                       
                                
                                                                                                                    
                            
                                                                                                            
                             
                                                                                               
                               
                                                                                                  
                              
                                                                        
                            
                                                                                                          
                              
                                                                                                                
                             
                                                                                              
                              
                                                  
                                                                                                             
 

const MAX_RECENT_EVENTS = 60;
const MAX_TIMELINE_EVIDENCE = 240;

export class SkyDiveEngine {
                   drivers                 ;
                   streamHub                  ;
                   fetchImpl               ;
                   httpBurstSettleMs        ;
                   customTurnRunner                                           ;
                   listeners = new Set                               ();

                   uiTreeCache             ;
                   axDiffTracker = new AxDiffTracker();
                   actionExecutor                       ;
                   duplexRunner                     ;

          sessionId                = null;
          status                       = 'idle';
          platform                  = null;
          deviceId                = null;
          goal = '';
          config                = sanitizeSkyDiveConfig();
          transportMode                       = resolveSkyDiveTransportMode(this.config);
          lastThought                = null;
          lastError                = null;
          recentEvents                 = [];
          timelineEvidence                         = [];
          lastMonotonicUs = 0n;
          pendingSteers           = [];
          postActionBurstDue = false;
          postActionCompletedAtMs = 0;

          frameBuffer                            = null;
          revision = 0;
          revisionAbort = new AbortController();
          abortController                         = null;
          loopPromise                       = null;
          maxActions = 30;
          timeoutHandle                                       = null;

          rttSum = 0;
          rttCount = 0;
          turnGapSum = 0;
          turnGapCount = 0;
          execSum = 0;
          execCount = 0;
          stats               = this.freshStats();

  constructor(options                       = {}) {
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

          freshStats()               {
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
  async warmUiTree(platform          , deviceId        )                              {
    return await this.uiTreeCache.warm(this.drivers, platform, deviceId);
  }

  subscribe(listener                               )             {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot()                         {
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
    params   
                         
                       
                   
                                     
                       ,
  )                                  {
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

  steer(text        )          {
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

  pause(reason         )                         {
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

  resume()                         {
    if (this.status === 'paused') {
      this.frameBuffer?.setPaused(false);
      this.setStatus('running');
    }
    return this.getSnapshot();
  }

  stop()                         {
    this.stopActiveRun({ preserveWarmSession: false });
    return this.getSnapshot();
  }

  dispose()       {
    this.stop();
    this.duplexRunner.dispose();
    disposeFastStreamImageResizer();
  }

          clearTimers()       {
    if (this.timeoutHandle) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
    this.duplexRunner.clearTimers();
    this.uiTreeCache.clearTimer();
  }

  /** Drops actions of the current plan, also those that still wait for the device. */
          interruptActions()       {
    this.revision++;
    this.revisionAbort.abort(new Error('SkyDive was interrupted.'));
    this.revisionAbort = new AbortController();
  }

          stopActiveRun(opts                                                                )       {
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

          nextMonotonicUs()         {
    const raw = process.hrtime.bigint() / 1000n;
    const next = raw > this.lastMonotonicUs ? raw : this.lastMonotonicUs + 1n;
    this.lastMonotonicUs = next;
    return String(next);
  }

          recordEvidence(entry                                                  )       {
    this.timelineEvidence.push({
      monotonicUs: this.nextMonotonicUs(),
      at: new Date().toISOString(),
      ...entry,
    });
    if (this.timelineEvidence.length > MAX_TIMELINE_EVIDENCE) {
      this.timelineEvidence.shift();
    }
  }

          emit(event              )       {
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

          setStatus(next                      , error         )       {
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

          recordRtt(rttMs        )       {
    this.stats.modelTurns += 1;
    this.stats.lastRttMs = rttMs;
    this.rttSum += rttMs;
    this.rttCount += 1;
    this.stats.avgRttMs = Math.round(this.rttSum / this.rttCount);
  }

          recordTurnGap(turnGapMs        )       {
    this.stats.lastTurnGapMs = turnGapMs;
    this.turnGapSum += turnGapMs;
    this.turnGapCount += 1;
    this.stats.avgTurnGapMs = Math.round(this.turnGapSum / this.turnGapCount);
  }

          recordFrameSent(frame               , detail         )       {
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
