import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.js';
import { mapDrivers } from '../drivers/override.js';
import { DriverRegistry } from '../drivers/registry.js';
import { UiTreeCache } from '../drivers/ui-tree.js';
import { HubClient } from '../hub/client.js';
import { forwardInput } from './forward-input.js';
import { McpStdioServer } from './protocol.js';
import { registerDeviceTools } from './tools/device-tools.js';
import { registerInteractionTools } from './tools/interaction-tools.js';
                                                          
import { registerSkyDiveTools } from './tools/skydive-tools.js';
import { registerTestingTools } from './tools/testing-tools.js';

                                                          

                                                                                                                           
                                                                                               
                           
 

export function createMobileUseServer(options                         = {})   
                         
                            
  {
  const localDrivers = options.drivers ?? new DriverRegistry();
  const windowId = options.windowId ?? randomBytes(4).toString('hex');
  const hub = options.hub ?? new HubClient(windowId);
  const context                   = {
    localDrivers,
    drivers: mapDrivers(localDrivers, (driver) => forwardInput(driver, hub)),
    uiCache: options.uiCache ?? new UiTreeCache(),
    setup: options.setup ?? new SetupRunner(localDrivers),
    hub,
    windowId,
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
