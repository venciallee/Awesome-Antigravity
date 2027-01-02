import { localElement } from '../shared/lookup.ts';
import { approvedRoot, globalStyle, buildVersion } from '../storage/build-inputs.ts';
import { readManifest } from '../storage/topology.ts';
import { createGameKit } from '../game/kit.ts';
import { escapeHtmlAttr } from '../shared/escape.ts';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type {
  BoardRenderMode,
  CompiledBoardArtifact,
  CompileDiagnostic,
  UeIdNodeSummary,
} from '../types.ts';
import { boardStem } from '../storage/board-files.ts';
import {
  atomicWriteJson,
  getDesignDir,
  inferMimeType,
  readBoardBundle,
  readTokensCss,
  resolveDesignPath,
  shortHash,
} from '../storage/workspace.ts';
import { resolveAssetById, sanitizeSvgIcon } from '../storage/assets.ts';
import { computeReferencedComponentHashes, expandPartialsInHtml } from './parts.ts';

export const COMPILER_VERSION = buildVersion;

export interface ModularCompiledBoardArtifact extends CompiledBoardArtifact {
  /** Separated controller JS composed from `.design/logic/<id>.js` (+ any sanitized legacy inline script). */
  logicJs: string;
  /** Optional relative path to separated board stylesheet (`.design/boards/<id>.css`). */
  cssFile?: string;
  /** Optional relative path to separated controller logic (`.design/logic/<id>.js`). */
  logicFile?: string;
  /** Explicit 4-layer decomposition for downstream exporters and dev tools. */
  layers?: {
    tokensCss: string;
    componentsCss: string;
    boardCss: string;
    logicJs: string;
  };
}
const MAX_INLINE_ASSET_BYTES = 128 * 1024; // <= 128 KiB inlined as data: URI

const STAMPABLE_TAGS = new Set([
  'section', 'header', 'footer', 'nav', 'main', 'article', 'aside', 'div',
  'button', 'a', 'input', 'textarea', 'select', 'img', 'svg',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'ul', 'ol', 'li', 'table', 'figure', 'form',
]);

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function tagPrefix(tag: string): string {
  if (tag === 'button' || tag === 'a') return 'btn';
  if (/^h[1-6]$/.test(tag) || tag === 'p' || tag === 'span') return 'txt';
  if (tag === 'img' || tag === 'svg' || tag === 'figure') return 'med';
  if (tag === 'nav' || tag === 'header' || tag === 'footer') return 'bar';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'form') return 'inp';
  return 'frm';
}

/**
 * Stage 1: Parse, extract inline <style>/<script>, and sanitize external URLs, nested <iframe>, and eval().
 */
function sanitizeAndExtract(
  rawHtml: string,
  diagnostics: CompileDiagnostic[],
): { bodyHtml: string; inlineCss: string; inlineJs: string } {
  let html = rawHtml;

  html = html.replace(
    /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"']+["'][^>]*>[\s\S]*?<\/script>/gi,
    (match) => {
      diagnostics.push({
        level: 'warning',
        code: 'CSP_STRIP_EXTERNAL_SCRIPT',
        message: `Stripped external script blocked by default-src 'none': ${match.slice(0, 96)}`,
      });
      return '';
    },
  );

  html = html.replace(
    /<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']+["'][^>]*\/?>/gi,
    (match) => {
      diagnostics.push({
        level: 'warning',
        code: 'CSP_STRIP_EXTERNAL_LINK',
        message: `Stripped external stylesheet/link blocked by default-src 'none': ${match.slice(0, 96)}`,
      });
      return '';
    },
  );

  html = html.replace(/<iframe\b[\s\S]*?<\/iframe>|<iframe\b[^>]*\/?>/gi, () => {
    diagnostics.push({
      level: 'warning',
      code: 'CSP_STRIP_IFRAME',
      message: 'Stripped nested <iframe> tag (blocked under Antigravity MCP App default CSP).',
    });
    return '';
  });

  const styleBlocks: string[] = [];
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    const isOverrides = /\bid\s*=\s*["']ue-overrides["']/i.test(String(attrs));
    const trimmed = String(css).trim();
    if (trimmed) {
      styleBlocks.push(isOverrides ? `@layer overrides {\n${trimmed}\n}` : trimmed);
    }
    return '';
  });

  const scriptBlocks: string[] = [];
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_m, attrs, js) => {
    if (/\btype\s*=\s*["']application\/json["']/i.test(String(attrs))) {
      return _m;
    }
    const body = String(js).trim();
    if (!body) return '';
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(body)) {
      diagnostics.push({
        level: 'error',
        code: 'CSP_FORBIDDEN_EVAL',
        message: 'Board inline script uses eval() or new Function(), blocked under Antigravity CSP.',
      });
      return '';
    }
    scriptBlocks.push(body);
    return '';
  });

  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = (
    bodyMatch?.[1] ??
    html.replace(/<!doctype[^>]*>/gi, '').replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
  ).trim();

  return {
    bodyHtml,
    inlineCss: styleBlocks.join('\n\n'),
    inlineJs: scriptBlocks.join('\n\n'),
  };
}

/**
 * Stage 2: Deterministic streaming HTML tokenizer that auto-stamps `data-ue-id`
 * and computes `astPath` index without mutating SVG internals or inert script tags.
 */
