import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Keep the installed plugin self-contained. Only copy the model table, geometry
// helpers and paint rules. Mobile Use's simulator controls never run in Studio.
export function mobileFrameSource(hub) {
  const code = readFileSync(join(hub, 'js/device-frame.js'), 'utf8');
  const css = readFileSync(join(hub, 'device-frame.css'), 'utf8');
  const between = (start, end) => {
    const a = code.indexOf(start);
    const b = code.indexOf(end, a);
    if (a < 0 || b <= a) throw new Error('Mobile Use frame source changed near ' + start);
    return code.slice(a, b).trim();
  };
  return [
    '// Generated from Mobile Use runtime/src/hub/ui by runtime/scripts/mobile-frames.mjs.',
    between('const keysLeftRight', 'let duoPosture'),
    between('function findDeviceFrame', 'function resolveDeviceFrame').replace(/\/\*\*[^*]*\*\/$/, '').trim(),
    between('function frameVariables', 'function hardwareKey'),
    'export { findDeviceFrame, rotateFrame, fourSides, leftRight, frameVariables, isWatchForm };',
    'export const mobileFrameCss = ' + JSON.stringify(css) + ';',
  ].join('\n\n') + '\n';
}

export function syncMobileFrames(pluginRoot) {
  const hub = join(pluginRoot, '../mobile-use/runtime/src/hub/ui');
  const target = join(pluginRoot, 'starters/src/mobile-use.generated.js');
  if (!existsSync(hub) && existsSync(target)) return;
  const source = mobileFrameSource(hub);
  if (!existsSync(target) || source !== readFileSync(target, 'utf8')) writeFileSync(target, source);
}
