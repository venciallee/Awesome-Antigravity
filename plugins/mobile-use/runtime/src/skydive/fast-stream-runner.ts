import { setTimeout as delay } from 'node:timers/promises';
import type { MobileDriver, Platform } from '../drivers/types.ts';
import { sleep } from '../utils/exec.ts';
import type { ActionBatchMeta, ActionExecutionResult } from './action-executor.ts';
import type { AxDiffTracker, AxDiffUpdateResult } from './ax-diff.ts';
import {
  buildAppendOnlyUserTurn,
  runFastStreamTurn,
  type FastStreamHistoryMessage,
  type FastStreamTurnOutput,
  type FastStreamUsage,
  type ModelTurnInput,
  type ModelTurnOutput,
} from './fast-stream-client.ts';
import type { SkyDiveFrameBuffer } from './frame-buffer.ts';
import type {
  CapturedFrame,
  SkyDiveCommand,
  SkyDiveConfig,
  SkyDiveEvent,
  SkyDiveEvidenceEntry,
  SkyDiveSessionStatus,
} from './types.ts';
import type { UiTreeCache } from './ui-tree-cache.ts';

export const MAX_APPEND_ONLY_HISTORY = 160;
export const MAX_APPEND_ONLY_CHARS = 180_000;
const FAST_STREAM_TRANSIENT_MAX_RETRIES = 2;
const FAST_STREAM_RETRY_BACKOFF_MS = [500, 1500] as const;

export function estimateHistoryChars(turnHistory: readonly FastStreamHistoryMessage[]): number {
  let total = 0;
  for (const msg of turnHistory) {
    total += msg.content.length;
  }
  return total;
}

/**
 * Decides when an append-only KV-cached segment should compact into a checkpointed seed pair
 * plus a fresh `[AX_KEYFRAME]`, guarding both turn count and character/token budget.
 */
export function shouldCompactAppendOnlyHistory(
  turnHistory: readonly FastStreamHistoryMessage[],
  maxMessages = MAX_APPEND_ONLY_HISTORY,
  maxChars = MAX_APPEND_ONLY_CHARS,
): boolean {
  return turnHistory.length >= maxMessages || estimateHistoryChars(turnHistory) >= maxChars;
}

/**
 * Folds an authoritative completed-action ledger into a compact 2-message append-only seed pair
 * so long-horizon runs (50-200+ turns) never lose step count or repeat finished work after compaction.
 */
export function compactTurnHistoryWithCheckpoint(
  completedSteps: readonly string[],
): FastStreamHistoryMessage[] {
  if (completedSteps.length === 0) return [];
  const total = completedSteps.length;
  let lines: string[];
  if (total <= 80) {
    lines = completedSteps.map((step, i) => `#${i + 1} ${step}`);
  } else {
    const head = completedSteps.slice(0, 10).map((step, i) => `#${i + 1} ${step}`);
    const tailStart = total - 60;
    const tail = completedSteps.slice(tailStart).map((step, i) => `#${tailStart + i + 1} ${step}`);
    lines = [...head, `... (${total - 70} earlier steps completed) ...`, ...tail];
  }
  return [
    {
      role: 'user',
      content: [
        `[PROGRESS_CHECKPOINT completed=${total}]`,
        `Already executed actions in order (DO NOT repeat completed steps; continue strictly from step ${total + 1}):`,
        ...lines,
      ].join('\n'),
    },
    {
      role: 'assistant',
      content: `Acknowledged. ${total} steps completed; continuing strictly from step ${total + 1}.`,
    },
  ];
}

export function isRetryableFastStreamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/\bHTTP\s+(?:429|500|502|503|504|529)\b/i.test(msg)) return true;
  if (
    /\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|EPIPE|UND_ERR_SOCKET|fetch failed|network error|socket hang up|timed out|request timeout)\b/i.test(
      msg,
    )
  ) {
    return true;
  }
  return false;
}

