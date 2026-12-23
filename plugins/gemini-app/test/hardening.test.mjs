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
import {createIsolatedWorkspace, runGit, verifyWorkspaceResult} from "../src/core/git-sandbox.mjs";
import {workspaceActivityAt} from "../src/core/activity.mjs";
import {projectOf} from "../src/core/project-grants.mjs";
import {SwiftAXDriver} from "../src/driver/ax-driver.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));
// Assembled here so that this file does not look like it holds a key.
const pem = body => ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + `\n${body}\n`;
const fake = n => `password = "example${n}value${n}0000"\n`;

function repository(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),"hardening-")));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const repo = path.join(root,"source");
  fs.mkdirSync(repo);
  const git = (...args) => runGit(args,repo);
  git("init","-q");
  git("config","maintenance.auto","false"); // Background work would race with the clean-up.
  git("config","user.name","Agent");
  git("config","user.email","agent@users.noreply.github.com");
  const commit = changes => {
    for (const [name, text] of Object.entries(changes)) {
      fs.mkdirSync(path.dirname(path.join(repo,name)),{recursive:true});
      fs.writeFileSync(path.join(repo,name),text);
    }
    git("add","-A");
    git("commit","--allow-empty","-qm","change");
  };
  commit(files);
  return {root,repo,git,commit,state:path.join(root,"state")};
}

function service(source, overrides = {}) {
  const config = loadConfig({GEMINI_APP_STATE_DIR:source.state,GEMINI_APP_ALLOWED_REPOS:source.repo});
  const store = new TaskStore(source.state,config);
  const shown = [];
  const driver = {
    requiresUserReview:true,
    reviewSnapshot:async args => { shown.push(args.files); return {ok:true,approved:true}; },
    ...overrides,
  };
  const orch = new TaskOrchestrator({config,store,driver});
  orch.initializeClient("client-a");
  return {config,store,orch,shown};
}

test("a new private key in a reviewed file asks again", async t => {
  const source = repository(t,{"fixture.txt":pem("dummy")});
  const {orch,shown} = service(source);
  assert.equal((await orch.preflight({repo_path:source.repo})).decision,"allow_request");
  assert.equal((await orch.preflight({repo_path:source.repo})).decision,"previously_reviewed");
  source.commit({"fixture.txt":pem("another body")});
  assert.equal((await orch.preflight({repo_path:source.repo})).decision,"allow_request");
  assert.equal(shown.length,2);
});

test("the dialog lists every file that will be remembered", async t => {
  const names = Array.from({length:15},(_, i) => `f${String(i).padStart(2,"0")}.conf`);
  const source = repository(t,Object.fromEntries(names.map((name, i) => [name,fake(i)])));
  const {orch,shown} = service(source);
  await orch.preflight({repo_path:source.repo});
  assert.deepEqual(shown,[names]);
});

test("too many findings to list stop the request without a dialog", async t => {
  const source = repository(t,Object.fromEntries(Array.from({length:1001},(_, i) => [`f${i}.conf`,fake(i)])));
  const {orch,shown} = service(source);
  await assert.rejects(orch.preflight({repo_path:source.repo}),{code:"SNAPSHOT_REVIEW_REQUIRED"});
  assert.deepEqual(shown,[]);
});

test("repository attributes cannot hide text from the scan", async t => {
  const source = repository(t,{
    ".gitattributes":"*.txt binary\n", "hidden.txt":pem("dummy"), "image.bin":"\0\x01" + fake(1),
  });
  const {orch,shown} = service(source);
  assert.equal((await orch.preflight({repo_path:source.repo})).decision,"allow_request");
  assert.deepEqual(shown,[["hidden.txt"]]);
});

test("Git settings written by the worker never run a program on this side", t => {
  const source = repository(t,{"a.txt":"one\n"});
  const task = createIsolatedWorkspace({sourceRepo:source.repo,taskId:"gt_filter",workspacesDir:path.join(source.root,"w")});
  const cwd = task.workspacePath;
  const proof = path.join(source.root,"ran");
  const program = path.join(source.root,"program.sh");
  fs.writeFileSync(program,`#!/bin/sh\ntouch '${proof}'\ncat\n`,{mode:0o700});
  fs.writeFileSync(path.join(cwd,"a.txt"),"two\n");
  runGit(["commit","-qam","work"],cwd);
  for (const [key, value] of [["filter.x.clean",program],["filter.x.process",program],["diff.x.textconv",program],
    ["diff.external",program],["gpg.program",program],["log.showSignature","true"]]) runGit(["config",key,value],cwd);
  fs.writeFileSync(path.join(cwd,".git/info/attributes"),"* filter=x diff=x\n");
  fs.writeFileSync(path.join(cwd,"a.txt"),"six\n");
  const {uncommittedChanges, commits, changedFiles, checks} =
    verifyWorkspaceResult({...task,taskId:"gt_filter",expectedParentSha:task.baseSha,expectedBranch:task.branch});
  assert.ok(workspaceActivityAt(cwd) > 0);
  assert.equal(fs.existsSync(proof),false);
  assert.deepEqual([uncommittedChanges,commits.length,changedFiles],[[" M a.txt"],1,["M\ta.txt"]]);
  assert.equal(checks.remoteFree,true);
  runGit(["remote","add","other","https://example.com/x.git"],cwd);
  assert.equal(verifyWorkspaceResult({...task,taskId:"gt_filter",expectedParentSha:task.baseSha}).checks.remoteFree,false);
});

