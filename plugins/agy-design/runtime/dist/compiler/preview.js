import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeLogicJsForClassicScript } from '../export/standalone-html.js';

const STARTER_SCRIPT_BY_TAG                         = {
  'ag-ios-frame': 'ag-ios-frame.js',
  'ag-ios-navbar': 'ag-ios-frame.js',
  'ag-ios-tabbar': 'ag-ios-frame.js',
  'ag-ios-sheet': 'ag-ios-frame.js',
  'ag-android-frame': 'ag-android-frame.js',
  'ag-miniprogram-frame': 'ag-miniprogram-frame.js',
  'ag-window-frame': 'ag-window-frame.js',
  'ag-web-shell': 'ag-web-shell.js',
  'ag-deck-stage': 'ag-deck-stage.js',
  'ag-doc-page': 'ag-doc-page.js',
  'ag-flow-canvas': 'ag-flow-canvas.js',
  'ag-image-slot': 'ag-image-slot.js',
  'ag-motion-stage': 'ag-motion-stage.js',
  'ag-three-stage': 'ag-three-stage.js',
  'ag-tweaks-panel': 'ag-tweaks-panel.js',
};

function computePreviewColorLuminance(raw         )                {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed);
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(trimmed);
  let r        ;
  let g        ;
  let b        ;
  if (hex3?.[1]) {
    r = Number.parseInt(hex3[1][0]  + hex3[1][0] , 16) / 255;
    g = Number.parseInt(hex3[1][1]  + hex3[1][1] , 16) / 255;
    b = Number.parseInt(hex3[1][2]  + hex3[1][2] , 16) / 255;
  } else if (hex6?.[1]) {
    r = Number.parseInt(hex6[1].slice(0, 2), 16) / 255;
    g = Number.parseInt(hex6[1].slice(2, 4), 16) / 255;
    b = Number.parseInt(hex6[1].slice(4, 6), 16) / 255;
  } else {
    return null;
  }
  const toLin = (c        ) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

export function resolvePreviewSurfaceMode(html        , dominantBg         )                   {
  const explicit = /\bdata-surface-mode\s*=\s*["'](light|dark)["']/i.exec(html);
  if (explicit?.[1]) return explicit[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const frameMode =
    /<ag-(?:ios|android|miniprogram|window)-frame\b[^>]*\b(?:theme|appearance)\s*=\s*["'](light|dark)["']/i.exec(html);
  if (frameMode?.[1]) return frameMode[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const lum = computePreviewColorLuminance(dominantBg);
  if (lum !== null) return lum < 0.4 ? 'dark' : 'light';
  return 'light';
}

export function collectReferencedStarterScripts(pluginRoot        , html        )         {
  const files = new Set        ();
  for (const m of html.matchAll(/<(ag-[a-z0-9-]+)\b/gi)) {
    const tag = (m[1] ?? '').toLowerCase();
    const file = STARTER_SCRIPT_BY_TAG[tag];
    if (file) files.add(file);
  }
  if (files.size === 0) return '';
  const chunks           = [];
  const usesHardware = files.has('ag-ios-frame.js') || files.has('ag-android-frame.js');
  const helpers           = [];
  if (usesHardware) helpers.push('mobile-use.generated.js', 'device-frame.js');
  if (files.has('ag-three-stage.js')) helpers.push('scene-spec.js');
  for (const file of [...helpers, ...[...files].sort()]) {
    const abs = join(pluginRoot, 'starters', 'src', file);
    if (!existsSync(abs)) continue;
    // Shared starter helpers are inlined once ahead of the components that import them.
    const raw = readFileSync(abs, 'utf8').replace(
      /^import \{[^}]+\} from '\.\/(?:device-frame|mobile-use\.generated|scene-spec)\.js';$/gm, '',
    );
    const classic = sanitizeLogicJsForClassicScript(raw).replace(/<\/script/gi, '<\\/script');
    chunks.push(helpers.includes(file) ? classic : `(() => {\n${classic}\n})();`);
  }
  return `(() => {\n${chunks.join('\n')}\n})();`;
}

export function boardControllerScript(logic        , rootId         )         {
  const safeLogic = logic
    ? sanitizeLogicJsForClassicScript(logic).replace(/<\/script/gi, '<\\/script')
    : '';

  return safeLogic
    ? `<script>
(() => {
  const boardRoot = ${rootId ? 'document.getElementById(' + JSON.stringify(rootId) + ')' : 'document.body'};
  if (!boardRoot) return;
  const onAction = (actionName, handler) => {
    boardRoot.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!target || !boardRoot.contains(target)) return;
      if (actionName === '*' || target.getAttribute('data-action') === actionName) {
        handler(ev, target);
      }
    });
  };
  try {
    ${safeLogic}
  } catch (err) {
    console.error('[AGY Preview logic]', err);
  }
})();
</script>`
    : '';
}