export function autoStampUeIds(html: string): { html: string; ueIdIndex: UeIdNodeSummary[]; hasHiddenGraphic?: boolean } {
  let hasHiddenGraphic = false;
  const ueIdIndex: UeIdNodeSummary[] = [];
  const usedIds = new Set<string>();

  for (const m of html.matchAll(/\bdata-ue-id\s*=\s*["']([^"']+)["']/gi)) {
    if (m[1]) usedIds.add(m[1]);
  }

  const stack: Array<{ tag: string; childCounts: Map<string, number>; path: string }> = [
    { tag: '#root', childCounts: new Map(), path: '' },
  ];
  let svgDepth = 0;

  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?(\/?)>/g;

  const out = html.replace(
    tokenRe,
    (
      full,
      closeTag: string | undefined,
      openTag: string | undefined,
      attrsRaw: string | undefined,
      selfCloseSlash: string | undefined,
    ) => {
      if (closeTag) {
        const lower = closeTag.toLowerCase();
        if (lower === 'svg' && svgDepth > 0) svgDepth -= 1;
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i]!.tag === lower) {
            stack.splice(i);
            break;
          }
        }
        return full;
      }

      if (!openTag) return full;

      const lower = openTag.toLowerCase();
      const attrs = attrsRaw ?? '';
      const isVoid = VOID_TAGS.has(lower) || Boolean(selfCloseSlash);

      const parent = stack[stack.length - 1]!;
      const idx = parent.childCounts.get(lower) ?? 0;
      parent.childCounts.set(lower, idx + 1);
      const astPath = parent.path ? `${parent.path}/${lower}[${idx}]` : `${lower}[${idx}]`;

      const insideSvg = svgDepth > 0;
      if ((insideSvg || lower === 'svg') && /\shidden(?:\s|=|$)/i.test(attrs)) hasHiddenGraphic = true;
      if (lower === 'svg' && !isVoid) svgDepth += 1;

      let result = full;
      const existingIdMatch = attrs.match(/\bdata-ue-id\s*=\s*["']([^"']+)["']/i);
      const labelMatch = attrs.match(/\b(?:data-ue-name|data-screen-label|aria-label)\s*=\s*["']([^"']+)["']/i);

      if (existingIdMatch?.[1]) {
        ueIdIndex.push({
          ueId: existingIdMatch[1],
          tag: lower,
          astPath,
          ...(labelMatch?.[1] ? { label: labelMatch[1] } : {}),
        });
      } else if (!insideSvg && (STAMPABLE_TAGS.has(lower) || lower.startsWith('ag-'))) {
        let candidate = `${tagPrefix(lower)}-${shortHash(`${astPath}:${lower}`).slice(0, 4)}`;
        let salt = 1;
        while (usedIds.has(candidate)) {
          candidate = `${tagPrefix(lower)}-${shortHash(`${astPath}:${lower}:${salt}`).slice(0, 4)}`;
          salt += 1;
        }
        usedIds.add(candidate);
        ueIdIndex.push({
          ueId: candidate,
          tag: lower,
          astPath,
          ...(labelMatch?.[1] ? { label: labelMatch[1] } : {}),
        });
        result = `<${openTag}${attrs} data-ue-id="${candidate}"${selfCloseSlash ?? ''}>`;
      }

      if (!isVoid) {
        stack.push({ tag: lower, childCounts: new Map(), path: astPath });
      }
      return result;
    },
  );

  return { html: out, ueIdIndex, ...(hasHiddenGraphic ? {hasHiddenGraphic} : {}) };
}

const SPACING_SCALE: Record<string, string> = {
  '0': '0px', '0.5': '2px', '1': '4px', '1.5': '6px', '2': '8px', '2.5': '10px',
  '3': '12px', '3.5': '14px', '4': '16px', '5': '20px', '6': '24px', '7': '28px',
  '8': '32px', '9': '36px', '10': '40px', '11': '44px', '12': '48px', '14': '56px',
  '16': '64px', '20': '80px', '24': '96px', 'px': '1px', 'full': '100%', 'auto': 'auto',
};

const RADIUS_SCALE: Record<string, string> = {
  'none': '0px', 'sm': '4px', '': '8px', 'md': '10px', 'lg': '14px',
  'xl': '18px', '2xl': '24px', '3xl': '32px', 'full': '9999px',
};

const TEXT_SIZE_SCALE: Record<string, string> = {
  'xs': 'font-size: 12px; line-height: 16px;',
  'sm': 'font-size: 14px; line-height: 20px;',
  'base': 'font-size: 16px; line-height: 24px;',
  'lg': 'font-size: 18px; line-height: 28px;',
  'xl': 'font-size: 20px; line-height: 28px;',
  '2xl': 'font-size: 24px; line-height: 32px;',
  '3xl': 'font-size: 30px; line-height: 36px;',
  '4xl': 'font-size: 36px; line-height: 40px;',
};

const FONT_WEIGHT_SCALE: Record<string, string> = {
  'normal': '400', 'medium': '500', 'semibold': '600', 'bold': '700', 'extrabold': '800',
};

const STATIC_UTILITIES: Record<string, string> = {
  'block': 'display: block;',
  'inline-block': 'display: inline-block;',
  'inline': 'display: inline;',
  'flex': 'display: flex;',
  'inline-flex': 'display: inline-flex;',
  'grid': 'display: grid;',
  'hidden': 'display: none;',
  'flex-row': 'flex-direction: row;',
  'flex-col': 'flex-direction: column;',
  'flex-wrap': 'flex-wrap: wrap;',
  'flex-1': 'flex: 1 1 0%; min-width: 0;',
  'shrink-0': 'flex-shrink: 0;',
  'grow': 'flex-grow: 1;',
  'items-start': 'align-items: flex-start;',
  'items-center': 'align-items: center;',
  'items-end': 'align-items: flex-end;',
  'items-stretch': 'align-items: stretch;',
  'justify-start': 'justify-content: flex-start;',
  'justify-center': 'justify-content: center;',
  'justify-end': 'justify-content: flex-end;',
  'justify-between': 'justify-content: space-between;',
  'justify-around': 'justify-content: space-around;',
  'relative': 'position: relative;',
  'absolute': 'position: absolute;',
  'sticky': 'position: sticky;',
  'inset-0': 'inset: 0;',
  'overflow-hidden': 'overflow: hidden;',
  'overflow-auto': 'overflow: auto;',
  'overflow-y-auto': 'overflow-y: auto;',
  'truncate': 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
  'text-left': 'text-align: left;',
  'text-center': 'text-align: center;',
  'text-right': 'text-align: right;',
  'uppercase': 'text-transform: uppercase;',
  'tabular-nums': 'font-variant-numeric: tabular-nums;',
  'w-full': 'width: 100%;',
  'h-full': 'height: 100%;',
  'min-w-0': 'min-width: 0;',
  'mx-auto': 'margin-left: auto; margin-right: auto;',
  'border': 'border-width: 1px; border-style: solid;',
  'border-0': 'border-width: 0;',
  'cursor-pointer': 'cursor: pointer;',
  'select-none': 'user-select: none;',
};

