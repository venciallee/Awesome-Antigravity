import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {loadConfig} from "../src/core/config.mjs";
import {TaskStore} from "../src/core/store.mjs";
import {TaskOrchestrator} from "../src/core/orchestrator.mjs";
import {runGit} from "../src/core/git-sandbox.mjs";
import {projectOf} from "../src/core/project-grants.mjs";
import {isLikelyCredential} from "../src/core/snapshot-scan.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t, {allow = "task", listed = true} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),"approvals-")));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const repo = path.join(root,"source");
  const tree = path.join(root,"linked");
  const state = path.join(root,"state");
  fs.mkdirSync(repo);
  const git = (...args) => runGit(args,repo);
  git("init","-q");
  git("config","user.name","Agent");
  git("config","user.email","agent@users.noreply.github.com");
  git("commit","--allow-empty","-qm","seed");
  git("worktree","add","--detach","-q",tree,"HEAD");
  const calls = [];
  const plan = {allow, fail:null};
  function connect(client = "client-a") {
    const config = loadConfig({GEMINI_APP_STATE_DIR:state,...(listed ? {GEMINI_APP_ALLOWED_REPOS:repo} : {})});
    const store = new TaskStore(state,config);
    const run = operation => async args => {
      calls.push({operation, approved:args.approved === true, text:args.promptText});
      args.onAllowed(args.approved || plan.allow === "task" ? undefined : plan.allow);
      if (plan.fail) throw Object.assign(new Error("setup failed"),{code:plan.fail});
      return {state:"running"};
    };
    const driver = {
      requiresUserReview:true, dispatch:run("dispatch"), feedback:run("feedback"),
      reviewRepository:async () => { calls.push({operation:"repository"}); return {ok:true,decision:"deny"}; },
      poll:async () => { throw Object.assign(new Error("background"),{code:"CONVERSATION_MISMATCH"}); },
    };
    const orch = new TaskOrchestrator({config,store,driver});
    orch.initializeClient(client);
    return {orch,store,driver,config};
  }
  return {root,repo,tree,state,calls,plan,connect,git};
}

async function finish({orch,store}, task) {
  const saved = store.getTask(task.task_id);
  fs.writeFileSync(path.join(saved.workspacePath,".git",saved.receiptFile),JSON.stringify({
    task_id:saved.taskId,base_sha:saved.expectedParentSha,turn:saved.turnCount,commit_sha:"",answer_only:true}));
  assert.equal((await orch.wait({task_id:task.task_id})).status,"completed");
}

test("allowing a task covers its follow-ups, while another task still asks", async t => {
  const {repo,calls,connect} = fixture(t);
  const a = connect();
  const first = await a.orch.dispatch({repo_path:repo,prompt:"one"});
  assert.equal(first.status,"waiting_user_approval");
  await tick();
  await finish(a,first);
  const next = await a.orch.feedback({task_id:first.task_id,feedback:"two"});
  assert.equal(next.status,"dispatching");
  assert.match(next.next_step,/already approved/i);
  await tick();
  await finish(a,first);
  await a.orch.dispatch({repo_path:repo,prompt:"three"});
  await tick();
  assert.deepEqual(calls.map(c => c.approved),[false,true,false]);
});

test("always allow covers every verified worktree of the project for the same client only", async t => {
  const {repo,tree,state,calls,plan,connect} = fixture(t,{allow:"always"});
  const a = connect();
  await finish(a, await (async () => { const d = await a.orch.dispatch({repo_path:repo,prompt:"one"}); await tick(); return d; })());
  plan.allow = "task";
  assert.equal((await a.orch.preflight({repo_path:tree})).repository_access,"project");
  const second = await a.orch.dispatch({repo_path:tree,prompt:"two"});
  assert.equal(second.status,"dispatching");
  await tick();
  await finish(a,second);
  assert.deepEqual(calls.map(c => [c.operation,c.approved]),[["dispatch",false],["dispatch",true]]);

  const other = connect("client-b");
  await other.orch.dispatch({repo_path:repo,prompt:"three"});
  await tick();
  assert.equal(calls.at(-1).approved,false);
  assert.equal((await other.orch.preflight({repo_path:tree})).decision,"declined");

  const dir = path.join(state,"project-grants");
  const file = path.join(dir,fs.readdirSync(dir)[0]);
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  const grant = JSON.parse(fs.readFileSync(file,"utf8"));
  fs.writeFileSync(file,JSON.stringify({...grant,expiresAt:new Date(Date.now()-1000).toISOString()}));
  assert.equal((await connect().orch.preflight({repo_path:tree})).decision,"declined","expired grants ask again");
});

