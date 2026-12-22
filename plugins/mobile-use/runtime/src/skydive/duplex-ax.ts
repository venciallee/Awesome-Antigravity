import type { RawUiNode } from '../drivers/types.ts';
import type { ActionExecutionResult } from './action-executor.ts';
import type { SkyDiveCommand } from './types.ts';

export const DUPLEX_AX_MAX_NODES = 20;
export const DUPLEX_AX_MAX_CHARS = 1400;
export const DUPLEX_AX_FETCH_TIMEOUT_MS = 1200;
/** Above this, a driver shells out per read (e.g. uiautomator) and cannot run two reads at once. */
export const DUPLEX_AX_SLOW_DRIVER_MS = 500;

/**
 * Decides whether a Live WebRTC `function_result` should piggyback a freshly fetched
 * compact `axDiff`. Smooth `tap`/`swipe`/`key` steps return immediately with 0 extra
 * tree latency; critical steps (`type`, failed actions, or unchanged screens) attach
 * fresh interactive controls so dynamic results/recovery never rely on video alone.
 */
export function shouldPiggybackAxAfterDuplexBatch(
  commands: readonly SkyDiveCommand[],
  execResults: readonly ActionExecutionResult[],
): boolean {
  if (execResults.some((r) => r.type === 'done' && r.ok)) {
    return false;
  }
  if (commands.some((c) => c.type === 'type')) {
    return true;
  }
  if (execResults.length === 0 || execResults.some((r) => !r.ok)) {
    return true;
  }
  if (execResults.some((r) => r.screenChanged === false)) {
    return true;
  }
  return false;
}

/** Settles with null when `promise` rejects or takes longer than `timeoutMs`. */
export async function resolveWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** False for the bare app root that iOS reports while one screen replaces another. */
export function hasVisibleControls(nodes: readonly RawUiNode[]): boolean {
  return nodes.some((n) => n.visible && n.interactive);
}
