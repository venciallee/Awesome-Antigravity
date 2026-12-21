import {parentPort, workerData} from "node:worker_threads";
import { launchWatcher } from "./core/monitor.mjs";
import { loadConfig } from "./core/config.mjs";
import { TaskOrchestrator } from "./core/orchestrator.mjs";
import { TaskStore } from "./core/store.mjs";
import { SwiftAXDriver } from "./driver/ax-driver.mjs";
import { MockGeminiDriver } from "./driver/mock-driver.mjs";
import { StdioMcpServer } from "./mcp/server.mjs";

async function main() {
  const config = loadConfig(process.env);
  const store = new TaskStore(config.stateDir,config);
  const driver =
    config.driverMode === "mock"
      ? new MockGeminiDriver()
      : new SwiftAXDriver({ helperPath: config.helperPath });

  const watch = config.driverMode === "ax" ? id => launchWatcher(store, config, id) : undefined;
  const orchestrator = new TaskOrchestrator({ config, store, driver, watch });
  const server = new StdioMcpServer({orchestrator});
  server.sendMessage = output => parentPort.postMessage({output});
  orchestrator.onReview = reviewing => parentPort.postMessage({reviewing});
  if (workerData.init) {
    await server.dispatchMethod("initialize",workerData.init);
    await server.dispatchMethod("notifications/initialized",{});
    parentPort.postMessage({ready:true});
  }
  parentPort.on("message", async ({raw,serial,close}) => {
    if (close) return server.forms.close();
    await server.handleRawMessage(raw);
    parentPort.postMessage({done:serial});
  });
}

await main();
