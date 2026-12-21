import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {loadConfig} from '../src/core/config.mjs'
import {runGit} from '../src/core/git-sandbox.mjs'
import {TaskStore} from '../src/core/store.mjs'
import {TaskOrchestrator} from '../src/core/orchestrator.mjs'

function setup(t, { maxTasks } = {}) {
  const root = fs.mkdtempSync(join(tmpdir(),'pair-'))
  const clients = []
  t.after(async ()=>{
    for(const p of clients) {
      if(p.exitCode !== null || p.signalCode !== null) continue
      const closed = new Promise(resolve=>p.once('close',resolve))
      p.kill()
      await closed
    }
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100})
  })
  const repos = ['first','second'].map(label=>{
    const dir=join(root,label)
    fs.mkdirSync(dir)
    runGit(['init','-q'],dir)
    runGit(['-c','user.name=Agent','-c','user.email=agent@users.noreply.github.com',
      'commit','--allow-empty','-qm',label],dir)
    return dir
  })
  const config = loadConfig({
    GEMINI_APP_STATE_DIR:join(root,'state'),
    GEMINI_APP_ALLOWED_REPOS:repos.join(':'),
    ...(maxTasks !== undefined ? { GEMINI_APP_MAX_TASKS: String(maxTasks) } : {}),
  })
  let visible, active=0, peak=0
  const approvals=[], sent=[], replies=new Map()
  const driver = {
    requiresUserReview:true,
    dispatch:({taskId,peer,onAllowed})=>new Promise(resolve=>{
      peak=Math.max(peak,++active)
      approvals.push(()=>{
        onAllowed()
        visible=taskId
        sent.push(taskId)
        active--
        resolve({state:'running',peerKey:peer ? 'sidebar.conversation.c_testfirst' : ''})
      })
    }),
    async poll({taskId}){
      if (visible!==taskId) throw Object.assign(new Error('background'),{code:'CONVERSATION_MISMATCH'})
      return {state:replies.has(taskId)?'idle':'running',conversationMatched:true,folderMatched:true,
        transcriptText:replies.get(taskId)||''}
    },
    async focus({taskId,peer,route}){
      assert.equal(peer.taskId,visible)
      assert.equal(route,'sidebar.conversation.c_testfirst')
      visible=taskId
      return {peerKey:'sidebar.conversation.c_testsecond'}
    },
  }
  const client=()=>new TaskOrchestrator({store:new TaskStore(config.stateDir,config),config,driver})
  const a=client(), b=client()
  const send=(c,i)=>c.dispatch({repo_path:repos[i],prompt:'example'})
  const commit = (task,file)=>{
    const dir=task.workspace_path
    fs.writeFileSync(join(dir,file),'example')
    runGit(['add',file],dir)
    runGit(['commit','-qm',file],dir)
    const sha=runGit(['rev-parse','HEAD'],dir)
    replies.set(task.task_id,'GEMINI_TASK_RECEIPT: '+JSON.stringify({task_id:task.task_id,
      base_sha:task.base_sha,commit_sha:sha}))
    return sha
  }
  return {a,b,send,commit,approvals,sent,peak:()=>peak,config,driver,clients}
}

async function until(check, timeout=5000) {
  const end=Date.now()+timeout
  while(!check() && Date.now()<end) await sleep(25)
  assert.ok(check())
}

test('two clients queue desktop access, bind distinct receipts and release only their own slot',async t=>{
  const {a,b,send,commit,approvals,sent,peak}=setup(t, { maxTasks: 2 })
  const [first,second]=await Promise.all([send(a,0),send(b,1)])
  assert.equal(first.status,'waiting_user_approval')
  assert.equal(second.status,'queued')
  assert.notEqual(first.workspace_path,second.workspace_path)
  assert.equal(approvals.length,1)
  assert.equal((await a.status()).tasks.length,2)
  await assert.rejects(a.wait({}),{code:'TASK_ID_REQUIRED'})
  await assert.rejects(b.recover(),{code:'TASK_ID_REQUIRED'})
  await assert.rejects(send(a,1),err=>{
    assert.equal(err.code,'TASK_LOCK_HELD')
    assert.equal(err.remediation?.reason,'task_capacity_reached')
    assert.equal(err.remediation?.active_tasks,2)
    assert.equal(err.remediation?.max_tasks,2)
    assert.equal(err.remediation?.env_var,'GEMINI_APP_MAX_TASKS')
    assert.ok(err.remediation?.how_to_increase?.antigravity?.includes('GEMINI_APP_MAX_TASKS'))
    return true
  })
  approvals[0]()
  await until(()=>approvals.length===2)
  approvals[1]()
  await until(()=>b.store.getTask(second.task_id).status==='running')
  assert.deepEqual(sent,[first.task_id,second.task_id])
  assert.equal(peak(),1)
  const sha1=commit(first,'one')
  const sha2=commit(second,'two')
  const background=await a.wait({task_id:first.task_id,focus:false,timeout_ms:500})
  assert.equal(background.background,true)
  assert.equal(background.candidate_head,sha1)
  assert.equal(a.store.locks().length,2)
  assert.equal((await b.recover({task_id:second.task_id})).status,'completed')
  assert.equal(b.store.readLock().taskId,first.task_id)
  assert.equal((await b.result({task_id:second.task_id})).headSha,sha2)
  const result=await a.wait({task_id:first.task_id})
  assert.equal(result.status,'completed')
  assert.equal((await a.result({task_id:first.task_id})).commit_verified,true)
  assert.equal(a.store.locks().length,0)
})