function cssEscapeClass(cls: string): string {
  return cls.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

function resolveArbitrary(val: string): string {
  return val.replace(/_/g, ' ');
}

function compileUtilityClass(cls: string): string | null {
  if (STATIC_UTILITIES[cls]) return STATIC_UTILITIES[cls]!;

  const spacingMatch = cls.match(
    /^(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|w|h|min-h|max-w)-(?:\[([^\]]+)\]|([a-z0-9.]+))$/,
  );
  if (spacingMatch) {
    const [, prefix, arb, key] = spacingMatch;
    const val = arb ? resolveArbitrary(arb) : key ? SPACING_SCALE[key] : undefined;
    if (!val) return null;
    switch (prefix) {
      case 'p': return `padding: ${val};`;
      case 'px': return `padding-left: ${val}; padding-right: ${val};`;
      case 'py': return `padding-top: ${val}; padding-bottom: ${val};`;
      case 'pt': return `padding-top: ${val};`;
      case 'pr': return `padding-right: ${val};`;
      case 'pb': return `padding-bottom: ${val};`;
      case 'pl': return `padding-left: ${val};`;
      case 'm': return `margin: ${val};`;
      case 'mx': return `margin-left: ${val}; margin-right: ${val};`;
      case 'my': return `margin-top: ${val}; margin-bottom: ${val};`;
      case 'mt': return `margin-top: ${val};`;
      case 'mr': return `margin-right: ${val};`;
      case 'mb': return `margin-bottom: ${val};`;
      case 'ml': return `margin-left: ${val};`;
      case 'gap': return `gap: ${val};`;
      case 'w': return `width: ${val};`;
      case 'h': return `height: ${val};`;
      case 'min-h': return `min-height: ${val};`;
      case 'max-w': return `max-width: ${val};`;
    }
  }

  const gridCols = cls.match(/^grid-cols-(\d+)$/);
  if (gridCols?.[1]) {
    return `grid-template-columns: repeat(${gridCols[1]}, minmax(0, 1fr));`;
  }

  const roundedMatch = cls.match(/^rounded(?:-(?:\[([^\]]+)\]|([a-z0-9]+)))?$/);
  if (roundedMatch) {
    const val = roundedMatch[1]
      ? resolveArbitrary(roundedMatch[1])
      : RADIUS_SCALE[roundedMatch[2] ?? ''];
    if (val) return `border-radius: ${val};`;
  }

  const textMatch = cls.match(/^text-(?:\[([^\]]+)\]|([a-z0-9-]+))$/);
  if (textMatch) {
    if (textMatch[2] && TEXT_SIZE_SCALE[textMatch[2]]) {
      return TEXT_SIZE_SCALE[textMatch[2]]!;
    }
    if (textMatch[1]) {
      const v = resolveArbitrary(textMatch[1]);
      return /^(#|rgb|hsl|oklch|var\()/i.test(v) ? `color: ${v};` : `font-size: ${v};`;
    }
  }

  const fontMatch = cls.match(/^font-([a-z]+)$/);
  if (fontMatch?.[1] && FONT_WEIGHT_SCALE[fontMatch[1]]) {
    return `font-weight: ${FONT_WEIGHT_SCALE[fontMatch[1]]};`;
  }

  const bgMatch = cls.match(/^bg-\[([^\]]+)\]$/);
  if (bgMatch?.[1]) return `background: ${resolveArbitrary(bgMatch[1])};`;

  const borderColorMatch = cls.match(/^border-\[([^\]]+)\]$/);
  if (borderColorMatch?.[1]) return `border-color: ${resolveArbitrary(borderColorMatch[1])};`;

  const opacityMatch = cls.match(/^opacity-(\d+)$/);
  if (opacityMatch?.[1]) return `opacity: ${Number(opacityMatch[1]) / 100};`;

  const zMatch = cls.match(/^z-(\d+)$/);
  if (zMatch?.[1]) return `z-index: ${zMatch[1]};`;

  return null;
}

export function generateUtilityCss(html: string): string {
  const seen = new Set<string>();
  for (const m of html.matchAll(/\bclass\s*=\s*["']([^"']+)["']/gi)) {
    const raw = m[1] ?? '';
    for (const token of raw.split(/\s+/)) {
      if (token) seen.add(token);
    }
  }
  const rules: string[] = [];
  for (const cls of [...seen].sort()) {
    const decl = compileUtilityClass(cls);
    if (decl) {
      rules.push(`  .${cssEscapeClass(cls)} { ${decl} }`);
    }
  }
  return rules.length > 0 ? `@layer board {\n${rules.join('\n')}\n}` : '';
}

const GROUPING_AT_RULES = new Set([
  'layer',
  'media',
  'container',
  'supports',
  'scope',
  'starting-style',
  'document',
  '-moz-document',
]);

function splitTopLevelSelectors(selectorList: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < selectorList.length; i += 1) {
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
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === '[') {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim() || parts.length > 0) parts.push(cur);
  return parts;
}

function findMatchingBrace(input: string, openIndex: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && input[i + 1] === '*') {
      const end = input.indexOf('*/', i + 2);
      if (end < 0) return input.length - 1;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return input.length - 1;
}

