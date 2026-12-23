import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertRepoAllowed } from "../src/core/config.mjs";
import {
  createIsolatedWorkspace,
  runGit,
  verifyWorkspaceResult,
} from "../src/core/git-sandbox.mjs";
import { buildDispatchPrompt, buildFeedbackPrompt } from "../src/core/prompt-builder.mjs";

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-app-git-test-"));
  const repoDir = path.join(root, "source-repo");
  fs.mkdirSync(repoDir, { recursive: true });

  runGit(["init", "--quiet", "-b", "main"], repoDir);
  runGit(["config", "user.name", "Test User"], repoDir);
  runGit(["config", "user.email", "agent@users.noreply.github.com"], repoDir);
  runGit(["config", "commit.gpgsign", "false"], repoDir);

  fs.writeFileSync(path.join(repoDir, "README.md"), "# Demo\n");
  runGit(["add", "README.md"], repoDir);
  runGit(["commit", "--quiet", "-m", "Initial commit"], repoDir);
  const firstSha = runGit(["rev-parse", "HEAD"], repoDir).trim();

  fs.writeFileSync(path.join(repoDir, "app.js"), "export const v = 1;\n");
  runGit(["add", "app.js"], repoDir);
  runGit(["commit", "--quiet", "-m", "Add app.js"], repoDir);
  const headSha = runGit(["rev-parse", "HEAD"], repoDir).trim();

  // Add uncommitted and untracked files in source repo to verify snapshot ignores them
  fs.writeFileSync(path.join(repoDir, "app.js"), "export const v = 999;\n");
  fs.writeFileSync(path.join(repoDir, "SECRET_UNTRACKED.txt"), "do not leak\n");

  return { root, repoDir, firstSha, headSha };
}

