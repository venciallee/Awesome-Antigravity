import { overrideInput } from '../drivers/override.js';
                                                                                            
                                                         
                                                      
                                                       

/**
 * The same connection, but input makes the element refs of its device stale. All input of a window goes through
 * here. Input that ends in an error counts too, because it may have reached the device.
 */
export function expireRefsOnInput(hub               , uiCache             )                {
  return {
    get baseUrl() { return hub.baseUrl; },
    ensure: (use) => hub.ensure(use),
    locate: () => hub.locate(),
    release: (target) => hub.release(target),
    dispose: () => hub.dispose(),
    async input(platform, deviceId, steps, signal) {
      try {
        return await hub.input(platform, deviceId, steps, signal);
      } finally {
        uiCache.invalidate(platform, deviceId);
      }
    },
  };
}

/**
 * A driver that reads from the device itself but sends input through the Hub.
 * The Hub is the only process that touches a device, so two windows cannot do it at the same time.
 * `signal` drops input that is still waiting for its turn.
 */
export function forwardInput(
  driver              ,
  hub                              ,
  signal              ,
)               {
  const send = async (deviceId        , step           )                   =>
    (await hub.input(driver.platform, deviceId, [step], signal))[0];
  return overrideInput(driver, {
    tapPoint: async (id, point, options) => { await send(id, { type: 'tap', point, ...options }); },
    swipe: async (id, segment) => { await send(id, { type: 'swipe', segment }); },
    typeText: async (id, text, options) => { await send(id, { type: 'text', text, ...options }); },
    pressKey: async (id, key, appearance) => String((await send(id, { type: 'key', key, appearance })) ?? ''),
    appAction: async (id, request) => (await send(id, { type: 'app', request }))                   ,
    injectFault: async (id, request) => (await send(id, { type: 'fault', request }))                     ,
    // Only the preview page uses these, and its requests go to the Hub.
    sendKeys: undefined,
    insertText: undefined,
    setDuoPosture: undefined,
  });
}
