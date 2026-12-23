import { randomUUID } from 'node:crypto';
                                                                   
import { DriverRegistry } from './registry.js';
                                                                                                           

                                                                      
                                                                                                            
                                                  

// Each entry reads only positions and fixed names. Typed text stays in the driver call.
const ACTIONS                                                = {
  tapPoint: (_id        , point                 , options                           ) => ({
    action: options?.longPressMs ? 'press' : 'tap',
    x: point.x,
    y: point.y,
    ...(options?.longPressMs ? { durationMs: options.longPressMs } : {}),
  }),
  swipe: (_id        , segment              ) => ({
    action: 'swipe',
    x: segment.from.x,
    y: segment.from.y,
    toX: segment.to.x,
    toY: segment.to.y,
    durationMs: segment.durationMs,
  }),
  typeText: () => ({ action: 'type' }),
  pressKey: (_id        , key            ) => ({ action: 'key', ...(key ? { detail: key } : {}) }),
  appAction: (_id        , request                  ) => ({ action: 'app', detail: request.action }),
  injectFault: () => ({ action: 'fault' }),
};

const OBSERVATIONS                                                = {
  getRawUiTree: () => ({ action: 'read' }),
  takeScreenshot: () => ({ action: 'screenshot' }),
  getRawLogs: () => ({ action: 'logs' }),
};

                                               

function reported(
  driver              ,
  call         ,
  describe          ,
  report                  ,
)                                           {
  return async (...args) => {
    const base = {
      platform: driver.platform,
      deviceId: String(args[0]),
      id: randomUUID(),
      ...describe(...(args           )),
    };
    report({ ...base, state: 'start' });
    try {
      const result = await call(...args);
      report({ ...base, state: 'end', ok: true });
      return result;
    } catch (error) {
      report({ ...base, state: 'end', ok: false });
      throw error;
    }
  };
}

/**
 * Returns drivers that announce each action an agent takes. Give the original
 * registry to the Hub, so a person's own touches are never shown as the agent's.
 */
export function withAgentActivity(
  registry                ,
  report                  ,
  options                             = {},
)                 {
  const descriptions = options.observations === false ? ACTIONS : { ...ACTIONS, ...OBSERVATIONS };
  return new DriverRegistry(registry.listPlatforms().map((platform) => new Proxy(registry.get(platform), {
    get(driver, property) {
      const value          = Reflect.get(driver, property, driver);
      if (typeof value !== 'function') return value;
      // Bound to the driver itself, so a call made inside another call is not announced twice.
      const call = value.bind(driver)           ;
      const describe = descriptions[property                      ];
      return describe ? reported(driver, call, describe, report) : call;
    },
  })));
}
