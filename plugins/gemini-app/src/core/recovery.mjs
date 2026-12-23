import fs from "node:fs";
import path from "node:path";
import { isPidAlive, TERMINAL_STATES } from "./store.mjs";
import { parseReceipt, parentHandoff, isFullSha } from "./prompt-builder.mjs";
import { runCheckoutGit } from "./git-command.mjs";
import { verifyWorkspaceResult } from "./git-sandbox.mjs";
import { taskAuthorized } from "./repository-access.mjs";
import { readRoundReceipt } from "./delivery.mjs";
import { idleTracker, settleIdleTurn } from "./settle.mjs";

// Compare the recorded scope before resolving any path from an old task.
// Neither the source nor the checkout is inspected when the root was revoked.
export function inScope(config, task) {
  if (!taskAuthorized(config, task)) return false;
  try {
    const expected = path.join(fs.realpathSync(config.workspacesDir), "repo-" + task.taskId);
    return fs.realpathSync(task.sourceRepo) === task.sourceRepo &&
      task.workspacePath === expected && fs.realpathSync(expected) === expected &&
      fs.lstatSync(path.join(expected, ".git")).isDirectory() &&
      task.branch === "gemini-task/" + task.taskId &&
      isFullSha(task.baseSha) && isFullSha(task.expectedParentSha);
  } catch { return false; }
}

export function receiptForTurn(task, receipt) {
  return receipt?.taskId === task.taskId && receipt.baseSha === task.expectedParentSha &&
    (!(receipt.handoff || receipt.answerOnly) || receipt.turn === task.turnCount);
}

export function checkDelivery(task, receipt) {
  if (!receiptForTurn(task, receipt)) return false;
  const result = verifyWorkspaceResult({
    workspacePath: task.workspacePath, baseSha: task.baseSha,
    expectedParentSha: task.expectedParentSha, expectedBranch: task.branch,
    taskId: task.taskId, receipt,
  });
  if (receipt.answerOnly) return receipt.commitSha === "" && result.checks.remoteFree &&
    result.checks.branchMatches && result.checks.workingTreeClean && result.headSha === task.expectedParentSha;
  if (result.verified) return true;
  // A blocked worker may deliberately leave uncommitted edits. Keep them.
  return !!receipt.handoff && receipt.commitSha === "" &&
    result.checks.remoteFree && result.checks.branchMatches && result.headSha === task.expectedParentSha;
}

// Receipts are untrusted evidence, not instructions. Cross-check the Git
// state before the token/revision guarded archive and lock release.
export function finishFromFile({config,store}, task, lock) {
  if (!task?.receiptFile || !["running","awaiting_approval"].includes(task.status) ||
      lock?.taskId !== task.taskId || !store.owns(lock) || !inScope(config,task)) return null;
  const receipt = readRoundReceipt(task);
  if (!receipt || !checkDelivery(task,receipt)) return null;
  const status = parentHandoff(task,receipt) ? "needs_parent" : "completed";
  const saved = store.archive(lock,task,"verified_file_receipt",{
    status, lastReceipt:receipt, receiptSource:"file", lastMismatch:null, lastApproval:null, lastError:null,
  });
  return saved ? status : null;
}

// A turn returned as stopped may still finish. Its receipt file counts as
// long as no new turn started, and passes the same checks as any other.
export function acceptLateReceipt({config,store}, task) {
  if (!task?.settled || task.status !== "needs_parent" || !inScope(config,task)) return task;
  const receipt = readRoundReceipt(task);
  if (!receipt || !checkDelivery(task,receipt)) return task;
  return store.transaction(() => {
    const latest = store.getTask(task.taskId);
    if (latest?.revision !== task.revision || store.readLock(task.taskId)) return latest ?? task;
    return store.saveTask({...task, settled:null, lastReceipt:receipt, receiptSource:"file",
      status:parentHandoff(task,receipt) ? "needs_parent" : "completed"});
  });
}

