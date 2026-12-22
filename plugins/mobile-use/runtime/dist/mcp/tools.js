import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.js';
import { DriverRegistry } from '../drivers/registry.js';
import { UiTreeCache } from '../drivers/ui-tree.js';
import { McpStdioServer } from './protocol.js';
import { registerDeviceTools } from './tools/device-tools.js';
import { registerInteractionTools } from './tools/interaction-tools.js';
                                                          
import { registerSkyDiveTools } from './tools/skydive-tools.js';
import { registerTestingTools } from './tools/testing-tools.js';

                                                          

export function createMobileUseServer(ctx                            )   
                         
                            
  {
  const drivers = ctx?.drivers ?? new DriverRegistry();
  const context                   = {
    drivers,
    uiCache: ctx?.uiCache ?? new UiTreeCache(),
    setup: ctx?.setup ?? new SetupRunner(drivers),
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