test('cancel before approval leaves the original task untouched and never sends the queued prompt',async t=>{
  const {a,b,send,approvals,sent}=setup(t)
  const first=await send(a,0)
  const second=await send(b,1)
  assert.equal(second.status,'queued')
  const result=await b.cancel({task_id:second.task_id})
  assert.equal(result.status,'cancelled')
  assert.equal(result.stopped_in_app,false)
  approvals[0]()
  await sleep(350)
  assert.deepEqual(sent,[first.task_id])
  assert.equal(a.store.readLock().taskId,first.task_id)
})

test('a second client cannot take over a task outside its allowlist',async t=>{
  const {a,b,send,approvals,config}=setup(t)
  const first=await send(a,0)
  approvals[0]()
  await until(()=>a.store.getTask(first.task_id).status==='running')
  b.config={...config,allowedRepos:[config.allowedRepos[1]]}
  await assert.rejects(send(b,1),{code:'TASK_LOCK_HELD'})
  await assert.rejects(b.wait({task_id:first.task_id,focus:true}),{code:'REPO_NOT_ALLOWED'})
  assert.equal(approvals.length,1)
})

test('separate MCP processes serialize permission prompts and keep watching both checkouts', {timeout:40000}, async t=>{
  const {spawn} = await import('node:child_process')
  const {createInterface} = await import('node:readline')
  const {fileURLToPath} = await import('node:url')
  const {config, a, clients} = setup(t)
  const dir = config.stateDir
  const helper = join(dir,'fixture')
  fs.writeFileSync(helper,`#!/bin/bash
set -eu
state=$GEMINI_APP_STATE_DIR
op=$1
shift
while [ "$#" -gt 1 ]; do
  case "$1" in
    --task-id) id=$2;;
    --auto-allow-folder) auto=$2;;
  esac
  shift 2
done
case "$op" in
  dispatch)
    mkdir "$state/desktop" || exit 2
    echo "$id" >> "$state/prompts"
    for i in {1..100}; do
      test -f "$state/$id.allowed" && break
      sleep 0.1
    done
    test -f "$state/$id.allowed" || exit 3
    echo REVIEW_ALLOWED >&2
    rmdir "$state/desktop"
    echo '{"ok":true,"state":"running"}';;
  poll)
    test "$auto" = false || exit 4
    if test -f "$state/$id.reply"; then cat "$state/$id.reply"; else
      echo '{"ok":true,"state":"running","conversationMatched":true,"folderMatched":true}'
    fi;;
  *) exit 5;;
esac
`,{mode:0o700})
  function client(){
    const p=spawn(process.execPath,[fileURLToPath(new URL('../src/index.mjs',import.meta.url))],{
      env:{HOME:dir,PATH:process.env.PATH,TMPDIR:tmpdir(),GEMINI_APP_HELPER_PATH:helper,
        GEMINI_APP_STATE_DIR:dir,GEMINI_APP_ALLOWED_REPOS:config.allowedRepos.join(':'),
        GEMINI_APP_POLL_INTERVAL_MS:'100'}})
    clients.push(p)
    const lines=createInterface({input:p.stdout})[Symbol.asyncIterator]()
    let id=0
    return async (verb,args)=>{
      p.stdin.write(JSON.stringify({id:++id,jsonrpc:'2.0',method:'tools/call',
        params:{name:'gemini_'+verb,arguments:args}})+'\n')
      const reply=JSON.parse((await lines.next()).value).result
      assert.equal(reply.isError,false,reply.content[0].text)
      return reply.structuredContent
    }
  }
  const left=client(), right=client()
  const dispatch=i=>({prompt:'local exercise',repo_path:config.allowedRepos[i]})
  const first=await left('dispatch',dispatch(0))
  const second=await right('dispatch',dispatch(1))
  assert.equal(first.status,'waiting_user_approval')
  assert.equal(second.status,'queued')
  const prompts=()=>fs.readFileSync(join(dir,'prompts'),'utf8').trim().split('\n')
  await until(()=>fs.existsSync(join(dir,'prompts')))
  assert.deepEqual(prompts(),[first.task_id])
  fs.writeFileSync(join(dir,first.task_id+'.allowed'),'')
  await until(()=>prompts().length===2)
  assert.deepEqual(prompts(),[first.task_id,second.task_id])
  fs.writeFileSync(join(dir,second.task_id+'.allowed'),'')
  await until(()=>a.store.getTask(second.task_id).status==='running')
  assert.equal((await left('status',{})).tasks.length,2)
  for (const task of [second,first]){
    const work=task.workspace_path
    fs.writeFileSync(join(work,'result'),task.task_id)
    runGit(['add','result'],work)
    runGit(['commit','-qm','finish'],work)
    const receipt={task_id:task.task_id,base_sha:task.base_sha,commit_sha:runGit(['rev-parse','HEAD'],work)}
    fs.writeFileSync(join(dir,task.task_id+'.reply'),JSON.stringify({ok:true,state:'idle',conversationMatched:true,
      folderMatched:true,transcriptText:'GEMINI_TASK_RECEIPT: '+JSON.stringify(receipt)}))
    await until(()=>a.store.readLock(task.task_id)===null,15000)
    const result=await right('result',{task_id:task.task_id})
    assert.equal(result.headSha,receipt.commit_sha)
    assert.equal(result.verified,true)
    if(task===second) assert.equal(a.store.readLock().taskId,first.task_id)
  }
})

