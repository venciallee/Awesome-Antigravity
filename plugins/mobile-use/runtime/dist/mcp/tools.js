import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.js';
import { withAgentActivity } from '../drivers/activity.js';
import { DriverRegistry } from '../drivers/registry.js';
import { UiTreeCache } from '../drivers/ui-tree.js';
import { createActivityReporter } from './activity-reporter.js';
import { McpStdioServer } from './protocol.js';
import { registerDeviceTools } from './tools/device-tools.js';
import { registerInteractionTools } from './tools/interaction-tools.js';
                                                          
import { registerSkyDiveTools } from './tools/skydive-tools.js';
import { registerTestingTools } from './tools/testing-tools.js';

                                                          

export function createMobileUseServer(ctx                            )   
                         
                            
  {
  const hubDrivers = ctx?.hubDrivers ?? new DriverRegistry();
  const report = createActivityReporter(() => context.hub);
  // Injected drivers are used as given, so tests never reach a running Hub.
  const drivers = ctx?.drivers ?? withAgentActivity(hubDrivers, report);
  const context                   = {
    drivers,
    hubDrivers: ctx?.drivers ? ctx.hubDrivers : hubDrivers,
    uiCache: ctx?.uiCache ?? new UiTreeCache(),
    setup: ctx?.setup ?? new SetupRunner(ctx?.drivers ?? hubDrivers),
    hub: ctx?.hub,
    windowId: ctx?.windowId ?? randomBytes(4).toString('hex'),
  };

  const server = new McpStdioServer({
    name: 'mobile-use',
    version: '0.1.0',
  });

  registerDeviceTools(server, context);
  registerInteractionTools(server, context);
  registerTestingTools(server, context);
  registerSkyDiveTools(server, context);

  return { server, context };
}
