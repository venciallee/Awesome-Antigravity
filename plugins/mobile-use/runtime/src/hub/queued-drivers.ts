import { mapDrivers, overrideInput } from '../drivers/override.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { MobileDriver } from '../drivers/types.ts';
import type { InputQueue } from './input-queue.ts';

function queuedDriver(driver: MobileDriver, queue: InputQueue, signal?: AbortSignal): MobileDriver {
  return overrideInput(driver, {
    tapPoint: (id, ...rest) => queue.run(id, () => driver.tapPoint(id, ...rest), signal),
    swipe: (id, ...rest) => queue.run(id, () => driver.swipe(id, ...rest), signal),
    typeText: (id, ...rest) => queue.run(id, () => driver.typeText(id, ...rest), signal),
    pressKey: (id, ...rest) => queue.run(id, () => driver.pressKey(id, ...rest), signal),
    appAction: (id, ...rest) => queue.run(id, () => driver.appAction(id, ...rest), signal),
    injectFault: (id, ...rest) => queue.run(id, () => driver.injectFault(id, ...rest), signal),
    withSignal: (next) => queuedDriver(driver, queue, next),
  });
}

/** Drivers for the preview page and SkyDive. Their input waits its turn like input from the windows. */
export function queuedDrivers(registry: DriverRegistry, queue: InputQueue): DriverRegistry {
  return mapDrivers(registry, (driver) => queuedDriver(driver, queue));
}
