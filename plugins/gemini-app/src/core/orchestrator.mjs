import fs from "node:fs";
import path from "node:path";
import { recover, receiptForTurn, checkDelivery, inScope, finishFromFile } from "./recovery.mjs";
import { prepareRound } from "./delivery.mjs";
import crypto from "node:crypto";
import { clampInt, createCapacityError } from "./config.mjs";
import { RepositoryAccess, taskAuthorized } from "./repository-access.mjs";
import { createIsolatedWorkspace, runGit, scanSnapshot, verifyWorkspaceResult } from "./git-sandbox.mjs";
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

function formatDesktopReadinessError(err) {
  const code = err?.code || "HELPER_ERROR";
  if (code === "AX_PERMISSION_DENIED") {
    const remediation = {
      reason: "macOS Accessibility permission is required for the launching host app to inspect the Gemini Mac window and show the native transfer approval dialog.",
      settings_pane_en: "System Settings > Privacy & Security > Accessibility",
      settings_pane_zh: "系统设置 > 隐私与安全 > 设备控制和数据访问（旧版 macOS 为「辅助功能」）",
      open_settings_command: 'open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"',
      steps: [
        "Open Privacy & Security > Accessibility (macOS 26/27 Chinese: 隐私与安全 > 设备控制和数据访问).",
        "Enable the launching host app (for example, Antigravity, Codex, Claude Code, or your terminal).",
        "Restart the host app or reconnect the gemini-app MCP server so the new permission takes effect, then retry.",
      ],
    };
    const wrapped = new Error(
      "macOS Accessibility permission is missing for the launching host app. No approval dialog was shown and nothing was sent. " +
      "Enable the host app in System Settings > Privacy & Security > Accessibility " +
      "(macOS 26/27 Chinese: 系统设置 > 隐私与安全 > 设备控制和数据访问), restart the host app, then retry."
    );
    wrapped.code = "AX_PERMISSION_DENIED";
    wrapped.remediation = remediation;
    return wrapped;
  }
  if (code === "GEMINI_APP_NOT_RUNNING") {
    const wrapped = new Error(
      "Gemini Mac app is not running. Open and sign in to Gemini.app locally, then retry."
    );
    wrapped.code = "GEMINI_APP_NOT_RUNNING";
    wrapped.remediation = {
      reason: "Gemini Mac app must be running and signed in before a task or follow-up can be delivered.",
      steps: [
        "Open Gemini.app from Applications and confirm you are signed in.",
        "Retry the request after Gemini.app finishes loading.",
      ],
    };
    return wrapped;
  }
  if (code === "GEMINI_WINDOW_NOT_FOUND") {
    const wrapped = new Error(
      "No accessible Gemini Mac window was found. Open a Gemini.app window and retry."
    );
    wrapped.code = "GEMINI_WINDOW_NOT_FOUND";
    wrapped.remediation = {
      reason: "Gemini.app is running, but no visible window is available to receive the task.",
      steps: [
        "Bring Gemini.app to the foreground or open a window in Gemini.app.",
        "Retry the request.",
      ],
    };
    return wrapped;
  }
  return err;
}

export class TaskOrchestrator {
  constructor({ config, store, driver, watch }) {
    this.watch = watch;
    this.config = config;
    this.store = store;
    this.driver = driver;
    this.access = new RepositoryAccess(config,store,driver);
  }

  initializeClient(name) {
    if (this.config.clientName) return;
    // A local namespace, not an authenticated identity. Never accept it as
    // a tool argument or reset it mid-connection.
    if (typeof name === "string" && /^[\p{L}\p{N}_. ()@/:-]{1,96}$/u.test(name) && name.trim() === name) {
      this.config.clientName = name;
    }
    this.watch?.();
  }

