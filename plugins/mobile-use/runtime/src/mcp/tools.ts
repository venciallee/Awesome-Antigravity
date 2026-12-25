import { randomBytes } from 'node:crypto';
import { SetupRunner } from '../cli/setup.ts';
import { withAgentActivity } from '../drivers/activity.ts';
import { mapDrivers } from '../drivers/override.ts';
import { DriverRegistry } from '../drivers/registry.ts';
import { UiTreeCache } from '../drivers/ui-tree.ts';
import type { Boot } from '../hub/simulator-lifecycle.ts';
import { HubClient } from '../hub/client.ts';
import { createActivityReporter } from './activity-reporter.ts';
import { expireRefsOnInput, forwardInput } from './forward-input.ts';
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
  const devices = options.drivers ?? new DriverRegistry();
  const windowId = options.windowId ?? randomBytes(4).toString('hex');
  const uiCache = options.uiCache ?? new UiTreeCache();
  const connection = options.hub ?? new HubClient(windowId);
  const hub = expireRefsOnInput(connection, uiCache);
  const boot: Boot = !options.drivers && connection instanceof HubClient
    ? connection.boot
    : (platform, selector, wait) => devices.get(platform).bootDevice(selector, wait);
  // Tests that bring only their own drivers must not reach a running Hub.
  const announces = !options.drivers || Boolean(options.hub);
  const localDrivers = announces ? withAgentActivity(devices, createActivityReporter(hub)) : devices;
  const context: MobileUseContext = {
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