test("a folder that merely points at an approved project is not part of it", t => {
  const {root,repo,tree} = fixture(t);
  const main = projectOf(repo);
  assert.equal(main.common,path.join(repo,".git"));
  assert.deepEqual(projectOf(tree),main);
  const forged = path.join(root,"forged");
  fs.mkdirSync(forged);
  fs.copyFileSync(path.join(tree,".git"),path.join(forged,".git"));
  assert.equal(projectOf(forged),null);
  fs.writeFileSync(path.join(forged,".git"),"gitdir: "+path.join(repo,".git"));
  assert.equal(projectOf(forged),null);
  assert.equal(projectOf(root),null);
});

test("a desktop failure before sending keeps the approval for the identical request only", async t => {
  const {repo,calls,plan,connect} = fixture(t);
  const {orch,store} = connect();
  plan.fail = "PANEL_CHANGED";
  const failed = await orch.dispatch({repo_path:repo,prompt:"same"});
  await tick();
  const saved = store.getTask(failed.task_id);
  assert.equal(saved.status,"failed");
  assert.equal(saved.lastError.retry,true);
  assert.equal(saved.lastError.nothing_sent,true);
  plan.fail = null;
  await orch.dispatch({repo_path:repo,prompt:"different"});
  await tick();
  await orch.dispatch({repo_path:repo,prompt:"same"});
  await tick();
  assert.deepEqual(calls.map(c => c.approved),[false,false,true]);
});

test("an ambiguous send failure or a denial never keeps approval", async t => {
  const {repo,calls,plan,connect} = fixture(t);
  const {orch,store} = connect();
  for (const code of ["SEND_BUTTON_PRESS_FAILED","REVIEW_INTERRUPTED","USER_DECLINED"]) {
    plan.fail = code;
    const task = await orch.dispatch({repo_path:repo,prompt:"same"});
    await tick();
    assert.equal(store.getTask(task.task_id).lastError.retry,false,code);
  }
  assert.deepEqual(calls.map(c => c.approved),[false,false,false]);
});

test("credential review remembers reviewed lines and asks only about new ones", async t => {
  const {repo,git,connect} = fixture(t);
  const write = (name,text) => { fs.writeFileSync(path.join(repo,name),text); git("add",name); git("commit","-qm","x"); };
  const line = value => "password" + ' = "' + value + '"\n';
  write("a.ts",line("fixture-value-0001"));
  const {orch,driver} = connect();
  const shown = [];
  driver.reviewSnapshot = async ({files}) => { shown.push(files); return {approved:true}; };
  const first = await orch.preflight({repo_path:repo});
  assert.equal(first.decision,"allow_request");
  assert.equal(JSON.stringify(first).includes("a.ts"),false,"paths stay in the local dialog");
  write("a.ts","// moved down\n\n"+line("fixture-value-0001"));
  assert.equal((await orch.preflight({repo_path:repo})).decision,"previously_reviewed");
  write("b.ts",line("fixture-value-0002"));
  assert.equal((await orch.preflight({repo_path:repo})).decision,"allow_request");
  assert.deepEqual(shown,[["a.ts"],["b.ts"]]);
});

test("credential patterns skip code references and placeholders, never literals or config values", () => {
  const key = "pass" + "word";
  assert.equal(isLikelyCredential(`const ${key} = getPasswordFromKeychain();`,"x.ts"),false);
  assert.equal(isLikelyCredential(`${key}: credentials.password,`,"x.swift"),false);
  assert.equal(isLikelyCredential(`${key} = "your_password_here"`,"x.ts"),false);
  assert.equal(isLikelyCredential(`${key} = "correcthorsebattery"`,"x.ts"),true);
  assert.equal(isLikelyCredential(`${key} = hunter2hunter2`,"x.ts"),true);
  assert.equal(isLikelyCredential(`${key}: correcthorsebattery`,"config.yml"),true);
  assert.equal(isLikelyCredential("-----BEGIN " + "PRIVATE KEY-----","x.ts"),true);
});

test("clearing approvals makes projects, tasks and reviewed lines ask again", async t => {
  const {repo,state,calls,plan,connect} = fixture(t,{allow:"always"});
  const a = connect();
  const first = await a.orch.dispatch({repo_path:repo,prompt:"one"});
  await tick();
  await finish(a,first);
  plan.allow = "task";
  const run = command => execFileSync(process.execPath,[fileURLToPath(new URL("../scripts/approvals.mjs",import.meta.url)),command],
    {encoding:"utf8",env:{HOME:state,PATH:process.env.PATH,GEMINI_APP_STATE_DIR:state}});
  assert.match(run("list"),/client-a/);
  assert.match(run("clear"),/1 project/);
  const again = await a.orch.feedback({task_id:first.task_id,feedback:"two"});
  assert.equal(again.status,"waiting_user_approval");
  await tick();
  await a.orch.dispatch({repo_path:repo,prompt:"three"});
  await tick();
  assert.deepEqual(calls.map(c => c.approved),[false,false,false]);
  assert.throws(() => run("grant"),/Usage/);
});
