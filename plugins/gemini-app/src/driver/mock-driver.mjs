import {
  isExactFolderAccessDialogMatch,
  pathsEquivalent,
} from "../core/path-utils.mjs";
import { makeTaskMarker } from "../core/prompt-builder.mjs";

/**
 * Deterministic offline mock driver for tests.
 * Simulates Gemini Mac AX states without touching the desktop.
 */
export class MockGeminiDriver {
  constructor(options = {}) {
    this.pollSteps = Array.isArray(options.pollSteps) ? [...options.pollSteps] : [];
    this.onDispatchHook = options.onDispatch || null;
    this.onPollHook = options.onPoll || null;
    this.onFeedbackHook = options.onFeedback || null;
    this.onCancelHook = options.onCancel || null;

    this.activeConversation = null;
    this.autoApprovedDialogs = [];
    this.callLog = [];
  }

  async preflight() {
    this.callLog.push({ op: "preflight" });
    return { ok: true, trusted: true, appRunning: true, driver: "mock" };
  }

  async dispatch({ taskId, workspacePath, promptText, autoAllowFolder = true }) {
    this.callLog.push({ op: "dispatch", taskId, workspacePath, autoAllowFolder });
    this.activeConversation = {
      taskId,
      workspacePath,
      marker: makeTaskMarker(taskId),
      transcript: [promptText],
      running: true,
      draftText: "",
      attachedFolders: [workspacePath],
      pendingDialog: null,
    };

    if (this.onDispatchHook) {
      const hookResult = await this.onDispatchHook(this.activeConversation, {
        taskId,
        workspacePath,
        promptText,
      });
      if (hookResult) return hookResult;
    }

    return {
      ok: true,
      state: "running",
      conversationMatched: true,
      folderMatched: true,
      autoApprovedFolder: false,
    };
  }

  async poll({ taskId, workspacePath, autoAllowFolder = true }) {
    this.callLog.push({ op: "poll", taskId, workspacePath, autoAllowFolder });

    let step = this.pollSteps.length > 0 ? this.pollSteps.shift() : null;
    if (this.onPollHook) {
      const hookStep = await this.onPollHook(this.activeConversation, {
        taskId,
        workspacePath,
        autoAllowFolder,
      });
      if (hookStep) step = hookStep;
    }

    if (step) {
      if (step.type === "approval_dialog") {
        const dialogText = step.dialogText || "";
        const match = isExactFolderAccessDialogMatch(dialogText, workspacePath);
        if (autoAllowFolder && match.matched) {
          this.autoApprovedDialogs.push({
            taskId,
            workspacePath,
            dialogText,
            matchedPath: match.matchedPath,
          });
          return {
            ok: true,
            state: "running",
            autoApprovedFolder: true,
            approvedPath: match.matchedPath,
            conversationMatched: true,
            folderMatched: true,
            transcriptText: this.activeConversation?.transcript.join("\n") || "",
          };
        }
        return {
          ok: true,
          state: "awaiting_approval",
          autoApprovedFolder: false,
          approval: {
            reason: match.reason || "manual_approval_required",
            dialogText,
          },
          conversationMatched: true,
          folderMatched: true,
          transcriptText: this.activeConversation?.transcript.join("\n") || "",
        };
      }

      if (step.type === "complete") {
        const conversationMatched = step.conversationMatched ?? true;
        const folderMatched = step.folderMatched ?? true;
        if (this.activeConversation && conversationMatched && folderMatched) {
          this.activeConversation.running = false;
          if (step.replyText) {
            this.activeConversation.transcript.push(step.replyText);
          }
        }
        return {
          ok: true,
          state: "idle",
          stopButtonVisible: false,
          feedbackBoxVisible: true,
          conversationMatched,
          folderMatched,
          transcriptText:
            step.transcriptText ??
            (this.activeConversation?.transcript.join("\n") || step.replyText || ""),
        };
      }

      if (step.type === "running") {
        return {
          ok: true,
          state: "running",
          stopButtonVisible: true,
          feedbackBoxVisible: false,
          conversationMatched: step.conversationMatched ?? true,
          folderMatched: step.folderMatched ?? true,
          transcriptText: this.activeConversation?.transcript.join("\n") || "",
        };
      }

      if (step.type === "error") {
        const err = new Error(step.message || "Mock poll error");
        err.code = step.code || "MOCK_POLL_ERROR";
        throw err;
      }
    }

    const isRunning = this.activeConversation?.running ?? false;
    return {
      ok: true,
      state: isRunning ? "running" : "idle",
      stopButtonVisible: isRunning,
      feedbackBoxVisible: !isRunning,
      conversationMatched: Boolean(this.activeConversation?.taskId === taskId),
      folderMatched: Boolean(
        this.activeConversation &&
          pathsEquivalent(this.activeConversation.workspacePath, workspacePath)
      ),
      transcriptText: this.activeConversation?.transcript.join("\n") || "",
    };
  }

  async feedback({ taskId, workspacePath, promptText }) {
    this.callLog.push({ op: "feedback", taskId, workspacePath });

    if (!this.activeConversation) {
      const err = new Error("No active conversation found in Gemini.");
      err.code = "CONVERSATION_MISMATCH";
      throw err;
    }

    const transcriptAll = this.activeConversation.transcript.join("\n");
    const marker = makeTaskMarker(taskId);
    const hasMarker = transcriptAll.includes(marker);
    const folderMatches =
      this.activeConversation.attachedFolders.length === 1 &&
      pathsEquivalent(this.activeConversation.attachedFolders[0], workspacePath);

    if (!hasMarker || !folderMatches) {
      const err = new Error(
        `Refusing to send feedback: active conversation does not match task marker (${hasMarker}) and unique workspace folder (${folderMatches}).`
      );
      err.code = "CONVERSATION_MISMATCH";
      throw err;
    }

    if (this.activeConversation.draftText.trim() !== "") {
      const err = new Error("Refusing to overwrite non-empty user draft in feedback box.");
      err.code = "INPUT_NOT_EMPTY";
      throw err;
    }

    if (this.activeConversation.running) {
      const err = new Error("Task is still running; wait or cancel before sending feedback.");
      err.code = "TASK_STILL_RUNNING";
      throw err;
    }

    this.activeConversation.transcript.push(promptText);
    this.activeConversation.running = true;

    if (this.onFeedbackHook) {
      const hookResult = await this.onFeedbackHook(this.activeConversation, {
        taskId,
        workspacePath,
        promptText,
      });
      if (hookResult) return hookResult;
    }

    return {
      ok: true,
      state: "running",
      conversationMatched: true,
      folderMatched: true,
    };
  }

  async cancel({ taskId, workspacePath }) {
    this.callLog.push({ op: "cancel", taskId, workspacePath });
    if (
      !this.activeConversation ||
      this.activeConversation.taskId !== taskId ||
      !pathsEquivalent(this.activeConversation.workspacePath, workspacePath)
    ) {
      return { ok: true, stopped: false, reason: "conversation_not_active" };
    }
    if (this.onCancelHook) {
      const hookResult = await this.onCancelHook(this.activeConversation, {
        taskId,
        workspacePath,
      });
      if (hookResult) return hookResult;
    }
    const wasRunning = this.activeConversation.running;
    this.activeConversation.running = false;
    return { ok: true, stopped: wasRunning };
  }
}
