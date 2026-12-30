import { createFlowChoices } from '../shared/flow-choices.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve, relative } from 'node:path';
import { flattenAgyStartersToSemanticHtml } from './claude-design.ts';
import { extractInlineScriptsFromHtml } from './handoff.ts';

export interface StandaloneBoardInput {
  id: string;
  title: string;
  kind?: string;
  widthPx: number;
  heightPx: number;
  html: string;
  css?: string;
  logicJs?: string;
  notes?: string;
  sceneJson?: Record<string, unknown>;
}

export interface StandaloneFlowEdge {
  id: string;
  fromBoard: string;
  triggerUeId?: string;
  toBoard?: string;
  branches?: Array<{ condition?: string; toBoard: string }>;
}

export interface StandaloneReviewComment {
  boardId: string;
  ueId?: string;
  relX: number;
  relY: number;
  author: string;
  text: string;
  createdAt: string;
}

export interface StandaloneHtmlResult {
  outputPath: string;
  bytes: number;
  inlinedAssets: number;
  deduplicatedAssets: number;
  strippedExternalUrls: string[];
  warnings: string[];
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.glb': 'model/gltf-binary',
  '.css': 'text/css',
  '.js': 'application/javascript',
};

/**
 * Safely rewrites top-level ESM `export` statements into classic-script-compatible JS
 * so separated `logic/<id>.js` controllers authored with ESM syntax never throw
 * `SyntaxError: Unexpected token 'export'` inside classic `<script>` IIFEs in
 * `design_probe` or `standalone-html`.
 */
export function sanitizeLogicJsForClassicScript(js: string): string {
  if (!js || !/\bexport\b/.test(js)) return js;

  // Strip multi-line `export { ... } [from '...'];` and `export * [as ns] from '...';`
  let out = js.replace(
    /^([ \t]*)export\s*\{[\s\S]*?\}(?:\s*from\s*["'][^"']+["'])?\s*;?/gm,
    '$1/* export list stripped for classic script */',
  );
  out = out.replace(
    /^([ \t]*)export\s*\*(?:\s+as\s+[a-zA-Z_$][\w$]*)?\s+from\s*["'][^"']+["']\s*;?/gm,
    '$1/* export * stripped for classic script */',
  );

  // Rewrite `export default` declarations & expressions
  out = out.replace(
    /^([ \t]*)export\s+default\s+(async\s+function\b|function\b|class\b)/gm,
    '$1$2',
  );
  out = out.replace(
    /^([ \t]*)export\s+default\s+/gm,
    '$1const __agyDefaultExport = ',
  );

  // Rewrite named `export async function / function / class / const / let / var`
  out = out.replace(
    /^([ \t]*)export\s+(?=(?:async\s+function\b|function\b|class\b|const\b|let\b|var\b))/gm,
    '$1',
  );

  return out;
}

