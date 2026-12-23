import { resolve } from 'node:path';
import {
  assertNormalizedPoint,
                        
                     
                      
                          
                 
                    
                 
                       
                    
} from '../drivers/types.js';

/** One input that a window sends to the Hub. */
                       
                                                                                      
                                            
                                                                          
                                                                 
                                              
                                                   

const MAX_STEPS = 10;
const DEFAULT_SWIPE_MS = 300;
const KEYS                       = ['home', 'back', 'lock', 'escape', 'enter', 'volume_up', 'volume_down'];
const APPEARANCES                            = ['dark', 'light'];
const APP_ACTIONS                           = ['install', 'launch', 'terminate', 'open_url', 'clear_data', 'uninstall'];
const FAULTS                       = [
  'network_profile', 'permission', 'memory_warning', 'background_resume', 'orientation', 'kill_process', 'reset_all',
];

                                      

function asFields(value         , name        )         {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  return value          ;
}

function text(value         , name        )         {
  if (typeof value !== 'string') throw new Error(`${name} must be a string.`);
  return value;
}

function oneOf                  (value         , allowed              , name        )    {
  const match = allowed.find((item) => item === value);
  if (match === undefined) throw new Error(`${name} must be one of: ${allowed.join(', ')}.`);
  return match;
}

function duration(value         , name        )         {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be 0 or more.`);
  }
  return value;
}

function optional   (value         , parse                       )                {
  return value === undefined || value === null ? undefined : parse(value);
}

function parseSegment(value         )               {
  const segment = asFields(value, 'segment');
  return {
    from: assertNormalizedPoint(segment.from                   ),
    to: assertNormalizedPoint(segment.to                   ),
    durationMs: optional(segment.durationMs, (ms) => duration(ms, 'durationMs')) ?? DEFAULT_SWIPE_MS,
    steps: optional(segment.steps, (count) => duration(count, 'steps')),
  };
}

function parseAppRequest(value         )                   {
  const request = asFields(value, 'request');
  return {
    action: oneOf(request.action, APP_ACTIONS, 'action'),
    target: text(request.target, 'target'),
    args: optional(request.args, (args) => {
      if (!Array.isArray(args)) throw new Error('args must be a list.');
      return args.map((arg) => text(arg, 'args'));
    }),
    env: optional(request.env, (env) => Object.fromEntries(
      Object.entries(asFields(env, 'env')).map(([name, item]) => [name, text(item, `env.${name}`)]),
    )),
  };
}

function parseStep(value         )            {
  const step = asFields(value, 'Each input step');
  switch (step.type) {
    case 'tap':
      return {
        type: 'tap',
        point: assertNormalizedPoint(step.point                   ),
        longPressMs: optional(step.longPressMs, (ms) => duration(ms, 'longPressMs')),
        doubleTap: Boolean(step.doubleTap),
      };
    case 'swipe':
      return { type: 'swipe', segment: parseSegment(step.segment) };
    case 'text':
      return {
        type: 'text',
        text: text(step.text, 'text'),
        clearFirst: Boolean(step.clearFirst),
        submit: Boolean(step.submit),
      };
    case 'key':
      return {
        type: 'key',
        key: optional(step.key, (key) => oneOf(key, KEYS, 'key')),
        appearance: optional(step.appearance, (mode) => oneOf(mode, APPEARANCES, 'appearance')),
      };
    case 'app':
      return { type: 'app', request: parseAppRequest(step.request) };
    case 'fault': {
      const request = asFields(step.request, 'request');
      return {
        type: 'fault',
        request: {
          fault: oneOf(request.fault, FAULTS, 'fault'),
          packageOrBundleId: optional(request.packageOrBundleId, (id) => text(id, 'packageOrBundleId')),
          params: optional(request.params, (params) => asFields(params, 'params')                                ),
        },
      };
    }
    default:
      throw new Error(`Unknown input step "${String(step.type)}".`);
  }
}

export function parseInputSteps(value         )              {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEPS) {
    throw new Error(`Input needs 1 to ${MAX_STEPS} steps.`);
  }
  return value.map(parseStep);
}

/** A relative install path means the window's folder. The Hub runs in another one. */
export function withAbsolutePaths(step           )            {
  if (step.type !== 'app' || step.request.action !== 'install') return step;
  return { ...step, request: { ...step.request, target: resolve(step.request.target) } };
}

async function runInputStep(driver              , deviceId        , step           )                   {
  switch (step.type) {
    case 'tap':
      return driver.tapPoint(deviceId, step.point, { longPressMs: step.longPressMs, doubleTap: step.doubleTap });
    case 'swipe':
      return driver.swipe(deviceId, step.segment);
    case 'text':
      return driver.typeText(deviceId, step.text, { clearFirst: step.clearFirst, submit: step.submit });
    case 'key':
      return driver.pressKey(deviceId, step.key, step.appearance);
    case 'app':
      return driver.appAction(deviceId, step.request);
    case 'fault':
      return driver.injectFault(deviceId, step.request);
  }
}

export async function runInputSteps(
  driver              ,
  deviceId        ,
  steps                      ,
)                     {
  const results            = [];
  for (const step of steps) results.push((await runInputStep(driver, deviceId, step)) ?? null);
  return results;
}
