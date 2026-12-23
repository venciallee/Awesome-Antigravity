import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/core/config.mjs";
import { runGit } from "../src/core/git-sandbox.mjs";
import { TaskOrchestrator } from "../src/core/orchestrator.mjs";
import { canonicalizePath } from "../src/core/path-utils.mjs";
import { TaskStore } from "../src/core/store.mjs";
import { MockGeminiDriver } from "../src/driver/mock-driver.mjs";

function setupEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-app-orch-test-"));
  const repoDir = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(repoDir, { recursive: true });

  runGit(["init", "--quiet", "-b", "main"], repoDir);
  runGit(["config", "user.name", "Author"], repoDir);
  runGit(["config", "user.email", "agent@users.noreply.github.com"], repoDir);
  runGit(["config", "commit.gpgsign", "false"], repoDir);
  fs.writeFileSync(path.join(repoDir, "index.txt"), "hello\n");
  runGit(["add", "index.txt"], repoDir);
  runGit(["commit", "--quiet", "-m", "Init"], repoDir);
  const baseSha = runGit(["rev-parse", "HEAD"], repoDir).trim();

  const config = loadConfig({
    GEMINI_APP_ALLOWED_REPOS: repoDir,
    GEMINI_APP_STATE_DIR: stateDir,
    GEMINI_APP_DEFAULT_WAIT_MS: "500",
    GEMINI_APP_POLL_INTERVAL_MS: "25",
  });
  const store = new TaskStore(config.stateDir);
  return { root, repoDir, stateDir, baseSha, config, store };
}

