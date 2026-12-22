import { AndroidDriver } from './android.js';
import { IosDriver } from './ios.js';
                                                         

export class DriverRegistry {
                   drivers = new Map                        ();

  constructor(initialDrivers                 ) {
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

  register(driver              )       {
    this.drivers.set(driver.platform, driver);
  }

  get(platform          )               {
    const driver = this.drivers.get(platform);
    if (!driver) {
      throw new Error(`No mobile driver registered for platform "${platform}".`);
    }
    return driver;
  }

  listPlatforms()             {
    return [...this.drivers.keys()];
  }

  disposeAll()       {
    for (const driver of this.drivers.values()) {
      try {
        driver.dispose?.();
      } catch {
        // Ignore cleanup errors during shutdown
      }
    }
  }
}
