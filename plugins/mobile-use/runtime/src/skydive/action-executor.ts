import type { MobileDriver, Platform, RawUiNode } from '../drivers/types.ts';
import { sleep } from '../utils/exec.ts';
import { resolveNodeTapPoint, snapTapCoordinateToAxTree, type AxDiffTracker } from './ax-diff.ts';
import type { SkyDiveFrameBuffer } from './frame-buffer.ts';
import type {
  SkyDiveCommand,
  SkyDiveEvent,
  SkyDiveEvidenceEntry,
  SkyDiveSessionStatus,
  SkyDiveTransportMode,
} from './types.ts';
import type { UiTreeCache } from './ui-tree-cache.ts';

const DUPLICATE_TAP_RADIUS = 0.04;
const DUPLICATE_TAP_WINDOW_MS = 3000;
const STALE_ACTION_FRAME_LAG = 2;
const TYPE_AFTER_TAP_SETTLE_MS = 240;
const TAP_AFTER_TYPE_SETTLE_MS = 320;

export interface SemanticTapResolution {
  x: number;
  y: number;
  matchedBy: 'id' | 'exact_label' | 'substring_label';
}

export interface ActionExecutionResult {
  type: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
  skipped?: boolean;
  dropped?: boolean;
  beforeFrameSeq?: number;
  afterFrameSeq?: number;
  screenChanged?: boolean;
}

export interface ActionBatchGuard {
  tripped: boolean;
  reason?: string;
  onTrip?: (reason: string) => void;
}

export interface ActionBatchMeta {
  callId?: string;
  enqueuedFrameSeq?: number;
  verifyScreenChange?: boolean;
  deferDuplexComplete?: boolean;
  parkWarmDuplex?: boolean;
  batchTapPoints?: Map<string, { x: number; y: number }>;
  /** Shared fail-fast circuit breaker across streamed single-command dispatches in one model turn */
  batchGuard?: ActionBatchGuard;
}

export interface ActionExecutorHost {
  getRevision: () => number;
  /** Aborts when the revision ends. */
  getRevisionSignal: () => AbortSignal;
  getStatus: () => SkyDiveSessionStatus;
  getPlatform: () => Platform | null;
  getTransportMode: () => SkyDiveTransportMode;
  getLastThought: () => string | null;
  getMaxActions: () => number;
  getActionsExecuted: () => number;
  getFrameBuffer: () => SkyDiveFrameBuffer | null;
  getAxDiffTracker: () => AxDiffTracker;
  getUiTreeCache: () => UiTreeCache;
  nextMonotonicUs: () => string;
  recordEvidence: (entry: Omit<SkyDiveEvidenceEntry, 'monotonicUs' | 'at'>) => void;
  emit: (event: SkyDiveEvent) => void;
  recordActionStats: (latencyMs: number) => void;
  onMutatingAction: (driver: MobileDriver, deviceId: string, revision: number) => void;
  onDoneCommand: (reason: string, meta?: ActionBatchMeta) => void;
  onMaxActionsReached: (maxActions: number) => void;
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
  ): SemanticTapResolution => {
    const pt = resolveNodeTapPoint(node);
    return {
      x: pt.x,
      y: pt.y,
      matchedBy,
    };
  };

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

/**
 * Serialized device action executor handling tap deduplication, semantic UI target matching,
 * stable `@<ref>` lookup via AxDiffTracker, `live-webrtc` AX coordinate snapping, and optional
 * post-action screen-change verification.
 */
export class SkyDiveActionExecutor {
  private readonly host: ActionExecutorHost;
  private readonly postActionVerifyMs: number;
  private actionQueue: Promise<void> = Promise.resolve();
  /** Changes with every new run, so an action left over from the previous run cannot act on this one */
  private runId = 0;
  private lastTapGuard: { x: number; y: number; frameSeq: number; atMs: number } | null = null;
  private lastTapCompletedAtMs = 0;
  private lastTypeCompletedAtMs = 0;
  private recentExecSummary: string[] = [];

  constructor(host: ActionExecutorHost, options: { postActionVerifyMs?: number } = {}) {
    this.host = host;
    this.postActionVerifyMs = Math.max(0, options.postActionVerifyMs ?? 250);
  }

  reset(): void {
    this.runId += 1;
    this.lastTapGuard = null;
    this.lastTapCompletedAtMs = 0;
    this.lastTypeCompletedAtMs = 0;
    this.recentExecSummary = [];
  }

  getRecentSummary(): string[] {
    return this.recentExecSummary;
  }

  executeBatch(
    driver: MobileDriver,
    deviceId: string,
    commands: SkyDiveCommand[],
    meta?: ActionBatchMeta,
  ): Promise<ActionExecutionResult[]> {
    const revision = this.host.getRevision();
    const runId = this.runId;
    const result = this.actionQueue.then(() =>
      this.executeSerial(revision, runId, driver, deviceId, commands, meta),
    );
    this.actionQueue = result.then(() => {}, () => {});
    return result;
  }

