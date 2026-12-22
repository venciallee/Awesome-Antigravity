import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { getArtifactsDir } from '../config/state.js';
import { assertNormalizedPoint,                                         } from '../drivers/types.js';
                                                         
import { runAssertion, validateAssertion,                    } from './assert.js';

           
                                                         
                                             
                                     
                                                                                        
                                    
                                                                       

const point = {
  type: 'object', required: ['x', 'y'],
  properties: { x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 } },
};

export function flowSchema(assertion        ) {
  return {
    type: 'array', minItems: 1, maxItems: 100,
    description: 'Host-authored actions. Finish with an assert. screen_changed compares against the frame before the preceding action.',
    items: {
      type: 'object', required: ['action'],
      properties: {
        action: { enum: ['launch', 'tap', 'swipe', 'type', 'assert'] },
        target: { type: 'string' }, args: { type: 'array', items: { type: 'string' } },
        testId: { type: 'string', description: 'Unique visible element ID for tap. Omit point.' },
        point, from: point, to: point, durationMs: { type: 'integer' },
        text: { type: 'string' }, assertion, timeoutMs: { type: 'integer' },
      },
    },
  };
}

function validatePlan(plan         )                         {
  if (!Array.isArray(plan) || !plan.length || plan.length > 100 || plan.at(-1)?.action !== 'assert') {
    throw new Error('agent mode requires 1–100 testSteps ending in an assertion.');
  }
  for (const [index, step] of plan.entries()) {
    switch (step?.action) {
      case 'launch':
        if (typeof step.target !== 'string' || !/^[\w][\w.-]+$/.test(step.target) ||
            (step.args !== undefined && (!Array.isArray(step.args) || !step.args.every((v         ) => typeof v === 'string')))) {
          throw new Error('Invalid launch target or arguments.');
        }
        break;
      case 'tap':
        if ('testId' in step) {
          if ('point' in step || typeof step.testId !== 'string' || !step.testId.trim()) {
            throw new Error('Provide a unique testId or point for tap.');
          }
        } else assertNormalizedPoint(step.point);
        break;
      case 'swipe':
        assertNormalizedPoint(step.from);
        assertNormalizedPoint(step.to);
        if (step.durationMs !== undefined && (!Number.isInteger(step.durationMs) || step.durationMs < 1 || step.durationMs > 5000)) {
          throw new Error('Invalid swipe duration.');
        }
        break;
      case 'type':
        if (typeof step.text !== 'string' || !step.text) throw new Error('Missing text.');
        break;
      case 'assert':
        validateAssertion(step.assertion);
        if (step.assertion.type === 'screen_changed' && !step.assertion.baselineScreenshotPath &&
            (index === 0 || plan[index - 1]?.action === 'assert')) {
          throw new Error('screen_changed needs an explicit baseline or a preceding action.');
        }
        if (step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 0 || step.timeoutMs > 60000)) {
          throw new Error('Invalid assertion timeout.');
        }
        break;
      default: throw new Error('Unsupported agent action.');
    }
  }
}

export async function runTestFlow(driver              , cache             , deviceId        ,
  plan         , signal             , maxActions        ) {
  validatePlan(plan);
  if (plan.filter(s => s.action !== 'assert').length > maxActions) {
    throw new Error('Test plan exceeds maxActions.');
  }
  const id = randomUUID();
  const steps                            = [];
  const capture = async (label        ) => {
    const path = join(getArtifactsDir(), id + '-' + label + '.png');
    await driver.takeScreenshot(deviceId, path);
    return path;
  };
  let baseline                    ;
  let error                    ;
  let failedStep                    ;
  for (const [index, step] of plan.entries()) {
    const started = Date.now();
    const record                          = { step: index + 1, action: step.action };
    steps.push(record);
    try {
      signal.throwIfAborted();
      if (step.action === 'assert') {
        const spec = { ...step.assertion };
        if (spec.type === 'screen_changed') spec.baselineScreenshotPath ??= baseline;
        const result = await runAssertion(driver, cache, deviceId, spec, { timeoutMs: step.timeoutMs, signal });
        record.assertion = result;
        if (!result.passed) throw new Error(result.detail);
      } else {
        const next = plan[index + 1];
        if (next?.action === 'assert' && next.assertion.type === 'screen_changed') {
          baseline = await capture('before-' + index);
        } else baseline = undefined;
        signal.throwIfAborted();
        cache.invalidate(driver.platform, deviceId);
        switch (step.action) {
          case 'launch':
            await driver.appAction(deviceId, { action: 'launch', target: step.target, args: step.args });
            break;
          case 'tap': {
            let target                 ;
            if ('testId' in step) {
              const nodes = await driver.getRawUiTree(deviceId);
              const matches = nodes.filter(n => n.visible && n.enabled && n.bounds.width > 0 && n.bounds.height > 0 &&
                (n.testId === step.testId || n.resourceId === step.testId));
              if (matches.length !== 1) throw new Error('Tap requires exactly one visible, enabled match.');
              const b = matches[0] .bounds;
              target = assertNormalizedPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
            } else target = step.point;
            signal.throwIfAborted();
            await driver.tapPoint(deviceId, target);
            break;
          }
          case 'swipe': await driver.swipe(deviceId, { ...step, durationMs: step.durationMs ?? 300 }); break;
          case 'type': await driver.typeText(deviceId, step.text); break;
        }
      }
      signal.throwIfAborted();
      record.ok = true;
    } catch (cause) {
      record.ok = false;
      failedStep = index + 1;
      error = cause instanceof Error ? cause.message : String(cause);
      break;
    } finally {
      record.elapsedMs = Date.now() - started;
    }
  }
  let screenshotPath                    ;
  if (!signal.aborted) {
    try { screenshotPath = await capture('final'); }
    catch (cause) { error ??= String(cause); }
  }
  return { ok: !error && !signal.aborted, mode: 'agent', steps, failedStep, error, screenshotPath };
}
