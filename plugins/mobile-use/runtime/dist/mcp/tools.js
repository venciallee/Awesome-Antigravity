import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.js';
import { withAgentActivity } from '../drivers/activity.js';
import { mapDrivers } from '../drivers/override.js';
import { DriverRegistry } from '../drivers/registry.js';
import { UiTreeCache } from '../drivers/ui-tree.js';
                                                          
import { HubClient } from '../hub/client.js';
import { createActivityReporter } from './activity-reporter.js';
import { expireRefsOnInput, forwardInput } from './forward-input.js';
import { McpStdioServer } from './protocol.js';
import { registerDeviceTools } from './tools/device-tools.js';
import { registerInteractionTools } from './tools/interaction-tools.js';
                                                          
import { registerSkyDiveTools } from './tools/skydive-tools.js';
import { registerTestingTools } from './tools/testing-tools.js';

                                                          

                                                                                                                           
                                                                                               
                           
 

export function createMobileUseServer(options                         = {})   
                         
                            
  {
  const devices = options.drivers ?? new DriverRegistry();
  const windowId = options.windowId ?? randomBytes(4).toString('hex');
  const uiCache = options.uiCache ?? new UiTreeCache();
  const connection = options.hub ?? new HubClient(windowId);
  const hub = expireRefsOnInput(connection, uiCache);
  const boot       = !options.drivers && connection instanceof HubClient
    ? connection.boot
    : (platform, selector, wait) => devices.get(platform).bootDevice(selector, wait);
  // Tests that bring only their own drivers must not reach a running Hub.
  const announces = !options.drivers || Boolean(options.hub);
  const localDrivers = announces ? withAgentActivity(devices, createActivityReporter(hub)) : devices;
  const context                   = {
    localDrivers,
    drivers: mapDrivers(localDrivers, (driver) => forwardInput(driver, hub)),
    uiCache,
    boot,
    setup: options.setup ?? new SetupRunner(devices, boot),
    hub,
    windowId,
  };

  const server = new McpStdioServer({
    name: 'mobile-use',
    version: '0.1.0',
  });

  if (!options.drivers && connection instanceof HubClient) {
    const jobs = new Set(['mobile_assert', 'mobile_perf_scroll_bench', 'mobile_skydive_run']);
    server.runTool = (name, { platform, deviceId }, run) =>
      jobs.has(name) && typeof deviceId === 'string' && deviceId &&
      (platform === 'ios' || platform === 'watchos' || platform === 'android')
        ? connection.withDevice({ platform, deviceId }, run) : run();
  }

  registerDeviceTools(server, context);
  registerInteractionTools(server, context);
  registerTestingTools(server, context);
  registerSkyDiveTools(server, context);

  return { server, context };
}
