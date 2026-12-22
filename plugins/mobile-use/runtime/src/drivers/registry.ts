import { AndroidDriver } from './android.ts';
import { IosDriver } from './ios.ts';
import type { MobileDriver, Platform } from './types.ts';

export class DriverRegistry {
  private readonly drivers = new Map<Platform, MobileDriver>();

  constructor(initialDrivers?: MobileDriver[]) {
    if (initialDrivers) {
      for (const driver of initialDrivers) {
        this.register(driver);
      }
    } else {
      this.register(new IosDriver());
      this.register(new IosDriver({ platform: 'watchos' }));
      this.register(new AndroidDriver());
    }
  }

  register(driver: MobileDriver): void {
    this.drivers.set(driver.platform, driver);
  }

  get(platform: Platform): MobileDriver {
    const driver = this.drivers.get(platform);
    if (!driver) {
      throw new Error(`No mobile driver registered for platform "${platform}".`);
    }
    return driver;
  }

  listPlatforms(): Platform[] {
    return [...this.drivers.keys()];
  }

  disposeAll(): void {
    for (const driver of this.drivers.values()) {
      try {
        driver.dispose?.();
      } catch {
        // Ignore cleanup errors during shutdown
      }
    }
  }
}
