import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {setTimeout as sleep} from "node:timers/promises";
import {loadConfig} from "../src/core/config.mjs";
import {TaskStore} from "../src/core/store.mjs";
import {TaskOrchestrator} from "../src/core/orchestrator.mjs";
import {runGit} from "../src/core/git-sandbox.mjs";
import {workspaceActivityAt} from "../src/core/activity.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, env = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),"sync-")));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const repo = path.join(root,"source");
  fs.mkdirSync(path.join(repo,"nested"),{recursive:true});
  runGit(["init","-q"],repo);
  runGit(["config","user.name","Agent"],repo);
  runGit(["config","user.email","agent@users.noreply.github.com"],repo);
  fs.writeFileSync(path.join(repo,"nested","file.txt"),"one\n");
  runGit(["add","-A"],repo);
  runGit(["commit","-qm","seed"],repo);
  const config = loadConfig({GEMINI_APP_STATE_DIR:path.join(root,"state"),GEMINI_APP_ALLOWED_REPOS:repo,
    GEMINI_APP_SETTLE_IDLE_MS:"120",GEMINI_APP_QUIET_PROBE_MS:"150",...env});
  const store = new TaskStore(config.stateDir,config);
  const route = "sidebar.conversation.c_example";
  const view = {state:"idle",conversationMatched:true,folderMatched:true,stopButtonVisible:false,transcriptText:""};
  const driver = {requiresUserReview:true,
    dispatch:async ({onAllowed}) => { onAllowed(); return {state:"running",route}; },
    poll:async () => view};
  const orch = new TaskOrchestrator({config,store,driver});
  const task = await orch.dispatch({repo_path:repo,prompt:"example"});
  await tick();
  const work = task.workspace_path;
  const commit = name => {
    fs.writeFileSync(path.join(work,name),name);
    runGit(["add",name],work);
    runGit(["commit","-qm",name],work);
    return runGit(["rev-parse","HEAD"],work);
  };
  return {orch,store,driver,config,task,task_id:task.task_id,work,commit,view,route};
}

test("a turn that stops without a commit returns to the parent instead of running forever", async t => {
  const {orch,store,driver,view,task_id} = await fixture(t);
  driver.poll = async args => ({...view,...(args.includeReply ? {replyTail:"Which file should I change?"} : {})});
  const first = await orch.status({task_id});
  assert.equal(first.status,"running","one idle observation is not enough");
  const done = await orch.wait({task_id,timeout_ms:4000,poll_interval_ms:20});
  assert.equal(done.status,"needs_parent");
  assert.equal(done.handoff.reason,"no_delivery");
  assert.equal(store.readLock(task_id),null);
  const result = await orch.result({task_id});
  assert.equal(result.verified,false);
  assert.equal(result.worker_report.text,"Which file should I change?");
  assert.equal(result.worker_report.source,"window");
});

test("commits without a receipt are handed over as unverified, and a late receipt still counts", async t => {
  const {orch,store,task_id,task,work,commit} = await fixture(t);
  commit("a");
  const sha = commit("b");
  const done = await orch.wait({task_id,timeout_ms:4000,poll_interval_ms:20});
  assert.equal(done.status,"needs_parent");
  assert.equal(done.handoff.reason,"unverified_delivery");
  assert.equal((await orch.result({task_id})).commit_verified,false);
  fs.writeFileSync(path.join(work,".git",store.getTask(task_id).receiptFile),JSON.stringify({
    task_id,base_sha:task.base_sha,turn:1,commit_sha:sha,report:"Ran the tests."}));
  const late = await orch.result({task_id});
  assert.equal(late.status,"completed");
  assert.equal(late.commit_verified,true);
  assert.equal(late.worker_report.text,"Ran the tests.");
  assert.deepEqual(late.commits.map(c => c.subject),["a","b"]);
});

test("a running or recently edited turn is never settled", async t => {
  const {orch,store,driver,view,task_id,work} = await fixture(t);
  driver.poll = async () => ({...view,state:"running",stopButtonVisible:true});
  assert.equal((await orch.wait({task_id,timeout_ms:400,poll_interval_ms:20})).status,"running");
  driver.poll = async () => { fs.writeFileSync(path.join(work,"nested","file.txt"),String(Math.random())); return view; };
  assert.equal((await orch.wait({task_id,timeout_ms:400,poll_interval_ms:20})).status,"running");
  assert.ok(store.readLock(task_id));
});

