import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {loadConfig} from "../src/core/config.mjs";
import {TaskStore} from "../src/core/store.mjs";
import {TaskOrchestrator} from "../src/core/orchestrator.mjs";
import {runGit} from "../src/core/git-sandbox.mjs";
import {MockGeminiDriver} from "../src/driver/mock-driver.mjs";
import {StdioMcpServer} from "../src/mcp/server.mjs";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),"gemini-access-")));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repo=path.join(root,"source");
  const tree=path.join(root,"linked tree");
  const state=path.join(root,"private-state");
  fs.mkdirSync(repo);
  runGit(["init","-q"],repo);
  runGit(["config","user.name","Agent"],repo);
  runGit(["config","user.email","agent@users.noreply.github.com"],repo);
  runGit(["commit","--allow-empty","-qm","seed"],repo);
  runGit(["worktree","add","--detach",tree,"HEAD"],repo);
  const alias=path.join(root,"alias");
  fs.symlinkSync(tree,alias);
  const prompts=[];
  function connect(name="client-a",decision="deny"){
    const config=loadConfig({GEMINI_APP_STATE_DIR:state,GEMINI_APP_ALLOWED_REPOS:repo});
    const store=new TaskStore(state);
    const driver=new MockGeminiDriver();
    driver.reviewRepository=async params=>{
      prompts.push(params);
      if (typeof decision==="function") return decision();
      return {ok:true,decision};
    };
    const orch=new TaskOrchestrator({config,store,driver});
    const server=new StdioMcpServer({orchestrator:orch});
    server.dispatchMethod("initialize",{clientInfo:{name}});
    const preview=(dir=tree)=>orch.preflight({repo_path:dir});
    const send=sha=>orch.dispatch({repo_path:tree,base_ref:sha,prompt:"example"});
    return {orch,driver,store,server,preview,send};
  }
  return {root,repo,tree,alias,state,prompts,connect};
}

test("unlisted linked tree prompts before any scan, deny leaves no grant, task or lock",async t=>{
  const {tree,alias,connect,prompts,state}=fixture(t);
  const {store,preview,driver,server}=connect();
  const response=await server.handleToolCall({name:"gemini_preflight",arguments:{repo_path:tree,decision:"always"}});
  assert.equal(response.isError,true);
  assert.equal(prompts.length,0);
  assert.equal((await preview(alias)).decision,"declined");
  assert.deepEqual(prompts,[{root:tree,client:"client-a"}]);
  assert.equal(store.readLock(),null);
  assert.equal(driver.callLog.length,0);
  assert.equal(fs.existsSync(path.join(state,"repository-grants")),false);
  assert.equal(fs.existsSync(path.join(state,"workspaces")),false);
});

test("once is pinned to one connection, commit and dispatch, and preserves task review",async t=>{
  const {alias,connect,prompts}=fixture(t);
  const a=connect("client-a","once");
  const r=await a.preview(alias);
  assert.equal(r.repository_access,"once");
  await assert.rejects(connect().send(r.base_sha),{code:"PREFLIGHT_REQUIRED"});
  await assert.rejects(a.send("HEAD"),{code:"PREFLIGHT_REQUIRED"});
  await a.preview();
  const task=await a.send(r.base_sha);
  assert.equal((await a.orch.status({task_id:task.task_id})).status,"running");
  await assert.rejects(a.send(r.base_sha),{code:"PREFLIGHT_REQUIRED"});
  await assert.rejects(connect("other").orch.status({task_id:task.task_id}),{code:"REPO_NOT_ALLOWED"});
  assert.equal(prompts.length,2);
});

test("always is hot across same-client connections and exact tree only, replacement invalidates it",async t=>{
  const {tree,alias,connect,prompts,root,state}=fixture(t);
  const second=connect();
  const a=connect("client-a","always");
  const r=await a.preview(alias);
  assert.equal(r.repository_access,"always");
  assert.equal((await second.preview()).decision,"no_pattern_match");
  assert.equal(prompts.length,1);
  assert.equal((await connect("client-b").preview()).decision,"declined");
  await assert.rejects(second.preview(root),{code:"REPO_NOT_ALLOWED"});
  const folder=path.join(state,"repository-grants");
  assert.equal(fs.statSync(path.join(folder,fs.readdirSync(folder)[0])).mode & 0o777,0o600);
  fs.renameSync(tree,tree+"-old");
  fs.mkdirSync(tree);
  runGit(["init","-q"],tree);
  assert.equal((await second.preview()).decision,"declined");
});

test("changing the worktree while the approval dialog is open aborts inspection",async t=>{
  const {tree,connect}=fixture(t);
  const a=connect("client-a",()=>{
    fs.renameSync(tree,tree+"-old");
    return {ok:true,decision:"always"};
  });
  await assert.rejects(a.preview(),{code:"REPOSITORY_CHANGED"});
});

test("repository permission does not grant risk or transfer approval",async t=>{
  const {tree,connect,state}=fixture(t);
  fs.writeFileSync(path.join(tree,"example"),"password = "+"z".repeat(20));
  runGit(["add","example"],tree);
  runGit(["commit","-qm","example"],tree);
  const a=connect("client-a","always");
  a.driver.reviewSnapshot=async()=>({approved:false});
  const r=await a.preview();
  assert.equal(r.decision,"declined");
  await assert.rejects(a.send(r.base_sha),{code:"PREFLIGHT_REQUIRED"});
  assert.equal(fs.existsSync(path.join(state,"repository-grants")),false);
  assert.equal(a.driver.callLog.length,0);
});

test("preflight queues on busy desktop guard instead of failing immediately with UI_BUSY",async t=>{
  const {connect,state}=fixture(t);
  const {TaskStore}=await import("../src/core/store.mjs");
  const holder=new TaskStore(state);
  const release=holder.tryUI();
  assert.ok(release);
  const timer=setTimeout(()=>release(),180);
  t.after(()=>clearTimeout(timer));
  const a=connect("client-a","once");
  const r=await a.preview();
  assert.equal(r.decision,"no_pattern_match");
  assert.equal(r.repository_access,"once");
});