function findMatchingParen(input: string, openIndex: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function rewriteCssRuleSelectors(css: string, rewriteOne: (sel: string) => string[]): string {
  const walk = (input: string): string => {
    let out = '';
    let i = 0;
    const len = input.length;

    while (i < len) {
      const wsStart = i;
      while (i < len && /\s/.test(input[i]!)) i += 1;
      out += input.slice(wsStart, i);
      if (i >= len) break;

      if (input[i] === '/' && input[i + 1] === '*') {
        const end = input.indexOf('*/', i + 2);
        if (end < 0) {
          out += input.slice(i);
          break;
        }
        out += input.slice(i, end + 2);
        i = end + 2;
        continue;
      }

      if (input[i] === '@') {
        const atStart = i;
        let quote: string | null = null;
        while (i < len) {
          const ch = input[i]!;
          if (quote) {
            if (ch === '\\') i += 1;
            else if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === ';' || ch === '{') {
            break;
          }
          i += 1;
        }
        if (i >= len) {
          out += input.slice(atStart);
          break;
        }
        if (input[i] === ';') {
          out += input.slice(atStart, i + 1);
          i += 1;
          continue;
        }
        const header = input.slice(atStart, i);
        const nameMatch = header.match(/^@([a-zA-Z0-9_-]+)/);
        const atName = (nameMatch?.[1] ?? '').toLowerCase();
        const closeIdx = findMatchingBrace(input, i);
        const inner = input.slice(i + 1, closeIdx);
        if (GROUPING_AT_RULES.has(atName)) {
          out += `${header}{${walk(inner)}}`;
        } else {
          out += input.slice(atStart, closeIdx + 1);
        }
        i = closeIdx + 1;
        continue;
      }

      const selStart = i;
      let quote: string | null = null;
      while (i < len) {
        const ch = input[i]!;
        if (quote) {
          if (ch === '\\') i += 1;
          else if (ch === quote) quote = null;
        } else if (ch === '/' && input[i + 1] === '*') {
          const end = input.indexOf('*/', i + 2);
          if (end < 0) {
            i = len;
            break;
          }
          i = end + 1;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '{' || ch === ';') {
          break;
        }
        i += 1;
      }

      if (i >= len || input[i] === ';') {
        out += input.slice(selStart, i < len ? i + 1 : len);
        if (i < len) i += 1;
        continue;
      }

      const rawSelectorList = input.slice(selStart, i);
      const trailingSpaceMatch = rawSelectorList.match(/\s+$/);
      const trailingSpace = trailingSpaceMatch ? trailingSpaceMatch[0] : '';
      const trimmedList = rawSelectorList.trim();
      const closeIdx = findMatchingBrace(input, i);
      const body = input.slice(i, closeIdx + 1);

      const rewritten: string[] = [];
      const seen = new Set<string>();
      for (const rawPart of splitTopLevelSelectors(trimmedList)) {
        const part = rawPart.trim();
        if (!part) continue;
        for (const nextSel of rewriteOne(part)) {
          const normalized = nextSel.trim();
          if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            rewritten.push(normalized);
          }
        }
      }

      out += `${rewritten.join(', ')}${trailingSpace}${body}`;
      i = closeIdx + 1;
    }

    return out;
  };

  return walk(css);
}

