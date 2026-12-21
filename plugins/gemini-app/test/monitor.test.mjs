import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {setTimeout as sleep} from 'node:timers/promises'
import {TaskStore} from '../src/core/store.mjs'
import {runGit} from '../src/core/git-sandbox.mjs'

async function until(condition) {
  const end = Date.now()+15000
  while (!condition() && Date.now()<end) await sleep(100)
  assert.ok(condition())
}

test('a detached watcher verifies a commit after the stdio owner is killed', {timeout:40000}, async t => {
  const root = fs.mkdtempSync(join(tmpdir(),'watcher-'))
  const repo = join(root,'source')
  const helper = join(root,'mock-helper')
  const state = join(root,'state')
  const store = new TaskStore(state)
  fs.mkdirSync(repo)
  runGit(['init','-q'],repo)
  runGit(['-c','user.name=Agent','-c','user.email=agent@users.noreply.github.com',
    'commit','--allow-empty','-qm','seed'],repo)
  // Only a read-only probe may run after the owner exits.
  fs.writeFileSync(helper,`#!/bin/sh
case "$1" in
  dispatch) echo REVIEW_ALLOWED >&2; echo '{"ok":true,"state":"running"}';;
  poll)
    test "$7" = false || exit 3
    touch "$GEMINI_APP_STATE_DIR/probed"
    cat "$GEMINI_APP_STATE_DIR/view";;
  *) exit 4;;
esac
`,{mode:0o700})
  const writeView = (stateName, transcriptText='') => fs.writeFileSync(join(state,'view'),
    JSON.stringify({ok:true,state:stateName,conversationMatched:true,folderMatched:true,transcriptText}))
  writeView('running')
  const owner = spawn(process.execPath,[fileURLToPath(new URL('../src/index.mjs',import.meta.url))],
    {env:{HOME:root,PATH:process.env.PATH,TMPDIR:tmpdir(),GEMINI_APP_STATE_DIR:state,
      GEMINI_APP_HELPER_PATH:helper,GEMINI_APP_ALLOWED_REPOS:repo,GEMINI_APP_POLL_INTERVAL_MS:'100'}})
  t.after(()=>{owner.kill(); fs.rmSync(root,{recursive:true,force:true})})
  const output = createInterface({input:owner.stdout})[Symbol.asyncIterator]()
  owner.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'gemini_dispatch',arguments:{repo_path:repo,prompt:'example'}}})+'\n')
  const result = JSON.parse((await output.next()).value).result.structuredContent
  const {task_id,workspace_path,base_sha} = result
  assert.equal(result.status,'waiting_user_approval')
  await until(()=>fs.existsSync(join(state,'probed')))
  const exited = once(owner,'exit')
  owner.kill('SIGKILL')
  await exited
  assert.equal(store.getTask(task_id).status,'running')
  const commit = () => {
    fs.writeFileSync(join(workspace_path,'example'),'ok')
    runGit(['add','example'],workspace_path)
    runGit(['commit','-qm','change'],workspace_path)
    return runGit(['rev-parse','HEAD'],workspace_path)
  }
  const commit_sha = commit()
  writeView('idle','GEMINI_TASK_RECEIPT: '+JSON.stringify({task_id,base_sha,commit_sha}))
  await until(()=>!store.readLock())
  await until(()=>fs.readdirSync(state).filter(f=>f.startsWith('active.lock.watch-')).length === 0)
  assert.equal(store.getTask(task_id).status,'completed')
  assert.equal(store.getTask(task_id).lastReceipt.commitSha,commit_sha)
  assert.equal(runGit(['rev-parse','HEAD'],repo),base_sha)
})