export interface FastStreamLoopHost {
  getConfig: () => SkyDiveConfig;
  getStatus: () => SkyDiveSessionStatus;
  getPlatform: () => Platform | null;
  getRevision: () => number;
  /** Aborts when the revision ends, so a reply that steering or a pause made obsolete can stop at once. */
  getRevisionSignal: () => AbortSignal;
  getLastRttMs: () => number | null;
  getHttpBurstSettleMs: () => number;
  getFrameBuffer: () => SkyDiveFrameBuffer | null;
  getUiTreeCache: () => UiTreeCache;
  getAxDiffTracker: () => AxDiffTracker;
  getFetchImpl: () => typeof fetch | undefined;
  getCustomTurnRunner: () =>
    | ((config: SkyDiveConfig, frame: CapturedFrame, goal: string) => Promise<ModelTurnOutput>)
    | undefined;
  getRecentExecSummary: () => string[];
  hasPendingSteers: () => boolean;
  drainPendingSteers: () => string[];
  isPostActionBurstDue: () => boolean;
  getPostActionCompletedAtMs: () => number;
  clearPostActionBurstDue: () => void;
  recordFrameSent: (frame: CapturedFrame, detail?: string) => void;
  recordRtt: (rttMs: number) => void;
  recordTtft: (frameSeq: number, ttftMs: number) => void;
  recordFirstAction: (frameSeq: number, actionType: string, firstActionMs: number) => void;
  recordAxUpdate: (frameSeq: number, axUpdate: AxDiffUpdateResult) => void;
  recordUsage: (frameSeq: number, usage: FastStreamUsage) => void;
  setLastThought: (thought: string | null) => void;
  getLastThought: () => string | null;
  emit: (event: SkyDiveEvent) => void;
  executeBatch: (
    driver: MobileDriver,
    deviceId: string,
    commands: SkyDiveCommand[],
    meta?: ActionBatchMeta,
  ) => Promise<ActionExecutionResult[]>;
  onError: (message: string) => void;
}

function formatHistoryCommandLine(c: SkyDiveCommand): string {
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
  // Every type is handled above, so TypeScript narrows `c` to never. Keep a readable fallback.
  return (c as SkyDiveCommand).type;
}

interface DispatchedAction {
  command: SkyDiveCommand;
  ledgerLabel: string;
  results: Promise<ActionExecutionResult[]>;
}

/**
 * Fast-Stream pipelined HTTP SSE control loop with append-only prefix KV cache history,
 * incremental `[AX_KEYFRAME]`/`[AX_DIFF]` updates, usage telemetry, and parallel post-action
 * UI tree refresh overlapping `httpBurstSettleMs`.
 */
