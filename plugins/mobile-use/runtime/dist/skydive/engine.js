                                                             
                                                                  
import { sleep } from '../utils/exec.js';
import { SkyDiveFrameBuffer } from './frame-buffer.js';
import {
  GeminiLiveSession,
  parseSkyDiveCommands,
  runOpenAiCompatibleTurn,
                       
} from './providers.js';
import {
  formatSkyDiveGoalWithPlan,
  sanitizeSkyDiveConfig,
                     
                      
                     
                    
                              
                            
                    
                       
} from './types.js';

                                       
                           
                           
                                                  
                                                                                                             
 

const MAX_RECENT_EVENTS = 60;

export class SkyDiveEngine {
                   drivers                 ;
                   fetchImpl               ;
                   customTurnRunner                                           ;
                   listeners = new Set                               ();

          sessionId                = null;
          status                       = 'idle';
          platform                  = null;
          deviceId                = null;
          goal = '';
          config                = sanitizeSkyDiveConfig();
          lastThought                = null;
          lastError                = null;
          recentEvents                 = [];
          recentExecSummary           = [];
          pendingSteers           = [];

          frameBuffer                            = null;
          geminiLive                           = null;
          revision = 0;
          actionQueue                = Promise.resolve();
          abortController                         = null;
          loopPromise                       = null;
          maxActions = 30;
          timeoutHandle                                       = null;

          rttSum = 0;
          rttCount = 0;
          execSum = 0;
          execCount = 0;
          stats               = this.freshStats();

  constructor(options                       = {}) {
    this.drivers = options.drivers;
    this.fetchImpl = options.fetchImpl;
    this.customTurnRunner = options.customTurnRunner;
  }

