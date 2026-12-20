#!/usr/bin/env node
import { launchWatcher } from "./core/monitor.mjs";
import { loadConfig } from "./core/config.mjs";
import { TaskOrchestrator } from "./core/orchestrator.mjs";
import { TaskStore } from "./core/store.mjs";
import { SwiftAXDriver } from "./driver/ax-driver.mjs";
import { MockGeminiDriver } from "./driver/mock-driver.mjs";
import { StdioMcpServer } from "./mcp/server.mjs";

function main() {
  const config = loadConfig(process.env);
  const store = new TaskStore(config.stateDir,config);
  const driver =
    config.driverMode === "mock"
      ? new MockGeminiDriver()
      : new SwiftAXDriver({ helperPath: config.helperPath });

  const watch = config.driverMode === "ax" ? id => launchWatcher(store, config, id) : undefined;
  const orchestrator = new TaskOrchestrator({ config, store, driver, watch });
  const server = new StdioMcpServer({
    orchestrator,
    input: process.stdin,
    output: process.stdout,
  });

  server.start();
  watch?.();
}

main();
