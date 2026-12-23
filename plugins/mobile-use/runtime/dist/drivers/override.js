import { DriverRegistry } from './registry.js';
                                               

/** The methods that change what a device is doing. Everything else on a driver only reads. */
                         
                                                                                
                                                

/** Names every input method, also those a driver may not have, so that none is passed through by mistake. */
                                                                                                                  

/** The same driver with its input methods replaced. The driver's own calls to itself are not affected. */
export function overrideInput(
  driver              ,
  overrides                ,
)               {
  return new Proxy(driver, {
    get(target, property) {
      if (Object.hasOwn(overrides, property)) return Reflect.get(overrides, property)           ;
      const value = Reflect.get(target, property, target)           ;
      return typeof value === 'function' ? value.bind(target)            : value;
    },
  });
}

export function mapDrivers(
  registry                ,
  map                                        ,
)                 {
  return new DriverRegistry(registry.listPlatforms().map((platform) => map(registry.get(platform))));
}