  private isActiveRun(runId: number): boolean {
    const status = this.host.getStatus();
    return runId === this.runId && (status === 'running' || status === 'paused');
  }

  private async sleepUnlessInterrupted(ms: number, revision: number): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && revision === this.host.getRevision()) {
      await sleep(Math.min(50, deadline - Date.now()));
    }
  }

  private async waitForUpdatedFrame(
    beforeSeq: number,
    revision: number,
  ): Promise<{ afterFrameSeq: number; screenChanged: boolean }> {
    const deadline = Date.now() + this.postActionVerifyMs;
    while (
      Date.now() < deadline &&
      revision === this.host.getRevision() &&
      this.host.getStatus() === 'running'
    ) {
      const latest = this.host.getFrameBuffer()?.getLatest();
      if (latest && latest.seq > beforeSeq) {
        return {
          afterFrameSeq: latest.seq,
          screenChanged: latest.diffRatio >= 0.005,
        };
      }
      await sleep(20);
    }
    const latest = this.host.getFrameBuffer()?.getLatest();
    const afterSeq = latest?.seq ?? beforeSeq;
    return {
      afterFrameSeq: afterSeq,
      screenChanged: Boolean(latest && latest.seq > beforeSeq && latest.diffRatio >= 0.005),
    };
  }

  private async executeSerial(
    revision: number,
    runId: number,
    driver: MobileDriver,
    deviceId: string,
    commands: SkyDiveCommand[],
    meta?: ActionBatchMeta,
  ): Promise<ActionExecutionResult[]> {
    const batchTapPoints = meta?.batchTapPoints ?? new Map<string, { x: number; y: number }>();
    const results: ActionExecutionResult[] = [];
    const uiTreeCache = this.host.getUiTreeCache();
    const axDiffTracker = this.host.getAxDiffTracker();

    for (const cmd of commands) {
      if (meta?.batchGuard?.tripped) {
        this.host.recordEvidence({
          kind: 'action_end',
          callId: meta.callId,
          actionType: cmd.type,
          ok: false,
          droppedReason: 'batch_aborted',
        });
        results.push({
          type: cmd.type,
          ok: false,
          latencyMs: 0,
          dropped: true,
          error: meta.batchGuard.reason ?? 'prior_action_failed',
        });
        break;
      }

      if (revision !== this.host.getRevision() || this.host.getStatus() !== 'running') {
        this.host.recordEvidence({
          kind: 'action_end',
          callId: meta?.callId,
          actionType: cmd.type,
          ok: false,
          droppedReason: 'interrupted_by_revision',
        });
        results.push({ type: cmd.type, ok: false, latencyMs: 0, dropped: true, error: 'interrupted' });
        break;
      }

      const input = driver.withSignal?.(this.host.getRevisionSignal()) ?? driver;
      const currentFrame = this.host.getFrameBuffer()?.getLatest();
      const beforeFrameSeq = currentFrame?.seq ?? 0;

      // Drop stale actions queued against a superseded screen state
      if (
        meta?.enqueuedFrameSeq !== undefined &&
        meta.enqueuedFrameSeq > 0 &&
        cmd.type !== 'done' &&
        beforeFrameSeq - meta.enqueuedFrameSeq >= STALE_ACTION_FRAME_LAG
      ) {
        this.host.recordEvidence({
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
        this.host.recordEvidence({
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

      this.host.recordEvidence({
        kind: 'action_start',
        callId: meta?.callId,
        actionType: cmd.type,
        beforeFrameSeq,
      });

      try {
        if (cmd.type === 'done') {
          const doneReason = cmd.reason || this.host.getLastThought() || 'Goal completed';
          this.host.onDoneCommand(doneReason, meta);
          const monotonicUs = this.host.nextMonotonicUs();
          this.host.recordEvidence({
            kind: 'action_end',
            callId: meta?.callId,
            actionType: 'done',
            ok: true,
            latencyMs: 0,
            beforeFrameSeq,
          });
          this.host.emit({
            kind: 'exec',
            at: new Date().toISOString(),
            command: cmd,
            ok: true,
            latencyMs: 0,
            monotonicUs,
          });
          results.push({ type: 'done', ok: true, latencyMs: 0, beforeFrameSeq });
          if (meta?.batchGuard && !meta.batchGuard.tripped) {
            meta.batchGuard.tripped = true;
            meta.batchGuard.reason = 'done_reached';
            meta.batchGuard.onTrip?.('done_reached');
          }
          break;
        } else if (cmd.type === 'tap') {
          let tapPt: { x: number; y: number } | null = null;
          const platform = this.host.getPlatform();
          // When a tap immediately follows text input (e.g. batched tap+type+tap on a search sheet),
          // wait for dynamic filtering/autocomplete layout to settle and invalidate stale pre-type coordinates.
          if (this.lastTypeCompletedAtMs > 0) {
            const settledAtMs = this.lastTypeCompletedAtMs + TAP_AFTER_TYPE_SETTLE_MS;
            await sleep(Math.max(0, settledAtMs - Date.now()));
            this.lastTypeCompletedAtMs = 0;
            batchTapPoints.clear();
            if (!uiTreeCache.getCachedSince(platform, deviceId, settledAtMs)) {
              uiTreeCache.clearKey(platform, deviceId);
            }
          }
          if (cmd.target) {
            const normTarget = cmd.target.trim().toLowerCase();
            const reusedPoint = normTarget ? batchTapPoints.get(normTarget) : undefined;
            if (reusedPoint) {
              tapPt = reusedPoint;
            } else {
              // Resolve stable @<ref> directly against the latest authoritative AX map (~0ms).
              if (normTarget.startsWith('@')) {
                const axNode = axDiffTracker.resolveRef(normTarget);
                if (axNode) {
                  tapPt = resolveNodeTapPoint(axNode);
                  batchTapPoints.set(normTarget, tapPt);
                }
              }
              if (!tapPt) {
                try {
                  const uiNodes = await uiTreeCache.getCachedOrFetch(driver, platform, deviceId);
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
            // In live-webrtc, snap to nearest visible AX control (< 0.045) whenever falling back
            // to model-supplied (x, y) — including when semantic target lookup did not match.
            if (this.host.getTransportMode() === 'live-webrtc') {
              const cachedNodes = uiTreeCache.getCachedIfFresh(platform, deviceId);
              if (cachedNodes && cachedNodes.length > 0) {
                const snapped = snapTapCoordinateToAxTree(cachedNodes, tapPt);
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
            this.host.recordEvidence({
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
          await input.tapPoint(deviceId, tapPt);
          const tapDoneAt = Date.now();
          this.lastTapCompletedAtMs = tapDoneAt;
          this.lastTapGuard = { x: tapPt.x, y: tapPt.y, frameSeq: beforeFrameSeq, atMs: tapDoneAt };
        } else if (cmd.type === 'swipe') {
          await input.swipe(deviceId, {
            from: cmd.from,
            to: cmd.to,
            durationMs: cmd.durationMs ?? 180,
          });
        } else if (cmd.type === 'type') {
          if (this.lastTapCompletedAtMs > 0) {
            const elapsedSinceTap = Date.now() - this.lastTapCompletedAtMs;
            if (elapsedSinceTap < TYPE_AFTER_TAP_SETTLE_MS) {
              await sleep(TYPE_AFTER_TAP_SETTLE_MS - elapsedSinceTap);
            }
          }
          await input.typeText(deviceId, cmd.text, { submit: Boolean(cmd.submit) });
          this.lastTypeCompletedAtMs = Date.now();
          batchTapPoints.clear();
        } else if (cmd.type === 'key') {
          await input.pressKey(deviceId, cmd.key);
        } else if (cmd.type === 'wait') {
          await this.sleepUnlessInterrupted(cmd.ms ?? 250, revision);
          // Explicit wait between actions allows an intentional follow-up tap on the same target.
          this.lastTapGuard = null;
        }
      } catch (err) {
        ok = false;
        error = err instanceof Error ? err.message : String(err);
      }

      // Steering or a pause does not undo an action that already finished on the device, so it counts
      // like any other. A failed action, a wait that was cut short or an action of an earlier run does not.
      const interrupted = revision !== this.host.getRevision();
      if (interrupted && !(ok && cmd.type !== 'wait' && this.isActiveRun(runId))) {
        this.host.recordEvidence({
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

      if (!ok && meta?.batchGuard && !meta.batchGuard.tripped) {
        meta.batchGuard.tripped = true;
        meta.batchGuard.reason = error ?? 'action_failed';
        meta.batchGuard.onTrip?.(meta.batchGuard.reason);
      }

      const isMutatingAction =
        ok && (cmd.type === 'tap' || cmd.type === 'swipe' || cmd.type === 'type' || cmd.type === 'key' || cmd.type === 'wait');
      if (isMutatingAction) {
        this.host.onMutatingAction(driver, deviceId, this.host.getRevision());
      }

      let afterFrameSeq: number | undefined;
      let screenChanged: boolean | undefined;
      if (ok && meta?.verifyScreenChange && cmd.type !== 'wait' && this.postActionVerifyMs > 0) {
        const verified = await this.waitForUpdatedFrame(beforeFrameSeq, revision);
        afterFrameSeq = verified.afterFrameSeq;
        screenChanged = verified.screenChanged;
      }

      const latencyMs = Date.now() - t0;
      const monotonicUs = this.host.nextMonotonicUs();
      if (cmd.type !== 'wait') {
        this.host.recordActionStats(latencyMs);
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

      this.host.recordEvidence({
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

      if (this.host.getActionsExecuted() >= this.host.getMaxActions() && this.host.getStatus() === 'running') {
        this.host.onMaxActionsReached(this.host.getMaxActions());
        break;
      }
      if (this.recentExecSummary.length > 10) this.recentExecSummary.shift();

      this.host.emit({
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