export async function recover(orchestrator, {task_id, action = "check"} = {}, watchToken) {
  const {store, config, driver} = orchestrator;
  if (!["check","archive"].includes(action) || (action === "archive" && !task_id)) {
    throw new Error("Archive requires the explicit active task_id.");
  }
  const lock = store.readLock(task_id);
  if (!lock && task_id && store.locks().length) return {status:"different_task",lock_released:false};
  if (!lock || (watchToken && lock.token !== watchToken)) return {status:"no_lock", lock_released:false};
  const id = lock.taskId;
  if (task_id !== undefined && task_id !== id) return {status:"different_task", lock_released:false};
  const task = store.getTask(id);
  const ownerAlive = isPidAlive(lock.pid);
  const report = (status, reason, released = false) => ({
    task_id:id, status, reason, owner_alive:ownerAlive, lock_released:released,
  });
  const changed = () => report("unchanged","task_or_lock_changed");
  const finish = (status, reason, fields = {}) =>
    store.archive(lock, task, reason, {status, ...fields}) ? report(status,reason,true) : changed();

  const old = Date.now() - Date.parse(lock.acquiredAt) >= store.staleLockGraceMs;
  const orphan = !ownerAlive && old;
  if (!task) {
    // No task record is insufficient evidence that the app stopped.
    if (!orphan) return report("busy","initializing");
  } else {
    if (task.taskId !== id) return report("user_review_required","invalid_task_record");
    if (TERMINAL_STATES.has(task.status)) {
      // Feedback takes the lock before replacing the previous terminal record.
      if (orphan && lock.operation === "feedback" &&
          Date.parse(task.updatedAt) < Date.parse(lock.acquiredAt)) {
        return finish(task.status,"interrupted_before_feedback");
      }
      return orphan && Date.parse(task.updatedAt) >= Date.parse(lock.acquiredAt)
        ? finish(task.status,"orphaned_terminal_lock") : report("busy","transition_in_progress");
    }
    if (!orphan && !["running","awaiting_approval"].includes(task.status)) {
      return report("busy","transition_in_progress");
    }
  }

  // The dispatch protocol does not start a helper before recording pending
  // review. A crash in preparation cannot leave an active Gemini conversation.
  if (orphan && (task?.status === "queued" || (task?.status === "dispatching" && task.preparedOnly === true))) {
    return finish("archived","interrupted_before_transfer");
  }
  const authorized = inScope(config,task);
  let offscreen = false;
  let dialogVisible = false;
  let reason = !task ? "missing_record" : "outside_authorized_scope";
  if (authorized) {
    try {
      const delivered = finishFromFile(orchestrator,task,lock);
      if (delivered) return report(delivered,"verified_file_receipt",true);
      const view = await driver.poll({taskId:id, workspacePath:task.workspacePath, autoAllowFolder:false,
        route:store.route(id), captureRoute:!store.route(id)});
      if (!store.owns(lock)) return changed();
      if (view.state === "awaiting_approval") {
        idleTracker(store).clear(id);
        return report("busy","approval_pending");
      }
      if (view.conversationMatched === true && view.folderMatched === true) {
        if (view.route) store.bind(id,view.route);
        if (view.state === "running" || view.stopButtonVisible) {
          idleTracker(store).clear(id);
          return report("busy","gemini_running");
        }
        if (view.state === "idle") {
          const receipt = parseReceipt(view.transcriptText) || task.lastReceipt;
          if (checkDelivery(task,receipt)) {
            const status = parentHandoff(task,receipt) ? "needs_parent" : "completed";
            return finish(status,"verified_receipt",{lastReceipt:receipt,receiptSource:"window",lastMismatch:null,lastApproval:null,lastError:null});
          }
          if (await settleIdleTurn(orchestrator,task,lock)) return report("needs_parent","idle_without_delivery",true);
          if (!store.owns(lock)) return changed();
          reason = "unverified_delivery";
        } else reason = "unknown_window_state";
      } else {
        offscreen = view.conversationMatched === false;
        reason = "unmatched_window";
      }
    } catch (err) {
      offscreen = err.code === "CONVERSATION_MISMATCH";
      dialogVisible = err.details?.dialogVisible === true;
      idleTracker(store).clear(id);
      reason = "probe_unavailable";
    }
    try {
      if (runCheckoutGit(["rev-parse","HEAD"],task.workspacePath) !== task.expectedParentSha) {
        reason = "unverified_commit";
      }
    } catch { reason = "workspace_unavailable"; }
  }
  if (dialogVisible && action !== "archive") return {
    ...report("user_review_required","gemini_dialog_open"), offscreen,
    next_step:"Ask the user to answer the dialog that is open in Gemini. Do not answer it for them or resend.",
  };
  if (action !== "archive" || !orphan) {
    if (offscreen && reason === "unverified_commit") return {
      ...report("pending_receipt",reason), offscreen:true,
      next_step:"Inspect gemini_result locally. Keep the lock and do not resend or accept an unverified commit."
    };
    return offscreen
      ? { ...report("user_review_required", reason), offscreen: true }
      : report("user_review_required", reason);
  }

  // A client flag can request the native prompt, never grant consent.
  if (!store.owns(lock) || isPidAlive(lock.pid)) return changed();
  const release = store.tryUI();
  if (!release) return report("busy","desktop_in_use");
  let answer;
  try { answer = await driver.reviewArchive({taskId:id,reason}); }
  finally { release(); }
  if (answer?.approved !== true) return report("kept","user_declined");
  if (!store.owns(lock) || isPidAlive(lock.pid)) return changed();
  if (authorized) {
    let view;
    try { view = await driver.poll({taskId:id,workspacePath:task.workspacePath,autoAllowFolder:false}); }
    catch { /* User explicitly reviewed the uncertain state. */ }
    if (view?.state === "running" || view?.stopButtonVisible || view?.state === "awaiting_approval") {
      return report("busy","activity_detected");
    }
  }
  return finish("archived","user_confirmed_inactive");
}
