import { createHash } from 'node:crypto';
                                                                             
import { sleep } from '../utils/exec.js';
                                                                                   
import { AxDiffTracker, resolveNodeTapPoint } from './ax-diff.js';
import { parseSkyDiveCommands } from './command-parser.js';
import {
  DUPLEX_AX_CHANGE_TIMEOUT_MS,
  DUPLEX_AX_FETCH_TIMEOUT_MS,
  DUPLEX_AX_MAX_CHARS,
  DUPLEX_AX_MAX_NODES,
  DUPLEX_AX_SLOW_DRIVER_MS,
  NAVIGATING_ACTIONS,
  readTreeAfterChange,
  resolveWithin,
  shouldPiggybackAxAfterDuplexBatch,
} from './duplex-ax.js';
import {
  DuplexWorkerPool,
  GeminiDuplexWebRtcSession,
  normalizeDuplexModelName,
  supportsLiveInteractionsTextTurns,
  synthesizeOpenAiLiveStartCuePcm,
                             
                                  
} from './duplex-webrtc.js';
                                                            
import { GeminiLiveSession } from './providers.js';
                                                      
import {
  isOpenAiLiveModel,
                     
                      
                     
                    
                            
                            
                            
} from './types.js';

                                      
                           
                                             
                                
                                   
                                    
                               
                              
                              
 

                                   
                                 
                                      
                                     
                                        
                            
                                      
                                                   
                                                                    
                                                  
                              
                                
                                     
                                             
                                                                   
                                                                                    
                                      
                                                                                                   
                 
                         
                     
                               
                           
                                        
 

/**
 * Manages Live WebRTC (`GeminiDuplexWebRtcSession`) and Live WebSocket (`GeminiLiveSession`)
 * lifecycle, callback wiring, warm duplex session parking/reuse, and urgent post-action frame push.
 */
export class DuplexSessionRunner {
                   host                  ;
                   fetchImpl               ;
                   duplexOptions                             ;
                   injectedWorkerPool                   ;
                   defaultKeepWarmSession         ;
                   defaultWarmSessionIdleMs         ;
                   verifyScreenChange         ;
                   postActionSettleMs        ;
                   defaultAxPiggyback         ;
                   axDiffTracker = new AxDiffTracker({
    maxNodes: DUPLEX_AX_MAX_NODES,
    maxChars: DUPLEX_AX_MAX_CHARS,
    omitSoftKeyboard: true,
  });

          ownedWorkerPool                          = null;
          geminiLive                           = null;
          geminiDuplex                                   = null;
          warmDuplexSession   
                
                                       
                                                    
           = null;
          activeWarmSessionKey                = null;
          activeWarmSessionIdleMs = 0;
  /** When the signaling-time tree refresh was requested; onReady trusts only trees fetched after it. */
          connectRefreshAtMs                = null;
          postActionPushTimer                                       = null;
          seenToolCallIds = new Set        ();

  constructor(host                  , options                      = {}) {
    this.host = host;
    this.fetchImpl = options.fetchImpl;
    this.duplexOptions = options.duplexOptions;
    this.injectedWorkerPool = options.workerPool;
    this.defaultKeepWarmSession = Boolean(options.defaultKeepWarmSession);
    this.defaultWarmSessionIdleMs = options.defaultWarmSessionIdleMs;
    this.verifyScreenChange = Boolean(options.verifyScreenChange);
    this.postActionSettleMs = Math.max(0, options.postActionSettleMs ?? 60);
    this.defaultAxPiggyback = options.duplexAxPiggyback ?? true;
  }

  resetForNewRun(platform          , deviceId        , config               , transportMode                      )       {
    this.seenToolCallIds.clear();
    this.axDiffTracker.reset();
    this.connectRefreshAtMs = null;
    const warmIdleMs = transportMode === 'live-webrtc' ? this.resolveWarmSessionIdleMs(config) : 0;
    const warmKey =
      transportMode === 'live-webrtc' && warmIdleMs > 0
        ? this.buildWarmSessionKey(platform, deviceId, config)
        : null;
    this.activeWarmSessionKey = warmKey;
    this.activeWarmSessionIdleMs = warmIdleMs;
  }

