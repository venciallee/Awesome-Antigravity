import crypto from "node:crypto";
import { assertRepoAllowed, clampInt } from "./config.mjs";
import { createIsolatedWorkspace, runGit, verifyWorkspaceResult } from "./git-sandbox.mjs";
import {
  buildDispatchPrompt,
  buildFeedbackPrompt,
  makeTaskMarker,
  parentHandoff,
  parseReceipt,
} from "./prompt-builder.mjs";
import { ACTIVE_STATES, TERMINAL_STATES } from "./store.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function generateTaskId() {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex");
  return `gt_${ts}_${rand}`;
}

export class TaskOrchestrator {
  constructor({ config, store, driver }) {
    this.config = config;
    this.store = store;
    this.driver = driver;
  }

  // Return the task ID immediately. Only the native dialog can authorize a send.
  startReview(task, lock, operation, promptText) {
    const pending = this.store.saveTask({...task, status:"waiting_user_approval"});
    const record = (status, fields = {}) => {
      if (this.store.readLock()?.token !== lock.token) return;
      this.store.saveTask({...pending, status, ...fields});
    };
    const execute = async () => {
      try {
        const response = await this.driver[operation]({
          taskId: task.taskId, sourceRepo: task.sourceRepo, workspacePath: task.workspacePath,
          promptText, autoAllowFolder: true,
          onAllowed: phase => phase === "folder"
            ? record("waiting_user_approval", {lastApproval:{reason:"check_gemini_folder_dialog"}})
            : record("dispatching"),
        });
        record(response.state === "awaiting_approval" ? "awaiting_approval" : "running", {
          autoApprovedFolderCount: task.autoApprovedFolderCount + Number(!!response.autoApprovedFolder),
          lastApproval: response.approval || null,
        });
      } catch (err) {
        try {
          record(err.code === "USER_DECLINED" ? "cancelled" : "failed", {
            lastError: {code: err.code || "TRANSFER_FAILED", message: err.message, retry: false},
          });
        } finally {
          this.store.releaseLock(task.taskId, lock.token);
        }
      }
    };
    void execute().catch(() => console.error("Could not persist transfer status. Inspect the task before retrying."));
    return {
      ...this.formatStatusSummary(pending),
      next_step: "Let the user answer the native Deny / Allow dialog. Never approve or resend for them. Use gemini_wait for the same task after their decision.",
    };
  }

  /**
   * Dispatch a new coding task into an isolated depth=1 git snapshot workspace.
   */
  async dispatch({ repo_path, prompt, base_ref = "HEAD" }) {
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      const err = new Error("prompt is required and must be a non-empty string.");
      err.code = "INVALID_PROMPT";
      throw err;
    }

    const sourceRepo = assertRepoAllowed(repo_path, this.config.allowedRepos);
    const taskId = generateTaskId();

    // Acquire global single-task lock BEFORE creating workspace or touching UI
    const lock = this.store.acquireLock(taskId);

