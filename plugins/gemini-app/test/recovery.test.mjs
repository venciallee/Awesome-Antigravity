import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {loadConfig} from '../src/core/config.mjs'
import {TaskStore} from '../src/core/store.mjs'
import {runGit} from '../src/core/git-sandbox.mjs'
import {TaskOrchestrator} from '../src/core/orchestrator.mjs'
import {MockGeminiDriver} from '../src/driver/mock-driver.mjs'
import {StdioMcpServer} from '../src/mcp/server.mjs'

async function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(),'recovery-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const repo = join(root,'repo')
  fs.mkdirSync(repo)
  runGit(['init','-q'],repo)
  runGit(['-c','user.name=Agent','-c','user.email=agent@users.noreply.github.com',
    'commit','--allow-empty','-qm','initial'],repo)
  const config = loadConfig({GEMINI_APP_ALLOWED_REPOS:repo,GEMINI_APP_STATE_DIR:join(root,'state')})
  const store = new TaskStore(config.stateDir)
  const driver = new MockGeminiDriver()
  const orch = new TaskOrchestrator({config,store,driver})
  const dispatch = ()=>orch.dispatch({repo_path:repo,prompt:'example'})
  const {task_id,workspace_path,base_sha} = await dispatch()
  const lock = {...store.readLock(),pid:2147483647,acquiredAt:new Date(0).toISOString()}
  fs.writeFileSync(store.lockPath,JSON.stringify(lock))
  const commit = () => {
    fs.writeFileSync(join(workspace_path,'test.txt'),'example')
    runGit(['add','test.txt'],workspace_path)
    runGit(['commit','-qm','example'],workspace_path)
    return runGit(['rev-parse','HEAD'],workspace_path)
  }
  const view = receipt => ({state:'idle',conversationMatched:true,folderMatched:true,
    transcriptText:'GEMINI_TASK_RECEIPT: '+JSON.stringify({task_id,base_sha,...receipt})})
  return {driver,config,store,orch,dispatch,task_id,workspace_path,lock,commit,view}
}

test('pre-dispatch keeps a running task and recovers an exact handoff before taking a fresh lock',async t=>{
  const {driver,store,dispatch,task_id,lock,commit,view} = await fixture(t)
  const commit_sha = commit()
  await assert.rejects(dispatch(),e=>e.code==='TASK_LOCK_HELD' && e.recovery.reason==='gemini_running')
  assert.ok(store.owns(lock))
  driver.poll = async args=>{
    assert.equal(args.autoAllowFolder,false)
    return view({commit_sha,handoff:'verification',turn:1})
  }
  const fresh = await dispatch()
  assert.equal(store.getTask(task_id).status,'needs_parent')
  assert.equal(store.getTask(task_id).lastReceipt.commitSha,commit_sha)
  assert.equal(store.readLock().taskId,fresh.task_id)
  assert.equal(fs.readdirSync(join(store.stateDir,'archive')).length,1)
})

test('commit alone, stale receipt, mismatched window, edited tree and active UI never prove completion',async t=>{
  const {driver,store,orch,task_id,lock,commit,view,workspace_path} = await fixture(t)
  const commit_sha = commit()
  for(const state of [
    view({}),view({commit_sha,task_id:'other'}),view({commit_sha,base_sha:'0'.repeat(40)}),
    view({commit_sha,handoff:'verification',turn:2}),{...view({commit_sha}),folderMatched:false},
    {...view({commit_sha}),conversationMatched:false},{...view({commit_sha}),stopButtonVisible:true},
    {...view({commit_sha}),state:'awaiting_approval'}
  ]){
    driver.poll = async()=>state
    assert.equal((await orch.recover({task_id})).lock_released,false)
    assert.ok(store.owns(lock))
  }
  driver.poll = async()=>view({commit_sha})
  fs.writeFileSync(join(workspace_path,'pending'),'not committed')
  assert.equal((await orch.recover()).reason,'unverified_commit')
  assert.ok(store.owns(lock))
})

test('out-of-scope recovery exposes no repository metadata and only a local human may archive',async t=>{
  const {driver,config,store,orch,task_id,lock,commit,workspace_path} = await fixture(t)
  const sha = commit()
  config.allowedRepos = []
  let polls = 0
  driver.poll = async()=>{polls++;throw Error('unexpected')}
  const server = new StdioMcpServer({orchestrator:orch})
  const call = args=>server.handleToolCall({name:'gemini_recover',arguments:args})
  const result = (await call({})).structuredContent
  assert.equal(result.reason,'outside_authorized_scope')
  assert.ok(!JSON.stringify(result).includes(workspace_path))
  assert.ok(!JSON.stringify(result).includes(sha))
  assert.equal((await call({action:'archive',task_id,approved:true})).isError,true)
  assert.equal((await call({action:'archive'})).isError,true)
  driver.reviewArchive = async()=>({approved:false})
  assert.equal((await call({action:'archive',task_id})).structuredContent.status,'kept')
  assert.ok(store.owns(lock))
  driver.reviewArchive = async()=>({approved:true})
  assert.equal((await call({action:'archive',task_id})).structuredContent.status,'archived')
  assert.equal(polls,0)
  assert.equal(store.readLock(),null)
  assert.equal(store.getTask(task_id).status,'archived')
  assert.equal(runGit(['rev-parse','HEAD'],workspace_path),sha)
  assert.deepEqual(config.allowedRepos,[])
  assert.equal((await call({})).structuredContent.status,'no_lock')
})

