import {workspaceActivityAt} from "./activity.mjs";
import {runCheckoutGit} from "./git-command.mjs";
import {verifyWorkspaceResult} from "./git-sandbox.mjs";
import {cleanReport, parentHandoff, parseReceipt} from "./prompt-builder.mjs";

const NEXT_STEP = {
  no_delivery: "Gemini stopped without a commit or receipt. Read worker_report for a question or refusal, then answer it with gemini_feedback.",
  unverified_delivery: "Gemini stopped and left changes without a matching receipt. Review the checkout and its diff yourself before using anything, then use gemini_feedback for the rest.",
};

// Why the parent has to act: a category reported by the worker, or our own
// observation that the turn ended without a delivery.
export function taskHandoff(task, receipt = task.lastReceipt) {
  const reported = parentHandoff(task, receipt);
  if (reported) return reported;
  const reason = task.settled?.turn === task.turnCount ? task.settled.reason : null;
  return reason ? {reason, next_step:NEXT_STEP[reason]} : null;
}

// One tracker per process. A turn counts as stopped only when the window was
// seen idle at both ends of the settle time and no file changed in between.
class IdleTracker {
  #seen = new Map();

  observe(task, settleMs) {
    const activity = workspaceActivityAt(task.workspacePath);
    const last = this.#seen.get(task.taskId);
    if (last?.turn !== task.turnCount || last.activity !== activity) {
      this.#seen.set(task.taskId, {turn:task.turnCount, activity, since:Date.now()});
      return false;
    }
    return Date.now() - last.since >= settleMs;
  }

  clear(taskId) { this.#seen.delete(taskId); }
}

const trackers = new WeakMap();
export function idleTracker(store) {
  if (!trackers.has(store)) trackers.set(store, new IdleTracker());
  return trackers.get(store);
}

export const isIdleView = view => view?.state === "idle" && view.conversationMatched === true &&
  view.folderMatched === true && !view.stopButtonVisible;

// Hand a stopped turn back to the parent instead of reporting it as running
// forever. This never marks work as verified: a receipt still decides that.
export async function settleIdleTurn({config, store, driver}, task, lock) {
  const tracker = idleTracker(store);
  if (!tracker.observe(task, config.settleIdleMs)) return false;
  const view = await driver.poll({
    taskId:task.taskId, workspacePath:task.workspacePath, route:store.route(task.taskId),
    autoAllowFolder:false, captureRoute:false, includeReply:true,
  });
  if (!isIdleView(view)) { tracker.clear(task.taskId); return false; }
  const {headSha, uncommittedChanges} = verifyWorkspaceResult({...task, expectedBranch:task.branch, receipt:null});
  const changed = headSha !== task.expectedParentSha || uncommittedChanges.length > 0;
  const report = cleanReport(view.replyTail);
  const receipt = parseReceipt(view.transcriptText);
  const settled = store.archive(lock, task, "idle_without_delivery", {
    status:"needs_parent", receiptSource:null, lastMismatch:null, lastApproval:null, lastError:null,
    lastReceipt:receipt?.taskId === task.taskId && receipt.baseSha === task.expectedParentSha ? receipt : null,
    settled:{turn:task.turnCount, reason:changed ? "unverified_delivery" : "no_delivery", ...(report ? {report} : {})},
  });
  if (settled) tracker.clear(task.taskId);
  return settled;
}

export function candidateHead(task) {
  const head = runCheckoutGit(["rev-parse","HEAD"], task.workspacePath);
  return head === task.expectedParentSha ? null : head;
}