test('default concurrency allows 10 parallel tasks with offscreen peers and reports actionable capacity remediation on the 11th', async t => {
  const { a, config } = setup(t)
  assert.equal(config.maxTasks, 10)
  const observedPeers = []
  let visible = null
  const driver = {
    requiresUserReview: true,
    async dispatch({ taskId, peers, onAllowed }) {
      observedPeers.push({ taskId, peerIds: (peers || []).map(p => p.taskId) })
      onAllowed()
      const previousVisible = visible
      visible = taskId
      return {
        state: 'running',
        peerKey: previousVisible ? `sidebar.conversation.c_route_${previousVisible.slice(-6)}` : '',
        peerTaskId: previousVisible || '',
      }
    },
    async poll({ taskId }) {
      if (visible !== taskId) throw Object.assign(new Error('background'), { code: 'CONVERSATION_MISMATCH' })
      return { state: 'running', conversationMatched: true, folderMatched: true, transcriptText: '' }
    },
  }
  const orch = new TaskOrchestrator({ store: new TaskStore(config.stateDir, config), config, driver })
  const started = []
  for (let i = 0; i < 10; i++) {
    const task = await orch.dispatch({ repo_path: config.allowedRepos[i % 2], prompt: `task ${i + 1}` })
    started.push(task)
    await until(() => orch.store.getTask(task.task_id).status === 'running')
  }
  assert.equal(orch.store.locks().length, 10)
  // Task 3+ saw all earlier active tasks as peers and bound the previously visible task's route
  assert.equal(observedPeers[2].peerIds.length, 2)
  assert.equal(observedPeers[9].peerIds.length, 9)
  assert.equal(orch.store.route(started[1].task_id), `sidebar.conversation.c_route_${started[1].task_id.slice(-6)}`)

  const summary = await orch.status()
  assert.equal(summary.tasks.length, 10)
  assert.equal(summary.active_count, 10)
  assert.equal(summary.max_tasks, 10)

  // A client with a smaller maxTasks still discovers all 10 slot lock files
  const lowerStore = new TaskStore(config.stateDir, { maxTasks: 2 })
  assert.equal(lowerStore.locks().length, 10)

  // 11th dispatch fails with structured capacity remediation explaining how to raise GEMINI_APP_MAX_TASKS
  await assert.rejects(
    () => orch.dispatch({ repo_path: config.allowedRepos[0], prompt: 'task 11' }),
    (err) => {
      assert.equal(err.code, 'TASK_LOCK_HELD')
      assert.match(err.message, /10\/10/)
      assert.match(err.message, /GEMINI_APP_MAX_TASKS/)
      assert.equal(err.remediation?.reason, 'task_capacity_reached')
      assert.equal(err.remediation?.active_tasks, 10)
      assert.equal(err.remediation?.max_tasks, 10)
      assert.equal(err.remediation?.suggested_next_limit, 20)
      assert.equal(err.remediation?.active_task_ids?.length, 10)
      assert.ok(err.remediation?.ask_user?.includes('GEMINI_APP_MAX_TASKS'))
      assert.ok(err.remediation?.how_to_increase?.antigravity?.includes('mcp_config.json'))
      assert.ok(err.remediation?.how_to_increase?.codex?.includes('config.toml'))
      assert.ok(err.remediation?.how_to_increase?.claude?.includes('.claude.json'))
      return true
    }
  )

  // Raising GEMINI_APP_MAX_TASKS permits the 11th task seamlessly in the same stateDir
  const expandedConfig = loadConfig({
    GEMINI_APP_STATE_DIR: config.stateDir,
    GEMINI_APP_ALLOWED_REPOS: config.allowedRepos.join(':'),
    GEMINI_APP_MAX_TASKS: '12',
  })
  assert.equal(expandedConfig.maxTasks, 12)
  const expanded = new TaskOrchestrator({
    store: new TaskStore(expandedConfig.stateDir, expandedConfig),
    config: expandedConfig,
    driver,
  })
  const eleventh = await expanded.dispatch({ repo_path: config.allowedRepos[0], prompt: 'task 11' })
  await until(() => expanded.store.getTask(eleventh.task_id).status === 'running')
  assert.equal(expanded.store.locks().length, 11)
  assert.equal(a.store.locks().length, 11)
})
