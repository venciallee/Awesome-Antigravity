import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.ts';
import { withAgentActivity } from '../drivers/activity.ts';
import { DriverRegistry } from '../drivers/registry.ts';
import { UiTreeCache } from '../drivers/ui-tree.ts';
import { createActivityReporter } from './activity-reporter.ts';
import { McpStdioServer } from './protocol.ts';
import { registerDeviceTools } from './tools/device-tools.ts';
import { registerInteractionTools } from './tools/interaction-tools.ts';
import type { MobileUseContext } from './tools/shared.ts';
import { registerSkyDiveTools } from './tools/skydive-tools.ts';
import { registerTestingTools } from './tools/testing-tools.ts';

export type { MobileUseContext } from './tools/shared.ts';

export function createMobileUseServer(ctx?: Partial<MobileUseContext>): {
  server: McpStdioServer;
  context: MobileUseContext;
} {
  const hubDrivers = ctx?.hubDrivers ?? new DriverRegistry();
  const report = createActivityReporter(() => context.hub);
  // Injected drivers are used as given, so tests never reach a running Hub.
  const drivers = ctx?.drivers ?? withAgentActivity(hubDrivers, report);
  const context: MobileUseContext = {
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