test('a stale probe cannot release a replacement lock even for the same task ID',async t=>{
  const {driver,store,orch,task_id,lock,commit,view} = await fixture(t)
  const commit_sha = commit()
  driver.poll = async()=>{
    assert.ok(store.releaseLock(task_id,lock.token))
    store.acquireLock(task_id)
    return view({commit_sha})
  }
  assert.equal((await orch.recover()).lock_released,false)
  assert.equal(store.readLock().taskId,task_id)
  assert.notEqual(store.readLock().token,lock.token)
  assert.equal(store.getTask(task_id).status,'running')
})

test('only a confirmed pre-transfer interruption is automatically archived',async t=>{
  const {driver,store,orch,task_id} = await fixture(t)
  driver.poll = async()=>{throw Error('no window')}
  const task = store.getTask(task_id)
  store.saveTask({...task,status:'dispatching'})
  assert.equal((await orch.recover()).status,'user_review_required')
  store.saveTask({...task,status:'dispatching',preparedOnly:true})
  assert.equal((await orch.recover()).status,'archived')
  assert.equal(store.readLock(),null)
})

test('a deleted temporary source does not prevent startup or grant access to its checkout',async t=>{
  const {orch,driver,config,store,task_id} = await fixture(t)
  const oldRoot = config.allowedRepos[0]
  fs.renameSync(oldRoot,oldRoot+'-moved')
  config.allowedRepos = loadConfig({GEMINI_APP_ALLOWED_REPOS:oldRoot}).allowedRepos
  assert.deepEqual(config.allowedRepos,[])
  assert.equal((await orch.recover()).reason,'outside_authorized_scope')
  await assert.rejects(orch.status(),{code:"REPO_NOT_ALLOWED"})
  assert.ok(store.readLock())
  assert.equal(driver.callLog.length,1)
})

test('native confirmation cannot override a running or newly active task',async t=>{
  const {orch,store,driver,task_id,lock} = await fixture(t)
  let prompts=0
  driver.reviewArchive = async()=>{prompts++;return {approved:true}}
  const archive=()=>orch.recover({task_id,action:'archive'})
  assert.equal((await archive()).status,'busy')
  assert.equal(prompts,0)
  let n=0
  driver.poll = async()=>++n===1 ? {state:'idle',conversationMatched:false} :
    {state:'running',conversationMatched:true,folderMatched:true}
  assert.equal((await archive()).reason,'activity_detected')
  assert.equal(prompts,1)
  assert.ok(store.owns(lock))
})

test('concurrent recoveries leave one archive and no duplicate actions',async t=>{
  const {orch,store,driver,commit,view} = await fixture(t)
  const commit_sha = commit()
  driver.poll = async()=>view({commit_sha})
  const results=await Promise.all([orch.recover(),orch.recover()])
  assert.equal(results.filter(x=>x.lock_released).length,1)
  assert.equal(fs.readdirSync(join(store.stateDir,'archive')).length,1)
  assert.equal(driver.callLog.length,1)
})

test('an expired lock left after terminal state persistence is safely archived',async t=>{
  const {orch,store,task_id} = await fixture(t)
  store.saveTask({...store.getTask(task_id),status:'completed'})
  assert.equal((await orch.recover()).reason,'orphaned_terminal_lock')
  assert.equal(store.readLock(),null)
  assert.equal(store.getTask(task_id).status,'completed')
})

test('bound route restores a legacy delivery before feedback, without sending or skipping review',async t=>{
  const {driver,store,orch,task_id,commit,view} = await fixture(t)
  const commit_sha = commit()
  const route = 'sidebar.conversation.c_example'
  store.bind(task_id,route)
  let visible=false, sent=false
  driver.feedback=async()=>{sent=true}
  driver.focus=async args=>{
    assert.equal(args.route,route)
    visible=true
    return {}
  }
  driver.poll=async()=>{
    if (!visible) throw Object.assign(Error(),{code:'CONVERSATION_MISMATCH'})
    return view({commit_sha})
  }
  const result=await orch.feedback({task_id,feedback:'example'})
  assert.equal(result.feedback_sent,false)
  assert.equal(result.status,'completed')
  assert.equal(sent,false)
  assert.equal((await orch.result({task_id})).commit_verified,true)
})

test('missing route, draft and repeated recovery never unlock an unverified commit',async t=>{
  const {driver,store,orch,task_id,lock,commit} = await fixture(t)
  commit()
  let attempts=0
  driver.poll=async()=>{throw Object.assign(Error(),{code:'CONVERSATION_MISMATCH'})}
  driver.focus=async()=>{attempts++;throw Object.assign(Error(),{code:'INPUT_NOT_EMPTY'})}
  assert.equal((await orch.recover({task_id})).status,'pending_receipt')
  assert.equal(attempts,0)
  store.bind(task_id,'sidebar.conversation.c_example')
  for(let i=0;i<2;i++) assert.equal((await orch.recover({task_id})).lock_released,false)
  assert.equal(attempts,1)
  assert.ok(store.owns(lock))
})
