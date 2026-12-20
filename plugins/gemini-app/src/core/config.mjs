import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { stripBidiMarks } from "./path-utils.mjs";

export function exactRoot(entry) {
  if (!path.isAbsolute(entry) || entry !== entry.trim() || entry !== stripBidiMarks(entry) ||
      /[\x00-\x1f\x7f:]/.test(entry)) {
    throw new Error("Provide an unambiguous absolute repository path.");
  }
  const resolved = realpathSync(entry);
  if (resolved !== stripBidiMarks(resolved) || resolved.trim() !== resolved ||
      /[\x00-\x1f\x7f:]/.test(resolved)) throw new Error("Ambiguous repository path.");
  return resolved;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");

export function parseAllowedRepos(rawValue) {
  if (!rawValue || typeof rawValue !== "string") return [];
  const entries = rawValue
    .split(path.delimiter)
    .filter(Boolean);
  const resolved = [];
  for (const entry of entries) {
    try {
      resolved.push(exactRoot(entry));
    } catch (error) {
      // Deleted temporary roots cannot authorize access. Keep lock-only
      // diagnosis available for the remaining clients.
      if (error.code !== "ENOENT") throw error;
    }
  }
  return [...new Set(resolved)];
}

export function loadConfig(env = process.env) {
  const stateDir = env.GEMINI_APP_STATE_DIR
    ? path.resolve(env.GEMINI_APP_STATE_DIR)
    : path.join(os.homedir(), ".local", "state", "gemini-app-mcp");

  const workspacesDir = env.GEMINI_APP_WORKSPACES_DIR
    ? path.resolve(env.GEMINI_APP_WORKSPACES_DIR)
    : path.join(stateDir, "workspaces");

  const helperPath = env.GEMINI_APP_HELPER_PATH
    ? path.resolve(env.GEMINI_APP_HELPER_PATH)
    : path.join(PLUGIN_ROOT, "bin", "gemini-ax-helper");

  const defaultWaitMs = clampInt(env.GEMINI_APP_DEFAULT_WAIT_MS, 25000, 1000, 120000);
  const maxWaitMs = clampInt(env.GEMINI_APP_MAX_WAIT_MS, 120000, 1000, 300000);
  const pollIntervalMs = clampInt(env.GEMINI_APP_POLL_INTERVAL_MS, 2000, 100, 30000);

  return {
    maxTasks: env.GEMINI_APP_MAX_TASKS === "1" ? 1 : 2,
    allowedRepos: parseAllowedRepos(env.GEMINI_APP_ALLOWED_REPOS || ""),
    stateDir,
    workspacesDir,
    helperPath,
    driverMode: (env.GEMINI_APP_DRIVER || "ax").toLowerCase(),
    defaultWaitMs,
    maxWaitMs,
    pollIntervalMs,
    gitAuthorName: env.GEMINI_APP_GIT_AUTHOR_NAME || "Gemini Task",
    gitAuthorEmail: env.GEMINI_APP_GIT_AUTHOR_EMAIL || "agent@users.noreply.github.com",
  };
}

export function clampInt(raw, fallback, min, max) {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

/**
 * Enforce fail-closed repository allowlist.
 * Only exact canonicalized repositories listed in GEMINI_APP_ALLOWED_REPOS may be dispatched.
 */
export function assertRepoAllowed(repoPath, allowedRepos) {
  if (!Array.isArray(allowedRepos) || allowedRepos.length === 0) {
    const err = new Error(
      "No authorized source repositories configured. Set GEMINI_APP_ALLOWED_REPOS to a colon-separated list of authorized git repository paths."
    );
    err.code = "ALLOWLIST_EMPTY";
    throw err;
  }
  if (!repoPath || typeof repoPath !== "string") {
    const err = new Error("repo_path is required.");
    err.code = "INVALID_REPO_PATH";
    throw err;
  }

  let resolvedTarget;
  try { resolvedTarget = exactRoot(repoPath); } catch { /* deny below */ }
  const matched = resolvedTarget && allowedRepos.includes(resolvedTarget);
  if (!matched) {
    const err = new Error(
      "Repository must exactly match an existing root in GEMINI_APP_ALLOWED_REPOS."
    );
    err.code = "REPO_NOT_ALLOWED";
    throw err;
  }
  return resolvedTarget;
}
