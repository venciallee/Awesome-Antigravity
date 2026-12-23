import { mapDrivers, overrideInput } from '../drivers/override.js';
                                                             
                                                        
                                                   

function queuedDriver(driver              , queue            , signal              )               {
  return overrideInput(driver, {
    tapPoint: (id, ...rest) => queue.run(id, () => driver.tapPoint(id, ...rest), signal),
    swipe: (id, ...rest) => queue.run(id, () => driver.swipe(id, ...rest), signal),
    typeText: (id, ...rest) => queue.run(id, () => driver.typeText(id, ...rest), signal),
    pressKey: (id, ...rest) => queue.run(id, () => driver.pressKey(id, ...rest), signal),
    appAction: (id, ...rest) => queue.run(id, () => driver.appAction(id, ...rest), signal),
    injectFault: (id, ...rest) => queue.run(id, () => driver.injectFault(id, ...rest), signal),
    sendKeys: driver.sendKeys && ((id, ...rest) => queue.run(id, () => driver.sendKeys (id, ...rest), signal)),
    insertText: driver.insertText && ((id, ...rest) => queue.run(id, () => driver.insertText (id, ...rest), signal)),
    setDuoPosture: driver.setDuoPosture && ((id, ...rest) => queue.run(id, () => driver.setDuoPosture (id, ...rest), signal)),
    withSignal: (next) => queuedDriver(driver, queue, next),
  });
}

/** Drivers for the preview page and SkyDive. Their input waits its turn like input from the windows. */
export function queuedDrivers(registry                , queue            )                 {
  return mapDrivers(registry, (driver) => queuedDriver(driver, queue));
}