    let task = null;
    try {
      const workspace = createIsolatedWorkspace({
        sourceRepo,
        baseRef: base_ref,
        taskId,
        workspacesDir: this.config.workspacesDir,
        authorName: this.config.gitAuthorName,
        authorEmail: this.config.gitAuthorEmail,
      });

      const marker = makeTaskMarker(taskId);
      const fullPrompt = buildDispatchPrompt({
        taskId,
        baseSha: workspace.baseSha,
        branch: workspace.branch,
        prompt,
      });

      task = this.store.saveTask({
        taskId,
        marker,
        status: "dispatching",
        sourceRepo: workspace.sourceRepo,
        workspacePath: workspace.workspacePath,
        branch: workspace.branch,
        baseRef: workspace.baseRef,
        baseSha: workspace.baseSha,
        expectedParentSha: workspace.baseSha,
        turnCount: 1,
        autoApprovedFolderCount: 0,
        lastApproval: null,
        lastReceipt: null,
        lastMismatch: null,
        lastError: null,
      });

      if (this.driver.requiresUserReview) return this.startReview(task, lock, "dispatch", fullPrompt);
      const dispatchRes = await this.driver.dispatch({
        taskId,
        sourceRepo,
        workspacePath: workspace.workspacePath,
        promptText: fullPrompt,
        autoAllowFolder: true,
      });

      const nextStatus =
        dispatchRes.state === "awaiting_approval" ? "awaiting_approval" : "running";
      task = this.store.saveTask({
        ...task,
        status: nextStatus,
        autoApprovedFolderCount:
          task.autoApprovedFolderCount + (dispatchRes.autoApprovedFolder ? 1 : 0),
        lastApproval: dispatchRes.approval || null,
      });

      return {
        task_id: task.taskId,
        status: task.status,
        marker: task.marker,
        workspace_path: task.workspacePath,
        branch: task.branch,
        base_sha: task.baseSha,
        auto_approved_folder: Boolean(dispatchRes.autoApprovedFolder),
        approval: task.lastApproval,
        next_step:
          task.status === "awaiting_approval"
            ? "Manual approval required in Gemini Mac before continuing."
            : "Call gemini_wait to monitor progress with a short timeout.",
      };
    } catch (err) {
      if (task) {
        this.store.saveTask({
          ...task,
          status: "failed",
          lastError: { code: err.code || "DISPATCH_FAILED", message: err.message },
        });
      }
      this.store.releaseLock(taskId, lock.token);
      throw err;
    }
  }

  /**
   * Read task status from local store (with optional single non-blocking probe).
   */
  async status({ task_id, probe = false } = {}) {
    const task = this.resolveTask(task_id);
    if (!task) {
      return {
        active_lock: this.store.readLock(),
        task: null,
        message: "No matching task found.",
      };
    }

    let current = task;
    // After manual folder approval the user may have sent the reviewed request
    // in Gemini. Recover a finished round only from its own matching receipt.
    // This path never types, approves a dialog or launches another task.
    if (task_id && probe === true && task.status === "failed" &&
        task.lastError?.code === "FOLDER_APPROVAL_REQUIRED" && !this.store.readLock()) {
      const view = await this.driver.poll({
        taskId: task.taskId, workspacePath: task.workspacePath, autoAllowFolder: false,
      });
      const receipt = parseReceipt(view.transcriptText);
      if (view.state === "idle" && view.conversationMatched && view.folderMatched &&
          receipt?.taskId === task.taskId && receipt.baseSha === task.expectedParentSha &&
          !this.store.readLock() && this.store.getTask(task_id)?.updatedAt === task.updatedAt) {
        current = this.store.saveTask({
          ...task, status: parentHandoff(task, receipt) ? "needs_parent" : "completed",
          lastReceipt: receipt, lastError: null, recoveredAfterFolderApproval: true,
        });
      }
    }
    if (probe && !TERMINAL_STATES.has(task.status) && task.status !== "cancelling") {
      current = await this.pollOnce(task);
    }

    return this.formatStatusSummary(current);
  }

  /**
   * Locally wait & monitor task progress with short timeout return to save client tokens.
   * Auto-approves ONLY exact-match folder access dialogs; pauses on all other approvals.
   */
  async wait({ task_id, timeout_ms, poll_interval_ms } = {}) {
    const task = this.resolveTask(task_id);
    if (!task) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No active task found."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (TERMINAL_STATES.has(task.status) || task.status === "cancelling") {
      return {
        ...this.formatStatusSummary(task),
        timed_out: false,
      };
    }

    const timeoutMs = clampInt(
      timeout_ms,
      this.config.defaultWaitMs,
      100,
      this.config.maxWaitMs
    );
    const pollIntervalMs = clampInt(
      poll_interval_ms,
      this.config.pollIntervalMs,
      20,
      30000
    );

    const deadline = Date.now() + timeoutMs;
    let current = task;

    while (true) {
      // Re-read persisted state before polling to respect concurrent cancel
      const freshBefore = this.store.getTask(current.taskId);
      if (!freshBefore || TERMINAL_STATES.has(freshBefore.status) || freshBefore.status === "cancelling") {
        return {
          ...this.formatStatusSummary(freshBefore || current),
          timed_out: false,
        };
      }

      current = await this.pollOnce(freshBefore);

      if (
        TERMINAL_STATES.has(current.status) ||
        current.status === "cancelling" ||
        current.status === "awaiting_approval"
      ) {
        return {
          ...this.formatStatusSummary(current),
          timed_out: false,
        };
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return {
          ...this.formatStatusSummary(current),
          timed_out: true,
          next_step: "Task is still running. Call gemini_wait again to continue monitoring.",
        };
      }

      await sleep(Math.min(pollIntervalMs, remaining));
    }
  }

  /**
   * Verify the isolated workspace git commit, parent SHA, branch, working tree, and receipt SHA.
   * Never merges into source repo and never pushes.
   */
  async result({ task_id } = {}) {
    const task = this.resolveTask(task_id);
    if (!task) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No active or recent task found."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    // File badges may render after the stop button disappears. Permit a
    // read-only retry for a missing receipt without reopening a completed task.
    let receipt = task.lastReceipt;
    if (!receipt && task.status === "completed") {
      try {
        const probe = await this.driver.poll({
          taskId: task.taskId, workspacePath: task.workspacePath, autoAllowFolder: false,
        });
        if (probe.state === "idle" && probe.conversationMatched && probe.folderMatched) {
          receipt = parseReceipt(probe.transcriptText);
        }
      } catch {
        // Verification below still reports the missing receipt.
      }
    }
    const verification = verifyWorkspaceResult({
      workspacePath: task.workspacePath,
      baseSha: task.baseSha,
      expectedParentSha: task.expectedParentSha,
      expectedBranch: task.branch,
      receipt: receipt || null,
      taskId: task.taskId,
    });

    const handoff = parentHandoff(task, receipt);
    if (task.status !== "completed" && task.status !== "needs_parent") {
      verification.verified = false;
      verification.warnings.push("Wait for the task to finish before accepting the result.");
    }
    const commitVerified = verification.verified;
    if (receipt?.handoff || task.status === "needs_parent") {
      verification.verified = false;
      verification.warnings.push("Parent review required. A local commit does not resolve the reported blocker.");
    }

    return {
      task_id: task.taskId,
      status: task.status,
      turn_count: task.turnCount,
      source_repo: task.sourceRepo,
      handoff,
      commit_verified: commitVerified,
      ...verification,
    };
  }

  /**
   * Send rework instructions to the EXISTING Gemini conversation.
   * Atomically acquires global lock (preventing concurrent duplicate feedback dispatches),
   * updates expectedParentSha to current HEAD, and verifies task marker + workspace folder.
   */
  async feedback({ task_id, feedback }) {
    if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
      const err = new Error("feedback is required and must be a non-empty string.");
      err.code = "INVALID_FEEDBACK";
      throw err;
    }

    const initialTask = this.resolveTask(task_id);
    if (!initialTask) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No task found to send feedback to."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (ACTIVE_STATES.has(initialTask.status)) {
      const err = new Error(
        `Task ${initialTask.taskId} is currently ${initialTask.status}. Wait for it to finish or cancel before sending feedback.`
      );
      err.code = "TASK_STILL_RUNNING";
      throw err;
    }

    // Unconditionally acquire the global lock atomically so concurrent feedback calls cannot race
    const lock = this.store.acquireLock(initialTask.taskId);

    try {
      // Re-read task after acquiring lock to ensure no concurrent state change occurred
      const task = this.store.getTask(initialTask.taskId);
      if (!task || ACTIVE_STATES.has(task.status)) {
        const err = new Error(
          `Task ${initialTask.taskId} is currently ${task?.status || "missing"}.`
        );
        err.code = "TASK_STILL_RUNNING";
        throw err;
      }

      const currentHead = runGit(["rev-parse", "HEAD"], task.workspacePath).trim();
      const promptText = buildFeedbackPrompt({
        turn: task.turnCount + 1,
        taskId: task.taskId,
        expectedParentSha: currentHead,
        branch: task.branch,
        feedback,
      });

      if (this.driver.requiresUserReview) {
        return this.startReview({
          ...task, expectedParentSha: currentHead, turnCount: task.turnCount + 1,
          lastApproval: null, lastReceipt: null, lastMismatch: null, lastError: null,
        }, lock, "feedback", promptText);
      }
      await this.driver.feedback({
        taskId: task.taskId,
        sourceRepo: task.sourceRepo,
        workspacePath: task.workspacePath,
        promptText,
      });

      const updated = this.store.saveTask({
        ...task,
        status: "running",
        expectedParentSha: currentHead,
        turnCount: (task.turnCount || 1) + 1,
        lastApproval: null,
        lastReceipt: null,
        lastMismatch: null,
        lastError: null,
      });

      return {
        task_id: updated.taskId,
        status: updated.status,
        turn_count: updated.turnCount,
        expected_parent_sha: updated.expectedParentSha,
        workspace_path: updated.workspacePath,
        branch: updated.branch,
        next_step: "Rework sent to existing conversation. Call gemini_wait to monitor.",
      };
    } catch (err) {
      this.store.releaseLock(initialTask.taskId, lock.token);
      throw err;
    }
  }

  /**
   * Cancel/stop the active task.
   * Marks task as `cancelling` while stopping (blocking concurrent wait resurrection).
   * Only marks `cancelled` and releases the global lock when stopping is explicitly confirmed.
   */
  async cancel({ task_id } = {}) {
    const task = this.resolveTask(task_id);
    if (!task) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No active task found to cancel."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (TERMINAL_STATES.has(task.status)) {
      // Another process may already have acquired the lock for feedback.
      const lockReleased = false;
      return {
        task_id: task.taskId,
        status: task.status,
        stopped_in_app: false,
        lock_released: lockReleased,
        workspace_path: task.workspacePath,
      };
    }

    if (["waiting_user_approval", "dispatching"].includes(task.status)) {
      throw Object.assign(new Error("Use Deny in the local dialog if still open. Check status before cancelling a running turn."), {code:"TRANSFER_IN_PROGRESS"});
    }
    const previousStatus = task.status;
    this.store.saveTask({
      ...task,
      status: "cancelling",
    });

    let cancelRes;
    try {
      cancelRes = await this.driver.cancel({
        taskId: task.taskId,
        workspacePath: task.workspacePath,
      });
    } catch (err) {
      // Stopping failed: restore non-terminal status and KEEP the global lock held
      this.store.saveTask({
        ...task,
        status: previousStatus,
        lastError: { code: err.code || "CANCEL_FAILED", message: err.message },
      });
      const wrapped = new Error(
        `Cancel did not confirm task stopped (${err.message}). Task remains ${previousStatus} and lock is still held.`
      );
      wrapped.code = "CANCEL_NOT_CONFIRMED";
      throw wrapped;
    }

    if (!cancelRes || cancelRes.ok === false || cancelRes.stopped !== true) {
      const reason = cancelRes?.reason || "stop_not_confirmed";
      this.store.saveTask({
        ...task,
        status: previousStatus,
        lastError: {
          code: "CANCEL_NOT_CONFIRMED",
          message: `Cancel did not confirm stop (${reason}).`,
        },
      });
      const err = new Error(
        `Cancel did not confirm task stopped (${reason}). Task remains ${previousStatus} and global lock is still held.`
      );
      err.code = "CANCEL_NOT_CONFIRMED";
      throw err;
    }

    const updated = this.store.saveTask({
      ...task,
      status: "cancelled",
      lastApproval: null,
      lastError: null,
    });
    const lockReleased = this.store.releaseLock(task.taskId);

    return {
      task_id: updated.taskId,
      status: updated.status,
      stopped_in_app: true,
      lock_released: lockReleased,
      workspace_path: updated.workspacePath,
    };
  }

  #probes = new Map();

  async pollOnce(task) {
    const key = task.taskId + ":" + task.turnCount;
    if (!this.#probes.has(key)) {
      this.#probes.set(key, this.probeWindow(task).finally(() => this.#probes.delete(key)));
    }
    return this.#probes.get(key);
  }

  async probeWindow(task) {
    const before = this.store.getTask(task.taskId) || task;
    if (before.status !== "running" && before.status !== "awaiting_approval") {
      return before;
    }

    const pollRes = await this.driver.poll({
      taskId: before.taskId,
      workspacePath: before.workspacePath,
      autoAllowFolder: true,
    });

    // Re-read persisted state AFTER async poll to prevent resurrecting cancelled/cancelling state
    const after = this.store.getTask(before.taskId);
    if (
      !after ||
      TERMINAL_STATES.has(after.status) ||
      after.status === "cancelling" ||
      after.turnCount !== before.turnCount
    ) {
      return after || before;
    }

    const autoApprovedInc = pollRes.autoApprovedFolder ? 1 : 0;
    const conversationMatched = pollRes.conversationMatched !== false;
    const folderMatched = pollRes.folderMatched !== false;
    const contextMatched = conversationMatched && folderMatched;

    // Persist ONLY the parsed receipt (never store full window conversation transcript)
    const parsedReceipt =
      contextMatched && typeof pollRes.transcriptText === "string"
        ? parseReceipt(pollRes.transcriptText)
        : null;
    // The window still shows the previous reply while a new turn runs.
    const belongsToTurn = receipt => receipt?.taskId === after.taskId &&
      receipt.baseSha === after.expectedParentSha &&
      (!receipt.handoff || receipt.turn === after.turnCount);
    const nextReceipt = [parsedReceipt, after.lastReceipt].find(belongsToTurn) ?? null;

    if (pollRes.state === "awaiting_approval") {
      return this.store.saveTask({
        ...after,
        status: "awaiting_approval",
        autoApprovedFolderCount: (after.autoApprovedFolderCount || 0) + autoApprovedInc,
        lastApproval: pollRes.approval || { reason: "manual_approval_required" },
        lastReceipt: nextReceipt,
        lastMismatch: contextMatched
          ? null
          : { conversationMatched, folderMatched },
      });
    }

    // Refuse to mark completed when active conversation or folder does not match this task
    if (pollRes.state === "idle" && !contextMatched) {
      return this.store.saveTask({
        ...after,
        status: "running",
        autoApprovedFolderCount: (after.autoApprovedFolderCount || 0) + autoApprovedInc,
        lastApproval: null,
        lastReceipt: after.lastReceipt || null,
        lastMismatch: {
          conversationMatched,
          folderMatched,
          reason: "poll_context_mismatch_not_completed",
        },
      });
    }

    if (pollRes.state === "idle" && contextMatched) {
      const updated = this.store.saveTask({
        ...after,
        status: parentHandoff(after, nextReceipt) ? "needs_parent" : "completed",
        autoApprovedFolderCount: (after.autoApprovedFolderCount || 0) + autoApprovedInc,
        lastApproval: null,
        lastReceipt: nextReceipt,
        lastMismatch: null,
      });
      this.store.releaseLock(after.taskId);
      return updated;
    }

    return this.store.saveTask({
      ...after,
      status: "running",
      autoApprovedFolderCount: (after.autoApprovedFolderCount || 0) + autoApprovedInc,
      lastApproval: null,
      lastReceipt: nextReceipt,
      lastMismatch: contextMatched
        ? null
        : { conversationMatched, folderMatched },
    });
  }

  resolveTask(taskId) {
    const task = this.lookupTask(taskId);
    if (task) assertRepoAllowed(task.sourceRepo, this.config.allowedRepos);
    return task;
  }

  lookupTask(taskId) {
    if (taskId) {
      return this.store.getTask(taskId);
    }
    const lock = this.store.readLock();
    if (lock?.taskId) {
      const lockedTask = this.store.getTask(lock.taskId);
      if (lockedTask) return lockedTask;
    }
    const all = this.store.listTasks();
    return all[0] || null;
  }

  formatStatusSummary(task) {
    return {
      handoff: task.status === "needs_parent" ? parentHandoff(task, task.lastReceipt) : null,
      task_id: task.taskId,
      status: task.status,
      turn_count: task.turnCount,
      workspace_path: task.workspacePath,
      branch: task.branch,
      base_sha: task.baseSha,
      expected_parent_sha: task.expectedParentSha,
      auto_approved_folder_count: task.autoApprovedFolderCount || 0,
      approval: task.lastApproval || null,
      mismatch: task.lastMismatch || null,
      last_error: task.lastError || null,
      updated_at: task.updatedAt,
    };
  }
}