function expandDualRootSelector(sel: string, includeDocRoots: boolean): string[] {
  // :host(...) functional pseudo-class -> keep Shadow DOM :host(...) and emit Light DOM .ag-board-root...
  if (/^:host\(/i.test(sel)) {
    const openIdx = sel.indexOf('(');
    const closeIdx = findMatchingParen(sel, openIdx);
    if (closeIdx > openIdx) {
      const inner = sel.slice(openIdx + 1, closeIdx);
      const after = sel.slice(closeIdx + 1);
      const expanded = [sel];
      for (const rawInner of splitTopLevelSelectors(inner)) {
        const part = rawInner.trim();
        if (part) expanded.push(`.ag-board-root${part}${after}`);
      }
      return expanded;
    }
    return [sel];
  }

  // Bare :host or :host with combinator/pseudo (never :host-context)
  const hostMatch = sel.match(/^:host(?=$|[\s>+~.:[#])([\s\S]*)$/i);
  if (hostMatch) {
    const rest = hostMatch[1] ?? '';
    return [sel, `.ag-board-root${rest}`];
  }

  if (includeDocRoots) {
    const docRootMatch = sel.match(/^(?:html\s*(?:>\s*)?body|:root|html|body)(?=$|[\s>+~.:[#])([\s\S]*)$/i);
    if (docRootMatch) {
      const rest = docRootMatch[1] ?? '';
      if (!rest) {
        return [':host', '.ag-board-root'];
      }
      if (/^[.:[#]/.test(rest)) {
        const combIdx = rest.search(/[\s>+~]/);
        const compound = combIdx >= 0 ? rest.slice(0, combIdx) : rest;
        const tail = combIdx >= 0 ? rest.slice(combIdx) : '';
        return [`:host(${compound})${tail}`, `.ag-board-root${rest}`];
      }
      return [`:host${rest}`, `.ag-board-root${rest}`];
    }
  }

  return [sel];
}

/**
 * Ensures any `:host` / `:host(...)` selectors also target `.ag-board-root` so
 * Light DOM standalone previews and CDP probes render identical tokens and rules
 * to the Shadow DOM Design Canvas. Idempotent when `.ag-board-root` is already present.
 */
export function expandHostSelectorsForLightDom(css: string): string {
  if (!css.trim() || !/:host\b/i.test(css)) return css;
  return rewriteCssRuleSelectors(css, (sel) => expandDualRootSelector(sel, false));
}

export function rewriteCssForShadowDom(css: string): string {
  if (!css.trim()) return '';
  let out = css;

  out = out.replace(
    /@media(?:\s+screen\s+and)?\s*\(\s*((?:min|max)-width\s*:\s*[^)]+)\)/gi,
    '@container ag-board ($1)',
  );

  out = out.replace(/(-?\d*\.?\d+)(?:d|s|l)?vh\b/gi, '$1cqh');
  out = out.replace(/(-?\d*\.?\d+)(?:d|s|l)?vw\b/gi, '$1cqw');

  out = rewriteCssRuleSelectors(out, (sel) => expandDualRootSelector(sel, true));

  return out;
}

/**
 * Stage 5A: Expand `<ag-icon name="..." [size="..."] [data-ue-id="..."] />` into sanitized inline `<svg>`
 * from `.design/assets/icons/<name>.svg` (100% CSP & Shadow DOM safe; zero `<use href>`).
 */
export function expandInlineSvgIcons(
  html: string,
  workspaceRoot: string,
  diagnostics: CompileDiagnostic[],
): string {
  const iconsDir = join(getDesignDir(workspaceRoot), 'assets', 'icons');
  const iconTagRe = /<ag-icon\b([^>]*?)(?:\/>|><\/ag-icon>)/gi;

  return html.replace(iconTagRe, (full, attrsRaw: string) => {
    const nameMatch = attrsRaw.match(/\bname\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch?.[1]) return full;
    const safeName = nameMatch[1].trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const iconPath = join(iconsDir, `${safeName}.svg`);
    if (!existsSync(iconPath)) {
      diagnostics.push({
        level: 'warning',
        code: 'ICON_NOT_FOUND',
        message: `SVG icon "${safeName}" not found at .design/assets/icons/${safeName}.svg`,
      });
      return full;
    }

    const sizeMatch = attrsRaw.match(/\bsize\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
    const ueIdMatch = attrsRaw.match(/\bdata-ue-id\s*=\s*["']([^"']+)["']/i);
    const classMatch = attrsRaw.match(/\bclass\s*=\s*["']([^"']+)["']/i);
    const size = sizeMatch?.[1] ?? '20';

    const sanitized = sanitizeSvgIcon(readFileSync(iconPath, 'utf8'));
    return sanitized.replace(/<svg\b([^>]*)>/i, (_m, svgAttrs: string) => {
      const cleaned = svgAttrs
        .replace(/\s*\bwidth\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\s*\bheight\s*=\s*["'][^"']*["']/gi, '');
      const extraUe = ueIdMatch?.[1] ? ` data-ue-id="${ueIdMatch[1]}"` : '';
      const extraClass = classMatch?.[1] ? ` class="${classMatch[1]}"` : '';
      return `<svg${cleaned} width="${size}" height="${size}" data-ag-icon="${safeName}" aria-hidden="true"${extraUe}${extraClass}>`;
    });
  });
}

function computeReferencedIconHashes(workspaceRoot: string, html: string): string {
  const iconsDir = join(getDesignDir(workspaceRoot), 'assets', 'icons');
  const names = new Set<string>();
  for (const m of html.matchAll(/<ag-icon\b[^>]*\bname\s*=\s*["']([^"']+)["']/gi)) {
    if (m[1]) names.add(m[1].trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
  }
  return [...names]
    .sort()
    .map((n) => {
      const p = join(iconsDir, `${n}.svg`);
      return `${n}:${existsSync(p) ? shortHash(readFileSync(p, 'utf8')) : 'missing'}`;
    })
    .join('|');
}

/**
 * Stage 5B: Resolve relative local workspace assets AND `asset://<assetId>` URIs;
 * inline <= 128 KiB as data: URI, mark larger assets with data-ag-asset for chunked app-only transfer.
 */
function resolveLocalAssets(
  html: string,
  css: string,
  workspaceRoot: string,
  boardRelFile: string,
  diagnostics: CompileDiagnostic[],
): {
  html: string;
  css: string;
  externalAssets: Array<{ assetId: string; relPath: string; sizeBytes: number; mimeType: string }>;
} {
  const designDir = getDesignDir(workspaceRoot);
  const boardDir = dirname(resolveDesignPath(workspaceRoot, boardRelFile));
  const externalAssets: Array<{ assetId: string; relPath: string; sizeBytes: number; mimeType: string }> = [];
  const recordedAssets = new Set<string>();

  function resolveRef(rawRef: string): { kind: 'inline'; uri: string } | { kind: 'chunked'; relPath: string } | null {
    const trimmed = rawRef.trim();
    if (!trimmed || /^(?:data:|blob:|#|javascript:)/i.test(trimmed)) return null;
    if (/^https?:\/\//i.test(trimmed)) {
      diagnostics.push({
        level: 'warning',
        code: 'CSP_EXTERNAL_ASSET_URL',
        message: `External asset URL blocked by default-src 'none': ${trimmed}`,
      });
      return null;
    }

    let relToDesign: string;
    if (trimmed.startsWith('asset://')) {
      const assetId = trimmed.slice('asset://'.length).trim();
      const rec = resolveAssetById(workspaceRoot, assetId);
      if (!rec) {
        diagnostics.push({
          level: 'warning',
          code: 'ASSET_NOT_FOUND',
          message: `Logical asset URI not found in assets/manifest.json: ${trimmed}`,
        });
        return null;
      }
      relToDesign = rec.relPath;
    } else {
      const candidate = join(boardDir, trimmed);
      let relCandidate = relative(designDir, candidate).split('\\').join('/');
      if (relCandidate.startsWith('..') || !existsSync(join(designDir, relCandidate))) {
        const stripped = trimmed
          .replace(/^(?:\.design\/)+/, '')
          .replace(/^(?:\.\.\/)+/, '')
          .replace(/^\.\//, '');
        if (/^assets\//.test(stripped) && existsSync(join(designDir, stripped))) {
          relCandidate = stripped;
        }
      }
      if (relCandidate.startsWith('..')) return null;
      relToDesign = relCandidate;
    }

    let absPath: string;
    try {
      absPath = resolveDesignPath(workspaceRoot, relToDesign);
    } catch {
      return null;
    }
    if (!existsSync(absPath)) {
      diagnostics.push({
        level: 'warning',
        code: 'ASSET_NOT_FOUND',
        message: `Referenced local asset not found: ${relToDesign}`,
      });
      return null;
    }

    const sizeBytes = statSync(absPath).size;
    const mimeType = inferMimeType(absPath);
    if (sizeBytes <= MAX_INLINE_ASSET_BYTES) {
      const b64 = readFileSync(absPath).toString('base64');
      return { kind: 'inline', uri: `data:${mimeType};base64,${b64}` };
    }

    if (!recordedAssets.has(relToDesign)) {
      recordedAssets.add(relToDesign);
      externalAssets.push({
        assetId: shortHash(relToDesign),
        relPath: relToDesign,
        sizeBytes,
        mimeType,
      });
    }
    return { kind: 'chunked', relPath: relToDesign };
  }

  const outHtml = html.replace(
    /(<(?:img|source|video|audio)\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
    (full, prefix: string, quote: string, ref: string) => {
      const res = resolveRef(ref);
      if (!res) return full;
      if (res.kind === 'inline') return `${prefix}${quote}${res.uri}${quote}`;
      return `${prefix}${quote}${quote} data-ag-asset=${quote}${res.relPath}${quote}`;
    },
  );

  const outCss = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q: string, ref: string) => {
    const res = resolveRef(ref);
    if (!res || res.kind !== 'inline') return full;
    return `url("${res.uri}")`;
  });

  return { html: outHtml, css: outCss, externalAssets };
}

function loadWorkspaceComponentStyles(workspaceRoot: string): { css: string; hash: string } {
  const compDir = join(getDesignDir(workspaceRoot), 'components');
  if (!existsSync(compDir)) return { css: '', hash: '' };
  const cssFiles = readdirSync(compDir)
    .filter((name) => !name.startsWith('.') && name.endsWith('.css'))
    .sort();
  if (cssFiles.length === 0) return { css: '', hash: '' };

  const blocks: string[] = [];
  const hashParts: string[] = [];
  for (const name of cssFiles) {
    if (!globalStyle(workspaceRoot, name.slice(0,-4))) continue;
    const content = readFileSync(join(compDir, name), 'utf8').trim();
    if (!content) continue;
    const compName = name.slice(0, -'.css'.length);
    blocks.push(`/* component-css: ${compName} */\n${content}`);
    hashParts.push(`${name}:${shortHash(content)}`);
  }
  if (blocks.length === 0) return { css: '', hash: '' };
  const joined = blocks.join('\n\n');
  const wrapped = /@layer\s+/.test(joined) ? joined : `@layer component {\n${joined}\n}`;
  return { css: wrapped, hash: hashParts.join('|') };
}

/**
 * Validate and preserve `data-component="..."` boundary annotations on expanded `<ag-part>`
 * elements and author-declared components so exported views & dev tools retain exact boundaries.
 */
export function ensureComponentBoundaryAnnotations(
  html: string,
  diagnostics: CompileDiagnostic[],
): string {
  // Stamp `data-component="<partName>"` on every expanded `<ag-part>` root that carries
  // `data-ag-part-def="<partName>"` without an explicit `data-component` attribute.
  const annotated = html.replace(
    /<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?\bdata-ag-part-def\s*=\s*(["'])([^"']+)\3[^>]*?)(\/?)>/gi,
    (full, tag: string, attrs: string, _q: string, partName: string, selfClose: string) => {
      if (/\bdata-component\s*=/i.test(attrs)) {
        return full;
      }
      return `<${tag}${attrs} data-component="${partName}"${selfClose}>`;
    },
  );

  // Validate that no element carries an empty `data-component=""` boundary annotation
  if (/\bdata-component\s*=\s*(?:""|'')/i.test(annotated)) {
    diagnostics.push({
      level: 'warning',
      code: 'COMPONENT_EMPTY_ANNOTATION',
      message: 'Found empty data-component="" attribute; provide a non-empty kebab-case component name.',
    });
  }

  return annotated;
}

// Component expansion gives children instance-qualified IDs. Preserve the ID in
// the DOM and resolve only exact, unambiguous short selector literals in controllers.
// Do not splice arbitrary component attributes into executable JavaScript.
function resolvePartSelectors(js: string, html: string, diagnostics: CompileDiagnostic[]): string {
  if (!js || !html.includes('data-ag-part-instance=')) return js;
  const exact = new Set<string>();
  const candidates = new Map<string, string[]>();
  for (const match of html.matchAll(/\bdata-ue-id\s*=\s*["']([^"']+)["']/gi)) {
    const id = match[1]!;
    exact.add(id);
    if (!id.includes('::')) continue;
    const local = id.split('::').at(-1)!;
    const list = candidates.get(local) ?? [];
    list.push(id);
    candidates.set(local, list);
  }
  const warned = new Set<string>();
  const resolved=js.replace(
    /(["'`])\[data-ue-id=(["'])([\w.-]+)\2\]\1/g,
    (literal, quote: string, attr: string, local: string) => {
      const matches = candidates.get(local);
      if (!matches || exact.has(local)) return literal;
      if (matches.length === 1 && /^[\w.-]+(?:::[\w.-]+)+$/.test(matches[0]!)) {
        return quote + '[data-ue-id=' + attr + matches[0] + attr + ']' + quote;
      }
      if (!warned.has(local)) {
        warned.add(local);
        diagnostics.push({
          level: 'warning', code: 'PART_SELECTOR_AMBIGUOUS',
          message: 'Use an explicit instance ID or a scoped data-role selector for ' + local,
        });
      }
      return literal;
    },
  );
  // Scope only simple exact lookups, e.g. a helper taking an ID parameter.
  // The runtime helper never splices component strings into executable code.
  return resolvePartLookups(resolved);
}

function resolvePartLookups(js: string) {
  // Leave general selectors, expressions, document queries and other scopes alone.
  const concat =
    /^boardRoot\.querySelector\(\s*(['"])\[data-ue-id=(['"])\1\s*\+\s*([a-zA-Z_$][\w$]*)\s*\+\s*\1\2\]\1\s*\)/;
  const template =
    /^boardRoot\.querySelector\(\s*\x60\[data-ue-id=(['"])\$\{([a-zA-Z_$][\w$]*)\}\1\]\x60\s*\)/;
  const call = (variable: string) => '(' + localElement.toString() + ')(boardRoot,' + variable + ')';
  // Limit replacement to return statements and single-line lookup declarations.
  // Do not parse lookalikes inside multiline strings, comments or template text.
  let raw = false,
    block = false;
  return js
    .split('\n')
    .map((line) => {
      const eligible =
        !raw &&
        !block &&
        /^\s*(?:return\s+|(?:const|let|var)\s+[\w$]+\s*=\s*(?:\(?[\w$]+\)?\s*=>\s*)?)boardRoot\.querySelector\(/.test(
          line,
        );
      for (let i = 0; i < line.length; i++) {
        if (block) {
          if (line.startsWith('*/', i)) {
            block = false;
            i++;
          }
          continue;
        }
        if (line[i] === '\\') {
          i++;
          continue;
        }
        if (raw) {
          if (line.charCodeAt(i) === 96) raw = false;
          continue;
        }
        if (line.startsWith('//', i)) break;
        if (line.startsWith('/*', i)) {
          block = true;
          i++;
          continue;
        }
        if (line.charCodeAt(i) === 96) {
          raw = true;
          continue;
        }
        if (line[i] === '"' || line[i] === "'") {
          const q = line[i];
          while (++i < line.length && line[i] !== q) if (line[i] === '\\') i++;
        }
      }
      if (!eligible) return line;
      const start = line.indexOf('boardRoot.querySelector(');
      const expr = line.slice(start);
      const match = concat.exec(expr) ?? template.exec(expr);
      if (!match || !/^\s*;?\s*$/.test(expr.slice(match[0].length))) return line;
      return line.slice(0, start) + call(match.at(-1)!) + expr.slice(match[0].length);
    })
    .join('\n');
}

// SVG has no HTMLElement.hidden reflection. Bind only groups that already
// declare a hidden alternative, without changing a browser prototype or the source.
function linkGraphicVisibility(root: Element) {
  const groups = new Set<Element>();
  for (const node of root.querySelectorAll('svg[hidden],svg [hidden]')) {
    if (node.parentElement) groups.add(node.parentElement);
  }
  for (const group of groups) {
    for (const el of group.children) {
      if (el.namespaceURI !== 'http://www.w3.org/2000/svg' || 'hidden' in el) continue;
      Object.defineProperty(el, 'hidden', {
        configurable: true,
        get() { return el.hasAttribute('hidden'); },
        set(value) { el.toggleAttribute('hidden', Boolean(value)); },
      });
    }
  }
}

function sanitizeSeparatedLogicJs(
  rawLogicJs: string | undefined,
  diagnostics: CompileDiagnostic[],
): string {
  const trimmed = (rawLogicJs ?? '').trim();
  if (!trimmed) return '';
  if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(trimmed)) {
    diagnostics.push({
      level: 'error',
      code: 'CSP_FORBIDDEN_EVAL',
      message: 'Separated board logic (.design/logic/<id>.js) uses eval() or new Function(), blocked under Antigravity CSP.',
    });
    return '';
  }
  return trimmed;
}

export function compileBoardSource(
  rawSource: string,
  opts: {
    boardId: string;
    renderMode: BoardRenderMode;
    workspaceRoot?: string;
    boardRelFile?: string;
    tokensCss?: string;
    boardCss?: string;
    logicJs?: string;
    cssFile?: string;
    logicFile?: string;
  },
): ModularCompiledBoardArtifact {
  const diagnostics: CompileDiagnostic[] = [];
  const contentHash = shortHash(rawSource);

  if (opts.renderMode === 'webgl-3d') {
    let sceneJson: Record<string, unknown> = {};
    try {
      sceneJson = JSON.parse(rawSource) as Record<string, unknown>;
    } catch (err) {
      diagnostics.push({
        level: 'error',
        code: 'INVALID_SCENE_JSON',
        message: `Failed to parse 3D .scene.json: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    const externalAssets: CompiledBoardArtifact['externalAssets'] = [];
    const glbRef = typeof sceneJson.glb === 'string' ? sceneJson.glb : undefined;
    if (glbRef && opts.workspaceRoot) {
      try {
        const abs = resolveDesignPath(opts.workspaceRoot, glbRef);
        if (existsSync(abs)) {
          externalAssets.push({
            assetId: shortHash(glbRef),
            relPath: glbRef,
            sizeBytes: statSync(abs).size,
            mimeType: 'model/gltf-binary',
          });
        }
      } catch {
        // Ignore invalid glb path
      }
    }
    const stageUeId = `stage-${opts.boardId}`;
    const cleanLogic = sanitizeSeparatedLogicJs(opts.logicJs, diagnostics);
    return {
      boardId: opts.boardId,
      contentHash,
      compilerVersion: COMPILER_VERSION,
      renderMode: 'webgl-3d',
      html: `<ag-three-stage data-ue-id="${escapeHtmlAttr(stageUeId)}" data-board-id="${escapeHtmlAttr(opts.boardId)}" data-scene="${escapeHtmlAttr(JSON.stringify(sceneJson))}"></ag-three-stage>`,
      css: '@layer board { :host, .ag-board-root { display: block; width: 100%; height: 100%; } }',
      js: cleanLogic,
      logicJs: cleanLogic,
      ...(opts.cssFile ? { cssFile: opts.cssFile } : {}),
      ...(opts.logicFile ? { logicFile: opts.logicFile } : {}),
      sceneJson,
      ueIdIndex: [{ ueId: stageUeId, tag: 'ag-three-stage', astPath: 'ag-three-stage[0]' }],
      ueIds: [stageUeId],
      referencedParts: [],
      externalAssets,
      diagnostics,
      warnings: diagnostics.filter((d) => d.level !== 'info').map((d) => `${d.code}: ${d.message}`),
    };
  }

  // Stage 1: Sanitize & extract (strips inline <script> out of HTML view markup)
  const { bodyHtml, inlineCss, inlineJs } = sanitizeAndExtract(rawSource, diagnostics);

  // Stage 1.5: Expand reusable <ag-part> HTML partials (zero-eval, @layer component)
  const partResult = opts.workspaceRoot
    ? expandPartialsInHtml(opts.workspaceRoot, bodyHtml, { boardId: opts.boardId })
    : { html: bodyHtml, componentCss: '', referencedParts: [], diagnostics: [] };
  diagnostics.push(...partResult.diagnostics);

  // Stage 1.6: Validate & preserve `data-component="..."` annotations on expanded parts
  const componentAnnotatedHtml = ensureComponentBoundaryAnnotations(partResult.html, diagnostics);

  // Stage 5A (early icon expansion so icons receive data-ue-id & utility classes cleanly)
  const iconExpandedHtml = opts.workspaceRoot
    ? expandInlineSvgIcons(componentAnnotatedHtml, opts.workspaceRoot, diagnostics)
    : componentAnnotatedHtml;

  // Stage 2: Deterministic data-ue-id stamping
  const { html: stampedHtml, ueIdIndex, hasHiddenGraphic } = autoStampUeIds(iconExpandedHtml);

  // Stage 3: Utility CSS generation
  const separatedLogic = sanitizeSeparatedLogicJs(opts.logicJs, diagnostics);
  const logic = [separatedLogic, inlineJs.trim()].filter(Boolean).join('\n\n');
  const graphicVisibility = hasHiddenGraphic && /\.hidden\b/.test(logic);
  const utilCss = [
    generateUtilityCss(stampedHtml),
    graphicVisibility ? '@layer reset { :where(svg[hidden], svg [hidden]) { display: none !important; } }' : '',
  ].filter(Boolean).join('\n\n');

  // Stage 4: 4-Layer CSS Cascade Composition:
  //   Layer 1: tokens.css -> Layer 2: .design/components/*.css + <ag-part> CSS -> Layer 3: utility + boards/<id>.css + inline CSS
  const rawTokensCss = (
    opts.tokensCss !== undefined
      ? opts.tokensCss
      : opts.workspaceRoot
        ? readTokensCss(opts.workspaceRoot)
        : ''
  ).trim();
  const tokensLayerCss = rawTokensCss
    ? /@layer\s+/.test(rawTokensCss)
      ? rawTokensCss
      : `@layer tokens {\n${rawTokensCss}\n}`
    : '';

  const extCompStyles = opts.workspaceRoot
    ? loadWorkspaceComponentStyles(opts.workspaceRoot).css
    : '';
  const componentsLayerCss = [extCompStyles, partResult.componentCss].filter(Boolean).join('\n\n');

  const combinedBoardRawCss = [(opts.boardCss ?? '').trim(), inlineCss.trim()]
    .filter(Boolean)
    .join('\n\n');
  const boardLayerCss = combinedBoardRawCss
    ? /@layer\s+/.test(combinedBoardRawCss)
      ? combinedBoardRawCss
      : `@layer board {\n${combinedBoardRawCss}\n}`
    : '';

  const mergedCss = rewriteCssForShadowDom(
    [tokensLayerCss, componentsLayerCss, utilCss, boardLayerCss].filter(Boolean).join('\n\n'),
  );

  // Stage 5B: Local asset & asset:// URI inlining
  const assetResult =
    opts.workspaceRoot && opts.boardRelFile
      ? resolveLocalAssets(stampedHtml, mergedCss, opts.workspaceRoot, opts.boardRelFile, diagnostics)
      : { html: stampedHtml, css: mergedCss, externalAssets: [] };

  // Layer 4: Separated interaction/state controller JS (strictly isolated from HTML markup)
  const authoredLogic = resolvePartSelectors(logic, assetResult.html, diagnostics);
  const combinedLogicJs = [
    authoredLogic.startsWith('/* @agy-game */')
      ? `const agyGame = (${createGameKit.toString()})(globalThis.__agyRecordPlan);` : '',
    graphicVisibility ? `(${linkGraphicVisibility.toString()})(boardRoot);` : '',
    authoredLogic,
  ].filter(Boolean).join('\n');

  return {
    boardId: opts.boardId,
    contentHash,
    compilerVersion: COMPILER_VERSION,
    renderMode: opts.renderMode,
    html: assetResult.html,
    css: assetResult.css,
    js: combinedLogicJs,
    logicJs: combinedLogicJs,
    ...(opts.cssFile ? { cssFile: opts.cssFile } : {}),
    ...(opts.logicFile ? { logicFile: opts.logicFile } : {}),
    layers: {
      tokensCss: rewriteCssForShadowDom(tokensLayerCss),
      componentsCss: rewriteCssForShadowDom(componentsLayerCss),
      boardCss: rewriteCssForShadowDom([utilCss, boardLayerCss].filter(Boolean).join('\n\n')),
      logicJs: combinedLogicJs,
    },
    ueIdIndex,
    ueIds: ueIdIndex.map((n) => n.ueId),
    referencedParts: partResult.referencedParts,
    externalAssets: assetResult.externalAssets,
    diagnostics,
    warnings: diagnostics.filter((d) => d.level !== 'info').map((d) => `${d.code}: ${d.message}`),
  };
}

/**
 * Stage 6: Compile board with deterministic content-hash disk cache in `.design/.cache/boards/`.
 * Cache key includes tokens.css, referenced <ag-part> & components/*.css, <ag-icon>,
 * separated boards/<id>.css, and logic/<id>.js hashes so editing any layer invalidates cleanly!
 */
export function compileBoard(
  workspaceRoot: string,
  boardId: string,
  opts?: { bypassCache?: boolean },
): ModularCompiledBoardArtifact {
  const entry = readManifest(workspaceRoot).boards[boardId];
  if (entry) workspaceRoot = approvedRoot(workspaceRoot, entry);
  const bundle = readBoardBundle(workspaceRoot, boardId);
  const { board, html: source, css: boardCss, logicJs, cssFile, logicFile } = bundle;
  const contentHash = shortHash(source);
  const tokensCss = readTokensCss(workspaceRoot);
  const compStyles = loadWorkspaceComponentStyles(workspaceRoot);
  const partHashes = computeReferencedComponentHashes(workspaceRoot, source);
  const iconHashes = computeReferencedIconHashes(workspaceRoot, source);
  const cacheKey = shortHash(
    `${boardId}:${contentHash}:${shortHash(tokensCss)}:${compStyles.hash}:${partHashes}:${iconHashes}:${shortHash(boardCss)}:${shortHash(logicJs)}:${COMPILER_VERSION}`,
  );
  const stem = boardStem(board);
  const cachePath = join(getDesignDir(workspaceRoot), '.cache', 'boards', `${stem}.${cacheKey}.json`);

  if (!opts?.bypassCache && existsSync(cachePath)) {
    try {
      return JSON.parse(readFileSync(cachePath, 'utf8')) as ModularCompiledBoardArtifact;
    } catch {
      // Fall through to recompile
    }
  }

  const artifact = compileBoardSource(source, {
    boardId,
    renderMode: board.renderMode,
    workspaceRoot,
    boardRelFile: board.file,
    tokensCss,
    boardCss,
    logicJs,
    cssFile,
    logicFile,
  });

  atomicWriteJson(cachePath, artifact);
  return artifact;
}