  startWebRtc(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )       {
    const warmKey = this.activeWarmSessionKey;
    if (
      warmKey &&
      this.warmDuplexSession &&
      this.warmDuplexSession.key === warmKey &&
      this.warmDuplexSession.session.isReusable()
    ) {
      this.reuseWarmGeminiDuplex(driver, deviceId, goal, signal);
    } else {
      this.invalidateWarmSession();
      this.startGeminiDuplex(driver, deviceId, goal, signal);
    }
  }

  startLiveWs(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )       {
    this.invalidateWarmSession();
    const config = this.host.getConfig();
    this.geminiLive = new GeminiLiveSession(config, {
      onReady: () => {
        if (signal.aborted) return;
        if (this.host.getStatus() === 'connecting') {
          this.host.setStatus('running');
          this.host.emit({
            kind: 'log',
            at: new Date().toISOString(),
            level: 'info',
            message: `Gemini Live WebSocket connected (${config.model}).`,
          });
          const latest = this.host.getFrameBuffer()?.getLatest();
          if (latest && this.geminiLive?.sendFrame(latest)) {
            this.host.recordFrameSent(latest);
          }
        }
      },
      onToolCall: async (callId, name, args, rttMs) => {
        if (name !== 'mobile_act' || signal.aborted || this.host.getStatus() !== 'running') return { ok: false };
        if (this.seenToolCallIds.has(callId)) {
          return { ok: true, skipped: true, reason: 'duplicate_call_id' };
        }
        this.seenToolCallIds.add(callId);
        this.host.recordRtt(rttMs);
        const parsed = parseSkyDiveCommands(JSON.stringify(args), this.host.getConfig().maxActionsPerBatch ?? 2);
        this.host.setLastThought(parsed.thought || this.host.getLastThought());
        this.host.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought: parsed.thought,
          commands: parsed.commands,
        });
        const execResults = await this.host.executeBatch(driver, deviceId, parsed.commands, { callId });
        return {
          ok: execResults.length > 0 && execResults.length === parsed.commands.length && execResults.every((r) => r.ok),
          executed: execResults,
          monotonicUs: this.host.nextMonotonicUs(),
        };
      },
      onText: (text, rttMs) => {
        if (signal.aborted || this.host.getStatus() !== 'running') return;
        this.host.recordRtt(rttMs);
        const parsed = parseSkyDiveCommands(text, this.host.getConfig().maxActionsPerBatch ?? 2);
        const thought = parsed.thought || text.slice(0, 160);
        this.host.setLastThought(thought);
        this.host.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought,
          commands: parsed.commands,
        });
      },
      onError: (err) => {
        if (signal.aborted) return;
        this.host.stopFrameBuffer();
        this.host.setStatus('error', err.message);
      },
      onClose: (code, reason) => {
        if (signal.aborted) return;
        if (this.host.getStatus() === 'running' || this.host.getStatus() === 'connecting') {
          this.host.stopFrameBuffer();
          this.host.setStatus('error', `Gemini Live WebSocket closed (${code}): ${reason}`);
        }
      },
    });
    this.geminiLive.connect(goal);
  }

  sendFrame(frame               , transportMode                      )          {
    if (transportMode === 'live-webrtc' && this.host.getStatus() === 'running' && this.geminiDuplex) {
      return this.geminiDuplex.sendFrame(frame);
    }
    if (transportMode === 'live-ws' && this.host.getStatus() === 'running' && this.geminiLive) {
      if (frame.seq === 1 || frame.diffRatio >= 0.015 || frame.seq % 4 === 0) {
        return this.geminiLive.sendFrame(frame);
      }
    }
    return false;
  }

  /**
   * Attempts to route a live steer directly to WebRTC or Live WS.
   * Returns true if handled (so the caller does not queue it for Fast-Stream).
   */
  steer(text        , config               )          {
    if (this.geminiDuplex) {
      if (supportsLiveInteractionsTextTurns(config.model) || isOpenAiLiveModel(config.model)) {
        this.geminiDuplex.sendTextTurn(`Live user steering: ${text}`);
      } else {
        this.host.emit({
          kind: 'log',
          at: new Date().toISOString(),
          level: 'info',
          message: 'Steering recorded; Gemini Live Duplex does not use text turns.',
        });
      }
      return true;
    }
    if (config.provider === 'gemini-live' && this.geminiLive) {
      this.geminiLive.sendText(`Live user steering: ${text}`);
      return true;
    }
    return false;
  }

  schedulePostActionUrgentFramePush(revision        )       {
    if (!this.geminiDuplex) return;
    this.clearTimers();
    this.postActionPushTimer = setTimeout(() => {
      this.postActionPushTimer = null;
      if (revision !== this.host.getRevision() || this.host.getStatus() !== 'running' || !this.geminiDuplex) return;
      const fb = this.host.getFrameBuffer();
      const fresh = fb?.grabLatestSharedFrame() ?? fb?.getLatest();
      if (fresh && this.geminiDuplex.sendFrame(fresh, { urgent: true })) {
        this.host.recordFrameSent(fresh, 'post_action_urgent');
      }
    }, this.postActionSettleMs);
    this.postActionPushTimer.unref?.();
  }

  handleDone(doneReason        , meta                  )       {
    this.geminiLive?.close();
    if (this.geminiDuplex) {
      if (meta?.parkWarmDuplex && this.activeWarmSessionKey && this.activeWarmSessionIdleMs > 0) {
        const duplexToPark = this.geminiDuplex;
        this.geminiDuplex = null;
        this.parkWarmDuplexSession(duplexToPark, this.activeWarmSessionKey, this.activeWarmSessionIdleMs);
      } else {
        this.host.recordEvidence({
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
  }

  clearTimers()       {
    if (this.postActionPushTimer) {
      clearTimeout(this.postActionPushTimer);
      this.postActionPushTimer = null;
    }
  }

  closeActive(opts                                    )       {
    this.clearTimers();
    this.geminiLive?.close();
    this.geminiLive = null;
    this.geminiDuplex?.close();
    this.geminiDuplex = null;
    if (!opts?.preserveWarmSession) {
      this.invalidateWarmSession();
    }
  }

  invalidateWarmSession()       {
    const parked = this.warmDuplexSession;
    this.warmDuplexSession = null;
    if (!parked) return;
    if (parked.idleTimer) {
      clearTimeout(parked.idleTimer);
    }
    parked.session.close();
  }

  dispose()       {
    this.closeActive({ preserveWarmSession: false });
    if (this.ownedWorkerPool) {
      this.ownedWorkerPool.dispose();
      this.ownedWorkerPool = null;
    }
  }

          getOrCreateWorkerPool()                               {
    if (this.duplexOptions?.workerPool) return this.duplexOptions.workerPool;
    if (this.injectedWorkerPool) return this.injectedWorkerPool;
    if (this.duplexOptions?.spawnHelper) return undefined;
    if (!this.ownedWorkerPool) {
      this.ownedWorkerPool = new DuplexWorkerPool({
        pythonBin: this.duplexOptions?.pythonBin,
      });
    }
    return this.ownedWorkerPool;
  }

          resolveWarmSessionIdleMs(config               )         {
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

          buildWarmSessionKey(platform          , deviceId        , config               )         {
    const keyHash = createHash('sha256')
      .update(config.apiKey ?? '')
      .digest('hex');
    return `${platform}:${deviceId}:${config.provider}:${normalizeDuplexModelName(config.model)}:${keyHash}`;
  }

          parkWarmDuplexSession(session                           , key        , idleMs        )       {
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

          isAxPiggybackEnabled(config               )          {
    return config.duplexAxPiggyback ?? this.defaultAxPiggyback;
  }

          buildInitialWarmAxHint(deviceId        )                {
    const config = this.host.getConfig();
    if (!this.isAxPiggybackEnabled(config)) return null;
    const platform = this.host.getPlatform?.() ?? null;
    const uiTreeCache = this.host.getUiTreeCache?.();
    if (!platform || !uiTreeCache) return null;
    const cachedNodes =
      uiTreeCache.getCachedIfFresh(platform, deviceId) ??
      (this.connectRefreshAtMs === null
        ? null
        : uiTreeCache.getCachedSince(platform, deviceId, this.connectRefreshAtMs));
    if (!cachedNodes || cachedNodes.length === 0) return null;
    return this.formatAxUpdate(cachedNodes, platform, deviceId, 'duplex_init_warm');
  }

  /**
   * Reads the screen an action is about to leave. Apps also change on their own between turns, so an
   * older tree is not enough. Semantic taps look up the same cache right after, so this read is shared.
   */
          async readTreeBeforeAction(driver              , deviceId        )                              {
    const uiTreeCache = this.host.getUiTreeCache?.();
    if (!uiTreeCache || typeof driver.getRawUiTree !== 'function') return null;
    const platform = this.host.getPlatform?.() ?? null;
    return await resolveWithin(
      uiTreeCache.getCachedOrFetch(driver, platform, deviceId),
      DUPLEX_AX_FETCH_TIMEOUT_MS,
      () => null,
    );
  }

  /**
   * Swaps `@ref` tap targets for the id or label they were listed with, so the executor finds the
   * control where it is now. The listed position is used only if that name is not unique on screen.
   */
          resolveRefTargets(commands                  )                   {
    return commands.map((command) => {
      if (command.type !== 'tap' || !command.target?.trim().startsWith('@')) return command;
      const node = this.axDiffTracker.resolveRef(command.target);
      if (!node) return command;
      const target = node.testId ?? node.label ?? node.text ?? command.target;
      return { ...command, ...resolveNodeTapPoint(node), target };
    });
  }

          buildInitialTurn(goal        , deviceId        )         {
    const opening = `Begin task now using mobile_act based on the live screen. Goal: ${goal}`;
    const warmAx = this.buildInitialWarmAxHint(deviceId);
    return warmAx ? `${opening}\n\nVisible UI controls:\n${warmAx}` : opening;
  }

          async fetchPostBatchAxDiff(
    driver              ,
    deviceId        ,
    signal             ,
    before                              = null,
  )                         {
    const platform = this.host.getPlatform?.() ?? null;
    const uiTreeCache = this.host.getUiTreeCache?.();
    if (!platform || !uiTreeCache || typeof driver.getRawUiTree !== 'function' || signal.aborted) {
      return null;
    }
    // The driver has never answered within the limit, so waiting would only delay the result.
    const fetchFloorMs = uiTreeCache.getLastFetchMs() ?? 0;
    if (fetchFloorMs > DUPLEX_AX_FETCH_TIMEOUT_MS) return null;

    const isActive = () => !signal.aborted && this.host.getStatus() === 'running';
    await sleep(Math.min(Math.max(this.postActionSettleMs, 160), 300));
    if (!isActive()) return null;

    let latest                     = null;
    const readTree = async () => {
      const joinsPendingRead =
        fetchFloorMs >= DUPLEX_AX_SLOW_DRIVER_MS && uiTreeCache.hasInFlight(platform, deviceId);
      if (!joinsPendingRead) uiTreeCache.clearKey(platform, deviceId);
      latest = await uiTreeCache.getCachedOrFetch(driver, platform, deviceId);
      return latest;
    };
    const nodes = await resolveWithin(
      before ? readTreeAfterChange(readTree, before, isActive) : readTree(),
      DUPLEX_AX_FETCH_TIMEOUT_MS + (before ? DUPLEX_AX_CHANGE_TIMEOUT_MS : 0),
      () => latest,
    );
    if (!nodes || nodes.length === 0 || signal.aborted) return null;
    return this.formatAxUpdate(nodes, platform, deviceId, 'duplex_piggyback');
  }

          formatAxUpdate(
    nodes             ,
    platform          ,
    deviceId        ,
    detail                                         ,
  )         {
    const axUpdate = this.axDiffTracker.update(nodes, { platform, deviceId });
    this.host.recordEvidence({
      kind: 'ax_update',
      detail,
      axKind: axUpdate.kind,
      axVersion: axUpdate.version,
      axNodes: axUpdate.nodeCount,
      axChanged: axUpdate.changedCount,
    });
    return axUpdate.text;
  }

          buildGeminiDuplexCallbacks(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )                        {
    return {
      onReady: () => {
        if (signal.aborted) return;
        if (this.host.getStatus() === 'connecting') {
          const config = this.host.getConfig();
          this.host.setStatus('running');
          this.host.emit({
            kind: 'log',
            at: new Date().toISOString(),
            level: 'info',
            message: `Gemini Live Duplex WebRTC connected (${config.model}).`,
          });
          const latest = this.host.getFrameBuffer()?.getLatest();
          if (latest && this.geminiDuplex?.sendFrame(latest)) {
            this.host.recordFrameSent(latest);
          }
          if (supportsLiveInteractionsTextTurns(config.model)) {
            this.geminiDuplex?.sendTextTurn(this.buildInitialTurn(goal, deviceId));
          } else if (isOpenAiLiveModel(config.model) && !this.duplexOptions?.spawnHelper) {
            const cuePcm = synthesizeOpenAiLiveStartCuePcm();
            if (cuePcm) {
              this.geminiDuplex?.sendSyntheticAudioPcm(cuePcm);
            }
          }
          this.host.warmUiTreeAsync(driver, deviceId);
        }
      },
      onStageTiming: (stage, ms, meta) => {
        if (signal.aborted) return;
        this.host.recordEvidence({
          kind: 'stage_timing',
          detail: stage,
          latencyMs: ms,
          ...(meta?.workerReused !== undefined ? { workerReused: meta.workerReused } : {}),
        });
        // Signaling takes seconds, so the tree fetched at start() is stale by now. Refresh it while
        // ICE and the DataChannel open, so onReady can attach it without waiting.
        const config = this.host.getConfig();
        if (
          stage === 'webrtcHttpMs' &&
          this.isAxPiggybackEnabled(config) &&
          supportsLiveInteractionsTextTurns(config.model)
        ) {
          this.connectRefreshAtMs = Date.now();
          this.host.warmUiTreeAsync(driver, deviceId, { force: true });
        }
      },
      onDcSummary: (summary) => {
        this.host.recordEvidence({
          kind: 'dc_diagnostics',
          detail: JSON.stringify(summary),
        });
      },
      onRtpStats: (rtp) => {
        if (signal.aborted) return;
        this.host.recordEvidence({
          kind: 'rtp_stats',
          packetsSent: rtp.packetsSent,
          bytesSent: rtp.bytesSent,
          framesSent: rtp.framesSent,
          framesEncoded: rtp.framesEncoded,
        });
      },
      onToolCall: async (callId, name, args, rttMs, turnGapMs) => {
        if (name !== 'mobile_act' || signal.aborted || this.host.getStatus() !== 'running') {
          this.host.recordEvidence({
            kind: 'tool_result',
            callId,
            toolName: name,
            ok: false,
            droppedReason: signal.aborted || this.host.getStatus() !== 'running' ? 'session_not_running' : 'unsupported_tool',
          });
          return { ok: false, dropped: true, reason: 'session_not_running' };
        }

        if (this.seenToolCallIds.has(callId)) {
          this.host.recordEvidence({
            kind: 'tool_result',
            callId,
            toolName: name,
            ok: true,
            skippedReason: 'duplicate_call_id',
          });
          return { ok: true, skipped: true, reason: 'duplicate_call_id' };
        }
        this.seenToolCallIds.add(callId);

        const enqueuedFrameSeq = this.host.getFrameBuffer()?.getLatest()?.seq ?? 0;
        this.host.recordEvidence({
          kind: 'tool_call',
          callId,
          toolName: name,
          frameSeq: enqueuedFrameSeq,
          ...(turnGapMs !== undefined ? { turnGapMs } : {}),
        });
        this.host.recordRtt(rttMs);
        if (turnGapMs !== undefined) this.host.recordTurnGap(turnGapMs);

        const config = this.host.getConfig();
        const parsed = parseSkyDiveCommands(JSON.stringify(args), config.maxActionsPerBatch ?? 2);
        this.host.setLastThought(parsed.thought || this.host.getLastThought());
        this.host.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs,
          thought: parsed.thought,
          commands: parsed.commands,
        });

        const shouldParkWarm = Boolean(
          this.activeWarmSessionKey &&
          this.activeWarmSessionIdleMs > 0 &&
          supportsLiveInteractionsTextTurns(config.model),
        );

        const treeBefore =
          this.isAxPiggybackEnabled(config) &&
          isOpenAiLiveModel(config.model) &&
          parsed.commands.some((c) => NAVIGATING_ACTIONS.has(c.type))
            ? await this.readTreeBeforeAction(driver, deviceId)
            : null;
        const commands = this.resolveRefTargets(parsed.commands);
        const execResults = await this.host.executeBatch(driver, deviceId, commands, {
          callId,
          enqueuedFrameSeq,
          verifyScreenChange: Boolean(config.verifyScreenChange ?? this.verifyScreenChange),
          deferDuplexComplete: true,
          parkWarmDuplex: shouldParkWarm,
        });
        const allOk = execResults.length > 0 && execResults.every((r) => r.ok);
        const doneResult = execResults.find((r) => r.type === 'done' && r.ok);
        const doneCmd = parsed.commands.find((c) => c.type === 'done');
        const doneReason =
          (doneCmd && doneCmd.type === 'done' ? doneCmd.reason : undefined) ||
          this.host.getLastThought() ||
          'Goal completed';
        const latestSeq = this.host.getFrameBuffer()?.getLatest()?.seq ?? enqueuedFrameSeq;
        let axDiff                = null;
        if (
          this.isAxPiggybackEnabled(config) &&
          shouldPiggybackAxAfterDuplexBatch(parsed.commands, execResults, config.model)
        ) {
          axDiff = await this.fetchPostBatchAxDiff(driver, deviceId, signal, treeBefore);
        }
        this.host.recordEvidence({
          kind: 'tool_result',
          callId,
          toolName: name,
          ok: allOk,
          frameSeq: latestSeq,
        });
        return {
          ok: allOk,
          executed: execResults,
          latestFrameSeq: latestSeq,
          monotonicUs: this.host.nextMonotonicUs(),
          ...(axDiff ? { axDiff } : {}),
          ...(doneResult && !shouldParkWarm ? { _duplexCompleteReason: doneReason } : {}),
        };
      },
      onComplete: (reason) => {
        if (signal.aborted) return;
        this.host.recordEvidence({
          kind: 'interaction_complete',
          detail: reason,
        });
        this.host.stopFrameBuffer();
        this.geminiDuplex = null;
        const st = this.host.getStatus();
        if (st === 'running' || st === 'connecting' || st === 'paused') {
          this.host.setLastThought(reason || this.host.getLastThought() || 'Goal completed');
          this.host.setStatus('completed');
        }
      },
      onError: (err) => {
        if (signal.aborted) return;
        this.host.stopFrameBuffer();
        this.geminiDuplex = null;
        this.invalidateWarmSession();
        this.host.setStatus('error', err.message);
      },
      onClose: (reason) => {
        if (signal.aborted) return;
        this.geminiDuplex = null;
        this.invalidateWarmSession();
        const st = this.host.getStatus();
        if (st === 'running' || st === 'connecting') {
          this.host.stopFrameBuffer();
          this.host.setStatus('error', `Gemini Live Duplex WebRTC closed: ${reason}`);
        }
      },
    };
  }

          reuseWarmGeminiDuplex(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )       {
    const parked = this.warmDuplexSession;
    this.warmDuplexSession = null;
    if (!parked) {
      this.startGeminiDuplex(driver, deviceId, goal, signal);
      return;
    }
    if (parked.idleTimer) {
      clearTimeout(parked.idleTimer);
    }
    const reused = parked.session;
    this.geminiDuplex = reused;
    reused.rebindCallbacks(this.buildGeminiDuplexCallbacks(driver, deviceId, goal, signal));
    this.host.recordEvidence({
      kind: 'stage_timing',
      detail: 'warmSessionReused',
      latencyMs: 0,
      workerReused: true,
      sessionReused: true,
    });
    this.host.setStatus('running');
    this.host.emit({
      kind: 'log',
      at: new Date().toISOString(),
      level: 'info',
      message: `Reused warm Gemini Live WebRTC session (${this.host.getConfig().model}).`,
    });
    const latest = this.host.getFrameBuffer()?.getLatest();
    if (latest && reused.sendFrame(latest, { urgent: true })) {
      this.host.recordFrameSent(latest);
    }
    reused.sendTextTurn(this.buildInitialTurn(goal, deviceId));
    this.host.warmUiTreeAsync(driver, deviceId);
  }

          startGeminiDuplex(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )       {
    this.geminiDuplex = new GeminiDuplexWebRtcSession(
      this.host.getConfig(),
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
}
