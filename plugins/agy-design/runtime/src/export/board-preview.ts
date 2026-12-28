import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compileBoard } from '../compiler/index.ts';
import { resolveActivePacks } from '../packs/index.ts';
import { compileTweaksToCss, escapeHtmlText, inferMimeType, readManifest, readTweaks, resolveDesignPath } from '../storage/workspace.ts';
import { sanitizeLogicJsForClassicScript } from './standalone-html.ts';

const PREVIEW_MAX_INLINE_ASSET_BYTES = 2 * 1024 * 1024; // 2 MiB inline threshold for standalone previews

const STARTER_SCRIPT_BY_TAG: Record<string, string> = {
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

function computePreviewColorLuminance(raw?: string): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed);
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(trimmed);
  let r: number;
  let g: number;
  let b: number;
  if (hex3?.[1]) {
    r = Number.parseInt(hex3[1][0]! + hex3[1][0]!, 16) / 255;
    g = Number.parseInt(hex3[1][1]! + hex3[1][1]!, 16) / 255;
    b = Number.parseInt(hex3[1][2]! + hex3[1][2]!, 16) / 255;
  } else if (hex6?.[1]) {
    r = Number.parseInt(hex6[1].slice(0, 2), 16) / 255;
    g = Number.parseInt(hex6[1].slice(2, 4), 16) / 255;
    b = Number.parseInt(hex6[1].slice(4, 6), 16) / 255;
  } else {
    return null;
  }
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function resolvePreviewSurfaceMode(html: string, dominantBg?: string): 'light' | 'dark' {
  const explicit = /\bdata-surface-mode\s*=\s*["'](light|dark)["']/i.exec(html);
  if (explicit?.[1]) return explicit[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const frameMode =
    /<ag-(?:ios|android|miniprogram|window)-frame\b[^>]*\b(?:theme|appearance)\s*=\s*["'](light|dark)["']/i.exec(html);
  if (frameMode?.[1]) return frameMode[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const lum = computePreviewColorLuminance(dominantBg);
  if (lum !== null) return lum < 0.4 ? 'dark' : 'light';
  return 'light';
}

function resolveAssetsForStandalonePreview(workspaceRoot: string, html: string): string {
  const inlineOrRel = (relPath: string): string => {
    const cleanRel = relPath
      .trim()
      .replace(/^(?:\.design\/)+/, '')
      .replace(/^(?:\.\.\/)+/, '')
      .replace(/^\.\//, '');
    try {
      const abs = resolveDesignPath(workspaceRoot, cleanRel);
      if (existsSync(abs) && statSync(abs).size <= PREVIEW_MAX_INLINE_ASSET_BYTES) {
        const mime = inferMimeType(abs);
        const b64 = readFileSync(abs).toString('base64');
        return `data:${mime};base64,${b64}`;
      }
    } catch {
      // Fall back to relative path from .design/previews/<id>.html
    }
    return `../${cleanRel}`;
  };

  // Resolve chunked data-ag-asset attributes left by compileBoard (> 128 KiB assets)
  let out = html.replace(
    /(<(?:img|source|video|audio)\b[^>]*?)\bsrc\s*=\s*(["'])\2([^>]*?)\bdata-ag-asset\s*=\s*(["'])([^"']+)\4/gi,
    (_m, pre: string, q: string, mid: string, _q2: string, relPath: string) =>
      `${pre}src=${q}${inlineOrRel(relPath)}${q}${mid}data-ag-asset=${q}${relPath}${q}`,
  );

  // Also resolve any unexpanded relative ../assets/, ./assets/, assets/, or .design/assets/ paths inside src=""
  out = out.replace(
    /(<(?:img|source|video|audio)\b[^>]*?\bsrc\s*=\s*)(["'])((?:\.design\/|\.\.\/|\.\/*)?assets\/[^"']+)\2/gi,
    (_m, pre: string, q: string, relRef: string) => `${pre}${q}${inlineOrRel(relRef)}${q}`,
  );

  // Resolve local assets inside CSS url(...) declarations as well
  out = out.replace(
    /url\(\s*(['"]?)((?:\.design\/|\.\.\/|\.\/*)?assets\/[^)'"]+)\1\s*\)/gi,
    (_m, _q: string, relRef: string) => `url("${inlineOrRel(relRef)}")`,
  );

  return out;
}

function collectReferencedStarterScripts(pluginRoot: string, html: string): string {
  const files = new Set<string>();
  for (const m of html.matchAll(/<(ag-[a-z0-9-]+)\b/gi)) {
    const tag = (m[1] ?? '').toLowerCase();
    const file = STARTER_SCRIPT_BY_TAG[tag];
    if (file) files.add(file);
  }
  if (files.size === 0) return '';
  const chunks: string[] = [];
  const usesHardware = files.has('ag-ios-frame.js') || files.has('ag-android-frame.js');
  const helpers = usesHardware ? ['mobile-use.generated.js', 'device-frame.js'] : [];
  for (const file of [...helpers, ...[...files].sort()]) {
    const abs = join(pluginRoot, 'starters', 'src', file);
    if (!existsSync(abs)) continue;
    // Both frame starters share a single copy of the offline hardware helpers.
    const raw = readFileSync(abs, 'utf8').replace(
      /^import \{[^}]+\} from '\.\/(?:device-frame|mobile-use\.generated)\.js';$/gm, '',
    );
    const classic = sanitizeLogicJsForClassicScript(raw).replace(/<\/script/gi, '<\\/script');
    chunks.push(helpers.includes(file) ? classic : `(() => {\n${classic}\n})();`);
  }
  return `(() => {\n${chunks.join('\n')}\n})();`;
}

/**
 * Compiles a 100% self-contained standalone preview HTML for one artboard:
 * inlines tokens.css, active pack tokens, tweaks.css, expanded <ag-part> components,
 * separated boards/<id>.css, referenced Starter Web Components, local assets, and
 * separated logic/<id>.js controller so Antigravity HTML Preview renders full fidelity.
 */
export function compileStandaloneBoardPreviewHtml(
  workspaceRoot: string,
  boardId: string,
  opts: { pluginRoot: string },
): { html: string; safeId: string; previewRelPath: string } {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) {
    throw new Error(`Board "${boardId}" not found for standalone preview`);
  }
  const compiled = compileBoard(workspaceRoot, boardId, { bypassCache: true });
  const tweaksCss = compileTweaksToCss(readTweaks(workspaceRoot));
  const resolvedPacks = resolveActivePacks(opts.pluginRoot, workspaceRoot, manifest.activePacks);
  const packTokensCss = (resolvedPacks.mergedTokensCss ?? '').trim();

  const surfaceMode = resolvePreviewSurfaceMode(compiled.html, board.dominantBg);
  const previewBodyHtml = resolveAssetsForStandalonePreview(workspaceRoot, compiled.html);
  const starterScripts = collectReferencedStarterScripts(opts.pluginRoot, previewBodyHtml);

  const isFramed = /<ag-(?:ios|android|miniprogram|window)-frame\b/i.test(previewBodyHtml);
  const isMobileWidth = board.w <= 520 || /<ag-(?:ios|android)-frame\b/i.test(previewBodyHtml);
  // The preview frame must not consume screen space at the board's own viewport.
  const stagePadding = isMobileWidth
    ? `clamp(0px, (100vh - ${board.h}px) / 2, ${(board.frameInsets?.y ?? 0) + 24}px) clamp(0px, (100vw - ${board.w}px) / 2, ${(board.frameInsets?.x ?? 0) + 16}px)`
    : '0';
  const stageBg = surfaceMode === 'dark' ? '#111216' : '#ECEBE6';
  const boardBg = board.dominantBg || (surfaceMode === 'dark' ? '#0D0E12' : '#FFFFFF');
  const safeId = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
  const previewRelPath = `previews/${safeId}.html`;

  // Ensure :root receives token vars alongside :host, .ag-board-root
  const previewCss = resolveAssetsForStandalonePreview(
    workspaceRoot,
    [
      '@layer reset, tokens, pack, component, board, overrides, tweaks;',
      packTokensCss,
      compiled.css,
      tweaksCss,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );

  const safeLogic = compiled.logicJs
    ? sanitizeLogicJsForClassicScript(compiled.logicJs).replace(/<\/script/gi, '<\\/script')
    : '';

  const logicBootstrap = safeLogic
    ? `<script>
(() => {
  const boardRoot = document.getElementById('ag-preview-root');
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
    console.warn('[AGY Preview logic]', err);
  }
})();
</script>`
    : '';

  const starterScriptTag = starterScripts ? `<script>\n${starterScripts}\n</script>` : '';
  const rootWidthRule = isMobileWidth
    ? `width: ${board.w}px; min-height: ${board.h}px;`
    : `width: 100%; max-width: ${Math.max(board.w, 1200)}px; min-height: ${board.h}px;`;
  const rootFrameStyle = isFramed
    ? 'background: transparent; box-shadow: none; border-radius: 0;'
    : `background: ${escapeHtmlText(boardBg)}; ${isMobileWidth ? 'border-radius: 28px; box-shadow: 0 24px 64px rgba(0,0,0,0.22); overflow: hidden;' : 'box-shadow: 0 12px 40px rgba(0,0,0,0.14);'}`;

  const html = `<!doctype html>
<html lang="en" data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtmlText(board.label)} — AGY Design Preview</title>
  <style>
${previewCss}
    :where(ag-ios-frame *, ag-android-frame *) { scrollbar-width: none; }
    :where(ag-ios-frame *, ag-android-frame *)::-webkit-scrollbar { display: none; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: ${isMobileWidth ? stageBg : escapeHtmlText(boardBg)};
    }
    .ag-preview-stage {
      min-height: 100vh;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: ${stagePadding};
      box-sizing: border-box;
    }
    #ag-preview-root.ag-board-root {
      position: relative;
      container-name: ag-board;
      container-type: inline-size;
      box-sizing: border-box;
      ${rootWidthRule}
      ${rootFrameStyle}
    }
  </style>
</head>
<body data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
  <div class="ag-preview-stage">
    <div id="ag-preview-root" class="ag-board-root" data-board-id="${escapeHtmlText(board.id)}" data-platform="${escapeHtmlText(board.platform)}" data-surface-mode="${surfaceMode}">
${previewBodyHtml}
    </div>
  </div>
${starterScriptTag}
${logicBootstrap}
</body>
</html>
`;

  return { html, safeId, previewRelPath };
}
