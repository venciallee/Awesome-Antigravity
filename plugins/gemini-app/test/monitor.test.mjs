import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startMonitor } from '../src/core/monitor.mjs'
import { TaskStore } from '../src/core/store.mjs'
import { runGit } from '../src/core/git-sandbox.mjs'

test('monitor observes the next local commit between calls and stops on completion', async t => {
  const root = mkdtempSync(join(tmpdir(), 'monitor-'))
  const store = new TaskStore(join(root, 'state'))
  const taskId = 'monitor-test'
  const commit = () => runGit(['-c','user.name=Agent','-c','user.email=agent@users.noreply.github.com',
    '-c','commit.gpgsign=false','commit','--allow-empty','-qm','example'],root)
  runGit(['init','-q'],root)
  commit()
  store.acquireLock(taskId)
  store.saveTask({taskId, status:'running',sourceRepo:root,workspacePath:root})
  let calls = 0
  const stop = startMonitor({
    store, config:{allowedRepos:[realpathSync(root)],pollIntervalMs:25},
    async pollOnce(task) {
      if (++calls === 1) commit()
      else store.saveTask({...task,status:'completed'})
    }
  })
  t.after(() => {stop(); rmSync(root,{recursive:true,force:true})})
  const deadline = Date.now()+5000
  while (calls < 2 && Date.now() < deadline) await sleep(50)
  await sleep(125)
  assert.equal(calls,2)
  assert.equal(store.getTask(taskId).status,'completed')
})