test("assertRepoAllowed fails closed and enforces exact canonical match", () => {
  const { root, repoDir } = makeTempRepo();
  try {
    assert.throws(() => assertRepoAllowed(repoDir, []), { code: "ALLOWLIST_EMPTY" });
    assert.throws(() => assertRepoAllowed(repoDir, [root]), { code: "REPO_NOT_ALLOWED" });

    const allowed = assertRepoAllowed(repoDir, [fs.realpathSync(repoDir)]);
    assert.equal(fs.realpathSync(allowed), fs.realpathSync(repoDir));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("createIsolatedWorkspace fetches depth=1 snapshot, embeds taskId in leaf dir, and uses generic GitHub noreply email", () => {
  const { root, repoDir, headSha } = makeTempRepo();
  const workspacesDir = path.join(root, "workspaces");

  try {
    const ws = createIsolatedWorkspace({
      sourceRepo: repoDir,
      baseRef: "HEAD",
      taskId: "gt_test_001",
      workspacesDir,
    });

    assert.equal(ws.baseSha, headSha);
    assert.equal(ws.branch, "gemini-task/gt_test_001");
    assert.equal(path.basename(ws.workspacePath).includes("gt_test_001"), true);
    assert.equal(runGit(["remote"], ws.workspacePath), "");
    assert.equal(runGit(["rev-parse", "HEAD"], ws.workspacePath), headSha);
    assert.equal(runGit(["rev-list", "--count", "HEAD"], ws.workspacePath), "1");
    assert.equal(runGit(["config", "--local", "user.name"], ws.workspacePath), "Gemini Task");
    assert.equal(
      runGit(["config", "--local", "user.email"], ws.workspacePath),
      "agent@users.noreply.github.com"
    );

    // Uncommitted and untracked source files MUST NOT leak into isolated snapshot
    assert.equal(
      fs.readFileSync(path.join(ws.workspacePath, "app.js"), "utf8"),
      "export const v = 1;\n"
    );
    assert.equal(fs.existsSync(path.join(ws.workspacePath, "SECRET_UNTRACKED.txt")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("only dispatch includes persistent rules and follow-ups preserve the exact query", () => {
  const dispatchPrompt = buildDispatchPrompt({
    taskId: "gt_p1",
    baseSha: "a".repeat(40),
    branch: "gemini-task/gt_p1",
    prompt: "Implement feature",
  });
  assert.match(dispatchPrompt, /one or more/i);
  assert.match(dispatchPrompt, /AGENTS\.md/);
  assert.match(dispatchPrompt, /install the project's declared dependencies/i);
  assert.match(dispatchPrompt, /state the assumption and continue/i);
  assert.match(dispatchPrompt, /"report"/);
  assert.doesNotMatch(dispatchPrompt, /offline|do not install|network access/i);
  assert.match(dispatchPrompt, /full 40-character commit SHA/i);

  const feedbackPrompt = buildFeedbackPrompt({
    taskId: "gt_p1",
    expectedParentSha: "b".repeat(40),
    branch: "gemini-task/gt_p1",
    feedback: "Fix edge case",
  });
  assert.match(dispatchPrompt,/Rule One:/);
  assert.match(dispatchPrompt,/every turn/);
  assert.ok(dispatchPrompt.endsWith("\nTask:\nImplement feature"));
  assert.equal(feedbackPrompt,"Fix edge case");
  const query = "  追问：为什么？\nFeedback:\n  keep formatting\n";
  assert.equal(buildFeedbackPrompt({feedback:query}),query);

  const taggedAntigravity = buildDispatchPrompt({
    taskId: "gt_p2",
    baseSha: "a".repeat(40),
    branch: "gemini-task/gt_p2",
    prompt: "Implement feature",
    clientName: "antigravity-client",
    sessionTitle: "PR T / UI Polish [v2]\nignored",
    repoName: "demo-repo",
  });
  assert.ok(taggedAntigravity.startsWith("[antigravity-PR-T-UI-Polish-v2] [GEMINI-TASK:gt_p2]\n"));

  const taggedCodexFallback = buildDispatchPrompt({
    taskId: "gt_p3",
    baseSha: "a".repeat(40),
    branch: "gemini-task/gt_p3",
    prompt: "Implement feature",
    clientName: "codex-mcp-client",
    repoName: "demo-repo",
  });
  assert.ok(taggedCodexFallback.startsWith("[codex-demo-repo] [GEMINI-TASK:gt_p3]\n"));

  const taggedClaude = buildDispatchPrompt({
    taskId: "gt_p4",
    baseSha: "a".repeat(40),
    branch: "gemini-task/gt_p4",
    prompt: "Implement feature",
    clientName: "claude-code",
    sessionTitle: "fix-auth",
  });
  assert.ok(taggedClaude.startsWith("[claude-fix-auth] [GEMINI-TASK:gt_p4]\n"));
});

test("verifyWorkspaceResult strictly validates task_id, base_sha, full 40-char commit_sha, branch, and linear history", () => {
  const { root, repoDir, headSha } = makeTempRepo();
  const workspacesDir = path.join(root, "workspaces");

  try {
    const ws = createIsolatedWorkspace({
      sourceRepo: repoDir,
      baseRef: "HEAD",
      taskId: "gt_test_002",
      workspacesDir,
    });

    // Make a single direct commit in the isolated workspace
    fs.writeFileSync(path.join(ws.workspacePath, "app.js"), "export const v = 2;\n");
    runGit(["add", "app.js"], ws.workspacePath);
    runGit(["commit", "--quiet", "-m", "Update v to 2"], ws.workspacePath);
    const newSha = runGit(["rev-parse", "HEAD"], ws.workspacePath).trim();

    const goodTranscript = `Done!\nGEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${headSha}","commit_sha":"${newSha}"}`;
    const okRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: goodTranscript,
      taskId: "gt_test_002",
    });

    assert.equal(okRes.verified, true);
    assert.equal(okRes.checks.remoteFree, true);
    assert.equal(okRes.checks.branchMatches, true);
    assert.equal(okRes.checks.hasNewCommit, true);
    assert.equal(okRes.checks.isNotMerge, true);
    assert.equal(okRes.checks.linearHistory, true);
    assert.equal(okRes.commits.length, 1);
    assert.equal(okRes.checks.workingTreeClean, true);
    assert.equal(okRes.checks.receiptTaskIdMatches, true);
    assert.equal(okRes.checks.receiptBaseShaMatches, true);
    assert.equal(okRes.checks.receiptCommitShaFull, true);
    assert.equal(okRes.checks.receiptMatchesHead, true);
    assert.equal(okRes.headSha, newSha);

    // 1. Reject empty task_id in receipt
    const emptyTaskIdRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"","base_sha":"${headSha}","commit_sha":"${newSha}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(emptyTaskIdRes.verified, false);
    assert.equal(emptyTaskIdRes.checks.receiptTaskIdMatches, false);

    // 2. Reject wrong task_id in receipt
    const wrongTaskIdRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_other","base_sha":"${headSha}","commit_sha":"${newSha}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(wrongTaskIdRes.verified, false);
    assert.equal(wrongTaskIdRes.checks.receiptTaskIdMatches, false);

    // 3. Reject wrong-round receipt (base_sha != expectedParentSha)
    const fakeOtherBase = "1".repeat(40);
    const wrongRoundRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${fakeOtherBase}","commit_sha":"${newSha}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(wrongRoundRes.verified, false);
    assert.equal(wrongRoundRes.checks.receiptBaseShaMatches, false);

    // 4. Reject abbreviated commit_sha
    const shortShaRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${headSha}","commit_sha":"${newSha.slice(0, 12)}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(shortShaRes.verified, false);
    assert.equal(shortShaRes.checks.receiptCommitShaFull, false);
    assert.equal(shortShaRes.checks.receiptMatchesHead, false);

    // 5. Reject wrong branch
    runGit(["checkout", "--quiet", "-b", "wrong-branch"], ws.workspacePath);
    const wrongBranchRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: goodTranscript,
      taskId: "gt_test_002",
    });
    assert.equal(wrongBranchRes.verified, false);
    assert.equal(wrongBranchRes.checks.branchMatches, false);
    runGit(["checkout", "--quiet", ws.branch], ws.workspacePath);

    // 6. Accept a second linear commit in the same round
    fs.writeFileSync(path.join(ws.workspacePath, "app.js"), "export const v = 3;\n");
    runGit(["add", "app.js"], ws.workspacePath);
    runGit(["commit", "--quiet", "-m", "Extra second commit"], ws.workspacePath);
    const secondSha = runGit(["rev-parse", "HEAD"], ws.workspacePath).trim();
    const extraCommitRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${headSha}","commit_sha":"${secondSha}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(extraCommitRes.verified, true);
    assert.deepEqual(extraCommitRes.commits.map(c => c.sha), [newSha, secondSha]);
    assert.deepEqual(extraCommitRes.warnings, []);

    // 7. Reject merge commit
    runGit(["checkout", "--quiet", "-b", "side-branch", headSha], ws.workspacePath);
    fs.writeFileSync(path.join(ws.workspacePath, "side.txt"), "side\n");
    runGit(["add", "side.txt"], ws.workspacePath);
    runGit(["commit", "--quiet", "-m", "Side commit"], ws.workspacePath);
    runGit(["checkout", "--quiet", ws.branch], ws.workspacePath);
    runGit(["reset", "--hard", "--quiet", headSha], ws.workspacePath);
    runGit(["merge", "--quiet", "--no-ff", "-m", "Merge side", "side-branch"], ws.workspacePath);
    const mergeSha = runGit(["rev-parse", "HEAD"], ws.workspacePath).trim();
    const mergeRes = verifyWorkspaceResult({
      workspacePath: ws.workspacePath,
      baseSha: headSha,
      expectedParentSha: headSha,
      expectedBranch: ws.branch,
      transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${headSha}","commit_sha":"${mergeSha}"}`,
      taskId: "gt_test_002",
    });
    assert.equal(mergeRes.verified, false);
    assert.equal(mergeRes.checks.isNotMerge, false);

    // 8. Reject a merge hidden below a normal commit, and rewritten history
    fs.writeFileSync(path.join(ws.workspacePath, "app.js"), "export const v = 4;\n");
    runGit(["commit", "--quiet", "-am", "On top of a merge"], ws.workspacePath);
    const verifyHead = (parent) => {
      const sha = runGit(["rev-parse", "HEAD"], ws.workspacePath);
      return verifyWorkspaceResult({
        workspacePath: ws.workspacePath, baseSha: headSha, expectedParentSha: parent, expectedBranch: ws.branch,
        transcriptText: `GEMINI_TASK_RECEIPT: {"task_id":"gt_test_002","base_sha":"${parent}","commit_sha":"${sha}"}`,
        taskId: "gt_test_002",
      });
    };
    assert.equal(verifyHead(headSha).verified, false);
    assert.equal(verifyHead(headSha).checks.isNotMerge, false);
    const rewritten = verifyHead(secondSha);
    assert.equal(rewritten.verified, false);
    assert.equal(rewritten.checks.linearHistory, false);

    // Source repo remains untouched
    assert.equal(runGit(["rev-parse", "HEAD"], repoDir), headSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Rule One blocks a tracked credential filename and any symlink before sharing", (t) => {
  const {root, repoDir} = makeTempRepo();
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const workspacesDir = path.join(root, "copies");
  const check = () => createIsolatedWorkspace({sourceRepo:repoDir, taskId:"gt_review",workspacesDir});
  fs.writeFileSync(path.join(repoDir,".env"), "sample");
  runGit(["add","-f",".env"],repoDir);
  runGit(["commit","-qm","example"],repoDir);
  assert.throws(check, {code:"SNAPSHOT_REVIEW_REQUIRED"});
  fs.unlinkSync(path.join(repoDir,".env"));
  fs.symlinkSync("../example", path.join(repoDir,"link"));
  runGit(["add","-A"],repoDir);
  runGit(["commit","-qm","example link"],repoDir);
  assert.throws(check, {code:"SNAPSHOT_REVIEW_REQUIRED"});
  assert.equal(fs.existsSync(workspacesDir),false);
});

test("snapshot omits the source fetch record and local checkout identity", t => {
  const {root, repoDir} = makeTempRepo();
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const {workspacePath} = createIsolatedWorkspace({
    sourceRepo:repoDir,taskId:"gt_identity",workspacesDir:path.join(root,"copies")
  });
  assert.equal(fs.existsSync(path.join(workspacePath,".git","FETCH_HEAD")),false);
  const log = fs.readFileSync(path.join(workspacePath,".git","logs","HEAD"),"utf8");
  assert.ok(log.includes("agent@users.noreply.github.com"));
  assert.ok(!log.includes(repoDir));
});
