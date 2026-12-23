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

export const DEFAULT_MAX_TASKS = 10;
export const MIN_MAX_TASKS = 1;
export const MAX_MAX_TASKS = 100;

export function createCapacityError({ activeCount, maxTasks, activeTaskIds = [] }) {
  const suggested = Math.min(MAX_MAX_TASKS, Math.max(maxTasks + 10, maxTasks * 2));
  const atMax = maxTasks >= MAX_MAX_TASKS;
  const askUser = atMax
    ? `Already at the maximum supported concurrency (${MAX_MAX_TASKS}). Ask the user whether to wait for an active task to finish or check/archive an inactive lock with gemini_recover.`
    : `Ask the user whether they want to wait/recover existing tasks, or increase GEMINI_APP_MAX_TASKS from ${maxTasks} (for example to ${suggested}, up to ${MAX_MAX_TASKS}).`;
  const message = atMax
    ? `Concurrent task capacity reached (${activeCount}/${maxTasks} active slots, maximum supported limit). Check gemini_status or gemini_recover before retrying.`
    : `Concurrent task capacity reached (${activeCount}/${maxTasks} active slots in use). Ask the user whether to wait/recover existing tasks or increase GEMINI_APP_MAX_TASKS (default ${DEFAULT_MAX_TASKS}, max ${MAX_MAX_TASKS}, e.g. ${suggested}) in their MCP client env config and reload the client.`;
  const err = new Error(message);
  err.code = "TASK_LOCK_HELD";
  if (activeTaskIds[0]) err.activeTaskId = activeTaskIds[0];
  err.remediation = {
    reason: "task_capacity_reached",
    active_tasks: activeCount,
    max_tasks: maxTasks,
    default_max_tasks: DEFAULT_MAX_TASKS,
    max_supported_tasks: MAX_MAX_TASKS,
    env_var: "GEMINI_APP_MAX_TASKS",
    ...(atMax ? {} : { suggested_next_limit: suggested }),
    active_task_ids: activeTaskIds,
    ask_user: askUser,
    how_to_increase: {
      antigravity: `Add "GEMINI_APP_MAX_TASKS": "${suggested}" under mcpServers["gemini-app"].env in ~/.gemini/antigravity/mcp_config.json (or ~/.gemini/config/mcp_config.json), then reload Antigravity or reconnect the gemini-app MCP server.`,
      codex: `Add GEMINI_APP_MAX_TASKS = "${suggested}" under [mcp_servers.gemini-app.env] in ~/.codex/config.toml (or re-register with --env GEMINI_APP_MAX_TASKS=${suggested}), then reload Codex.`,
      claude: `Add "GEMINI_APP_MAX_TASKS": "${suggested}" under mcpServers["gemini-app"].env in ~/.claude.json, then reload Claude Code.`,
    },
    steps: [
      'Call gemini_status (without task_id) to inspect active tasks, or gemini_recover(action: "check", task_id: "...") to check whether any finished task can release its slot.',
      askUser,
      `To raise the limit, set GEMINI_APP_MAX_TASKS="${suggested}" in the gemini-app MCP server env config for every client sharing this state directory, then reload or reconnect the client.`,
    ],
  };
  return err;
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

  // How long a stopped turn stays quiet before it returns to the parent, and
  // how long a background task stays quiet before wait reopens its window.
  const settleIdleMs = clampInt(env.GEMINI_APP_SETTLE_IDLE_MS, 45000, 100, 600000);
  const quietProbeMs = clampInt(env.GEMINI_APP_QUIET_PROBE_MS, 120000, 100, 3600000);

  const maxTasks = clampInt(
    env.GEMINI_APP_MAX_TASKS,
    DEFAULT_MAX_TASKS,
    MIN_MAX_TASKS,
    MAX_MAX_TASKS
  );

  return {
    maxTasks,
    allowedRepos: parseAllowedRepos(env.GEMINI_APP_ALLOWED_REPOS || ""),
    stateDir,
    workspacesDir,
    helperPath,
    driverMode: (env.GEMINI_APP_DRIVER || "ax").toLowerCase(),
    defaultWaitMs,
    maxWaitMs,
    pollIntervalMs,
    settleIdleMs,
    quietProbeMs,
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
