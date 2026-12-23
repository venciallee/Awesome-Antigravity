import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ALLOWED_SUBCOMMANDS = new Set(["preflight", "dispatch", "poll", "feedback", "cancel", "review-archive", "review-snapshot", "review-repository", "focus"]);

// The bullet also keeps a file name from being read as another option.
const printable = file => "• " + file.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");

// Only the task store can set approved, after the user's own decision.
const reviewArgs = ({approved, offerProject, client}) => [
  ...(approved === true ? ["--approved","true"] : []),
  ...(offerProject === true && client ? ["--offer-project","true","--client",client] : []),
];

function peerArgs(peer, peers, includeManagedFlag = false) {
  const list = Array.isArray(peers) && peers.length > 0 ? peers : (peer ? [peer] : []);
  if (!list.length) return [];
  const primary = list[0];
  return [
    ...(includeManagedFlag && primary.active ? ["--managed-peer", "true"] : []),
    "--peer-id", primary.taskId,
    "--peer-workspace", primary.workspacePath,
    "--peers-json", JSON.stringify(list.map(({ taskId, workspacePath, active, route }) => ({
      taskId,
      workspacePath,
      active: Boolean(active),
      ...(route ? { route } : {}),
    }))),
  ];
}

export class SwiftAXDriver {
  constructor({ helperPath, commandTimeoutMs = 45000, reviewTimeoutMs = 600000 } = {}) {
    this.requiresUserReview = true;
    this.reviewTimeoutMs = reviewTimeoutMs;
    this.helperPath = helperPath;
    this.commandTimeoutMs = commandTimeoutMs;
  }

  ensureBinaryExists() {
    if (!this.helperPath || !fs.existsSync(this.helperPath)) {
      const err = new Error(
        `Swift AX helper binary not found at "${this.helperPath}". Run "npm run build:helper" (or "bash scripts/build-helper.sh") on macOS to compile it.`
      );
      err.code = "HELPER_NOT_BUILT";
      throw err;
    }
  }

