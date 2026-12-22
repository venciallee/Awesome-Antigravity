                                                     
import { sleep } from '../utils/exec.js';
                                                                  
import { isOpenAiLiveModel,                     } from './types.js';

export const DUPLEX_AX_MAX_NODES = 20;
export const DUPLEX_AX_MAX_CHARS = 1400;
export const DUPLEX_AX_FETCH_TIMEOUT_MS = 1200;
/** Above this, a driver shells out per read (e.g. uiautomator) and cannot run two reads at once. */
export const DUPLEX_AX_SLOW_DRIVER_MS = 500;
export const DUPLEX_AX_CHANGE_TIMEOUT_MS = 1000;
const DUPLEX_AX_CHANGE_POLL_MS = 80;
export const NAVIGATING_ACTIONS = new Set                        (['tap', 'swipe', 'key']);

/**
 * Decides whether a Live WebRTC `function_result` should piggyback a freshly fetched
 * compact `axDiff`. Smooth `tap`/`swipe`/`key` steps return immediately with 0 extra
 * tree latency; critical steps (`type`, failed actions, or unchanged screens) attach
 * fresh interactive controls so dynamic results/recovery never rely on video alone.
 *
 * GPT-Live always gets the fresh controls: its delegated backend needs seconds per turn and, when
 * a result does not show the new screen, spends one more turn on `wait` after nearly every tap.
 */
export function shouldPiggybackAxAfterDuplexBatch(
  commands                           ,
  execResults                                  ,
  model         ,
)          {
  if (execResults.some((r) => r.type === 'done' && r.ok)) {
    return false;
  }
  if (isOpenAiLiveModel(model)) {
    return true;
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

/** Settles with `fallback()` when `promise` rejects or takes longer than `timeoutMs`. */
export async function resolveWithin   (promise            , timeoutMs        , fallback                )                    {
  let timer                                           ;
  const timeout = new Promise          ((resolve) => {
    timer = setTimeout(() => resolve(fallback()), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise.catch(fallback), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function uiTreeSignature(nodes                      )         {
  return JSON.stringify(
    nodes
      .filter((n) => n.visible)
      .map((n) => [n.role, n.label, n.text, n.testId, n.bounds.x.toFixed(2), n.bounds.y.toFixed(2)]),
  );
}

/**
 * Polls until the tree differs from `before` and two reads in a row agree, so the model is shown
 * the screen an action led to instead of the one it is leaving. Returns the latest read when
 * nothing changes within the limit, because an action without a visible effect is news as well.
 */
export async function readTreeAfterChange(
  readTree                            ,
  before                      ,
  isActive               ,
  timeoutMs = DUPLEX_AX_CHANGE_TIMEOUT_MS,
)                       {
  const beforeSignature = uiTreeSignature(before);
  const deadline = Date.now() + timeoutMs;
  let nodes = await readTree();
  let signature = uiTreeSignature(nodes);
  let settled = false;
  while (!settled && Date.now() < deadline) {
    await sleep(DUPLEX_AX_CHANGE_POLL_MS);
    if (!isActive()) break;
    const latest = await readTree().catch(() => null);
    if (!latest) continue;
    const next = uiTreeSignature(latest);
    settled = next !== beforeSignature && next === signature;
    nodes = latest;
    signature = next;
  }
  return nodes;
}
