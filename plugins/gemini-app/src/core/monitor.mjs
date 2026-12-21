import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runGit } from './git-sandbox.mjs'
import { exclusiveFile, TERMINAL_STATES } from './store.mjs'
import { inScope, recover, finishFromFile } from './recovery.mjs'

// One read-only watcher per lock generation. A second client can start a
// replacement after a crash. The OS lock also covers concurrent startups.
export function launchWatcher(store, config, id) {
  if (!id) {
    for (const lock of store.locks()) launchWatcher(store, config, lock.taskId)
    return
  }
  try {
    const lock = store.readLock(id)
    if (!lock) return
    const task = store.getTask(lock.taskId)
    if (!['running','awaiting_approval'].includes(task?.status) || !inScope(config,task)) return
    const child = spawn(process.execPath,[fileURLToPath(new URL('../watch.mjs',import.meta.url))], {
      detached:true, stdio:'ignore', cwd:store.stateDir,
      env:{
        HOME:process.env.HOME, PATH:process.env.PATH, TMPDIR:process.env.TMPDIR,
        GEMINI_APP_STATE_DIR:store.stateDir, GEMINI_APP_WORKSPACES_DIR:config.workspacesDir,
        GEMINI_APP_ALLOWED_REPOS:config.allowedRepos.includes(task.sourceRepo) ? task.sourceRepo : "",
        GEMINI_WATCH_CLIENT:config.clientName, GEMINI_APP_HELPER_PATH:config.helperPath,
        GEMINI_APP_POLL_INTERVAL_MS:String(config.pollIntervalMs),
        GEMINI_WATCH_TOKEN:lock.token,
      }
    })
    child.on('error', () => console.error('Monitor startup failed. Use gemini_recover.'))
    child.unref()
  } catch { console.error('Monitor unavailable. Check gemini_recover before dispatch.') }
}

export function startMonitor(orchestrator, token) {
  const {store,config} = orchestrator
  const lock = store.locks().find(item => item.token === token)
  if (!lock || lock.token !== token) return
  let fd
  try { fd = exclusiveFile(store.lockPath + '.watch-' + token,true) }
  catch (err) {
    if (err.code === 'EAGAIN') return
    throw err
  }
  let timer, stopped = false, lastProbe = 0, previousHead
  const expires = Date.now() + 6 * 60 * 60 * 1000
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    fs.closeSync(fd)
  }
  async function tick() {
    try {
      if (Date.now() >= expires || !store.owns(lock)) return stop()
      const task = store.getTask(lock.taskId)
      if (!task || TERMINAL_STATES.has(task.status) || !inScope(config, task)) return stop()
      if (!['running','awaiting_approval'].includes(task.status)) return
      if (finishFromFile(orchestrator,task,lock)) return stop()
      const head = runGit(['rev-parse','HEAD'], task.workspacePath)
      // The receipt often appears just after Git updates HEAD. Check again
      // sooner while the new commit still lacks an independently verified reply.
      const interval = head === task.expectedParentSha ? 10000 : 2000
      if (head === previousHead && Date.now() - lastProbe < interval) return
      previousHead = head
      lastProbe = Date.now()
      const result = await recover(orchestrator, {task_id:lock.taskId}, token)
      if (result.lock_released || !store.owns(lock)) stop()
    } catch {
      // Window switches and Git errors never authorize resends or unlocking.
      lastProbe = Date.now()
    } finally {
      if (!stopped) timer = setTimeout(tick, config.pollIntervalMs)
    }
  }
  timer = setTimeout(tick, config.pollIntervalMs)
  return stop
}