  async runHelper(subcommand, args = [], onAllowed) {
    if (!ALLOWED_SUBCOMMANDS.has(subcommand)) {
      const err = new Error(`Disallowed helper subcommand: ${subcommand}`);
      err.code = "DISALLOWED_SUBCOMMAND";
      throw err;
    }
    this.ensureBinaryExists();

    try {
      const review = subcommand === "dispatch" || subcommand === "feedback";
      const execution = execFileAsync(this.helperPath, [subcommand, ...args], {
        timeout: subcommand.startsWith("review-") ? this.reviewTimeoutMs :
          review ? 2 * (this.reviewTimeoutMs + this.commandTimeoutMs) : this.commandTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, LC_ALL: "en_US.UTF-8" },
      });
      let timer;
      let expired = false;
      if (review) {
        const child = execution.child;
        timer = setTimeout(() => {
          expired = true;
          child.kill();
        }, this.reviewTimeoutMs);
        let pending = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", chunk => {
          pending += chunk;
          const lines = pending.split("\n");
          pending = lines.pop().slice(-64);
          for (const line of lines) {
            if (expired) break;
            if (["REVIEW_ALLOWED","REVIEW_ALLOWED_ALWAYS"].includes(line) && timer) {
              clearTimeout(timer);
              timer = null;
              onAllowed?.(line === "REVIEW_ALLOWED_ALWAYS" ? "always" : undefined);
            } else if (line === "REVIEW_FOLDER") {
              onAllowed?.("folder");
            } else if (line === "REVIEW_CLOSED") {
              onAllowed?.();
            }
          }
        });
      }
      const { stdout, stderr } = await execution.catch(err => {
        if (expired) throw Object.assign(new Error("Approval expired. Do not retry automatically."), {code:"HELPER_REVIEW_EXPIRED"});
        throw err;
      }).finally(() => clearTimeout(timer));
      const trimmed = (stdout || "").trim();
      if (!trimmed) {
        const err = new Error(
          `Swift AX helper returned empty output for "${subcommand}". stderr: ${(stderr || "").trim()}`
        );
        err.code = "HELPER_EMPTY_OUTPUT";
        throw err;
      }
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (parseErr) {
        const err = new Error(
          `Swift AX helper returned invalid JSON for "${subcommand}": ${parseErr.message}`
        );
        err.code = "HELPER_INVALID_JSON";
        throw err;
      }
      if (parsed.ok === false) {
        const err = new Error(parsed.message || `Swift AX helper failed on "${subcommand}"`);
        err.code = parsed.code || "HELPER_ERROR";
        err.details = parsed;
        throw err;
      }
      return parsed;
    } catch (err) {
      if ((typeof err.code === "string" && err.code.startsWith("HELPER_")) || err.details) {
        throw err;
      }
      const stderr = (err.stderr || "").toString().trim();
      const stdout = (err.stdout || "").toString().trim();
      // Try parsing structured JSON error from stdout even on non-zero exit
      if (stdout) {
        try {
          const parsed = JSON.parse(stdout);
          if (parsed && parsed.ok === false) {
            const wrapped = new Error(parsed.message || `Helper exited with error on "${subcommand}"`);
            wrapped.code = parsed.code || "HELPER_ERROR";
            wrapped.details = parsed;
            throw wrapped;
          }
        } catch (nested) {
          if (nested.details) throw nested;
        }
      }
      if (err.killed || err.signal) {
        const timeout = new Error("Helper interrupted. Verify the current window and Git state with the user before retrying.");
        timeout.code = "REVIEW_INTERRUPTED";
        throw timeout;
      }
      const wrapped = new Error(
        `Swift AX helper "${subcommand}" failed: ${stderr || err.message}`
      );
      wrapped.code = "HELPER_EXEC_FAILED";
      throw wrapped;
    }
  }

  async withPromptFile(promptText, fn) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-app-prompt-"));
    const promptFile = path.join(
      tmpDir,
      `prompt-${crypto.randomBytes(4).toString("hex")}.txt`
    );
    fs.writeFileSync(promptFile, promptText, { mode: 0o600 });
    try {
      return await fn(promptFile);
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async preflight() {
    return this.runHelper("preflight");
  }

  async checkDesktopReady() {
    try {
      return await this.runHelper("preflight");
    } catch (err) {
      if (
        err?.code === "AX_PERMISSION_DENIED" ||
        err?.code === "GEMINI_APP_NOT_RUNNING" ||
        err?.code === "GEMINI_WINDOW_NOT_FOUND" ||
        err?.code === "HELPER_NOT_BUILT"
      ) {
        throw err;
      }
      return { ok: true, skipped: true };
    }
  }

  async reviewArchive({taskId, reason}) {
    return this.runHelper("review-archive", ["--task-id",taskId,"--reason",reason]);
  }

  async reviewSnapshot({sourceRepo, base_sha, counts, files = []}) {
    return this.runHelper("review-snapshot", ["--source-repo",sourceRepo,"--sha",base_sha,
      "--jwt",String(counts.jwt_like),"--credentials",String(counts.credential_like),
      "--files",files.map(printable).join("\n")]);
  }

  async reviewRepository({root,client}) {
    return this.runHelper("review-repository", ["--source-repo",root,"--client",client]);
  }

  async focus({taskId,workspacePath,route,peer,peers}) {
    return this.runHelper("focus", [
      "--task-id",taskId,"--workspace",workspacePath,
      ...(route ? ["--route",route] : []),
      ...peerArgs(peer, peers, false),
    ]);
  }

  async dispatch({ taskId, sourceRepo, workspacePath, promptText, autoAllowFolder = true, onAllowed, peer, peers, approved, offerProject, client }) {
    return this.withPromptFile(promptText, (promptFile) =>
      this.runHelper("dispatch", [
        ...peerArgs(peer, peers, true),
        ...reviewArgs({approved, offerProject, client}),
        "--source-repo", sourceRepo,
        "--task-id",
        taskId,
        "--workspace",
        workspacePath,
        "--prompt-file",
        promptFile,
        "--auto-allow-folder",
        autoAllowFolder ? "true" : "false",
      ], onAllowed)
    );
  }

  async poll({ taskId, workspacePath, autoAllowFolder = true, captureRoute = false, route, includeReply = false }) {
    return this.runHelper("poll", [
      "--task-id",
      taskId,
      "--workspace",
      workspacePath,
      "--auto-allow-folder",
      autoAllowFolder ? "true" : "false",
      "--capture-route", captureRoute ? "true" : "false",
      ...(route ? ["--route", route] : []),
      ...(includeReply ? ["--include-reply", "true"] : []),
    ]);
  }

  async feedback({ taskId, sourceRepo, workspacePath, promptText, onAllowed, route, peer, peers, approved, offerProject, client }) {
    return this.withPromptFile(promptText, (promptFile) =>
      this.runHelper("feedback", [
        ...(route ? ["--route",route] : []),
        ...peerArgs(peer, peers, false),
        ...reviewArgs({approved, offerProject, client}),
        "--source-repo", sourceRepo,
        "--task-id",
        taskId,
        "--workspace",
        workspacePath,
        "--prompt-file",
        promptFile,
      ], onAllowed)
    );
  }

  async cancel({ taskId, workspacePath, route }) {
    return this.runHelper("cancel", [
      ...(route ? ["--route", route] : []),
      "--task-id",
      taskId,
      "--workspace",
      workspacePath,
    ]);
  }
}
