import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runGit } from './git-sandbox.mjs'
import { exclusiveFile, TERMINAL_STATES } from './store.mjs'
import { inScope, recover, finishFromFile } from './recovery.mjs'

function workspaceActivityAt(workspacePath) {
  let latest = 0
  for (const target of [workspacePath, path.join(workspacePath, '.git', 'HEAD'), path.join(workspacePath, '.git', 'index')]) {
    try {
      const stat = fs.lstatSync(target)
      if (stat.mtimeMs > latest) latest = stat.mtimeMs
    } catch { /* ignore */ }
  }
  return latest
}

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
        GEMINI_APP_MAX_TASKS:String(config.maxTasks),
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
  const watchFile = store.lockPath + '.watch-' + token
  let fd
  try { fd = exclusiveFile(watchFile,true) }
  catch (err) {
    if (err.code === 'EAGAIN') return
    throw err
  }
  let timer, stopped = false, lastProbe = 0, previousHead, previousRevision
  const baseTickMs = Math.max(50, config.pollIntervalMs || 2000)
  const maxTickMs = Math.max(baseTickMs, Math.min(10000, baseTickMs * 5))
  const deepIdleTickMs = Math.max(maxTickMs, Math.min(30000, baseTickMs * 15))
  const baseProbeMs = Math.max(baseTickMs, Math.min(10000, baseTickMs * 5))
  const maxProbeMs = Math.max(baseProbeMs, Math.min(60000, baseProbeMs * 6))
  const IDLE_DEEP_MS = 300000
  let tickInterval = baseTickMs
  let probeInterval = baseProbeMs
  let lastActivityAt = Date.now()
  const expires = Date.now() + 6 * 60 * 60 * 1000
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    try { fs.unlinkSync(watchFile) } catch { /* already removed */ }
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
      const wsMtime = workspaceActivityAt(task.workspacePath)
      const now = Date.now()
      const headChanged = previousHead !== undefined && head !== previousHead
      const changed = headChanged || (previousRevision !== undefined && task.revision !== previousRevision) || wsMtime > lastActivityAt
      if (changed) {
        lastActivityAt = Math.max(now, wsMtime)
        tickInterval = baseTickMs
        // The receipt often appears just after Git updates HEAD. Check again
        // sooner while the new commit still lacks an independently verified reply.
        probeInterval = head === task.expectedParentSha ? baseProbeMs : Math.min(2000, baseProbeMs)
      } else {
        const idleMs = Math.max(0, now - lastActivityAt)
        const tickCap = idleMs >= IDLE_DEEP_MS ? deepIdleTickMs : maxTickMs
        tickInterval = Math.min(tickCap, Math.max(baseTickMs, Math.round(tickInterval * 1.5)))
        if (head === task.expectedParentSha) {
          probeInterval = Math.min(maxProbeMs, Math.max(baseProbeMs, Math.round(probeInterval * 1.5)))
        } else {
          probeInterval = Math.min(2000, baseProbeMs)
        }
      }
      previousRevision = task.revision
      if (head === previousHead && now - lastProbe < probeInterval) return
      previousHead = head
      lastProbe = now
      const result = await recover(orchestrator, {task_id:lock.taskId}, token)
      if (result.lock_released || !store.owns(lock)) stop()
    } catch {
      // Window switches and Git errors never authorize resends or unlocking.
      lastProbe = Date.now()
      tickInterval = Math.min(deepIdleTickMs, Math.max(baseTickMs, Math.round(tickInterval * 1.5)))
    } finally {
      if (!stopped) timer = setTimeout(tick, tickInterval)
    }
  }
  timer = setTimeout(tick, baseTickMs)
  return stop
}
