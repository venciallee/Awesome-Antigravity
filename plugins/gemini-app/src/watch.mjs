// No MCP listener, dispatch, feedback or permission actions in this process.
import { loadConfig } from './core/config.mjs'
import { TaskStore } from './core/store.mjs'
import { startMonitor } from './core/monitor.mjs'
import { SwiftAXDriver } from './driver/ax-driver.mjs'

const config = loadConfig()
config.clientName = process.env.GEMINI_WATCH_CLIENT
const store = new TaskStore(config.stateDir, config)
const driver = new SwiftAXDriver({helperPath:config.helperPath})
const token = process.env.GEMINI_WATCH_TOKEN
delete process.env.GEMINI_WATCH_TOKEN
startMonitor({store,config,driver}, token)