test("a Gemini dialog seen while the task is in the background is reported at once", async t => {
  const {orch,driver,task_id} = await fixture(t);
  driver.poll = async () => { throw Object.assign(new Error("other chat"),
    {code:"CONVERSATION_MISMATCH",details:{dialogVisible:true}}); };
  const started = Date.now();
  const seen = await orch.wait({task_id,timeout_ms:5000,poll_interval_ms:20});
  assert.ok(Date.now()-started < 2000);
  assert.equal(seen.attention,"gemini_dialog_open");
  assert.match(seen.next_step,/user/i);
});

test("an answered approval does not leave a background task stuck", async t => {
  const {orch,store,driver,task_id} = await fixture(t);
  driver.poll = async () => ({state:"awaiting_approval",conversationMatched:true,folderMatched:true,approval:{reason:"x"}});
  assert.equal((await orch.wait({task_id})).status,"awaiting_approval");
  driver.poll = async () => { throw Object.assign(new Error("other"),{code:"CONVERSATION_MISMATCH"}); };
  assert.equal((await orch.wait({task_id,focus:false,timeout_ms:100,poll_interval_ms:20})).status,"running");
  assert.equal(store.getTask(task_id).status,"running");
});

test("a quiet background task is reopened once per interval, and focus:false forbids it", async t => {
  const {orch,driver,view,task_id,route} = await fixture(t);
  let visible = false;
  const focused = [];
  driver.focus = async args => { focused.push(args.route); visible = true; return {}; };
  driver.poll = async () => {
    if (!visible) throw Object.assign(new Error("other"),{code:"CONVERSATION_MISMATCH"});
    return view;
  };
  await orch.wait({task_id,focus:false,timeout_ms:400,poll_interval_ms:20});
  assert.deepEqual(focused,[]);
  const done = await orch.wait({task_id,timeout_ms:4000,poll_interval_ms:20});
  assert.deepEqual(focused,[route]);
  assert.equal(done.status,"needs_parent");
});

test("status looks at the live window by default and survives a probe error", async t => {
  const {orch,driver,view,task_id} = await fixture(t);
  let polls = 0;
  driver.poll = async () => { polls++; return {...view,state:"running",stopButtonVisible:true}; };
  await orch.status({task_id});
  assert.equal(polls,1);
  await orch.status({task_id,probe:false});
  assert.equal(polls,1);
  driver.poll = async () => { throw Object.assign(new Error("no permission"),{code:"AX_PERMISSION_DENIED"}); };
  const stale = await orch.status({task_id});
  assert.equal(stale.status,"running");
  assert.equal(stale.probe_error,"AX_PERMISSION_DENIED");
  await assert.rejects(orch.status({task_id,probe:true}),{code:"AX_PERMISSION_DENIED"});
});

test("activity includes edits in nested files and does not touch the worker's index", async t => {
  const {work} = await fixture(t);
  const index = path.join(work,".git","index");
  const old = new Date(Date.now()-3600000);
  for (const file of [work,index,path.join(work,".git","HEAD")]) fs.utimesSync(file,old,old);
  assert.ok(workspaceActivityAt(work) <= old.getTime()+1000);
  fs.writeFileSync(path.join(work,"nested","file.txt"),"two\n");
  assert.ok(Date.now()-workspaceActivityAt(work) < 5000);
  assert.ok(fs.statSync(index).mtimeMs <= old.getTime()+1000);
});

test("a dialog between two idle views restarts the settle time", async t => {
  const {orch,store,driver,view,task_id} = await fixture(t);
  const check = () => orch.recover({task_id},false);
  await check();
  driver.poll = async () => ({state:"awaiting_approval",conversationMatched:true,folderMatched:true,approval:{reason:"x"}});
  assert.equal((await check()).reason,"approval_pending");
  await sleep(200);
  driver.poll = async () => view;
  assert.equal((await check()).reason,"unverified_delivery");
  assert.ok(store.readLock(task_id));
});