          freshStats()               {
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
      effectiveFps: 0,
      startedAt: null,
    };
  }

  subscribe(listener                               )             {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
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

  getSnapshot()                         {
    return {
      sessionId: this.sessionId,
      status: this.status,
      platform: this.platform,
      deviceId: this.deviceId,
      goal: this.goal,
      provider: this.config.provider,
      model: this.config.model,
      lastThought: this.lastThought,
      lastError: this.lastError,
      stats: { ...this.stats },
      recentEvents: [...this.recentEvents],
    };
  }

  async start(params   
                       
                     
                 
                                   
                     )                                  {
    this.stop();

    if (!this.drivers) {
      throw new Error('Mobile device drivers are unavailable in this hub instance.');
    }
    const goal = params.goal.trim();
    if (!goal) {
      throw new Error('SkyDive requires a non-empty task goal.');
    }

    this.config = sanitizeSkyDiveConfig(params.config);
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
    this.recentExecSummary = [];
    this.pendingSteers = [];
    this.stats = this.freshStats();
    this.stats.startedAt = new Date().toISOString();
    this.abortController = new AbortController();

    const driver = this.drivers.get(params.platform);
    const startedMs = Date.now();
    this.setStatus('connecting');

    const sessionSignal = this.abortController.signal;
    this.frameBuffer = new SkyDiveFrameBuffer({
      driver,
      platform: params.platform,
      deviceId: params.deviceId,
      fps: this.config.fps ?? 2,
      onFrame: (frame) => {
        if (sessionSignal.aborted) return;
        this.stats.framesObserved += 1;
        const elapsedSec = Math.max(0.5, (Date.now() - startedMs) / 1000);
        this.stats.effectiveFps = Math.round((this.stats.framesObserved / elapsedSec) * 10) / 10;

        let sent = false;
        if (this.config.provider === 'gemini-live' && this.status === 'running' && this.geminiLive) {
          if (frame.seq === 1 || frame.diffRatio >= 0.015 || frame.seq % 4 === 0) {
            sent = this.geminiLive.sendFrame(frame);
            if (sent) this.stats.framesSent += 1;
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
        this.setStatus('error', `SkyDive timed out after ${timeoutSec}s.`);
      }
    }, timeoutSec * 1000);

    if (this.config.provider === 'gemini-live') {
      this.startGeminiLive(driver, params.deviceId, effectiveGoal);
    } else {
      this.setStatus('running');
      this.loopPromise = this.runPipelinedHttpLoop(driver, params.deviceId, effectiveGoal, this.abortController.signal);
    }

    return this.getSnapshot();
  }

  steer(text        )          {
    const clean = text.trim();
    if (!clean || (this.status !== 'running' && this.status !== 'paused')) return false;
    this.revision++;
    this.emit({ kind: 'steer', at: new Date().toISOString(), text: clean });
    if (this.config.provider === 'gemini-live' && this.geminiLive) {
      this.geminiLive.sendText(`Live user steering: ${clean}`);
    } else {
      this.pendingSteers.push(clean);
    }
    if (this.status === 'paused') {
      this.resume();
    }
    return true;
  }

  pause(reason         )                         {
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

  resume()                         {
    if (this.status === 'paused') {
      this.frameBuffer?.setPaused(false);
      this.setStatus('running');
    }
    return this.getSnapshot();
  }

          clearTimers()       {
    if (this.timeoutHandle) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
  }

  stop()                         {
    this.revision++;
    this.clearTimers();
    this.abortController?.abort();
    this.abortController = null;
    this.frameBuffer?.stop();
    this.frameBuffer = null;
    this.geminiLive?.close();
    this.geminiLive = null;
    this.loopPromise = null;
    if (this.status !== 'idle' && this.status !== 'completed') {
      this.setStatus('idle');
    }
    return this.getSnapshot();
  }

          setStatus(next                      , error         )       {
    if (next === 'completed' || next === 'error' || next === 'idle') {
      this.clearTimers();
      this.abortController?.abort();
    }
    this.status = next;
    if (error !== undefined) this.lastError = error;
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

          startGeminiLive(driver              , deviceId        , goal        )       {
    const signal = this.abortController .signal;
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
      onToolCall: async (_callId, name, args, rttMs) => {
        if (name !== 'mobile_act' || signal.aborted || this.status !== 'running') return { ok: false };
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
        const execResults = await this.executeBatch(driver, deviceId, parsed.commands);
        return {
          ok: execResults.length > 0 && execResults.length === parsed.commands.length && execResults.every((r) => r.ok),
          executed: execResults,
          monotonicUs: String(process.hrtime.bigint() / 1000n),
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

          async runPipelinedHttpLoop(
    driver              ,
    deviceId        ,
    goal        ,
    signal             ,
  )                {
    let lastSentSeq = 0;
    let lastModelAt = 0;

    try {
      while (!signal.aborted && (this.status === 'running' || this.status === 'paused')) {
        if (this.status === 'paused') {
          await sleep(160);
          continue;
        }

        const frame = this.frameBuffer?.getLatest() ?? (await this.frameBuffer?.captureNow());
        if (!frame) {
          await sleep(150);
          continue;
        }

        const hasSteer = this.pendingSteers.length > 0;
        const isFresh = frame.seq > lastSentSeq;
        const screenChanged = frame.diffRatio >= 0.015;
        const heartbeatDue = Date.now() - lastModelAt >= 1800;

        if (!hasSteer && (!isFresh || (!screenChanged && !heartbeatDue && lastSentSeq > 0))) {
          await sleep(90);
          continue;
        }

        lastSentSeq = frame.seq;
        lastModelAt = Date.now();
        this.stats.framesSent += 1;
        const revision = this.revision;
        const steers = this.pendingSteers.splice(0, this.pendingSteers.length);

        const turn = this.customTurnRunner
          ? await this.customTurnRunner(this.config, frame, goal)
          : await runOpenAiCompatibleTurn(
              this.config,
              {
                goal,
                frame,
                frameAgeMs: Math.max(0, Date.now() - frame.capturedAtMs),
                lastRttMs: this.stats.lastRttMs,
                recentExecSummary: this.recentExecSummary,
                steeringNotes: steers,
                maxActionsPerBatch: this.config.maxActionsPerBatch ?? 2,
              },
              signal,
              this.fetchImpl,
            );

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
      }
    } catch (err) {
      if (signal.aborted) return;
      this.frameBuffer?.stop();
      this.setStatus('error', err instanceof Error ? err.message : String(err));
    }
  }

          executeBatch(driver              , deviceId        , commands                  ) {
    const revision = this.revision;
    const result = this.actionQueue.then(() => this.executeSerial(revision, driver, deviceId, commands));
    this.actionQueue = result.then(() => {}, () => {});
    return result;
  }

          async executeSerial(
    revision        ,
    driver              ,
    deviceId        ,
    commands                  ,
  )                                                                                   {
    const results                                                                          = [];

    for (const cmd of commands) {
      if (revision !== this.revision || this.status !== 'running') break;
      const t0 = Date.now();
      let ok = true;
      let error                    ;

      try {
        if (cmd.type === 'done') {
          this.frameBuffer?.stop();
          this.geminiLive?.close();
          this.lastThought = cmd.reason || this.lastThought || 'Goal completed';
          this.setStatus('completed');
          this.emit({
            kind: 'exec',
            at: new Date().toISOString(),
            command: cmd,
            ok: true,
            latencyMs: 0,
            monotonicUs: String(process.hrtime.bigint() / 1000n),
          });
          results.push({ type: 'done', ok: true, latencyMs: 0 });
          break;
        } else if (cmd.type === 'tap') {
          await driver.tapPoint(deviceId, { x: cmd.x, y: cmd.y });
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
        }
      } catch (err) {
        ok = false;
        error = err instanceof Error ? err.message : String(err);
      }

      if (revision !== this.revision) break;
      const latencyMs = Date.now() - t0;
      const monotonicUs = String(process.hrtime.bigint() / 1000n);
      if (cmd.type !== 'wait') {
        this.stats.actionsExecuted += 1;
        this.stats.lastExecMs = latencyMs;
        this.execSum += latencyMs;
        this.execCount += 1;
        this.stats.avgExecMs = Math.round(this.execSum / this.execCount);
      }

      const summary = `${cmd.type}${cmd.type === 'tap' ? `(${cmd.x.toFixed(2)},${cmd.y.toFixed(2)})` : ''} -> ${ok ? `ok ${latencyMs}ms` : `err: ${error}`}`;
      this.recentExecSummary.push(summary);

      if (this.stats.actionsExecuted >= this.maxActions && this.status === 'running') {
        this.abortController?.abort();
        this.frameBuffer?.stop();
        this.geminiLive?.close();
        this.setStatus('error', `Reached maxActions limit (${this.maxActions}) before stop condition was met.`);
        break;
      }
      if (this.recentExecSummary.length > 10) this.recentExecSummary.shift();

      this.emit({
        kind: 'exec',
        at: new Date().toISOString(),
        command: cmd,
        ok,
        latencyMs,
        monotonicUs,
        error,
      });
      results.push({ type: cmd.type, ok, latencyMs, error });
      if (!ok) break;
    }

    return results;
  }
}