export async function runFastStreamLoop(
  host: FastStreamLoopHost,
  driver: MobileDriver,
  deviceId: string,
  goal: string,
  signal: AbortSignal,
): Promise<void> {
  let lastSentSeq = 0;
  let lastModelAt = 0;
  const turnHistory: FastStreamHistoryMessage[] = [];
  const completedStepsLedger: string[] = [];
  let forceImageNextTurn = false;
  let lastErrorNote: string | undefined;
  /** A diff only makes sense to the model when the screen it builds on is in the history it receives. */
  let historyHasLatestScreen = false;
  /** Steering notes of turns that never made it into history, so the next turn has to repeat them. */
  let unrecordedSteers: string[] = [];
  let omitOptionalParams = false;

  const uiTreeCache = host.getUiTreeCache();
  const axDiffTracker = host.getAxDiffTracker();

  try {
    while (!signal.aborted && (host.getStatus() === 'running' || host.getStatus() === 'paused')) {
      if (host.getStatus() === 'paused') {
        await sleep(160);
        continue;
      }

      // Event-driven post-action burst wakeup: adaptively schedule background UI tree refresh
      // so slow drivers overlap 100% with httpBurstSettleMs while fast gRPC drivers land right after settle.
      let burstWake = false;
      if (host.isPostActionBurstDue()) {
        const rev = host.getRevision();
        const elapsedSinceAction = Date.now() - host.getPostActionCompletedAtMs();
        const remainingSettle = Math.max(0, host.getHttpBurstSettleMs() - elapsedSinceAction);
        uiTreeCache.triggerImmediateRefresh(
          driver,
          host.getPlatform(),
          deviceId,
          () => rev === host.getRevision() && host.getStatus() === 'running',
          remainingSettle,
        );
        if (remainingSettle > 0) {
          await sleep(remainingSettle);
        }
        if (signal.aborted || host.getStatus() !== 'running') continue;
        host.clearPostActionBurstDue();
        burstWake = true;
      }

      const frameBuffer = host.getFrameBuffer();
      const frame = burstWake
        ? (frameBuffer?.grabLatestSharedFrame() ?? (await frameBuffer?.captureNow()))
        : (frameBuffer?.getLatest() ?? (await frameBuffer?.captureNow()));
      if (!frame) {
        await sleep(150);
        continue;
      }

      const hasSteer = host.hasPendingSteers();
      const isFresh = frame.seq > lastSentSeq;
      const screenChanged = frame.diffRatio >= 0.015;
      const heartbeatDue = Date.now() - lastModelAt >= 1800;

      if (!burstWake && !hasSteer && (!isFresh || (!screenChanged && !heartbeatDue && lastSentSeq > 0))) {
        await sleep(90);
        continue;
      }

      lastSentSeq = frame.seq;
      lastModelAt = Date.now();
      host.recordFrameSent(frame, burstWake ? 'post_action_burst' : undefined);
      const revision = host.getRevision();
      unrecordedSteers = [...unrecordedSteers, ...host.drainPendingSteers()];

      const customTurnRunner = host.getCustomTurnRunner();
      if (customTurnRunner) {
        const turn = await customTurnRunner(host.getConfig(), frame, goal);
        if (signal.aborted) break;
        if (revision !== host.getRevision()) continue;
        host.recordRtt(turn.rttMs);
        host.setLastThought(turn.thought || host.getLastThought());
        host.emit({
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
        await host.executeBatch(driver, deviceId, turn.commands);
        continue;
      }

      // Gather compact visible UI elements from warm cache / in-flight post-action refresh
      // and emit incremental [AX_KEYFRAME] / [AX_DIFF] updates for append-only KV caching.
      let axUpdate: AxDiffUpdateResult | null = null;
      const shouldResetHistory = shouldCompactAppendOnlyHistory(turnHistory);
      const forceKeyframe = forceImageNextTurn || shouldResetHistory || !historyHasLatestScreen;
      const platform = host.getPlatform();
      if (typeof driver.getRawUiTree === 'function' && platform) {
        try {
          const rawNodes = await uiTreeCache.getCachedOrFetch(driver, platform, deviceId);
          if (rawNodes.length > 0) {
            axUpdate = axDiffTracker.update(rawNodes, { platform, deviceId, maxNodes: 40, forceKeyframe });
            historyHasLatestScreen = false;
            // If a fast persistent gRPC background refresh raced ahead of an OS page
            // transition and returned the pre-tap tree (0 changed nodes), re-fetch once now
            // that httpBurstSettleMs has elapsed so we do not waste a cloud turn on stale UI.
            if (burstWake && axUpdate.kind === 'diff' && axUpdate.changedCount === 0) {
              uiTreeCache.clearKey(platform, deviceId);
              const freshNodes = await uiTreeCache.getCachedOrFetch(driver, platform, deviceId);
              if (freshNodes.length > 0) {
                axUpdate = axDiffTracker.update(freshNodes, { platform, deviceId, maxNodes: 40, forceKeyframe });
              }
            }
            if (axUpdate.kind === 'keyframe' && shouldResetHistory) {
              const compacted = compactTurnHistoryWithCheckpoint(completedStepsLedger);
              turnHistory.splice(0, turnHistory.length, ...compacted);
            }
            host.recordAxUpdate(frame.seq, axUpdate);
          }
        } catch {
          // Fall back cleanly to pixel vision
        }
      }
      // Guarantee compaction also fires in pixel-only fallback runs when AX tree is unavailable.
      if (!axUpdate && shouldResetHistory) {
        const compacted = compactTurnHistoryWithCheckpoint(completedStepsLedger);
        turnHistory.splice(0, turnHistory.length, ...compacted);
        historyHasLatestScreen = false;
      }
      if (signal.aborted || revision !== host.getRevision()) continue;

      const dispatched: DispatchedAction[] = [];
      const batchTapPoints = new Map<string, { x: number; y: number }>();
      let firstActionRecorded = false;
      const turnStartedAtMs = Date.now();
      const turnAbort = new AbortController();
      let turnEnded = false;
      /** Model time up to the last action this turn allows. Anything the model adds is not needed. */
      let actionLimitReachedMs: number | null = null;
      let graceAbortTimer: ReturnType<typeof setTimeout> | null = null;
      const scheduleGraceAbort = (reason: string) => {
        if (turnEnded || turnAbort.signal.aborted || graceAbortTimer) return;
        // Brief grace window lets the trailing SSE usage + [DONE] chunk land cleanly
        // while still aborting runaway/hanging streams quickly.
        graceAbortTimer = setTimeout(() => {
          graceAbortTimer = null;
          if (!turnAbort.signal.aborted) {
            turnAbort.abort(new Error(`fast_stream_batch_trip:${reason}`));
          }
        }, 50);
        graceAbortTimer.unref?.();
      };
      const onSessionAbort = () => {
        if (turnAbort.signal.aborted) return;
        if (host.getStatus() === 'completed') {
          scheduleGraceAbort('done_reached');
          return;
        }
        turnAbort.abort(signal.reason);
      };
      if (signal.aborted) {
        turnAbort.abort(signal.reason);
      } else {
        signal.addEventListener('abort', onSessionAbort, { once: true });
      }
      const batchGuard = {
        tripped: false,
        reason: undefined as string | undefined,
        onTrip: (reason: string) => {
          if (turnAbort.signal.aborted) return;
          if (reason === 'done_reached') {
            scheduleGraceAbort(reason);
            return;
          }
          turnAbort.abort(new Error(`fast_stream_batch_trip:${reason}`));
        },
      };

      const revisionSignal = host.getRevisionSignal();
      const onInterrupt = () => turnAbort.abort(revisionSignal.reason);
      revisionSignal.addEventListener('abort', onInterrupt, { once: true });

      const config = host.getConfig();
      const maxActionsPerBatch = config.maxActionsPerBatch ?? 3;
      const turnInput: ModelTurnInput = {
        goal,
        frame,
        frameAgeMs: Math.max(0, Date.now() - frame.capturedAtMs),
        lastRttMs: host.getLastRttMs(),
        recentExecSummary: host.getRecentExecSummary(),
        steeringNotes: unrecordedSteers,
        maxActionsPerBatch,
        uiTreeLines: axUpdate?.lines ?? [],
        axBlock: axUpdate?.text,
        axNodeCount: axUpdate?.nodeCount,
        appendOnly: true,
        lastErrorNote,
        turnHistory,
        forceImage: forceImageNextTurn,
      };
      let turn: FastStreamTurnOutput | null = null;
      try {
        for (let attempt = 0; attempt <= FAST_STREAM_TRANSIENT_MAX_RETRIES; attempt++) {
          try {
            turn = await runFastStreamTurn(
              config,
              { ...turnInput, omitOptionalParams },
              {
                onOptionalParamsRejected: () => {
                  omitOptionalParams = true;
                },
                onFirstToken: (ttftMs) => {
                  if (signal.aborted || revision !== host.getRevision()) return;
                  host.recordTtft(frame.seq, ttftMs);
                },
                onThought: (thought) => {
                  if (signal.aborted || revision !== host.getRevision()) return;
                  if (thought) host.setLastThought(thought);
                },
                onCommand: (cmd, _index, elapsedMs) => {
                  if (
                    signal.aborted ||
                    batchGuard.tripped ||
                    revision !== host.getRevision() ||
                    host.getStatus() !== 'running'
                  ) {
                    return;
                  }
                  if (!firstActionRecorded) {
                    firstActionRecorded = true;
                    host.recordFirstAction(frame.seq, cmd.type, elapsedMs);
                  }
                  let ledgerLabel = formatHistoryCommandLine(cmd);
                  if (cmd.type === 'tap' && cmd.target?.startsWith('@')) {
                    const resolved = axDiffTracker.resolveRef(cmd.target);
                    const human = (resolved?.label || resolved?.text || resolved?.testId || '')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 32);
                    if (human) {
                      ledgerLabel = `tap ${cmd.target} ("${human}")`;
                    }
                  }
                  // Dispatch each streamed command immediately into the FIFO serial queue while subsequent
                  // lines are still arriving; batchGuard trips fail-fast if an earlier action fails or finishes.
                  dispatched.push({
                    command: cmd,
                    ledgerLabel,
                    results: host.executeBatch(driver, deviceId, [cmd], { batchTapPoints, batchGuard }),
                  });
                  if (dispatched.length >= maxActionsPerBatch) {
                    actionLimitReachedMs = elapsedMs;
                    // Stop reading once the actions finish. Until then the trailing usage can still arrive,
                    // and a reply that ends normally keeps its connection open for the next turn.
                    void Promise.allSettled(dispatched.map((d) => d.results)).then(() =>
                      scheduleGraceAbort('action_limit'),
                    );
                  }
                },
              },
              turnAbort.signal,
              host.getFetchImpl(),
            );
            break;
          } catch (turnErr) {
            if (signal.aborted) throw turnErr;
            if (revision !== host.getRevision()) break;
            if (batchGuard.tripped || actionLimitReachedMs !== null) {
              const elapsed = actionLimitReachedMs ?? Math.max(0, Date.now() - turnStartedAtMs);
              turn = {
                thought: host.getLastThought() ?? '',
                commands: dispatched.map((d) => d.command),
                rttMs: elapsed,
                ttftMs: null,
                firstActionMs: null,
                streamEndMs: elapsed,
                usedJsonFallback: false,
              };
              break;
            }
            const canRetry =
              dispatched.length === 0 &&
              attempt < FAST_STREAM_TRANSIENT_MAX_RETRIES &&
              isRetryableFastStreamError(turnErr);
            if (!canRetry) {
              throw turnErr;
            }
            const backoffMs = FAST_STREAM_RETRY_BACKOFF_MS[attempt] ?? 1500;
            // Steering or a pause cuts the wait short. The checks below decide what happens next.
            await delay(backoffMs, undefined, { signal: turnAbort.signal }).catch(() => {});
            if (signal.aborted) throw turnErr;
            if (revision !== host.getRevision()) break;
          }
        }
      } finally {
        turnEnded = true;
        if (graceAbortTimer) {
          clearTimeout(graceAbortTimer);
          graceAbortTimer = null;
        }
        revisionSignal.removeEventListener('abort', onInterrupt);
        signal.removeEventListener('abort', onSessionAbort);
      }

      if (turn?.usage && revision === host.getRevision()) {
        host.recordUsage(frame.seq, turn.usage);
      }

      if (signal.aborted) break;
      if (turn && revision === host.getRevision()) {
        host.recordRtt(turn.rttMs);
        host.setLastThought(turn.thought || host.getLastThought());
        host.emit({
          kind: 'model',
          at: new Date().toISOString(),
          rttMs: turn.rttMs,
          thought: turn.thought,
          commands: turn.commands,
        });
      }

      // An interrupted turn is recorded like any other: what already ran on the device has to stay in history.
      const settled = await Promise.all(dispatched.map((d) => d.results));
      const attempted = dispatched.flatMap(({ command, ledgerLabel }, index) => {
        const result = settled[index]?.[0];
        return result && !result.dropped ? [{ command, ledgerLabel, result }] : [];
      });
      if (attempted.length > 0) {
        const failed = attempted.filter((a) => !a.result.ok).map((a) => a.result);
        forceImageNextTurn = failed.length > 0;
        lastErrorNote =
          failed.length > 0 ? failed.map((r) => `${r.type}: ${r.error ?? 'failed'}`).join('; ') : undefined;
        completedStepsLedger.push(
          ...attempted.filter((a) => a.result.ok && a.command.type !== 'done').map((a) => a.ledgerLabel),
        );
        // Append-only: never mutate or shift earlier messages mid-sequence.
        turnHistory.push({ role: 'user', content: buildAppendOnlyUserTurn(turnInput) });
        turnHistory.push({
          role: 'assistant',
          content: attempted.map((a) => formatHistoryCommandLine(a.command)).join('\n'),
        });
        unrecordedSteers = [];
        if (axUpdate) historyHasLatestScreen = true;
        // Schedule adaptive background UI tree refresh while animation settles
        // (only when session is still running after the batch).
        if (host.getStatus() === 'running' && host.isPostActionBurstDue()) {
          const rev = host.getRevision();
          const elapsedSinceAction = Date.now() - host.getPostActionCompletedAtMs();
          const remainingSettle = Math.max(0, host.getHttpBurstSettleMs() - elapsedSinceAction);
          uiTreeCache.triggerImmediateRefresh(
            driver,
            host.getPlatform(),
            deviceId,
            () => rev === host.getRevision() && host.getStatus() === 'running',
            remainingSettle,
          );
        }
      } else if (turn?.commands.length === 0 && revision === host.getRevision()) {
        forceImageNextTurn = true;
        lastErrorNote = 'No actionable command returned.';
        await sleep(220);
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    host.onError(err instanceof Error ? err.message : String(err));
  }
}
