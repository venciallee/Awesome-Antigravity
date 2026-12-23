import { randomUUID } from 'node:crypto';
import type { AgentActivityInput } from '../hub/agent-activity.ts';
import { DriverRegistry } from './registry.ts';
import type { AppActionRequest, MobileDriver, MobileKey, NormalizedPoint, SwipeSegment } from './types.ts';

export type ActivityReporter = (activity: AgentActivityInput) => void;
type Description = Pick<AgentActivityInput, 'action' | 'x' | 'y' | 'toX' | 'toY' | 'durationMs' | 'detail'>;
type Describe = (...args: never[]) => Description;

// Each entry reads only positions and fixed names. Typed text stays in the driver call.
const ACTIONS: Partial<Record<keyof MobileDriver, Describe>> = {
  tapPoint: (_id: string, point: NormalizedPoint, options?: { longPressMs?: number }) => ({
    action: options?.longPressMs ? 'press' : 'tap',
    x: point.x,
    y: point.y,
    ...(options?.longPressMs ? { durationMs: options.longPressMs } : {}),
  }),
  swipe: (_id: string, segment: SwipeSegment) => ({
    action: 'swipe',
    x: segment.from.x,
    y: segment.from.y,
    toX: segment.to.x,
    toY: segment.to.y,
    durationMs: segment.durationMs,
  }),
  typeText: () => ({ action: 'type' }),
  pressKey: (_id: string, key?: MobileKey) => ({ action: 'key', ...(key ? { detail: key } : {}) }),
  appAction: (_id: string, request: AppActionRequest) => ({ action: 'app', detail: request.action }),
  injectFault: () => ({ action: 'fault' }),
};

const OBSERVATIONS: Partial<Record<keyof MobileDriver, Describe>> = {
  getRawUiTree: () => ({ action: 'read' }),
  takeScreenshot: () => ({ action: 'screenshot' }),
  getRawLogs: () => ({ action: 'logs' }),
};

type AnyCall = (...args: unknown[]) => unknown;

function reported(
  driver: MobileDriver,
  call: AnyCall,
  describe: Describe,
  report: ActivityReporter,
): (...args: unknown[]) => Promise<unknown> {
  return async (...args) => {
    const base = {
      platform: driver.platform,
      deviceId: String(args[0]),
      id: randomUUID(),
      ...describe(...(args as never[])),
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
  registry: DriverRegistry,
  report: ActivityReporter,
  options: { observations?: boolean } = {},
): DriverRegistry {
  const descriptions = options.observations === false ? ACTIONS : { ...ACTIONS, ...OBSERVATIONS };
  return new DriverRegistry(registry.listPlatforms().map((platform) => new Proxy(registry.get(platform), {
    get(driver, property) {
      const value: unknown = Reflect.get(driver, property, driver);
      if (typeof value !== 'function') return value;
      // Bound to the driver itself, so a call made inside another call is not announced twice.
      const call = value.bind(driver) as AnyCall;
      const describe = descriptions[property as keyof MobileDriver];
      return describe ? reported(driver, call, describe, report) : call;
    },
  })));
}
