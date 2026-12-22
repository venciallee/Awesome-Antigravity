import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.ts';
import { mapDrivers } from '../drivers/override.ts';
import { DriverRegistry } from '../drivers/registry.ts';
import { UiTreeCache } from '../drivers/ui-tree.ts';
import { HubClient } from '../hub/client.ts';
import { forwardInput } from './forward-input.ts';
import { McpStdioServer } from './protocol.ts';
import { registerDeviceTools } from './tools/device-tools.ts';
import { registerInteractionTools } from './tools/interaction-tools.ts';
import type { MobileUseContext } from './tools/shared.ts';
import { registerSkyDiveTools } from './tools/skydive-tools.ts';
import { registerTestingTools } from './tools/testing-tools.ts';

export type { MobileUseContext } from './tools/shared.ts';

export interface MobileUseServerOptions extends Partial<Pick<MobileUseContext, 'uiCache' | 'setup' | 'hub' | 'windowId'>> {
  /** Drivers that act on the device directly. The tools send input through the Hub instead. */
  drivers?: DriverRegistry;
}

export function createMobileUseServer(options: MobileUseServerOptions = {}): {
  server: McpStdioServer;
  context: MobileUseContext;
} {
  const localDrivers = options.drivers ?? new DriverRegistry();
  const windowId = options.windowId ?? randomBytes(4).toString('hex');
  const hub = options.hub ?? new HubClient(windowId);
  const context: MobileUseContext = {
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
