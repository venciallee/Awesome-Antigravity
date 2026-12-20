import { assertRepoAllowed } from './config.mjs'
import { runGit } from './git-sandbox.mjs'

// The dispatching stdio process watches the active checkout even between tool calls.
// A second client can still explicitly wait if the original client exits.
export function startMonitor(orchestrator) {
  const { store, config } = orchestrator
  let timer, stopped = false, lastProbe = 0, previousHead
  async function tick() {
    try {
      const lock = store.readLock()
      if (!lock || lock.pid !== process.pid) return
      const task = store.getTask(lock.taskId)
      if (!task || task.status !== 'running') return
      assertRepoAllowed(task.sourceRepo, config.allowedRepos)
      const head = runGit(['rev-parse','HEAD'], task.workspacePath)
      // Git is cheaper than traversing a native window. Probe immediately on a new commit.
      if (head === previousHead && Date.now() - lastProbe < 10000) return
      previousHead = head
      await orchestrator.pollOnce(task)
      lastProbe = Date.now()
    } catch {
      // A hidden window or inactive conversation is transient. Explicit wait/probe
      // surfaces the driver's structured error. Never resend a prompt on failure.
      lastProbe = Date.now()
    } finally {
      if (!stopped) timer = setTimeout(tick, config.pollIntervalMs).unref()
    }
  }
  timer = setTimeout(tick, config.pollIntervalMs).unref()
  return () => { stopped = true; clearTimeout(timer) }
}
