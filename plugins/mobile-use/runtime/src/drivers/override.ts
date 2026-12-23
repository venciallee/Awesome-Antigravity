import { DriverRegistry } from './registry.ts';
import type { MobileDriver } from './types.ts';

/** The methods that change what a device is doing. Everything else on a driver only reads. */
export type InputMethod =
  | 'tapPoint' | 'swipe' | 'typeText' | 'pressKey' | 'appAction' | 'injectFault'
  | 'sendKeys' | 'insertText' | 'setDuoPosture';

/** Names every input method, also those a driver may not have, so that none is passed through by mistake. */
export type InputOverrides = { [Method in InputMethod]: MobileDriver[Method] } & Pick<MobileDriver, 'withSignal'>;

/** The same driver with its input methods replaced. The driver's own calls to itself are not affected. */
export function overrideInput(
  driver: MobileDriver,
  overrides: InputOverrides,
): MobileDriver {
  return new Proxy(driver, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property) as unknown;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) as unknown : value;
    },
  });
}

export function mapDrivers(
  registry: DriverRegistry,
  map: (driver: MobileDriver) => MobileDriver,
): DriverRegistry {
  return new DriverRegistry(registry.listPlatforms().map((platform) => map(registry.get(platform))));
}