  // One local decision permits one request for the exact commit on this
  // connection. The host and the final transfer dialog still decide separately.
  #reviewed = new Map();
  async preflight({repo_path, base_ref = "HEAD"}) {
    const grant = await this.access.request(repo_path);
    if (!grant) return {decision:"declined",stage:"repository_access",retry:false};
    const sourceRepo = grant.root;
    const report = {...scanSnapshot(sourceRepo, base_ref), repository_access:grant.mode};
    if (!report.flagged) {
      this.access.finish(grant,report.base_sha);
      return {...report, decision:"no_pattern_match",
        next_step:"Check sharing policy and content manually. No files have been sent."};
    }
    const release = await this.store.waitForUI();
    if (!release) throw Object.assign(new Error("Desktop busy (queue wait timed out). No review performed."), {code:"UI_BUSY"});
    try {
      const key = sourceRepo + "\0" + report.base_sha;
      this.#reviewed.delete(key);
      const decision = await this.driver.reviewSnapshot({sourceRepo,...report});
      if (decision?.approved !== true) return {...report, decision:"declined",retry:false};
      this.access.finish(grant,report.base_sha);
      const now = Date.now();
      for (const [k, until] of this.#reviewed) if (until <= now) this.#reviewed.delete(k);
      this.#reviewed.set(key, now + 600000);
      return {...report, decision:"allow_request",
        next_step:"Request dispatch once for this exact SHA. No code sent. Host policy and human transfer approval still apply."};
    } finally { release(); }
  }

  #reviews = 0;
  #attempts = new Map();

  // Only an explicit parent request may navigate. Reserve one attempt per
  // lock generation and candidate for a minute, even if the UI refuses it.
  async restoreRoute(task,lock) {
    if (!task || task.status !== "running" || !lock || !this.store.owns(lock) ||
        !inScope(this.config,task) || !this.store.route(task.taskId)) return false;
    try {
      const head = runGit(["rev-parse","HEAD"],task.workspacePath);
      if (head === task.expectedParentSha) return false;
      const key = lock.token + ":" + head;
      const now = Date.now();
      for (const [k,until] of this.#attempts) if (until <= now) this.#attempts.delete(k);
      if (this.#attempts.has(key)) return false;
      this.#attempts.set(key,now + 60000);
      const {checks} = verifyWorkspaceResult({...task,expectedBranch:task.branch,receipt:null});
      if (!checks.remoteFree || !checks.branchMatches || !checks.workingTreeClean ||
          !checks.directParentMatches || !checks.singleCommitRound || !checks.ancestorMatches ||
          !this.store.owns(lock) || this.store.getTask(task.taskId)?.revision !== task.revision) return false;
      await this.focus(task);
      return this.store.owns(lock);
    } catch { return false; }
  }

  async recover(args, navigate = true) {
    const lock = navigate && args?.task_id && (!args.action || args.action === "check")
      ? this.store.readLock(args.task_id) : null;
    const task = lock && this.store.getTask(lock.taskId);
    let result = await recover(this, args);
    if (result.reason === "unverified_commit" && result.offscreen &&
        await this.restoreRoute(task,lock)) {
      result = await recover(this,args,lock.token);
    }
    if (result.reason === "gemini_running") this.watch?.(result.task_id);
    return result;
  }

  async checkBeforeDispatch() {
    let previous;
    const locks = this.store.locks();
    for (const lock of locks) {
      const active = this.store.getTask(lock.taskId);
      const authorized = inScope(this.config,active);
      const result = await this.recover({task_id:lock.taskId},false);
      if (result.lock_released) { previous = result; continue; }
      if (!this.store.owns(lock)) continue;
      const backgroundRunning = result.offscreen === true && active?.status === "running" &&
        ["probe_unavailable", "unmatched_window", "unverified_commit"].includes(result.reason) &&
        (result.owner_alive || locks.length > 1);
      if (this.store.maxTasks > 1 && authorized &&
          (result.reason === "gemini_running" ||
           backgroundRunning ||
           (result.reason === "transition_in_progress" && result.owner_alive &&
            ["queued","waiting_user_approval","dispatching"].includes(active.status)))) continue;
      const message = result.status === "busy"
        ? "Existing task is busy. Wait for it to finish."
        : "Completion is uncertain. Use gemini_recover and return the decision to the user.";
      throw Object.assign(new Error(message), {
        code: "TASK_LOCK_HELD", activeTaskId:result.task_id, recovery:result,
      });
    }
    const remaining = this.store.locks();
    if (remaining.length >= this.store.maxTasks) {
      throw createCapacityError({
        activeCount: remaining.length,
        maxTasks: this.store.maxTasks,
        activeTaskIds: remaining.map((item) => item.taskId),
      });
    }
    return previous;
  }

  // Only trusted local state can authorize leaving another managed conversation.
  peers(taskId) {
    const activeLocks = this.store.locks().filter((item) => item.taskId !== taskId);
    const seen = new Set();
    const list = [];
    for (const item of activeLocks) {
      const candidate = this.store.getTask(item.taskId);
      if (inScope(this.config, candidate) &&
          ["running", "completed", "needs_parent"].includes(candidate.status)) {
        seen.add(candidate.taskId);
        list.push({ taskId: candidate.taskId, workspacePath: candidate.workspacePath, active: true });
      }
    }
    for (const candidate of this.store.listTasks()) {
      if (list.length >= 20) break;
      if (candidate.taskId === taskId || seen.has(candidate.taskId)) continue;
      if (["completed", "needs_parent"].includes(candidate.status) && inScope(this.config, candidate)) {
        seen.add(candidate.taskId);
        list.push({ taskId: candidate.taskId, workspacePath: candidate.workspacePath, active: false });
      }
    }
    return list;
  }

  peer(taskId) {
    return this.peers(taskId)[0];
  }

  async focus(task) {
    const release = this.store.tryUI();
    if (!release) throw Object.assign(new Error("Another desktop operation is in progress."),{code:"UI_BUSY"});
    try {
      const peers = this.peers(task.taskId);
      const peer = peers[0];
      const result = await this.driver.focus({
        taskId:task.taskId, workspacePath:task.workspacePath,
        route:this.store.route(task.taskId), peer, peers,
      });
      const peerId = result.peerTaskId || peer?.taskId;
      if (peerId && result.peerKey) this.store.bind(peerId, result.peerKey);
    } finally { release(); }
  }

  // Hold the desktop during interactive approval and transfer only.
  // Return the task ID immediately. Only the native dialog can authorize a send.
  startReview(task, lock, operation, promptText) {
    if (!inScope(this.config, task)) throw new Error("Invalid task workspace.");
    task = prepareRound(task);
    let release = this.store.tryUI();
    let pending;
    try {
      pending = this.store.saveTask({...task, preparedOnly:false,
        status:release ? "waiting_user_approval" : "queued"});
    } catch (error) { release?.(); throw error; }
    const record = (status, fields = {}) => this.store.transaction(() => {
      if (!this.store.owns(lock)) return false;
      this.store.saveTask({...pending, status, ...fields});
      return true;
    });
    const execute = async () => {
      try {
        const deadline = Date.now() + 600000;
        while (!release) {
          await sleep(250);
          if (!this.store.owns(lock)) return;
          if (Date.now() >= deadline) throw Object.assign(new Error("UI queue expired. Nothing sent."),{code:"UI_TIMEOUT"});
          release = this.store.tryUI();
        }
        if (!this.store.owns(lock)) return;
        if (pending.status === "queued" && !record("waiting_user_approval")) return;
        if (!inScope(this.config,task)) throw new Error("Checkout or approved repository changed while waiting.");
        const peers = this.peers(task.taskId);
        const peer = peers[0];
        if (operation === "dispatch" && !peers.length && this.store.locks().some(l => l.taskId !== task.taskId &&
            this.store.getTask(l.taskId)?.status !== "queued")) {
          throw Object.assign(new Error("Peer scope or state changed. No transfer attempted."),{code:"UI_BUSY"});
        }
        const response = await this.driver[operation]({
          peer,
          peers,
          route: this.store.route(task.taskId),
          taskId: task.taskId, sourceRepo: task.sourceRepo, workspacePath: task.workspacePath,
          promptText, autoAllowFolder: true,
          onAllowed: phase => phase === "folder"
            ? record("waiting_user_approval", {lastApproval:{reason:"check_gemini_folder_dialog"}})
            : record("dispatching"),
        });
        if (response.route) this.store.bind(task.taskId,response.route);
        record(response.state === "awaiting_approval" ? "awaiting_approval" : "running", {
          autoApprovedFolderCount: task.autoApprovedFolderCount + Number(!!response.autoApprovedFolder),
          lastApproval: response.approval || null,
        });
        const peerId = response.peerTaskId || peer?.taskId;
        if (peerId && response.peerKey) this.store.bind(peerId, response.peerKey);
        this.watch?.(task.taskId);
      } catch (err) {
        const formatted = formatDesktopReadinessError(err);
        try {
          record(["USER_DECLINED","HELPER_REVIEW_EXPIRED"].includes(formatted.code) ? "cancelled" : "failed", {
            lastError: {
              code: formatted.code || "TRANSFER_FAILED",
              message: formatted.message,
              retry: false,
              ...(formatted.remediation ? { remediation: formatted.remediation } : {}),
            },
          });
        } finally {
          this.store.releaseLock(task.taskId, lock.token);
        }
      } finally { release?.(); }
    };
    this.#reviews++;
    this.onReview?.(true);
    void execute().finally(() => {
      this.#reviews--;
      this.onReview?.(this.#reviews > 0);
    }).catch(() => console.error("Could not persist transfer status. Inspect the task before retrying."));
    return {
      ...this.formatStatusSummary(pending),
      next_step: pending.status === "queued" ? "Queued for desktop access. Wait on this task ID without resending." : "Tell the user which request needs their Deny / Allow decision in the native dialog, then immediately call gemini_wait on this task ID instead of pausing for a chat reply. Never approve or resend for them.",
    };
  }

  async ensureDesktopReady() {
    if (!this.driver?.requiresUserReview || typeof this.driver.checkDesktopReady !== "function") return;
    try {
      await this.driver.checkDesktopReady();
    } catch (err) {
      throw formatDesktopReadinessError(err);
    }
  }

  /**
   * Dispatch a new coding task into an isolated depth=1 git snapshot workspace.
   */
  async dispatch({ repo_path, prompt, base_ref = "HEAD", session_title }) {
    if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
      const err = new Error("prompt is required and must be a non-empty string.");
      err.code = "INVALID_PROMPT";
      throw err;
    }

    this.access.resolve(repo_path);
    await this.ensureDesktopReady();

    const grant = this.access.consume(repo_path, base_ref);
    const sourceRepo = grant.root;
    const snapshot = scanSnapshot(sourceRepo, base_ref);
    if (snapshot.flagged) {
      const key = sourceRepo + "\0" + snapshot.base_sha;
      const expires = this.#reviewed.get(key);
      this.#reviewed.delete(key);
      if (!expires || Date.now() >= expires || base_ref !== snapshot.base_sha) {
        throw Object.assign(new Error("Sensitive patterns found. No transfer started. Use gemini_preflight before requesting dispatch with the reviewed SHA."), {code:"PREFLIGHT_REQUIRED"});
      }
    }
    const previousRecovery = await this.checkBeforeDispatch();
    this.access.validate(grant);
    const taskId = generateTaskId();

    // Reserve an independent slot before creating the checkout.
    const lock = this.store.acquireLock(taskId, "dispatch");

    let task = null;
    try {
      const workspace = createIsolatedWorkspace({
        sourceRepo,
        baseRef: snapshot.base_sha,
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
        clientName: this.config.clientName,
        sessionTitle: session_title,
        repoName: path.basename(sourceRepo),
      });

      task = this.store.saveTask({
        taskId,
        marker,
        status: "dispatching",
        preparedOnly: !!this.driver.requiresUserReview,
        sourceRepo: workspace.sourceRepo,
        ...(grant.mode !== "configured" ? {repositoryAccess:grant} : {}),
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

      if (this.driver.requiresUserReview) {
        return {...this.startReview(task, lock, "dispatch", fullPrompt), previous_recovery:previousRecovery};
      }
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
        previous_recovery:previousRecovery,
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
    const active = this.store.locks();
    if (task_id === undefined && active.length > 1) {
      const tasks = active.map(l=>this.store.getTask(l.taskId))
        .filter(t=>inScope(this.config,t)).map(t=>this.formatStatusSummary(t));
      return {
        tasks,
        active_count: active.length,
        max_tasks: this.store.maxTasks,
        message: "Use an explicit task_id per conversation.",
      };
    }
    const task = this.resolveTask(task_id);
    if (!task) {
      return {
        active_lock: active.length === 1 ? active[0]?.taskId : null,
        task: null,
        message: "No matching task found.",
      };
    }

    let current = task;
    if (task.receiptFile && finishFromFile(this,task,this.store.readLock(task.taskId))) {
      return this.formatStatusSummary(this.resolveTask(task.taskId));
    }
    // After manual folder approval the user may have sent the reviewed request
    // in Gemini. Recover a finished round only from its own matching receipt.
    // This path never types, approves a dialog or launches another task.
    if (task_id && probe === true && task.status === "failed" &&
        task.lastError?.code === "FOLDER_APPROVAL_REQUIRED" && !this.store.locks().length) {
      const view = await this.driver.poll({
        taskId: task.taskId, workspacePath: task.workspacePath, autoAllowFolder: false,
      });
      const receipt = parseReceipt(view.transcriptText);
      if (view.state === "idle" && view.conversationMatched && view.folderMatched &&
          receipt?.taskId === task.taskId && receipt.baseSha === task.expectedParentSha &&
          !this.store.locks().length && this.store.getTask(task_id)?.updatedAt === task.updatedAt) {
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
  async wait({ task_id, timeout_ms, poll_interval_ms, focus } = {}) {
    const task = this.resolveTask(task_id);
    if (!task) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No active task found."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (task.receiptFile && finishFromFile(this,task,this.store.readLock(task.taskId))) {
      return {...this.formatStatusSummary(this.resolveTask(task.taskId)),timed_out:false};
    }
    if (focus === true) {
      if (!task_id) throw new Error("Explicit task_id required to focus a conversation.");
      if (["running","needs_parent","completed"].includes(task.status)) {
        try { await this.focus(task); }
        catch (error) {
          // Older callers asked for focus whenever a task was in the background.
          // A missing route must not block Git-based delivery.
          if (!["FOCUS_REQUIRED","CONVERSATION_MISMATCH","GEMINI_WINDOW_NOT_FOUND",
            "GEMINI_APP_NOT_RUNNING","UI_BUSY"].includes(error.code)) throw error;
        }
      }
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
    const baseIntervalMs = clampInt(
      poll_interval_ms,
      this.config.pollIntervalMs,
      20,
      30000
    );

    const IDLE_NOTICE_MS = 300000;
    const workspaceActivityAt = (workspacePath) => {
      let latest = 0;
      for (const target of [
        workspacePath,
        path.join(workspacePath, ".git", "HEAD"),
        path.join(workspacePath, ".git", "index"),
      ]) {
        try {
          const stat = fs.lstatSync(target);
          if (stat.mtimeMs > latest) latest = stat.mtimeMs;
        } catch {
          // Ignore unreadable optional metadata
        }
      }
      return latest;
    };
    const fingerprint = (t) =>
      `${t.status}|${t.revision || ""}|${t.candidateHead || ""}|${t.updatedAt || ""}`;

    const deadline = Date.now() + timeoutMs;
    let current = task;
    let currentIntervalMs = baseIntervalMs;
    let prevFingerprint = fingerprint(task);
    const initialUpdatedAt = Date.parse(task.updatedAt);
    let lastActivityAt = Math.max(
      Number.isFinite(initialUpdatedAt) ? initialUpdatedAt : 0,
      workspaceActivityAt(task.workspacePath)
    );
    if (!lastActivityAt || lastActivityAt > Date.now()) {
      lastActivityAt = Date.now();
    }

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
      if (task_id && focus === undefined && current.background && current.candidateHead &&
          await this.restoreRoute(current,this.store.readLock(task_id))) {
        current = await this.pollOnce(this.resolveTask(task_id));
      }

      if (
        current.pendingReceipt || (current.background && current.candidateHead && !current.receiptFile) || TERMINAL_STATES.has(current.status) ||
        current.status === "cancelling" ||
        current.status === "awaiting_approval"
      ) {
        return {
          ...this.formatStatusSummary(current),
          timed_out: false,
        };
      }

      const nextFingerprint = fingerprint(current);
      const wsMtime = workspaceActivityAt(current.workspacePath);
      const now = Date.now();
      if (nextFingerprint !== prevFingerprint || wsMtime > lastActivityAt) {
        prevFingerprint = nextFingerprint;
        lastActivityAt = Math.max(now, wsMtime);
        currentIntervalMs = baseIntervalMs;
      } else {
        const idleMs = Math.max(0, now - lastActivityAt);
        const isApprovalWait = ["waiting_user_approval", "queued", "dispatching"].includes(current.status);
        const maxIntervalMs = idleMs >= IDLE_NOTICE_MS
          ? Math.max(baseIntervalMs, Math.min(30000, baseIntervalMs * 15))
          : isApprovalWait
            ? Math.max(baseIntervalMs, Math.min(5000, baseIntervalMs * 4))
            : Math.max(baseIntervalMs, Math.min(15000, baseIntervalMs * 8));
        currentIntervalMs = Math.min(
          maxIntervalMs,
          Math.max(baseIntervalMs, Math.round(currentIntervalMs * 1.5))
        );
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const idleMs = Math.max(0, Date.now() - lastActivityAt);
        const activelyRunning = current.activeStopVisible === true;
        const idleDetected = !activelyRunning && idleMs >= IDLE_NOTICE_MS;
        return {
          ...this.formatStatusSummary(current),
          timed_out: true,
          idle_ms: idleMs,
          ...(activelyRunning ? { stop_button_visible: true } : {}),
          ...(idleDetected ? { idle_detected: true } : {}),
          next_step: activelyRunning
            ? "Gemini is still actively running. Continue waiting on this task_id without interrupting the user or resubmitting."
            : idleDetected
              ? "No active stop button or workspace activity detected for over 5 minutes. Check Gemini Mac App or use gemini_status/gemini_recover before waiting further. Do not resubmit."
              : current.background
                ? "Background task. Review any candidate locally and continue waiting by ID. Do not switch or resend."
                : "Wait again on this task_id. Do not resubmit.",
        };
      }

      await sleep(Math.min(currentIntervalMs, remaining));
    }
  }

  /**
   * Verify the isolated workspace git commit, parent SHA, branch, working tree, and receipt SHA.
   * Never merges into source repo and never pushes.
   */
  async result({ task_id } = {}) {
    let task = this.resolveTask(task_id);
    if (!task) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No active or recent task found."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (task.receiptFile && !TERMINAL_STATES.has(task.status)) {
      finishFromFile(this,task,this.store.readLock(task.taskId));
      task = this.resolveTask(task.taskId);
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
    const answerOnly = task.status === "completed" && receiptForTurn(task,receipt) &&
      receipt.answerOnly === true && verification.checks.remoteFree && verification.checks.branchMatches &&
      verification.checks.workingTreeClean && verification.headSha === task.expectedParentSha;
    if (answerOnly) verification.warnings = [];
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
      receipt_source: task.receiptSource ?? null,
      handoff,
      answer_only: answerOnly,
      commit_verified: commitVerified,
      ...verification,
    };
  }

  /**
   * Send rework instructions to the EXISTING Gemini conversation.
   * Atomically acquires task lock (preventing concurrent duplicate feedback dispatches),
   * updates expectedParentSha to current HEAD, and verifies task marker + workspace folder.
   */
  async feedback({ task_id, feedback }) {
    if (!feedback || typeof feedback !== "string" || !feedback.trim()) {
      const err = new Error("feedback is required and must be a non-empty string.");
      err.code = "INVALID_FEEDBACK";
      throw err;
    }

    let initialTask = this.resolveTask(task_id);
    if (!initialTask) {
      const err = new Error(
        task_id ? `Task not found: ${task_id}` : "No task found to send feedback to."
      );
      err.code = "TASK_NOT_FOUND";
      throw err;
    }

    if (task_id && initialTask.status === "running") {
      const previous = initialTask;
      const recovery = await this.recover({task_id});
      initialTask = this.resolveTask(task_id);
      if (initialTask.turnCount !== previous.turnCount ||
          initialTask.expectedParentSha !== previous.expectedParentSha ||
          !["completed","needs_parent","running"].includes(initialTask.status)) {
        throw Object.assign(new Error("Task changed during recovery. Inspect the result."),{code:"TASK_CHANGED"});
      }
      if (initialTask.status === "running" && recovery.reason === "unverified_commit") {
        return {...recovery,feedback_sent:false,pending_receipt:true,
          next_step:"Review the candidate locally. No feedback sent. Keep the task lock until a verified delivery."};
      }
      if (initialTask.status !== "running") {
        return {...this.formatStatusSummary(initialTask),feedback_sent:false,
          next_step:"Recovered the previous delivery. Review gemini_result before requesting new work."};
      }
    }
    if (initialTask.status === "archived") throw new Error("Archived tasks cannot be resumed automatically.");
    if (ACTIVE_STATES.has(initialTask.status)) {
      const err = new Error(
        `Task ${initialTask.taskId} is currently ${initialTask.status}. Wait for it to finish or cancel before sending feedback.`
      );
      err.code = "TASK_STILL_RUNNING";
      throw err;
    }

    // Unconditionally acquire the task lock atomically so concurrent feedback calls cannot race
    const lock = this.store.acquireLock(initialTask.taskId, "feedback");

    try {
      // Re-read task after acquiring lock to ensure no concurrent state change occurred
      const task = this.store.getTask(initialTask.taskId);
      if (!task || task.revision !== initialTask.revision || ACTIVE_STATES.has(task.status)) {
        const err = new Error(
          `Task ${initialTask.taskId} is currently ${task?.status || "missing"}.`
        );
        err.code = "TASK_STILL_RUNNING";
        throw err;
      }

      const currentHead = runGit(["rev-parse", "HEAD"], task.workspacePath).trim();
      const promptText = buildFeedbackPrompt({ feedback });

      if (this.driver.requiresUserReview) {
        await this.ensureDesktopReady();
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
   * Only marks `cancelled` and releases the task lock when stopping is explicitly confirmed.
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
    if (task.status === "queued") {
      return this.store.transaction(() => {
        const lock = this.store.readLock(task.taskId);
        const latest = this.store.getTask(task.taskId);
        if (!lock || latest?.revision !== task.revision) throw new Error("Queue changed. Check task status.");
        this.store.saveTask({...task,status:"cancelled"});
        return {task_id, status:"cancelled", stopped_in_app:false,
          lock_released:this.store.releaseLock(task.taskId,lock.token)};
      });
    }
    const previousStatus = task.status;
    const lock = this.store.transaction(() => {
      const current = this.store.readLock(task.taskId);
      const latest = this.store.getTask(task.taskId);
      if (current?.taskId !== task.taskId || latest.status !== task.status || latest.turnCount !== task.turnCount ||
          task.status === "cancelling") throw new Error("Task changed. Check status before cancelling.");
      this.store.saveTask({...latest, status:"cancelling"});
      return current;
    });

    let cancelRes;
    try {
      const release = this.store.tryUI();
      if (!release) throw new Error("Another desktop operation is in progress.");
      try {
        cancelRes = await this.driver.cancel({
          taskId: task.taskId,
          workspacePath: task.workspacePath,
        });
      } finally { release(); }
    } catch (err) {
      // Stopping failed: restore non-terminal status and KEEP the task lock held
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
        `Cancel did not confirm task stopped (${reason}). Task remains ${previousStatus} and task lock is still held.`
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
    const lockReleased = this.store.releaseLock(task.taskId,lock.token);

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

    const lock = this.store.readLock(before.taskId);
    if (lock?.taskId !== before.taskId || !inScope(this.config,before)) throw new Error("No matching authorized task lock.");
    if (finishFromFile(this,before,lock)) return this.store.getTask(before.taskId);
    let pollRes;
    try {
      pollRes = await this.driver.poll({
        taskId: before.taskId, workspacePath: before.workspacePath,
        captureRoute: !this.store.route(before.taskId),
        autoAllowFolder: !this.driver.requiresUserReview,
      });
    } catch (error) {
      if (!["CONVERSATION_MISMATCH","GEMINI_WINDOW_NOT_FOUND","GEMINI_APP_NOT_RUNNING"].includes(error.code)) throw error;
      if (!this.store.owns(lock)) return this.store.getTask(task.taskId) ?? before;
      const head = runGit(["rev-parse","HEAD"],before.workspacePath);
      return {...before, background:true, candidateHead:head === before.expectedParentSha ? null : head};
    }

    if (!this.store.owns(lock)) return this.store.getTask(before.taskId) ?? before;
    const observed = parseReceipt(pollRes.transcriptText);
    const candidate = receiptForTurn(before,observed) ? observed : before.lastReceipt;
    const idle = pollRes.state === "idle" && pollRes.conversationMatched === true &&
      pollRes.folderMatched === true && !pollRes.stopButtonVisible;
    // Never turn an orphaned or incomplete native response into success.
    if (idle && this.driver.requiresUserReview && !checkDelivery(before,candidate)) {
      const head = runGit(["rev-parse","HEAD"],before.workspacePath);
      return {...before,pendingReceipt:true,candidateHead:head === before.expectedParentSha ? null : head};
    }
    return this.store.transaction(() => this.applyProbe(before,lock,pollRes));
  }

  applyProbe(before,lock,pollRes) {
    const after = this.store.getTask(before.taskId);
    if (
      !after || !this.store.owns(lock) ||
      TERMINAL_STATES.has(after.status) ||
      after.status === "cancelling" ||
      after.turnCount !== before.turnCount
    ) {
      return after || before;
    }

    const autoApprovedInc = pollRes.autoApprovedFolder ? 1 : 0;
    const conversationMatched = pollRes.conversationMatched === true;
    const folderMatched = pollRes.folderMatched === true;
    const contextMatched = conversationMatched && folderMatched;
    if (contextMatched && pollRes.route) this.store.bind(after.taskId,pollRes.route);

    // Persist ONLY the parsed receipt (never store full window conversation transcript)
    const parsedReceipt =
      contextMatched && typeof pollRes.transcriptText === "string"
        ? parseReceipt(pollRes.transcriptText)
        : null;
    // The window still shows the previous reply while a new turn runs.
    const nextReceipt = [parsedReceipt, after.lastReceipt].find(r => receiptForTurn(after, r)) ?? null;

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

    if (pollRes.state === "idle" && contextMatched && !pollRes.stopButtonVisible) {
      const updated = this.store.saveTask({
        ...after,
        status: parentHandoff(after, nextReceipt) ? "needs_parent" : "completed",
        receiptSource: "window",
        autoApprovedFolderCount: (after.autoApprovedFolderCount || 0) + autoApprovedInc,
        lastApproval: null,
        lastReceipt: nextReceipt,
        lastMismatch: null,
      });
      this.store.releaseLock(after.taskId,lock.token);
      return updated;
    }

    const nextAutoApproved = (after.autoApprovedFolderCount || 0) + autoApprovedInc;
    const nextMismatch = contextMatched
      ? null
      : { conversationMatched, folderMatched };
    if (
      after.status === "running" &&
      (after.autoApprovedFolderCount || 0) === nextAutoApproved &&
      after.lastApproval === null &&
      JSON.stringify(after.lastReceipt ?? null) === JSON.stringify(nextReceipt) &&
      JSON.stringify(after.lastMismatch ?? null) === JSON.stringify(nextMismatch)
    ) {
      return pollRes.stopButtonVisible ? { ...after, activeStopVisible: true } : after;
    }

    const saved = this.store.saveTask({
      ...after,
      status: "running",
      autoApprovedFolderCount: nextAutoApproved,
      lastApproval: null,
      lastReceipt: nextReceipt,
      lastMismatch: nextMismatch,
    });
    return pollRes.stopButtonVisible ? { ...saved, activeStopVisible: true } : saved;
  }

  resolveTask(taskId) {
    const task = this.lookupTask(taskId);
    if (task && !inScope(this.config,task)) {
      throw Object.assign(new Error("Task outside authorized scope. Use gemini_recover for lock-only review."), {code:"REPO_NOT_ALLOWED"});
    }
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
    return all.find(task => task.status !== "archived" && taskAuthorized(this.config,task)) || null;
  }

  formatStatusSummary(task) {
    return {
      ...(task.background || task.pendingReceipt ? {background:!!task.background, pending_receipt:!!task.pendingReceipt || !!task.candidateHead, candidate_head:task.candidateHead,
        next_step:"Review the candidate diff locally. Continue waiting by ID for the receipt. Do not switch windows or resubmit."} : {}),
      receipt_source: task.receiptSource ?? null,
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