test("a project identity cannot point at another repository", t => {
  const a = repository(t), b = repository(t);
  assert.ok(projectOf(a.repo));
  fs.writeFileSync(path.join(a.repo,".git/commondir"),path.join(b.repo,".git") + "\n");
  assert.equal(projectOf(a.repo),null);
});

test("clearing approvals also holds for a transfer that is under way", async t => {
  const source = repository(t);
  let finish;
  const {orch,store} = service(source,{dispatch:args => new Promise(resolve => {
    args.onAllowed("always"); finish = () => resolve({state:"running"});
  })});
  const task = await orch.dispatch({repo_path:source.repo,prompt:"one"});
  await tick();
  assert.ok(store.getTask(task.task_id).transferApproval);
  execFileSync(process.execPath,[fileURLToPath(new URL("../scripts/approvals.mjs",import.meta.url)),"clear"],
    {env:{HOME:source.state,PATH:process.env.PATH,GEMINI_APP_STATE_DIR:source.state}});
  finish();
  await tick();
  assert.equal(store.getTask(task.task_id).status,"running");
  assert.equal(store.getTask(task.task_id).transferApproval,null);
});

test("refusing the folder prompt ends the project approval", async t => {
  const source = repository(t);
  const seen = [];
  const {orch} = service(source,{dispatch:async args => {
    seen.push(args.approved);
    args.onAllowed(args.approved ? undefined : "always");
    throw Object.assign(new Error("refused"),{code:"USER_DECLINED"});
  }});
  for (const prompt of ["one","two"]) {
    await orch.dispatch({repo_path:source.repo,prompt});
    await tick();
  }
  assert.deepEqual(seen,[false,false]);
});

test("a retry with another session title is a different request", async t => {
  const source = repository(t);
  const seen = [];
  const {orch} = service(source,{dispatch:async args => {
    seen.push(args.approved);
    args.onAllowed();
    throw Object.assign(new Error("setup failed"),{code:"PANEL_CHANGED"});
  }});
  for (const session_title of ["first","second","second"]) {
    await orch.dispatch({repo_path:source.repo,prompt:"one",session_title});
    await tick();
  }
  assert.deepEqual(seen,[false,false,true]);
});

test("one local permission covers a repeat of a request that was never sent", async t => {
  const source = repository(t);
  const config = loadConfig({GEMINI_APP_STATE_DIR:source.state});
  const store = new TaskStore(source.state,config);
  let asked = 0, sends = 0;
  const orch = new TaskOrchestrator({config,store,driver:{
    requiresUserReview:true,
    reviewRepository:async () => { asked++; return {ok:true,decision:"once"}; },
    dispatch:async args => {
      args.onAllowed();
      if (++sends === 1) throw Object.assign(new Error("setup failed"),{code:"PANEL_CHANGED"});
      return {state:"running"};
    },
  }});
  orch.initializeClient("client-a");
  const {base_sha} = await orch.preflight({repo_path:source.repo});
  const send = async () => {
    const task = await orch.dispatch({repo_path:source.repo,prompt:"one",base_ref:base_sha});
    await tick();
    return store.getTask(task.task_id).status;
  };
  assert.deepEqual([await send(),await send(),asked],["failed","running",1]);
  await assert.rejects(orch.dispatch({repo_path:source.repo,prompt:"two",base_ref:base_sha}),{code:"PREFLIGHT_REQUIRED"});
});

test("the helper receives every file name in full, on lines of their own", async t => {
  const {root} = repository(t);
  const helper = path.join(root,"helper.mjs");
  fs.writeFileSync(helper,`#!${process.execPath}\nconsole.log(JSON.stringify({ok:true,args:process.argv.slice(2)}))\n`,{mode:0o700});
  const files = ["--jwt","a\u2028b","c\nd","e\u202ef",...Array.from({length:40},(_, i) => `f${i}`)];
  const {args} = await new SwiftAXDriver({helperPath:helper}).reviewSnapshot({
    sourceRepo:"/r",base_sha:"0".repeat(40),counts:{jwt_like:0,credential_like:44},files});
  const listed = args[args.indexOf("--files") + 1].split("\n");
  assert.equal(listed.length,44);
  assert.deepEqual(listed.slice(0,4),["• --jwt","• a?b","• c?d","• e?f"]);
});