function prefixSingleSelector(rawSelector: string, scopePrefix: string): string {
  const sel = rawSelector.trim();
  if (!sel) return sel;
  if (sel.startsWith(scopePrefix)) return sel;
  if (/^(?:from|to|\d+(?:\.\d+)?%)$/i.test(sel)) return sel;

  // Map Shadow DOM :host(...) selectors onto the scoped board container
  if (/^:host\(/i.test(sel)) {
    let depth = 0;
    let quote: string | null = null;
    const openIdx = sel.indexOf('(');
    let closeIdx = -1;
    for (let i = openIdx; i < sel.length; i += 1) {
      const ch = sel[i]!;
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx > openIdx) {
      const inner = sel.slice(openIdx + 1, closeIdx).trim();
      const after = sel.slice(closeIdx + 1);
      return `${scopePrefix}${inner}${after}`;
    }
  }

  // Map document/shadow root selectors (:root, :host, .ag-board-root, html, body) onto the scoped board container
  if (/^(?::root|:host|\.ag-board-root|html|body)$/i.test(sel)) return scopePrefix;
  if (/^(?:html\s*,\s*body|body\s*,\s*html)$/i.test(sel)) return scopePrefix;

  const replacedRoot = sel.replace(/^(?::root|:host|\.ag-board-root|html|body)(?=[\s>+~.:[#]|$)/i, scopePrefix);
  if (replacedRoot !== sel) return replacedRoot;

  return `${scopePrefix} ${sel}`;
}

function prefixSelectorList(selectorList: string, scopePrefix: string): string {
  const parts: string[] = [];
  let cur = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i]!;
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < selectorList.length) {
        cur += selectorList[++i]!;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      parenDepth++;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth++;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(prefixSingleSelector(cur, scopePrefix));
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(prefixSingleSelector(cur, scopePrefix));
  return parts.join(', ');
}

/**
 * Scopes a board's view stylesheet under `.agy-board[data-board-id="<id>"]` so
 * generic selectors (`.card`, `.header`, `:root`, `body`) from one board never
 * bleed into other boards inside single-file `standalone-html` exports.
 */
export function scopeBoardCssForStandalone(css: string, boardId: string): string {
  const trimmed = css.trim();
  if (!trimmed) return '';
  const safeId = boardId.replace(/["\\]/g, '\\$&');
  const scopePrefix = `.agy-board[data-board-id="${safeId}"]`;

  const scopeBlock = (input: string): string => {
    let out = '';
    let i = 0;
    const len = input.length;

    const skipComment = (): string => {
      const end = input.indexOf('*/', i + 2);
      const slice = end === -1 ? input.slice(i) : input.slice(i, end + 2);
      i = end === -1 ? len : end + 2;
      return slice;
    };

    const readBalancedBlock = (): string => {
      // Assumes input[i] === '{'
      const start = i;
      let depth = 0;
      let quote: string | null = null;
      while (i < len) {
        const ch = input[i]!;
        if (quote) {
          if (ch === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
          i++;
          continue;
        }
        if (ch === '/' && input[i + 1] === '*') {
          const end = input.indexOf('*/', i + 2);
          i = end === -1 ? len : end + 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            i++;
            return input.slice(start + 1, i - 1);
          }
        }
        i++;
      }
      return input.slice(start + 1);
    };

    while (i < len) {
      // Preserve whitespace
      if (/\s/.test(input[i]!)) {
        out += input[i++];
        continue;
      }
      // Preserve CSS comments
      if (input[i] === '/' && input[i + 1] === '*') {
        out += skipComment();
        continue;
      }

      // Read prelude up to '{' or ';'
      const preludeStart = i;
      let quote: string | null = null;
      while (i < len) {
        const ch = input[i]!;
        if (quote) {
          if (ch === '\\' && i + 1 < len) {
            i += 2;
            continue;
          }
          if (ch === quote) quote = null;
          i++;
          continue;
        }
        if (ch === '/' && input[i + 1] === '*') {
          const end = input.indexOf('*/', i + 2);
          i = end === -1 ? len : end + 2;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          i++;
          continue;
        }
        if (ch === '{' || ch === ';') break;
        i++;
      }

      const prelude = input.slice(preludeStart, i).trim();
      if (i >= len) {
        out += prelude;
        break;
      }
      if (input[i] === ';') {
        out += `${prelude};`;
        i++;
        continue;
      }

      // input[i] === '{'
      const body = readBalancedBlock();
      if (prelude.startsWith('@')) {
        if (/^@(?:media|supports|layer|container|document)\b/i.test(prelude)) {
          out += `${prelude} {\n${scopeBlock(body)}\n}`;
        } else {
          // @keyframes, @font-face, @page, @property, etc.
          out += `${prelude} {${body}}`;
        }
      } else {
        const scopedSel = prefixSelectorList(prelude, scopePrefix);
        out += `${scopedSel} {${body}}`;
      }
    }
    return out;
  };

  return scopeBlock(trimmed);
}

function getMimeType(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function resolveSafeLocalPath(rootDir: string, baseDir: string, ref: string): string | null {
  const cleaned = ref.split('?')[0]?.split('#')[0]?.trim() ?? '';
  if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('blob:') || cleaned.startsWith('#')) {
    return null;
  }
  if (/^https?:\/\//i.test(cleaned) || cleaned.startsWith('//')) {
    return null;
  }
  const candidate = cleaned.startsWith('/') ? resolve(rootDir, cleaned.slice(1)) : resolve(baseDir, cleaned);
  const rel = relative(rootDir, candidate);
  if (rel.startsWith('..') || rel.includes('\0')) {
    return null; // Block directory traversal outside project root
  }
  return existsSync(candidate) ? candidate : null;
}

interface AssetRegistry {
  byHash: Map<string, { id: string; mime: string; base64: string; refCount: number }>;
  strippedExternalUrls: Set<string>;
  warnings: string[];
}

function registerAsset(reg: AssetRegistry, filePath: string): { id: string; dataUri: string } {
  const buf = readFileSync(filePath);
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const mime = getMimeType(filePath);
  let entry = reg.byHash.get(hash);
  if (!entry) {
    entry = { id: `asset_${hash}`, mime, base64: buf.toString('base64'), refCount: 0 };
    reg.byHash.set(hash, entry);
  }
  entry.refCount++;
  return { id: entry.id, dataUri: `data:${mime};base64,${entry.base64}` };
}

function inlineCssUrls(css: string, rootDir: string, baseDir: string, reg: AssetRegistry): string {
  let out = css.replace(/@import\s+(?:url\()?["']?([^"')]+)["']?\)?\s*;/gi, (_m, ref: string) => {
    const trimmed = ref.trim();
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
      reg.strippedExternalUrls.add(trimmed);
      return `/* stripped external @import: ${trimmed} */`;
    }
    const localPath = resolveSafeLocalPath(rootDir, baseDir, trimmed);
    if (!localPath) return '';
    const importedCss = readFileSync(localPath, 'utf8');
    return inlineCssUrls(importedCss, rootDir, dirname(localPath), reg);
  });

  out = out.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (full, ref: string) => {
    const trimmed = ref.trim();
    if (trimmed.startsWith('data:') || trimmed.startsWith('#') || trimmed.startsWith('blob:')) {
      return full;
    }
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('//')) {
      reg.strippedExternalUrls.add(trimmed);
      return 'none';
    }
    const localPath = resolveSafeLocalPath(rootDir, baseDir, trimmed);
    if (!localPath) return full;
    const { dataUri } = registerAsset(reg, localPath);
    return `url("${dataUri}")`;
  });

  return out;
}

export function sanitizeAndInlineHtmlFragment(
  html: string,
  rootDir: string,
  baseDir: string,
  reg: AssetRegistry,
): string {
  let out = html;

  out = out.replace(/<link\b([^>]*?)href=["']([^"']+)["']([^>]*?)>/gi, (full, pre: string, href: string, post: string) => {
    const isStylesheet = /rel=["'][^"']*stylesheet/i.test(`${pre}${post}`);
    if (/^https?:\/\//i.test(href) || href.startsWith('//')) {
      reg.strippedExternalUrls.add(href);
      return `<!-- stripped external link: ${href} -->`;
    }
    if (!isStylesheet) return full;
    const localPath = resolveSafeLocalPath(rootDir, baseDir, href);
    if (!localPath) return '';
    const css = inlineCssUrls(readFileSync(localPath, 'utf8'), rootDir, dirname(localPath), reg);
    return `<style>${css}</style>`;
  });

  out = out.replace(/<script\b([^>]*?)src=["']([^"']+)["']([^>]*?)><\/script>/gi, (_full, _pre: string, src: string) => {
    if (/^https?:\/\//i.test(src) || src.startsWith('//')) {
      reg.strippedExternalUrls.add(src);
      return `<!-- stripped external script: ${src} -->`;
    }
    const localPath = resolveSafeLocalPath(rootDir, baseDir, src);
    if (!localPath) return '';
    return `<script>${readFileSync(localPath, 'utf8')}</script>`;
  });

  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs: string, css: string) => {
    return `<style${attrs}>${inlineCssUrls(css, rootDir, baseDir, reg)}</style>`;
  });

  out = out.replace(
    /(<(?:img|source|image)\b[^>]*?\s(?:src|href|xlink:href)=["'])([^"']+)(["'])/gi,
    (full, prefix: string, ref: string, suffix: string) => {
      if (ref.startsWith('data:') || ref.startsWith('blob:') || ref.startsWith('#')) {
        return full;
      }
      if (/^https?:\/\//i.test(ref) || ref.startsWith('//')) {
        reg.strippedExternalUrls.add(ref);
        return `${prefix}${suffix}`;
      }
      const localPath = resolveSafeLocalPath(rootDir, baseDir, ref);
      if (!localPath) return full;
      const { id, dataUri } = registerAsset(reg, localPath);
      return `${prefix}${dataUri}${suffix} data-agy-asset="${id}"`;
    },
  );

  out = out.replace(/style=["']([^"']*url\([^"']*)["']/gi, (_m, css: string) => {
    return `style="${inlineCssUrls(css, rootDir, baseDir, reg).replaceAll('"', "'")}"`;
  });

  return out;
}

function extractStylesAndPureBody(html: string): { cssBlocks: string[]; body: string } {
  const cssBlocks: string[] = [];
  const styleFree = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
    const trimmed = css.trim();
    if (trimmed) cssBlocks.push(trimmed);
    return '';
  });
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(styleFree);
  const body = (
    bodyMatch?.[1] ??
    styleFree.replace(/<!DOCTYPE[^>]*>|<\/?(?:html|head|meta|title|link)\b[^>]*>/gi, '')
  ).trim();
  return { cssBlocks, body };
}

