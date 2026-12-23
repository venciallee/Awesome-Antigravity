import type { DriverRegistry } from '../../src/drivers/registry.ts';
import type { HubConnection } from '../../src/hub/client.ts';
import { runInputSteps } from '../../src/hub/input-steps.ts';

/**
 * Stands in for the shared Hub process, so that a test can use its own fake drivers.
 * Without an address nothing is sent, because the default port may belong to a real Hub.
 */
export function inProcessHub(drivers: DriverRegistry, address?: string): HubConnection {
  const baseUrl = address ?? 'http://127.0.0.1:3847';
  return {
    baseUrl,
    ensure: async () => baseUrl,
    locate: async () => address ?? null,
    async input(platform, deviceId, steps, signal) {
      signal?.throwIfAborted();
      return runInputSteps(drivers.get(platform), deviceId, steps);
    },
    release: async () => ({ hubStopped: true, otherWindows: 0, stoppedStreams: [] }),
    dispose() {},
  };
}
