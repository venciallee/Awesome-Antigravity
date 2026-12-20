import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isFullSha, parseReceipt } from "./prompt-builder.mjs";
import { realpathSafe } from "./path-utils.mjs";

function buildCleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
  ]) {
    delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_ALLOW_PROTOCOL = "file";
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  delete env.GIT_TEMPLATE_DIR;
  return env;
}

export function runGit(args, cwd) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: buildCleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch (err) {
    const wrapped = new Error("Git operation failed. Inspect the checkout locally.");
    wrapped.code = "GIT_COMMAND_FAILED";
    throw wrapped;
  }
}

function inspectTree(sourceRepo, baseRef = "HEAD") {
  if (typeof baseRef !== "string" || !baseRef || baseRef.startsWith("-")) throw new Error("Invalid base_ref");
  const resolvedSource = realpathSafe(sourceRepo);
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isDirectory()) {
    const err = new Error(`Source repository directory does not exist: ${resolvedSource}`);
    err.code = "SOURCE_REPO_MISSING";
    throw err;
  }

  // Verify sourceRepo is a valid git repository and resolve baseRef to a committed SHA
  if (runGit(["rev-parse", "--show-toplevel"], resolvedSource) !== resolvedSource) {
    throw new Error("The authorized directory must itself be the repository root.");
  }
  const baseSha = runGit(["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`], resolvedSource).trim();
  if (!isFullSha(baseSha)) {
    const err = new Error(`Could not resolve base_ref "${baseRef}" to a commit SHA.`);
    err.code = "INVALID_BASE_REF";
    throw err;
  }

  const entries = runGit(["ls-tree", "-rz", baseSha], resolvedSource).split("\0");
  for (const entry of entries) {
    if (!entry) continue;
    const filename = entry.slice(entry.indexOf("\t") + 1);
    if (!/^100(644|755) blob /.test(entry) ||
        /(^|\/)(\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.aws|\.ssh|id_rsa|id_ed25519|[^/]+\.(pem|p12|pfx|key))($|\/)/i.test(filename)) {
      throw Object.assign(new Error("Snapshot includes a sensitive filename, link or submodule. Ask the user to select a reviewed, sanitized source."), {code:"SNAPSHOT_REVIEW_REQUIRED"});
    }
  }
  return {resolvedSource, baseSha};
}

// Scan committed text locally. Only counts leave this function. Never log
// git output, matching values, or paths (including on command errors).
export function scanSnapshot(sourceRepo, baseRef) {
  const {resolvedSource, baseSha} = inspectTree(sourceRepo, baseRef);
  const patterns = {
    jwt_like: "eyJ[A-Za-z0-9_-]{5,}[.][A-Za-z0-9_-]{4,}[.][A-Za-z0-9_-]{4,}",
    credential_like: `(api[_-]?key|access[_-]?token|auth[_-]?token|password|client[_-]?secret)["']?[[:space:]]*[:=][[:space:]]*["']?[[:alnum:]_+./=-]{12,}|bearer[[:space:]]+[[:alnum:]_+./=-]{16,}|-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----`,
  };
  const counts = {};
  for (const [category, pattern] of Object.entries(patterns)) {
    const result = spawnSync("git", ["grep", "--no-textconv", "-I", "-i", "-l", "-z",
      "-E", "-e", pattern, baseSha, "--"], {
      cwd:resolvedSource, env:{...buildCleanGitEnv(), LC_ALL:"C"}, timeout:15000,
      stdio:["ignore","pipe","ignore"],
    });
    if (result.error || ![0,1].includes(result.status)) {
      throw Object.assign(new Error("Local text scan incomplete. Stop and review locally."), {code:"SCAN_INCOMPLETE"});
    }
    counts[category] = result.stdout.reduce((n, b) => n + Number(b === 0), 0);
  }
  return {base_sha:baseSha, counts, flagged:Object.values(counts).some(n => n > 0)};
}

export function createIsolatedWorkspace({
  sourceRepo, baseRef = "HEAD", taskId, workspacesDir,
  authorName = "Gemini Task", authorEmail = "agent@users.noreply.github.com",
}) {
  const {resolvedSource, baseSha} = inspectTree(sourceRepo,baseRef);
  const branch = `gemini-task/${taskId}`;
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(taskId)) throw new Error("Invalid task ID");
  // Leaf directory name includes taskId to avoid basename collisions across tasks
  const workspacePath = path.join(path.resolve(workspacesDir), `repo-${taskId}`);
  fs.mkdirSync(workspacesDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(workspacePath, { mode: 0o700 });

  runGit(["init", "--quiet"], workspacePath);
  // Fetch directly by local path without registering any git remote
  runGit(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--depth=1", resolvedSource, baseSha], workspacePath);

  // Generic noreply identity & disable signing so host keys are never touched
  runGit(["config", "user.name", authorName], workspacePath);
  runGit(["config", "user.email", authorEmail], workspacePath);
  runGit(["config", "commit.gpgsign", "false"], workspacePath);
  runGit(["config", "tag.gpgsign", "false"], workspacePath);
  runGit(["checkout", "--quiet", "-B", branch, baseSha], workspacePath);

  // Defensive assertions: zero remotes and exact base commit
  const remotes = runGit(["remote"], workspacePath).trim();
  if (remotes !== "") {
    const err = new Error(`Isolated workspace unexpectedly has git remotes: ${remotes}`);
    err.code = "REMOTE_LEAK";
    throw err;
  }

  const actualHead = runGit(["rev-parse", "HEAD"], workspacePath).trim();
  if (actualHead !== baseSha) {
    const err = new Error(`Isolated HEAD (${actualHead}) does not match baseSha (${baseSha}).`);
    err.code = "SNAPSHOT_MISMATCH";
    throw err;
  }

  return {
    sourceRepo: resolvedSource,
    workspacePath: realpathSafe(workspacePath),
    branch,
    baseRef,
    baseSha,
  };
}

/**
 * Strictly verify isolated workspace state after a task round:
 * - No remotes added
 * - Checked out on exact expected task branch (not detached, not wrong branch)
 * - Exactly ONE new non-merge commit whose unique direct parent === expectedParentSha
 * - Clean working tree
 * - Receipt strictly matches non-empty task_id, base_sha === expectedParentSha,
 *   and full 40-char commit_sha === HEAD
 * Never merges into sourceRepo and never pushes.
 */
export function verifyWorkspaceResult({
  workspacePath,
  baseSha,
  expectedParentSha,
  expectedBranch = null,
  receipt = null,
  transcriptText = "",
  taskId = null,
}) {
  const resolvedWorkspace = realpathSafe(workspacePath);
  const remotes = runGit(["remote"], resolvedWorkspace)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const remoteFree = remotes.length === 0;

  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], resolvedWorkspace).trim();
  const targetBranch = expectedBranch || (taskId ? `gemini-task/${taskId}` : null);
  const branchMatches = Boolean(targetBranch && branch !== "HEAD" && branch === targetBranch);

  const headSha = runGit(["rev-parse", "HEAD"], resolvedWorkspace).trim();
  const revParentsLine = runGit(["rev-list", "--parents", "-n", "1", "HEAD"], resolvedWorkspace).trim();
  const actualParents = revParentsLine.split(/\s+/).slice(1);

  const statusPorcelain = runGit(["status", "--porcelain"], resolvedWorkspace);
  const uncommittedChanges = statusPorcelain
    ? statusPorcelain.split(/\r?\n/).filter(Boolean)
    : [];
  const workingTreeClean = uncommittedChanges.length === 0;

  const hasNewCommit = headSha !== expectedParentSha;
  const isNotMerge = actualParents.length === 1;
  const uniqueDirectParentMatches =
    hasNewCommit && isNotMerge && actualParents[0].toLowerCase() === String(expectedParentSha || "").toLowerCase();

  let isAncestor = false;
  let commitCountSinceExpectedParent = 0;
  if (hasNewCommit && isFullSha(expectedParentSha)) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", expectedParentSha, headSha], {
        cwd: resolvedWorkspace,
        env: buildCleanGitEnv(),
        stdio: "ignore",
      });
      isAncestor = true;
      commitCountSinceExpectedParent = Number.parseInt(
        runGit(["rev-list", "--count", `${expectedParentSha}..HEAD`], resolvedWorkspace).trim(),
        10
      );
    } catch {
      isAncestor = false;
    }
  }
  const singleCommitRound = uniqueDirectParentMatches && commitCountSinceExpectedParent === 1;

  const diffStat =
    headSha !== baseSha ? runGit(["diff", "--stat", `${baseSha}..HEAD`], resolvedWorkspace) : "";
  const changedFilesRaw =
    headSha !== baseSha
      ? runGit(["diff", "--name-status", `${baseSha}..HEAD`], resolvedWorkspace)
      : "";
  const changedFiles = changedFilesRaw
    ? changedFilesRaw.split(/\r?\n/).filter(Boolean)
    : [];

  const commitSubject = runGit(["log", "-1", "--pretty=%s", "HEAD"], resolvedWorkspace).trim();

  const resolvedReceipt = receipt || parseReceipt(transcriptText);
  const receiptFound = Boolean(resolvedReceipt);
  const receiptTaskId = resolvedReceipt?.taskId || null;
  const receiptBaseSha = resolvedReceipt?.baseSha || null;
  const receiptSha = resolvedReceipt?.commitSha || null;

  const hasValidExpectedTaskId = typeof taskId === "string" && taskId.trim().length > 0;
  const receiptTaskIdMatches = Boolean(
    hasValidExpectedTaskId &&
      typeof receiptTaskId === "string" &&
      receiptTaskId.trim().length > 0 &&
      receiptTaskId.trim() === taskId.trim()
  );
  const receiptBaseShaMatches = Boolean(
    isFullSha(expectedParentSha) &&
      isFullSha(receiptBaseSha) &&
      receiptBaseSha.toLowerCase() === expectedParentSha.toLowerCase()
  );
  const receiptCommitShaFull = isFullSha(receiptSha);
  const receiptMatchesHead = Boolean(
    receiptCommitShaFull && receiptSha.toLowerCase() === headSha.toLowerCase()
  );

  const warnings = [];
  if (!remoteFree) {
    warnings.push(`Isolated workspace has unexpected git remote(s): ${remotes.join(", ")}`);
  }
  if (!branchMatches) {
    warnings.push(
      `Workspace branch (${branch}) does not match expected task branch (${targetBranch || "unknown"}).`
    );
  }
  if (!hasNewCommit) {
    warnings.push("No new commit was created since the expected parent commit.");
  } else if (!isNotMerge) {
    warnings.push(
      `HEAD (${headSha}) is a merge commit with ${actualParents.length} parents; expected a single direct non-merge commit.`
    );
  } else if (!uniqueDirectParentMatches) {
    warnings.push(
      `HEAD (${headSha}) parent (${actualParents[0] || "none"}) does not match expected parent (${expectedParentSha}).`
    );
  } else if (!singleCommitRound) {
    warnings.push(
      `Expected exactly 1 commit since ${expectedParentSha}, found ${commitCountSinceExpectedParent}.`
    );
  }
  if (!workingTreeClean) {
    warnings.push(
      `Working tree is not clean (${uncommittedChanges.length} uncommitted change(s)).`
    );
  }
  if (!hasValidExpectedTaskId) {
    warnings.push("Expected task_id is empty; cannot verify receipt ownership.");
  }
  if (!receiptFound) {
    warnings.push("No GEMINI_TASK_RECEIPT found in the task output.");
  } else {
    if (!receiptTaskIdMatches) {
      warnings.push(
        `Task receipt task_id (${receiptTaskId || "empty"}) does not match expected task_id (${taskId || "empty"}).`
      );
    }
    if (!receiptBaseShaMatches) {
      warnings.push(
        `Task receipt base_sha (${receiptBaseSha || "empty"}) does not match expected round parent (${expectedParentSha}).`
      );
    }
    if (!receiptCommitShaFull) {
      warnings.push(
        `Task receipt commit_sha (${receiptSha || "empty"}) must be a full 40-character SHA.`
      );
    } else if (!receiptMatchesHead) {
      warnings.push(
        `Task receipt SHA (${receiptSha}) does not match workspace HEAD (${headSha}).`
      );
    }
  }

  const verified =
    remoteFree &&
    branchMatches &&
    hasNewCommit &&
    isNotMerge &&
    uniqueDirectParentMatches &&
    singleCommitRound &&
    workingTreeClean &&
    receiptFound &&
    receiptTaskIdMatches &&
    receiptBaseShaMatches &&
    receiptCommitShaFull &&
    receiptMatchesHead;

  return {
    verified,
    checks: {
      remoteFree,
      branchMatches,
      hasNewCommit,
      isNotMerge,
      directParentMatches: uniqueDirectParentMatches,
      singleCommitRound,
      ancestorMatches: isAncestor,
      workingTreeClean,
      receiptFound,
      receiptTaskIdMatches,
      receiptBaseShaMatches,
      receiptCommitShaFull,
      receiptMatchesHead,
    },
    warnings,
    branch,
    expectedBranch: targetBranch,
    baseSha,
    expectedParentSha,
    headSha,
    actualParents,
    commitCountSinceExpectedParent,
    commitSubject,
    receiptTaskId,
    receiptBaseSha,
    receiptSha,
    changedFiles,
    diffStat,
    uncommittedChanges,
    workspacePath: resolvedWorkspace,
    manualReviewHint:
      "Git checks cannot establish what other tools accessed. Review the diff, permissions and data sharing before integration. Return unresolved risks to the user.",
  };
}
