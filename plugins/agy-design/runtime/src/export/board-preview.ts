import { existsSync, readFileSync, statSync } from 'node:fs';
import { compileBoard, expandHostSelectorsForLightDom } from '../compiler/index.ts';
import { resolveActivePacks } from '../packs/index.ts';
import { boardStem } from '../storage/board-files.ts';
import { compileTweaksToCss, escapeHtmlText, inferMimeType, readManifest, readTweaks, resolveDesignPath } from '../storage/workspace.ts';
import { previewLayout } from './preview-layout.ts';
import { boardControllerScript, collectReferencedStarterScripts, resolvePreviewSurfaceMode } from '../compiler/preview.ts';

const PREVIEW_MAX_INLINE_ASSET_BYTES = 2 * 1024 * 1024; // 2 MiB inline threshold for standalone previews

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

/**
 * Compiles a 100% self-contained standalone preview HTML for one artboard:
 * inlines tokens.css, active pack tokens, tweaks.css, expanded <ag-part> components,
 * separated boards/<id>.css, referenced Starter Web Components, local assets, and
 * separated logic/<id>.js controller so Antigravity HTML Preview renders full fidelity.
 */
export function compileStandaloneBoardPreviewHtml(
  workspaceRoot: string,
  boardId: string,
  opts: { pluginRoot: string; transformController?: (js: string) => string },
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

  const layout = previewLayout(board, previewBodyHtml);
  const stageBg = surfaceMode === 'dark' ? '#111216' : '#ECEBE6';
  const boardBg = board.dominantBg || (surfaceMode === 'dark' ? '#0D0E12' : '#FFFFFF');
  const stem = boardStem(board);
  const previewRelPath = `previews/${stem}.html`;

  // Ensure Light DOM .ag-board-root receives :host and :host(...) token/tweak/board rules
  const previewCss = expandHostSelectorsForLightDom(
    resolveAssetsForStandalonePreview(
      workspaceRoot,
      [
        '@layer reset, tokens, pack, component, board, overrides, tweaks;',
        packTokensCss,
        compiled.css,
        tweaksCss,
      ]
        .filter(Boolean)
        .join('\n\n'),
    ),
  );

  const logic = compiled.logicJs && opts.transformController ? opts.transformController(compiled.logicJs) : compiled.logicJs;
  const logicBootstrap = boardControllerScript(logic, 'ag-preview-root');

  const starterScriptTag = starterScripts ? `<script>\n${starterScripts}\n${layout.bootstrap}\n</script>` : '';
  const rootFrameStyle = layout.framed
    ? 'background: transparent; box-shadow: none; border-radius: 0;'
    : `background: ${escapeHtmlText(boardBg)}; ${layout.mobile ? 'border-radius: 28px; box-shadow: 0 24px 64px rgba(0,0,0,0.22); overflow-x: hidden; overflow-y: auto;' : 'box-shadow: 0 12px 40px rgba(0,0,0,0.14);'}`;

  const html = `<!doctype html>
<html lang="en" data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtmlText(board.label ?? board.id)} — AGY Design Preview</title>
  <style>
${previewCss}
    :where(ag-ios-frame *, ag-android-frame *) { scrollbar-width: none; }
    :where(ag-ios-frame *, ag-android-frame *)::-webkit-scrollbar { display: none; }
    html, body {
      width: auto;
      height: auto;
      overflow: visible;
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: ${layout.mobile ? stageBg : escapeHtmlText(boardBg)};
    }
    .ag-preview-stage {
      width: 100vw;
      max-width: 100%;
      min-height: 100vh;
      display: flex;
      justify-content: center;
      align-items: ${layout.fit ? 'safe center' : 'flex-start'};
      min-height: 100dvh;
      box-sizing: border-box;
    }
    #ag-preview-root.ag-board-root {
      position: relative;
      container-name: ag-board;
      box-sizing: border-box;
      ${layout.sizing}
      ${!layout.fit && previewBodyHtml.includes('<canvas') && previewCss.includes('cqh') ? `height: ${board.h}px;` : ''}
      ${rootFrameStyle}
    }
${layout.rules}
  </style>
</head>
<body data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
  <div class="ag-preview-stage" data-preview-mode="${layout.fit ? 'fit' : 'reflow'}">
    <div id="ag-preview-root" class="ag-board-root" data-board-id="${escapeHtmlText(board.id)}" data-platform="${escapeHtmlText(board.platform)}" data-surface-mode="${surfaceMode}">
${previewBodyHtml}
    </div>
  </div>
${starterScriptTag}
${logicBootstrap}
</body>
</html>
`;

  return { html, safeId: stem, previewRelPath };
}