/**
 * Pure Node/TS single-file offline HTML bundler (zero Chromium/npm dependencies).
 * Enforces strict internal 4-layer separation:
 * 1) <head><style> ordered: tokens -> components -> views -> shell
 * 2) Pure declarative <section class="agy-board"> views (zero inline <script> / <style>)
 * 3) Single separated controller <script> at end of <body> for 1/N navigation + board logicJs
 *
 * Supports both 'standalone' mode and 'review-bundle' mode (zero-server stakeholder
 * commenting with pinned [data-ue-id] markers and 1-click review-feedback.json export).
 */
export function buildStandaloneOfflineHtml(opts: {
  title: string;
  rootDir: string;
  boards: readonly StandaloneBoardInput[];
  flows?: readonly StandaloneFlowEdge[];
  tokensCss?: string;
  componentsCss?: string;
  outputPath?: string;
  mode?: 'standalone' | 'review-bundle';
  releaseTag?: string;
  privacyScrubbed?: boolean;
  existingComments?: readonly StandaloneReviewComment[];
}): { html: string; result: StandaloneHtmlResult } {
  const isReviewBundle = opts.mode === 'review-bundle';
  const reg: AssetRegistry = {
    byHash: new Map(),
    strippedExternalUrls: new Set(),
    warnings: [],
  };

  const inlinedTokensCss = opts.tokensCss
    ? inlineCssUrls(opts.tokensCss, opts.rootDir, opts.rootDir, reg)
    : '';
  const inlinedComponentsCss = opts.componentsCss
    ? inlineCssUrls(opts.componentsCss, opts.rootDir, opts.rootDir, reg)
    : '';

  const glbTags: string[] = [];
  const boardSections: string[] = [];
  const boardViewCssChunks: string[] = [];
  const boardControllers: Array<{ boardId: string; code: string }> = [];
  const boardMeta: Array<{ id: string; title: string; widthPx: number; heightPx: number; notes: string }> = [];

  for (let i = 0; i < opts.boards.length; i++) {
    const board = opts.boards[i]!;
    const semanticHtml = /<ag-[a-z0-9-]+\b/i.test(board.html)
      ? flattenAgyStartersToSemanticHtml(board.html, {
          label: board.title,
          screenIndex: i + 1,
          platform: board.kind,
        })
      : board.html;
    const inlined = sanitizeAndInlineHtmlFragment(semanticHtml, opts.rootDir, opts.rootDir, reg);
    const { html: scriptFreeHtml, extractedScripts } = extractInlineScriptsFromHtml(inlined);
    const { cssBlocks, body } = extractStylesAndPureBody(scriptFreeHtml);

    const viewCssParts: string[] = [];
    if (board.css?.trim()) {
      viewCssParts.push(inlineCssUrls(board.css.trim(), opts.rootDir, opts.rootDir, reg));
    }
    for (const block of cssBlocks) {
      if (!viewCssParts.includes(block)) viewCssParts.push(block);
    }
    if (viewCssParts.length > 0) {
      const scopedBoardCss = scopeBoardCssForStandalone(viewCssParts.join('\n'), board.id);
      boardViewCssChunks.push(`/* View: ${board.id} */\n${scopedBoardCss}`);
    }

    const logicParts = [
      ...(board.logicJs?.trim() ? [board.logicJs.trim()] : []),
      ...extractedScripts,
    ];
    if (logicParts.length > 0) {
      boardControllers.push({
        boardId: board.id,
        code: logicParts.join('\n\n'),
      });
    }

    const glbRef =
      typeof board.sceneJson?.['glbPath'] === 'string'
        ? board.sceneJson['glbPath']
        : typeof board.sceneJson?.['glb'] === 'string'
          ? board.sceneJson['glb']
          : undefined;
    if (glbRef) {
      const glbPath = resolveSafeLocalPath(opts.rootDir, opts.rootDir, glbRef);
      if (glbPath) {
        const b64 = readFileSync(glbPath).toString('base64');
        glbTags.push(`<script type="application/octet-stream" data-agy-glb="${board.id}">${b64}</script>`);
      }
    }

    boardMeta.push({
      id: board.id,
      title: board.title,
      widthPx: board.widthPx,
      heightPx: board.heightPx,
      notes: board.notes ?? '',
    });

    boardSections.push(
      `<section class="agy-board${i === 0 ? ' is-active' : ''}" data-board-id="${board.id}" ` +
        `data-index="${i}" style="width:${board.widthPx}px;height:${board.heightPx}px;">` +
        `${body}<div class="agy-pin-layer" data-pin-board="${board.id}"></div></section>`,
    );
  }

  const dedupMap: Record<string, string> = {};
  let deduplicatedAssets = 0;
  for (const entry of reg.byHash.values()) {
    if (entry.refCount >= 2) {
      dedupMap[entry.id] = `data:${entry.mime};base64,${entry.base64}`;
      deduplicatedAssets++;
    }
  }

  const strippedList = Array.from(reg.strippedExternalUrls);
  if (strippedList.length > 0) {
    reg.warnings.push(`Stripped ${strippedList.length} external URL(s) to guarantee 100% offline execution.`);
  }

  const reviewBadgeHtml = isReviewBundle
    ? `<span class="agy-badge">${opts.releaseTag ? `Release ${opts.releaseTag.replaceAll('<', '&lt;')}` : 'Review Bundle'}${opts.privacyScrubbed ? ' · Privacy Checked' : ''}</span>`
    : '';

  const reviewToolbarButtons = isReviewBundle
    ? `<button id="btn-comment-mode" title="Toggle Comment Pin Mode (C)">Comment (0)</button><button id="btn-export-feedback" title="Download review-feedback.json">Export Feedback</button>`
    : '';

  const reviewPopoverHtml = isReviewBundle
    ? `<div class="agy-comment-modal" id="agy-comment-modal" style="display:none;">
  <div class="agy-comment-card">
    <strong id="agy-comment-target">Add Review Comment</strong>
    <input id="agy-comment-author" type="text" placeholder="Your name (optional)" value="Reviewer"/>
    <textarea id="agy-comment-text" placeholder="Describe feedback or requested change..."></textarea>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button id="agy-comment-cancel" type="button">Cancel</button>
      <button id="agy-comment-save" type="button" style="background:#3B82F6;border-color:#3B82F6;color:#FFFFFF;">Save Pin</button>
    </div>
  </div>
</div>`
    : '';

  const controllerInitCode = boardControllers
    .map((ctrl) => {
      const safeCode = sanitizeLogicJsForClassicScript(ctrl.code).replace(/<\/script>/gi, '<\\/script>');
      return [
        `  try {`,
        `    const boardRoot = document.querySelector('.agy-board[data-board-id=' + ${JSON.stringify(JSON.stringify(ctrl.boardId))} + ']');`,
        `    if (boardRoot) {`,
        `      ((boardRoot) => {`,
        `        const onAction = (action, handler) => {`,
        `          boardRoot.addEventListener('click', (event) => {`,
        `            const target = event.target && event.target.closest ? event.target.closest('[data-action="' + action + '"]') : null;`,
        `            if (target && boardRoot.contains(target)) handler(event, target);`,
        `          });`,
        `        };`,
        safeCode,
        `      })(boardRoot);`,
        `    }`,
        `  } catch (_err) {}`,
      ].join('\n');
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${opts.title.replaceAll('<', '&lt;')}</title>
<style>
/* === Layer 1: Design Tokens === */
${inlinedTokensCss}
/* === Layer 2: Reusable Components === */
${inlinedComponentsCss}
/* === Layer 3: Board Views === */
${boardViewCssChunks.join('\n\n')}
/* === Viewer Shell === */
:root { --shell-bg: #111113; --shell-fg: #F4F4F5; --shell-accent: #3B82F6; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: var(--shell-bg); color: var(--shell-fg); font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; overflow: hidden; }
.agy-topbar { height: 44px; min-height: 44px; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; background: rgba(17,17,19,0.94); border-bottom: 1px solid rgba(244,244,245,0.12); font-size: 13px; gap: 10px; }
.agy-topbar-meta { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; overflow: hidden; }
.agy-topbar-meta strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.agy-topbar-counter { opacity: 0.72; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.agy-topbar-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.agy-topbar button { background: rgba(244,244,245,0.09); color: inherit; border: 1px solid rgba(244,244,245,0.16); border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; line-height: 1.25; white-space: nowrap; flex-shrink: 0; }
.agy-topbar button:hover, .agy-topbar button.is-on { background: var(--shell-accent); border-color: var(--shell-accent); color: #FFFFFF; }
.agy-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(59,130,246,0.18); border: 1px solid rgba(59,130,246,0.45); color: #93C5FD; white-space: nowrap; flex-shrink: 0; }
@media (max-width: 639px) {
  .agy-topbar { padding: 0 10px; gap: 6px; font-size: 12px; }
  .agy-topbar-actions { gap: 4px; overflow-x: auto; scrollbar-width: none; }
  .agy-topbar-actions::-webkit-scrollbar { display: none; }
  .agy-topbar button { padding: 4px 8px; font-size: 11px; }
  #btn-back, #btn-notes, #btn-fs, .agy-badge { display: none; }
}
.agy-stage { position: relative; width: 100%; height: calc(100% - 44px); display: flex; align-items: center; justify-content: center; overflow: auto; }
.agy-board { display: none; position: relative; background: #FFFFFF; color: #111113; box-shadow: 0 20px 60px rgba(0,0,0,0.45); transform-origin: center center; overflow: hidden; }
.agy-board.is-active { display: block; }
body.is-comment-mode .agy-board { cursor: crosshair; }
body.is-grid .agy-stage { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 20px; padding: 20px; align-items: start; }
body.is-grid .agy-board { display: block; width: 100% !important; height: 220px !important; cursor: pointer; border-radius: 8px; }
.agy-pin-layer { position: absolute; inset: 0; pointer-events: none; z-index: 40; }
.agy-pin { position: absolute; transform: translate(-50%, -50%); width: 24px; height: 24px; border-radius: 999px; background: #3B82F6; color: #FFFFFF; font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; border: 2px solid #FFFFFF; box-shadow: 0 3px 10px rgba(0,0,0,0.35); pointer-events: auto; cursor: pointer; }
.agy-notes { position: fixed; right: 16px; bottom: 16px; width: 340px; max-height: 45vh; overflow: auto; background: #18181B; color: #F4F4F5; border: 1px solid rgba(244,244,245,0.18); border-radius: 10px; padding: 14px; font-size: 13px; line-height: 1.5; display: none; z-index: 99; }
.agy-notes.open { display: block; }
.agy-comment-modal { position: fixed; inset: 0; background: rgba(17,17,19,0.58); display: flex; align-items: center; justify-content: center; z-index: 120; }
.agy-comment-card { width: 360px; background: #18181B; color: #F4F4F5; border: 1px solid rgba(244,244,245,0.2); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.agy-comment-card input, .agy-comment-card textarea { width: 100%; border-radius: 8px; border: 1px solid rgba(244,244,245,0.2); background: #111113; color: #F4F4F5; padding: 8px; font: inherit; }
.agy-comment-card textarea { min-height: 84px; resize: vertical; }
</style>
</head>
<body>
<header class="agy-topbar">
  <div class="agy-topbar-meta"><strong id="agy-title"></strong><span id="agy-counter" class="agy-topbar-counter"></span>${reviewBadgeHtml}</div>
  <div class="agy-topbar-actions">
    <button id="btn-prev" title="Previous (Left Arrow)">Prev</button>
    <button id="btn-next" title="Next (Right Arrow)">Next</button>
    <button id="btn-back" title="Flow Back">Back</button>
    <button id="btn-grid" title="Overview Grid (G)">Grid</button>
    <button id="btn-notes" title="Speaker Notes (S)">Notes</button>
    ${reviewToolbarButtons}
    <button id="btn-fs" title="Fullscreen (F)">Fullscreen</button>
  </div>
</header>
<main class="agy-stage" id="agy-stage">
${boardSections.join('\n')}
</main>
<aside class="agy-notes" id="agy-notes"></aside>
${reviewPopoverHtml}
${glbTags.join('\n')}
<script>
(() => {
  const BOARDS = ${JSON.stringify(boardMeta)};
  const FLOWS = ${JSON.stringify(opts.flows ?? [])};
  const REVIEW_MODE = ${JSON.stringify(isReviewBundle)};
  const RELEASE_TAG = ${JSON.stringify(opts.releaseTag ?? 'working')};
  const REVIEW_COMMENTS = ${JSON.stringify(opts.existingComments ?? [])};
  window.__AGY_ASSETS__ = ${JSON.stringify(dedupMap)};
  window.__AGY_GET_GLB__ = (boardId) => {
    const el = document.querySelector('script[data-agy-glb="' + boardId + '"]');
    if (!el) return null;
    const bin = atob(el.textContent.trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  };
  window.__AGY_GET_REVIEW_FEEDBACK__ = () => ({
    schemaVersion: 1,
    releaseTag: RELEASE_TAG,
    exportedAt: new Date().toISOString(),
    comments: REVIEW_COMMENTS,
  });

  let idx = 0;
  let commentMode = false;
  let pendingPin = null;
  const historyStack = [];
  const sections = Array.from(document.querySelectorAll('.agy-board'));
  const choices = ${boardSections.some(s=>/\sdata-flow-scope\s*=/i.test(s))?'('+createFlowChoices.toString()+')()':'null'};
  const titleEl = document.getElementById('agy-title');
  const counterEl = document.getElementById('agy-counter');
  const notesEl = document.getElementById('agy-notes');

  function renderPins() {
    if (!REVIEW_MODE) return;
    const btn = document.getElementById('btn-comment-mode');
    if (btn) btn.textContent = 'Comment (' + REVIEW_COMMENTS.length + ')';
    for (const layer of Array.from(document.querySelectorAll('.agy-pin-layer'))) {
      const bid = layer.getAttribute('data-pin-board');
      layer.innerHTML = '';
      const list = REVIEW_COMMENTS.filter(c => c.boardId === bid);
      list.forEach((c, i) => {
        const pin = document.createElement('div');
        pin.className = 'agy-pin';
        pin.style.left = (c.relX * 100).toFixed(2) + '%';
        pin.style.top = (c.relY * 100).toFixed(2) + '%';
        pin.textContent = String(i + 1);
        pin.title = (c.author || 'Reviewer') + (c.ueId ? ' [' + c.ueId + ']' : '') + ': ' + c.text;
        layer.appendChild(pin);
      });
    }
  }

  function fitActive() {
    if (document.body.classList.contains('is-grid')) {
      sections.forEach(s => { s.style.transform = ''; });
      return;
    }
    const active = sections[idx];
    choices?.mount(sections[idx]);
    const meta = BOARDS[idx];
    if (!active || !meta) return;
    const stage = document.getElementById('agy-stage');
    const pad = 32;
    const scale = Math.min(1, (stage.clientWidth - pad) / meta.widthPx, (stage.clientHeight - pad) / meta.heightPx);
    active.style.transform = 'scale(' + Math.max(0.15, scale).toFixed(4) + ')';
  }

  function show(nextIdx, pushHistory) {
    if (nextIdx < 0 || nextIdx >= BOARDS.length) return;
    if (pushHistory && nextIdx !== idx) historyStack.push(idx);
    idx = nextIdx;
    sections.forEach((s, i) => s.classList.toggle('is-active', i === idx));
    const meta = BOARDS[idx];
    titleEl.textContent = meta ? meta.title : '';
    counterEl.textContent = (idx + 1) + ' / ' + BOARDS.length;
    notesEl.textContent = (meta && meta.notes) ? meta.notes : 'No speaker notes for this board.';
    location.hash = 'slide-' + (idx + 1);
    fitActive();
    renderPins();
  }

  function showById(boardId) {
    const found = BOARDS.findIndex(b => b.id === boardId);
    if (found >= 0) show(found, true);
  }

  document.addEventListener('click', (ev) => {
    if (document.body.classList.contains('is-grid')) {
      const card = ev.target.closest('.agy-board');
      if (card) {
        document.body.classList.remove('is-grid');
        show(Number(card.getAttribute('data-index') || 0), true);
      }
      return;
    }

    if (REVIEW_MODE && commentMode) {
      const activeBoard = ev.target.closest('.agy-board');
      if (activeBoard && !ev.target.closest('.agy-comment-modal')) {
        const rect = activeBoard.getBoundingClientRect();
        const hitEl = ev.target.closest('[data-ue-id]');
        const ueId = hitEl ? hitEl.getAttribute('data-ue-id') : undefined;
        pendingPin = {
          boardId: activeBoard.getAttribute('data-board-id'),
          ueId,
          relX: Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width))),
          relY: Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height))),
        };
        const modal = document.getElementById('agy-comment-modal');
        const label = document.getElementById('agy-comment-target');
        if (label) label.textContent = 'Comment on ' + pendingPin.boardId + (ueId ? ' (' + ueId + ')' : '');
        if (modal) modal.style.display = 'flex';
        return;
      }
    }

    const curId = BOARDS[idx] && BOARDS[idx].id;
    for (const node of ev.composedPath()) {
      if (!(node instanceof Element)) continue;
      const ueId = node.getAttribute('data-ue-id');
      if (!ueId) continue;
      const routes = FLOWS.filter(f => f.fromBoard === curId && f.triggerUeId === ueId && (!f.event || f.event === 'tap'));
      if (!routes.length) continue;
      if (node.closest('[disabled],[aria-disabled=true],[inert],[hidden]')) return;
      ev.preventDefault();
      const edge = routes[0];
      if (routes.length !== 1 || edge.condition) return;
      if (edge.branches && (edge.branches.length !== 1 || edge.branches[0].condition)) return;
      const target = edge.toBoard || edge.branches?.[0]?.toBoard;
      if (target) showById(target);
      return;
    }
  });

  if (REVIEW_MODE) {
    const btnComment = document.getElementById('btn-comment-mode');
    const btnExport = document.getElementById('btn-export-feedback');
    const modal = document.getElementById('agy-comment-modal');
    const authorInput = document.getElementById('agy-comment-author');
    const textInput = document.getElementById('agy-comment-text');

    if (btnComment) {
      btnComment.onclick = () => {
        commentMode = !commentMode;
        document.body.classList.toggle('is-comment-mode', commentMode);
        btnComment.classList.toggle('is-on', commentMode);
      };
    }
    const cancelBtn = document.getElementById('agy-comment-cancel');
    if (cancelBtn) cancelBtn.onclick = () => { if (modal) modal.style.display = 'none'; pendingPin = null; };
    const saveBtn = document.getElementById('agy-comment-save');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const txt = (textInput && textInput.value || '').trim();
        if (!txt || !pendingPin) return;
        REVIEW_COMMENTS.push({
          ...pendingPin,
          author: (authorInput && authorInput.value || 'Reviewer').trim(),
          text: txt,
          createdAt: new Date().toISOString(),
        });
        if (textInput) textInput.value = '';
        if (modal) modal.style.display = 'none';
        pendingPin = null;
        renderPins();
      };
    }
    if (btnExport) {
      btnExport.onclick = () => {
        const json = JSON.stringify(window.__AGY_GET_REVIEW_FEEDBACK__(), null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'review-feedback.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
    }
  }

  document.getElementById('btn-prev').onclick = () => show(idx - 1, true);
  document.getElementById('btn-next').onclick = () => show(idx + 1, true);
  document.getElementById('btn-back').onclick = () => { if (historyStack.length) show(historyStack.pop(), false); };
  document.getElementById('btn-grid').onclick = () => { document.body.classList.toggle('is-grid'); fitActive(); };
  document.getElementById('btn-notes').onclick = () => notesEl.classList.toggle('open');
  document.getElementById('btn-fs').onclick = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  };

  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') show(idx + 1, true);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') show(idx - 1, true);
    else if (e.key === 'g' || e.key === 'G') { document.body.classList.toggle('is-grid'); fitActive(); }
    else if (e.key === 's' || e.key === 'S') notesEl.classList.toggle('open');
    else if (e.key === 'c' || e.key === 'C') { const bc = document.getElementById('btn-comment-mode'); if (bc) bc.click(); }
    else if (e.key === 'f' || e.key === 'F') document.getElementById('btn-fs').click();
  });
  window.addEventListener('resize', fitActive);

  const hashMatch = /^#slide-(\\d+)$/.exec(location.hash);
  show(hashMatch ? Math.max(0, Math.min(BOARDS.length - 1, Number(hashMatch[1]) - 1)) : 0, false);

  /* === Layer 4: Separated Board Controllers === */
${controllerInitCode}
  if (sections[idx]) choices?.mount(sections[idx]);
})();
</script>
</body>
</html>`;

  const defaultName = isReviewBundle ? 'review-bundle.html' : 'standalone.html';
  const outputPath = opts.outputPath ?? resolve(opts.rootDir, '.design', 'exports', defaultName);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, html, 'utf8');

  return {
    html,
    result: {
      outputPath,
      bytes: Buffer.byteLength(html, 'utf8'),
      inlinedAssets: reg.byHash.size,
      deduplicatedAssets,
      strippedExternalUrls: strippedList,
      warnings: reg.warnings,
    },
  };
}
