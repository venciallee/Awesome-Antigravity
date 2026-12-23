import fs from "node:fs";
import path from "node:path";
import { buildCleanGitEnv, checkoutRemotes, checkoutStatus, runCheckoutGit, runGit } from "./git-command.mjs";
import { isFullSha, parseReceipt } from "./prompt-builder.mjs";
import { realpathSafe } from "./path-utils.mjs";

export { buildCleanGitEnv, runGit };

export function inspectTree(sourceRepo, baseRef = "HEAD") {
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

  const blobs = new Map();
  const entries = runGit(["ls-tree", "-rz", baseSha], resolvedSource).split("\0");
  for (const entry of entries) {
    if (!entry) continue;
    const filename = entry.slice(entry.indexOf("\t") + 1);
    if (!/^100(644|755) blob /.test(entry) ||
        /(^|\/)(\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.aws|\.ssh|id_rsa|id_ed25519|[^/]+\.(pem|p12|pfx|key))($|\/)/i.test(filename)) {
      throw Object.assign(new Error("Snapshot includes a sensitive filename, link or submodule. Ask the user to select a reviewed, sanitized source."), {code:"SNAPSHOT_REVIEW_REQUIRED"});
    }
    blobs.set(filename, entry.slice(0, entry.indexOf("\t")).split(" ")[2]);
  }
  return {resolvedSource, baseSha, blobs};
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

const MAX_LISTED_COMMITS = 100;

// Commits added on top of the round base, oldest first. History that was
// rewritten or contains a merge anywhere in the range is not linear.
function inspectRound(cwd, parentSha, headSha) {
  const none = {isAncestor:false, isNotMerge:true, linearHistory:false, commitCount:0, commits:[]};
  if (!isFullSha(parentSha) || headSha === parentSha) return none;
  let isAncestor = true;
  try {
    runCheckoutGit(["merge-base", "--is-ancestor", parentSha, headSha], cwd);
  } catch { isAncestor = false; }
  const commits = runCheckoutGit(["log", "--reverse", "--topo-order", "--format=%H%x00%P%x00%s", `${parentSha}..${headSha}`], cwd)
    .split("\n").filter(Boolean).map(line => {
      const [sha, parents, subject] = line.split("\0");
      return {sha, subject, parents:parents.split(" ").filter(Boolean)};
    });
  // The shallow root of an unrelated history has no parent and is not a merge.
  const isNotMerge = commits.every(commit => commit.parents.length <= 1);
  return {
    isAncestor, isNotMerge,
    linearHistory: isAncestor && isNotMerge && commits.length > 0,
    commitCount: commits.length,
    commits: commits.slice(-MAX_LISTED_COMMITS).map(({sha, subject}) => ({sha, subject})),
  };
}

/**
 * Strictly verify isolated workspace state after a task round:
 * - No remotes added
 * - Checked out on exact expected task branch (not detached, not wrong branch)
 * - One or more new commits in a straight line on top of expectedParentSha, no merges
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
  const remotes = checkoutRemotes(resolvedWorkspace);
  const remoteFree = remotes.length === 0;

  const branch = runCheckoutGit(["rev-parse", "--abbrev-ref", "HEAD"], resolvedWorkspace).trim();
  const targetBranch = expectedBranch || (taskId ? `gemini-task/${taskId}` : null);
  const branchMatches = Boolean(targetBranch && branch !== "HEAD" && branch === targetBranch);

  const headSha = runCheckoutGit(["rev-parse", "HEAD"], resolvedWorkspace).trim();
  const revParentsLine = runCheckoutGit(["rev-list", "--parents", "-n", "1", "HEAD"], resolvedWorkspace).trim();
  const actualParents = revParentsLine.split(/\s+/).slice(1);

  const statusPorcelain = checkoutStatus(resolvedWorkspace);
  const uncommittedChanges = statusPorcelain
    ? statusPorcelain.split(/\r?\n/).filter(Boolean)
    : [];
  const workingTreeClean = uncommittedChanges.length === 0;

  const hasNewCommit = headSha !== expectedParentSha;
  const {isAncestor, isNotMerge, linearHistory, commitCount, commits} =
    inspectRound(resolvedWorkspace, expectedParentSha, headSha);

  const diffStat =
    headSha !== baseSha ? runCheckoutGit(["diff", "--stat", `${baseSha}..HEAD`], resolvedWorkspace) : "";
  const changedFilesRaw =
    headSha !== baseSha
      ? runCheckoutGit(["diff", "--name-status", `${baseSha}..HEAD`], resolvedWorkspace)
      : "";
  const changedFiles = changedFilesRaw
    ? changedFilesRaw.split(/\r?\n/).filter(Boolean)
    : [];

  const commitSubject = runCheckoutGit(["log", "-1", "--pretty=%s", "HEAD"], resolvedWorkspace).trim();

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
  } else if (!isAncestor) {
    warnings.push(
      `HEAD (${headSha}) does not build on the expected parent (${expectedParentSha}). Earlier history was rewritten or replaced.`
    );
  } else if (!isNotMerge) {
    warnings.push(`The commits since ${expectedParentSha} include a merge; expected ordinary commits only.`);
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
    linearHistory &&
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
      linearHistory,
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
    commitCountSinceExpectedParent: commitCount,
    commits,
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