test("full lifecycle: dispatch, auto-allow exact folder dialog, complete, result, rework feedback, no raw transcript persisted", async () => {
  const { root, repoDir, baseSha, config, store } = setupEnv();
  try {
    let dispatchedWorkspace = null;
    let firstCommitSha = null;
    let secondCommitSha = null;

    const driver = new MockGeminiDriver({
      onDispatch: (conv) => {
        dispatchedWorkspace = conv.workspacePath;
      },
      pollSteps: [{ type: "running" }],
    });

    const orch = new TaskOrchestrator({ config, store, driver });
    const dispatchRes = await orch.dispatch({
      repo_path: repoDir,
      prompt: "Update index.txt to hello world",
    });

    assert.equal(dispatchRes.status, "running");
    assert.equal(dispatchRes.base_sha, baseSha);

    // Duplicate dispatch while active MUST fail due to global single-task lock
    await assert.rejects(
      () => orch.dispatch({ repo_path: repoDir, prompt: "Second concurrent task" }),
      { code: "TASK_LOCK_HELD" }
    );

    // Simulate persistence across process restart: new store & orchestrator see the lock
    const restartedStore = new TaskStore(config.stateDir);
    const restartedOrch = new TaskOrchestrator({ config, store: restartedStore, driver });
    await assert.rejects(
      () => restartedOrch.dispatch({ repo_path: repoDir, prompt: "After restart" }),
      { code: "TASK_LOCK_HELD" }
    );

    // Simulate Gemini committing in the isolated workspace and emitting folder dialog + completion
    fs.writeFileSync(path.join(dispatchedWorkspace, "index.txt"), "hello world\n");
    runGit(["add", "index.txt"], dispatchedWorkspace);
    runGit(["commit", "--quiet", "-m", "Update greeting"], dispatchedWorkspace);
    firstCommitSha = runGit(["rev-parse", "HEAD"], dispatchedWorkspace).trim();

    const displayTmpPath = canonicalizePath(dispatchedWorkspace);
    const sensitiveBanner = "PRIVATE_WINDOW_TEXT_MUST_NOT_BE_SAVED_ON_DISK";
    driver.pollSteps = [
      {
        type: "approval_dialog",
        dialogText: `允许 Gemini 访问文件夹「\u2066${displayTmpPath}\u2069」吗？`,
      },
      {
        type: "complete",
        replyText: `${sensitiveBanner}\nUpdated index.txt.\nGEMINI_TASK_RECEIPT: {"task_id":"${dispatchRes.task_id}","base_sha":"${baseSha}","commit_sha":"${firstCommitSha}"}`,
      },
    ];

    const waitRes = await restartedOrch.wait({
      task_id: dispatchRes.task_id,
      timeout_ms: 2000,
      poll_interval_ms: 20,
    });

    assert.equal(waitRes.status, "completed");
    assert.equal(waitRes.timed_out, false);
    assert.equal(waitRes.auto_approved_folder_count, 1);
    assert.equal(driver.autoApprovedDialogs.length, 1);

    // Persisted task JSON MUST NOT contain full window conversation transcript
    const rawSaved = fs.readFileSync(restartedStore.taskPath(dispatchRes.task_id), "utf8");
    assert.equal(rawSaved.includes(sensitiveBanner), false);
    assert.equal(rawSaved.includes("lastTranscriptText"), false);
    assert.equal(rawSaved.includes(firstCommitSha), true);

    // Verify round 1 result
    const res1 = await restartedOrch.result({ task_id: dispatchRes.task_id });
    assert.equal(res1.verified, true);
    assert.equal(res1.headSha, firstCommitSha);
    assert.equal(res1.checks.linearHistory, true);
    assert.equal(res1.checks.receiptBaseShaMatches, true);
    assert.equal(res1.checks.receiptMatchesHead, true);

    // Send rework feedback into the SAME conversation
    const fbRes = await restartedOrch.feedback({
      task_id: dispatchRes.task_id,
      feedback: "Add exclamation mark",
    });
    assert.equal(fbRes.status, "running");
    assert.equal(fbRes.turn_count, 2);
    assert.equal(fbRes.expected_parent_sha, firstCommitSha);

    // Round 2 with WRONG-ROUND receipt (base_sha still round 1 baseSha) MUST fail verification!
    fs.writeFileSync(path.join(dispatchedWorkspace, "index.txt"), "hello world!\n");
    runGit(["add", "index.txt"], dispatchedWorkspace);
    runGit(["commit", "--quiet", "-m", "Add exclamation mark"], dispatchedWorkspace);
    secondCommitSha = runGit(["rev-parse", "HEAD"], dispatchedWorkspace).trim();

    driver.pollSteps = [
      {
        type: "complete",
        replyText: `Done rework.\nGEMINI_TASK_RECEIPT: {"task_id":"${dispatchRes.task_id}","base_sha":"${baseSha}","commit_sha":"${secondCommitSha}"}`,
      },
    ];
    await restartedOrch.wait({ task_id: dispatchRes.task_id, timeout_ms: 2000, poll_interval_ms: 20 });
    const wrongRoundRes = await restartedOrch.result({ task_id: dispatchRes.task_id });
    assert.equal(restartedStore.getTask(dispatchRes.task_id).lastReceipt, null);
    assert.equal(wrongRoundRes.verified, false);
    assert.equal(wrongRoundRes.checks.receiptBaseShaMatches, false);

    // Now test round 3 with proper base_sha === secondCommitSha -> verified === true
    await restartedOrch.feedback({
      task_id: dispatchRes.task_id,
      feedback: "Add trailing newline",
    });
    fs.writeFileSync(path.join(dispatchedWorkspace, "index.txt"), "hello world!!\n");
    runGit(["add", "index.txt"], dispatchedWorkspace);
    runGit(["commit", "--quiet", "-m", "Add second exclamation"], dispatchedWorkspace);
    const thirdCommitSha = runGit(["rev-parse", "HEAD"], dispatchedWorkspace).trim();

    driver.pollSteps = [
      {
        type: "complete",
        replyText: `Done rework 3.\nGEMINI_TASK_RECEIPT: {"task_id":"${dispatchRes.task_id}","base_sha":"${secondCommitSha}","commit_sha":"${thirdCommitSha}"}`,
      },
    ];
    await restartedOrch.wait({ task_id: dispatchRes.task_id, timeout_ms: 2000, poll_interval_ms: 20 });
    const res3 = await restartedOrch.result({ task_id: dispatchRes.task_id });
    assert.equal(res3.verified, true);
    assert.equal(res3.headSha, thirdCommitSha);
    assert.equal(res3.expectedParentSha, secondCommitSha);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acquireLock never steals a live lock whose task file is not yet written or previously terminal", () => {
  const { root, store } = setupEnv();
  try {
    // Case A: lock created before task JSON file is written -> second acquire MUST fail
    const lockA = store.acquireLock("gt_unwritten_task");
    assert.throws(() => store.acquireLock("gt_second_task"), { code: "TASK_LOCK_HELD" });
    assert.equal(store.readLock().token, lockA.token);
    store.releaseLock("gt_unwritten_task", lockA.token);

    // Case B: task was previously completed, then feedback acquires lock before updating task status
    store.saveTask({
      taskId: "gt_prev_done",
      status: "completed",
    });
    const lockB = store.acquireLock("gt_prev_done");
    assert.throws(() => store.acquireLock("gt_intruder"), { code: "TASK_LOCK_HELD" });
    assert.equal(store.readLock().token, lockB.token);
    store.releaseLock("gt_prev_done", lockB.token);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("concurrent feedback calls on completed task cannot both dispatch rework", async () => {
  const { root, repoDir, config, store } = setupEnv();
  try {
    let feedbackCalls = 0;
    const driver = new MockGeminiDriver({
      onFeedback: async () => {
        feedbackCalls += 1;
        await new Promise((r) => setTimeout(r, 60));
      },
    });
    const orch = new TaskOrchestrator({ config, store, driver });
    const d = await orch.dispatch({ repo_path: repoDir, prompt: "Initial" });
    driver.pollSteps = [{ type: "complete", replyText: "Done" }];
    await orch.wait({ task_id: d.task_id, timeout_ms: 1000, poll_interval_ms: 20 });

    const [r1, r2] = await Promise.allSettled([
      orch.feedback({ task_id: d.task_id, feedback: "Rework A" }),
      orch.feedback({ task_id: d.task_id, feedback: "Rework B" }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "TASK_LOCK_HELD");
    assert.equal(feedbackCalls, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cancel does not report success or release lock if stopping is not confirmed", async () => {
  const { root, repoDir, config, store } = setupEnv();
  try {
    const driver = new MockGeminiDriver({
      onCancel: async () => ({ ok: true, stopped: false, reason: "stop_button_not_visible" }),
    });
    const orch = new TaskOrchestrator({ config, store, driver });
    const d = await orch.dispatch({ repo_path: repoDir, prompt: "Running task" });

    await assert.rejects(() => orch.cancel({ task_id: d.task_id }), {
      code: "CANCEL_NOT_CONFIRMED",
    });

    // Task must NOT be cancelled and lock must STILL be held
    const st = await orch.status({ task_id: d.task_id });
    assert.equal(st.status, "running");
    assert.equal(store.readLock()?.taskId, d.task_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("wait vs cancel race does not resurrect cancelled task state", async () => {
  const { root, repoDir, config, store } = setupEnv();
  try {
    let releasePoll;
    const pollStarted = new Promise((resolve) => {
      releasePoll = resolve;
    });
    let finishPoll;
    const pollGate = new Promise((resolve) => {
      finishPoll = resolve;
    });

    const driver = new MockGeminiDriver({
      onPoll: async () => {
        releasePoll();
        await pollGate;
        return { type: "running" };
      },
    });
    const orch = new TaskOrchestrator({ config, store, driver });
    const d = await orch.dispatch({ repo_path: repoDir, prompt: "Race task" });

    const waitPromise = orch.wait({ task_id: d.task_id, timeout_ms: 2000, poll_interval_ms: 20 });
    await pollStarted;

    // Cancel completes while poll is still in flight
    const cancelRes = await orch.cancel({ task_id: d.task_id });
    assert.equal(cancelRes.status, "cancelled");
    assert.equal(cancelRes.lock_released, true);

    // Now let the stale in-flight poll resolve
    finishPoll();
    const waitRes = await waitPromise;
    assert.equal(waitRes.status, "cancelled");

    // Persisted status MUST still be cancelled (never resurrected to running)
    const persisted = store.getTask(d.task_id);
    assert.equal(persisted.status, "cancelled");
    assert.equal(store.readLock(), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("poll refuses to mark completed when conversationMatched or folderMatched is false", async () => {
  const { root, repoDir, config, store } = setupEnv();
  try {
    const driver = new MockGeminiDriver({
      pollSteps: [
        { type: "complete", conversationMatched: false, folderMatched: true, replyText: "Other chat" },
        { type: "complete", conversationMatched: true, folderMatched: false, replyText: "Other folder" },
      ],
    });
    const orch = new TaskOrchestrator({ config, store, driver });
    const d = await orch.dispatch({ repo_path: repoDir, prompt: "Check poll match" });

    // Poll 1: conversationMatched = false -> must NOT complete, must keep lock
    const st1 = await orch.status({ task_id: d.task_id, probe: true });
    assert.equal(st1.status, "running");
    assert.equal(st1.mismatch?.reason, "poll_context_mismatch_not_completed");
    assert.equal(st1.mismatch?.conversationMatched, false);
    assert.equal(store.readLock()?.taskId, d.task_id);

    // Poll 2: folderMatched = false -> must NOT complete, must keep lock
    const st2 = await orch.status({ task_id: d.task_id, probe: true });
    assert.equal(st2.status, "running");
    assert.equal(st2.mismatch?.reason, "poll_context_mismatch_not_completed");
    assert.equal(st2.mismatch?.folderMatched, false);
    assert.equal(store.readLock()?.taskId, d.task_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("non-folder approval pauses, and feedback blocks on mismatched conversation or draft", async () => {
  const { root, repoDir, config, store } = setupEnv();
  try {
    const driver = new MockGeminiDriver({
      pollSteps: [
        {
          type: "approval_dialog",
          dialogText: "允许 Gemini 运行命令 `rm -rf build` 吗？",
        },
      ],
    });
    const orch = new TaskOrchestrator({ config, store, driver });
    const d = await orch.dispatch({ repo_path: repoDir, prompt: "Test approval pause" });

    const waitRes = await orch.wait({ task_id: d.task_id, timeout_ms: 1000, poll_interval_ms: 20 });
    assert.equal(waitRes.status, "awaiting_approval");
    assert.equal(waitRes.timed_out, false);
    assert.equal(driver.autoApprovedDialogs.length, 0);
    assert.equal(waitRes.approval.reason, "high_risk_dialog_cue");

    // Finish task cleanly
    driver.pollSteps = [{ type: "complete", replyText: "Done" }];
    await orch.wait({ task_id: d.task_id, timeout_ms: 500, poll_interval_ms: 20 });

    // User has an unsent draft in feedback box -> refuse to overwrite
    driver.activeConversation.draftText = "user typing something";
    await assert.rejects(
      () => orch.feedback({ task_id: d.task_id, feedback: "Fix lint" }),
      { code: "INPUT_NOT_EMPTY" }
    );

    // User switched to a different conversation -> refuse to touch
    driver.activeConversation.draftText = "";
    driver.activeConversation.transcript = ["Some unrelated user chat"];
    await assert.rejects(
      () => orch.feedback({ task_id: d.task_id, feedback: "Fix lint" }),
      { code: "CONVERSATION_MISMATCH" }
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Rule One: a declined transfer is never retried, and the prompt stays out of state", async t => {
  const {root, repoDir, config, store} = setupEnv();
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  let attempts = 0;
  const driver = {async dispatch() {
    attempts++;
    throw Object.assign(new Error("Declined"), {code:"USER_DECLINED"});
  }};
  const orch = new TaskOrchestrator({config,store,driver});
  await assert.rejects(orch.dispatch({repo_path:repoDir,prompt:"sample confidential input"}),
    {code:"USER_DECLINED"});
  assert.equal(attempts,1);
  assert.equal(store.readLock(),null);
  assert.equal(store.listTasks()[0].status,"failed");
  assert.ok(!JSON.stringify(store.listTasks()).includes("sample confidential input"));
});

test("Rule One: state files must not be shared with other users", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"state-test-"));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  fs.chmodSync(root,0o755);
  assert.throws(() => new TaskStore(root),/private state/);
});

test("parent can take over sandbox checks and continue a blocked round without a dummy commit", async t => {
  const {root, repoDir, config, store, baseSha} = setupEnv();
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const driver = new MockGeminiDriver();
  const orch = new TaskOrchestrator({config,store,driver});
  const {task_id,workspace_path} = await orch.dispatch({repo_path:repoDir,prompt:"Update greeting"});
  const report = (turn, handoff, commit_sha = "") => {
    const data = {task_id,base_sha:baseSha,commit_sha,turn,handoff};
    driver.pollSteps.push({type:"complete", replyText:"GEMINI_TASK_RECEIPT: "+JSON.stringify(data)});
    return orch.wait({task_id});
  };
  const blocked = await report(1,"permission");
  assert.equal(blocked.status,"needs_parent");
  assert.match(blocked.handoff.next_step,/user/);
  assert.equal((await orch.result({task_id})).commit_verified,false);
  assert.equal(store.readLock(),null);

  const next = await orch.feedback({task_id,feedback:"Limit work to the offline change."});
  assert.equal(next.expected_parent_sha,baseSha);
  fs.writeFileSync(path.join(workspace_path,"index.txt"),"updated");
  runGit(["commit","-qam","example"],workspace_path);
  const head = runGit(["rev-parse","HEAD"],workspace_path);
  const waiting = await report(2,"verification",head);
  assert.equal(waiting.status,"needs_parent");
  const result = await orch.result({task_id});
  assert.equal(result.handoff.reason,"verification");
  assert.equal(result.commit_verified,true);
  assert.equal(result.verified,false);
  assert.equal(runGit(["rev-parse","HEAD"],repoDir),baseSha);
});

test("handoff is scoped to the turn and never forwards free-form instructions", async () => {
  const {parseReceipt,parentHandoff} = await import("../src/core/prompt-builder.mjs");
  const task = {taskId:"task-1",turnCount:2,expectedParentSha:"a".repeat(40)};
  const receipt = parseReceipt("GEMINI_TASK_RECEIPT: "+JSON.stringify({
    task_id:task.taskId,base_sha:task.expectedParentSha,turn:1,handoff:"untrusted text"
  }));
  assert.equal(parentHandoff(task,receipt),null);
  assert.equal(JSON.stringify(receipt).includes("untrusted text"),false);
  assert.equal(parentHandoff(task,{...receipt,turn:2}).reason,"uncertain");
});

test("native review returns immediately, holds the lock, then handles a separate feedback denial", async t => {
  const {root, repoDir, config, store} = setupEnv();
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const driver = new MockGeminiDriver();
  driver.requiresUserReview = true;
  let approve, deny;
  driver.dispatch = args => new Promise(resolve => {
    approve = () => {
      args.onAllowed();
      resolve({state:"running",autoApprovedFolder:true});
    };
  });
  driver.feedback = () => new Promise((resolve,reject) => {
    deny = () => reject(Object.assign(new Error("Declined"), {code:"USER_DECLINED"}));
  });
  const orch = new TaskOrchestrator({config,store,driver});
  const pending = await orch.dispatch({repo_path:repoDir,prompt:"Example"});
  const task_id = pending.task_id;
  assert.equal(pending.status,"waiting_user_approval");
  assert.equal((await orch.status({task_id,probe:true})).status,pending.status);
  assert.equal(driver.callLog.length,0);
  await assert.rejects(orch.cancel({task_id}), {code:"TRANSFER_IN_PROGRESS"});
  await assert.rejects(orch.dispatch({repo_path:repoDir,prompt:"duplicate"}),{code:"TASK_LOCK_HELD"});
  approve();
  assert.equal(store.getTask(task_id).status,"dispatching");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getTask(task_id).status,"running");
  driver.poll = async () => ({state:"idle",conversationMatched:true,folderMatched:true,
    transcriptText:"GEMINI_TASK_RECEIPT: "+JSON.stringify({task_id,base_sha:pending.base_sha,commit_sha:"",handoff:"sandbox",turn:1})});
  await orch.wait({task_id});
  // A task from an earlier version has no stored approval. Its follow-up still asks.
  store.saveTask({...store.getTask(task_id),transferApproval:null});
  const rework = await orch.feedback({task_id,feedback:"Example revision"});
  assert.equal(rework.status,"waiting_user_approval");
  assert.equal(rework.turn_count,2);
  deny();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.getTask(task_id).status,"cancelled");
  assert.equal(store.getTask(task_id).lastError.retry,false);
  assert.equal(store.getTask(task_id).transferApproval,null);
  assert.equal(store.readLock(),null);
});

test("explicit read-only probe recovers only a manually completed matching folder transfer", async t => {
  const {root, repoDir, config, store, baseSha} = setupEnv();
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const driver = new MockGeminiDriver();
  const orch = new TaskOrchestrator({config,store,driver});
  const {task_id} = await orch.dispatch({repo_path:repoDir,prompt:"test"});
  const initial = store.getTask(task_id);
  store.saveTask({...initial,status:"failed",lastError:{code:"FOLDER_APPROVAL_REQUIRED"}});
  store.releaseLock(task_id,store.readLock().token);
  const responses = [false,true];
  driver.poll = async ({autoAllowFolder}) => {
    assert.equal(autoAllowFolder,false);
    return {state:"idle",conversationMatched:true,folderMatched:responses.shift(),
      transcriptText:"GEMINI_TASK_RECEIPT: "+JSON.stringify({
        task_id,base_sha:baseSha,commit_sha:"",turn:1,handoff:"verification"
      })};
  };
  assert.equal((await orch.status({task_id})).status,"failed");
  assert.equal((await orch.status({task_id,probe:true})).status,"failed");
  assert.equal((await orch.status({task_id,probe:true})).status,"needs_parent");
  assert.equal((await orch.result({task_id})).verified,false);
  assert.equal(driver.callLog.length,1);
});

test("question and rework send only original queries and reject stale or dirty answer-only receipts",async t=>{
  const {root,repoDir,config,store,baseSha}=setupEnv();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const sent=[];
  const driver=new MockGeminiDriver({onFeedback:(_c,args)=>sent.push(args.promptText)});
  const orch=new TaskOrchestrator({config,store,driver});
  const {task_id,workspace_path}=await orch.dispatch({repo_path:repoDir,prompt:"Implement example"});
  const git=(...args)=>runGit(args,workspace_path);
  const commit=message=>{
    fs.writeFileSync(path.join(workspace_path,"index.txt"),message);
    git("commit","-qam",message);
    return git("rev-parse","HEAD");
  };
  const reply=async fields=>{
    driver.pollSteps=[{type:"complete",replyText:"GEMINI_TASK_RECEIPT: "+JSON.stringify({task_id,...fields})}];
    return orch.wait({task_id});
  };
  const sha=commit("first");
  await reply({base_sha:baseSha,commit_sha:sha,turn:1});
  const question="为什么？\n只解释，不改文件。";
  await orch.feedback({task_id,feedback:question});
  await reply({turn:2,answer_only:true,commit_sha:"",base_sha:sha,report:"因为空行也会被计数。"});
  const answer=await orch.result({task_id});
  assert.equal(answer.worker_report.text,"因为空行也会被计数。");
  assert.match(answer.worker_report.note,/untrusted/i);
  assert.equal(answer.answer_only,true);
  assert.equal(answer.commit_verified,false);
  assert.equal(answer.verified,false);
  assert.equal(git("rev-parse","HEAD"),sha);
  const {checkDelivery}=await import("../src/core/recovery.mjs");
  const task=store.getTask(task_id);
  assert.equal(checkDelivery(task,task.lastReceipt),true);
  assert.equal(checkDelivery(task,{...task.lastReceipt,turn:1}),false);
  fs.writeFileSync(path.join(workspace_path,"index.txt"),"pending");
  assert.equal(checkDelivery(task,task.lastReceipt),false);
  fs.writeFileSync(path.join(workspace_path,"index.txt"),"first");
  const revision="  修改边界条件，保留格式。\n";
  await orch.feedback({task_id,feedback:revision});
  assert.deepEqual(sent,[question,revision]);
  const updated=commit("second");
  await reply({turn:3,base_sha:sha,commit_sha:updated});
  const result=await orch.result({task_id});
  assert.equal(result.verified,true);
  assert.equal(result.expectedParentSha,sha);
  assert.equal(result.answer_only,false);
});

test("file receipt completes an off-screen round without focus or polling, and the route survives restart",async t=>{
  const {root,repoDir,config,store,baseSha}=setupEnv();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const id="sidebar.conversation.c_example";
  const calls=[];
  const driver={
    requiresUserReview:true,
    dispatch: async ()=>({state:"running",route:id}),
    feedback: async args=>{ calls.push([args.promptText,args.route]); return {state:"running"}; },
    poll: async ()=>{ calls.push("poll");throw Error("no window"); },
    focus: async ()=>{ calls.push("focus");throw Error("no focus"); },
  };
  const orch=new TaskOrchestrator({config,store,driver});
  const {task_id,workspace_path}=await orch.dispatch({repo_path:repoDir,prompt:"example"});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(store.route(task_id),id);
  const round=()=>JSON.parse(fs.readFileSync(path.join(workspace_path,".git","gemini-round.json")));
  const first=round();
  assert.equal(first.base_sha,baseSha);
  fs.writeFileSync(path.join(workspace_path,"index.txt"),"changed");
  runGit(["commit","-qam","test"],workspace_path);
  const sha=runGit(["rev-parse","HEAD"],workspace_path);
  const record={task_id,base_sha:baseSha,turn:1,commit_sha:sha};
  fs.writeFileSync(path.join(workspace_path,first.receipt_file),JSON.stringify(record));
  const restarted=new TaskOrchestrator({config,store:new TaskStore(config.stateDir),driver});
  const wait=await restarted.wait({task_id});
  assert.equal(wait.receipt_source,"file");
  const r=await restarted.result({task_id});
  assert.equal(r.verified,true);
  assert.equal(r.headSha,sha);
  assert.equal(store.readLock(),null);
  await restarted.feedback({task_id,feedback:"Explain this."});
  await new Promise(resolve=>setImmediate(resolve));
  const next=round();
  assert.notEqual(next.receipt_file,first.receipt_file);
  assert.equal(next.turn,2);
  assert.equal(next.base_sha,sha);
  fs.writeFileSync(path.join(workspace_path,next.receipt_file),JSON.stringify({
    task_id,base_sha:sha,turn:2,answer_only:true,commit_sha:""
  }));
  assert.equal((await restarted.recover({task_id})).status,"completed");
  assert.equal((await restarted.result({task_id})).answer_only,true);
  assert.deepEqual(calls,[["Explain this.",id]]);
});

test("malformed, stale, linked or unverified files never release a task or authorize a switch", async t=>{
  const {root,repoDir,config,store,baseSha}=setupEnv();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const driver={requiresUserReview:true,dispatch:async()=>({state:"running"}),
    poll:async()=>{throw Object.assign(new Error("background"),{code:"CONVERSATION_MISMATCH"})}};
  const orch=new TaskOrchestrator({config,store,driver});
  const {task_id,workspace_path}=await orch.dispatch({repo_path:repoDir,prompt:"example"});
  await new Promise(resolve=>setImmediate(resolve));
  const task=store.getTask(task_id);
  const file=path.join(workspace_path,".git",task.receiptFile);
  const receipt={task_id,base_sha:baseSha,turn:1,commit_sha:"",answer_only:true};
  for (const bad of ["{",{...receipt,report:"x".repeat(70000)},{...receipt,turn:2},{...receipt,task_id:"other"},
    {...receipt,base_sha:"a".repeat(40)},{...receipt,commit_sha:"b".repeat(40),answer_only:false}]) {
    fs.writeFileSync(file,typeof bad === "string"?bad:JSON.stringify(bad));
    assert.equal((await orch.recover({task_id})).lock_released,false);
  }
  const external=path.join(root,"external");
  fs.writeFileSync(external,JSON.stringify(receipt));
  fs.unlinkSync(file);
  fs.symlinkSync(external,file);
  assert.equal((await orch.recover({task_id})).lock_released,false);
  fs.unlinkSync(file);
  fs.linkSync(external,file);
  assert.equal((await orch.recover({task_id})).lock_released,false);
  assert.equal(store.getTask(task_id).status,"running");
});

test("dispatch and feedback fail fast with actionable remediation when AX permission is missing", async t => {
  const { root, repoDir, config, store, baseSha } = setupEnv();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  let allowPreflight = false;
  let dispatchCalls = 0;
  let feedbackCalls = 0;
  const driver = {
    requiresUserReview: true,
    async checkDesktopReady() {
      if (!allowPreflight) {
        throw Object.assign(new Error("Accessibility permission is not granted."), {
          code: "AX_PERMISSION_DENIED",
        });
      }
      return { ok: true };
    },
    async dispatch() {
      dispatchCalls += 1;
      return { state: "running" };
    },
    async feedback() {
      feedbackCalls += 1;
      return { state: "running" };
    },
  };
  const orch = new TaskOrchestrator({ config, store, driver });

  await assert.rejects(
    () => orch.dispatch({ repo_path: repoDir, prompt: "Implement feature" }),
    (err) => {
      assert.equal(err.code, "AX_PERMISSION_DENIED");
      assert.ok(err.message.includes("设备控制和数据访问"));
      assert.ok(err.message.includes("Accessibility"));
      assert.ok(err.remediation?.open_settings_command?.includes("Privacy_Accessibility"));
      assert.ok(Array.isArray(err.remediation?.steps) && err.remediation.steps.length >= 3);
      return true;
    },
  );
  assert.equal(dispatchCalls, 0);
  assert.equal(store.listTasks().length, 0, "no orphan task should be created when AX permission is missing");
  assert.equal(store.locks().length, 0, "no lock should remain held");

  // Once AX is granted, dispatch succeeds; if AX is later missing on feedback, feedback fails fast cleanly.
  allowPreflight = true;
  const started = await orch.dispatch({ repo_path: repoDir, prompt: "Implement feature" });
  await new Promise((resolve) => setImmediate(resolve));
  const saved = store.getTask(started.task_id);
  store.saveTask({ ...saved, status: "needs_parent", expectedParentSha: baseSha });
  const held = store.locks().find((l) => l.taskId === started.task_id);
  if (held) store.releaseLock(started.task_id, held.token);

  allowPreflight = false;
  await assert.rejects(
    () => orch.feedback({ task_id: started.task_id, feedback: "Follow-up fix" }),
    (err) => {
      assert.equal(err.code, "AX_PERMISSION_DENIED");
      assert.ok(err.remediation?.settings_pane_zh?.includes("设备控制和数据访问"));
      return true;
    },
  );
  assert.equal(feedbackCalls, 0);
  assert.equal(store.locks().length, 0, "feedback preflight failure must release task lock");
  assert.equal(store.getTask(started.task_id).status, "needs_parent");
});

test("wait applies exponential backoff on quiet polls and reports idle_detected after 5 minutes of inactivity", async (t) => {
  const { repoDir, stateDir, workspacesDir } = setupEnv(t);
  const config = loadConfig({
    GEMINI_APP_ALLOWED_REPOS: repoDir,
    GEMINI_APP_STATE_DIR: stateDir,
    GEMINI_APP_WORKSPACES_DIR: workspacesDir,
    GEMINI_APP_DRIVER: "mock",
    GEMINI_APP_POLL_INTERVAL_MS: "20",
  });
  const store = new TaskStore(stateDir);
  let pollCalls = 0;
  let stopVisible = true;
  const driver = {
    async dispatch() {
      return { ok: true, state: "running", autoApprovedFolder: true };
    },
    async poll() {
      pollCalls += 1;
      return {
        ok: true,
        state: "running",
        stopButtonVisible: stopVisible,
        feedbackBoxVisible: false,
        conversationMatched: true,
        folderMatched: true,
        transcriptText: "",
      };
    },
  };
  const orch = new TaskOrchestrator({ config, store, driver });
  const dispatched = await orch.dispatch({ repo_path: repoDir, prompt: "Long task" });

  // 450ms wait with 20ms base interval would do ~22 polls linearly; 1.5x backoff (capped at 160ms) does ~6-8.
  const firstWait = await orch.wait({
    task_id: dispatched.task_id,
    timeout_ms: 450,
    poll_interval_ms: 20,
  });
  assert.equal(firstWait.timed_out, true);
  assert.equal(typeof firstWait.idle_ms, "number");
  assert.equal(firstWait.idle_detected, undefined);
  assert.ok(pollCalls <= 11, `expected backoff to reduce poll count, observed ${pollCalls}`);

  // Backdate task updatedAt and workspace mtimes > 5 minutes.
  const staleTime = new Date(Date.now() - 360000);
  const taskFile = path.join(stateDir, "tasks", `${dispatched.task_id}.json`);
  const raw = JSON.parse(fs.readFileSync(taskFile, "utf8"));
  raw.updatedAt = staleTime.toISOString();
  fs.writeFileSync(taskFile, JSON.stringify(raw, null, 2));
  for (const target of [
    dispatched.workspace_path,
    path.join(dispatched.workspace_path, ".git", "HEAD"),
    path.join(dispatched.workspace_path, ".git", "index"),
  ]) {
    if (fs.existsSync(target)) fs.utimesSync(target, staleTime, staleTime);
  }

  // When stop_button is still visible, do NOT falsely report idle_detected.
  const activeWait = await orch.wait({
    task_id: dispatched.task_id,
    timeout_ms: 100,
    poll_interval_ms: 20,
  });
  assert.equal(activeWait.timed_out, true);
  assert.equal(activeWait.idle_detected, undefined);
  assert.equal(activeWait.stop_button_visible, true);

  // When stop_button is absent and no workspace/state activity occurred for >5m, report idle_detected.
  stopVisible = false;
  const idleWait = await orch.wait({
    task_id: dispatched.task_id,
    timeout_ms: 100,
    poll_interval_ms: 20,
  });
  assert.equal(idleWait.timed_out, true);
  assert.equal(idleWait.idle_detected, true);
  assert.ok(idleWait.idle_ms >= 300000);
  assert.match(idleWait.next_step, /5 minutes/i);
});
