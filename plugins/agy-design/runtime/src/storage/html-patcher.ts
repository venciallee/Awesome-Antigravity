import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { escapeHtmlAttr, escapeHtmlText } from '../shared/escape.ts';
import { isRoleColor } from '../shared/role-color.ts';
import type { ApplyOp, BoardEntry, DiffPairResult, ElementInsertKind, StructuralDiffEntry } from '../types.ts';
import { inferMimeType } from './preview-svg.ts';
import { assertBoardMutable, readBoardSource, resolveDesignPath, shortHash } from './topology.ts';

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style']);

export interface HtmlElementSpan {
  tagName: string;
  openStart: number;
  openEnd: number;
  closeStart: number;
  closeEnd: number;
  isVoid: boolean;
  attrs: Map<string, string>;
}

export function isVoidTag(tag: string) {
  return VOID_TAGS.has(tag);
}

export interface ScannedTag {
  kind: 'open' | 'close';
  tagName: string;
  start: number;
  end: number;
  selfClosing: boolean;
  attrs: Map<string, string>;
}

function shortHash12(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 12);
}

function isTagNameStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isTagNameChar(ch: string): boolean {
  return isTagNameStart(ch) || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_' || ch === ':';
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

/**
 * Quote-aware HTML tag parser at `pos` (where `html[pos] === '<'`).
 * Handles `>` inside single- or double-quoted attribute values without truncating early.
 */
function parseTagAt(html: string, pos: number): ScannedTag | null {
  const len = html.length;
  if (pos >= len || html[pos] !== '<') return null;

  let i = pos + 1;
  if (i >= len) return null;

  const isClosing = html[i] === '/';
  if (isClosing) i += 1;

  if (i >= len || !isTagNameStart(html[i]!)) return null;
  const nameStart = i;
  while (i < len && isTagNameChar(html[i]!)) i += 1;
  const tagName = html.slice(nameStart, i).toLowerCase();

  if (isClosing) {
    while (i < len && html[i] !== '>') i += 1;
    if (i >= len) return null;
    return {
      kind: 'close',
      tagName,
      start: pos,
      end: i + 1,
      selfClosing: false,
      attrs: new Map(),
    };
  }

  const attrs = new Map<string, string>();
  let selfClosing = false;

  while (i < len) {
    while (i < len && isWhitespace(html[i]!)) i += 1;
    if (i >= len) return null;

    if (html[i] === '>') {
      return { kind: 'open', tagName, start: pos, end: i + 1, selfClosing, attrs };
    }
    if (html[i] === '/' && html[i + 1] === '>') {
      selfClosing = true;
      return { kind: 'open', tagName, start: pos, end: i + 2, selfClosing, attrs };
    }

    // Parse attribute name
    const attrStart = i;
    while (i < len && !isWhitespace(html[i]!) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/') {
      i += 1;
    }
    if (i === attrStart) {
      // Stray slash or unexpected character inside tag
      i += 1;
      continue;
    }
    const attrName = html.slice(attrStart, i).toLowerCase();
    while (i < len && isWhitespace(html[i]!)) i += 1;

    let attrVal = '';
    if (i < len && html[i] === '=') {
      i += 1;
      while (i < len && isWhitespace(html[i]!)) i += 1;
      if (i < len && (html[i] === '"' || html[i] === "'")) {
        const quote = html[i]!;
        i += 1;
        const valStart = i;
        while (i < len && html[i] !== quote) i += 1;
        attrVal = html.slice(valStart, i);
        if (i < len && html[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !isWhitespace(html[i]!) && html[i] !== '>' && !(html[i] === '/' && html[i + 1] === '>')) {
          i += 1;
        }
        attrVal = html.slice(valStart, i);
      }
    }
    attrs.set(attrName, attrVal);
  }

  return null;
}

/**
 * Quote-aware and HTML-comment-aware linear scanner across an HTML document/fragment.
 * Skips `<!-- ... -->`, `<!DOCTYPE ...>`, `<![CDATA[...]]>`, and raw-text `<script>`/`<style>` bodies
 * so comments like `<!-- </div> -->` or `>` inside attribute quotes never corrupt tag depth.
 */
export function scanHtmlTags(html: string, startPos = 0): ScannedTag[] {
  const tags: ScannedTag[] = [];
  const len = html.length;
  let i = startPos;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    // HTML comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }
    // CDATA <![CDATA[ ... ]]>
    if (html.startsWith('<![CDATA[', lt)) {
      const endCdata = html.indexOf(']]>', lt + 9);
      i = endCdata === -1 ? len : endCdata + 3;
      continue;
    }
    // DOCTYPE / processing instruction <! ... > or <? ... >
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const endDecl = html.indexOf('>', lt + 2);
      i = endDecl === -1 ? len : endDecl + 1;
      continue;
    }

    const parsed = parseTagAt(html, lt);
    if (!parsed) {
      i = lt + 1;
      continue;
    }
    tags.push(parsed);
    i = parsed.end;

    // Skip raw-text element bodies (<script> / <style>) up to their matching close tag
    if (parsed.kind === 'open' && !parsed.selfClosing && RAW_TEXT_TAGS.has(parsed.tagName)) {
      const closeRe = new RegExp(`</${parsed.tagName}\\s*>`, 'gi');
      closeRe.lastIndex = i;
      const closeMatch = closeRe.exec(html);
      if (closeMatch) {
        tags.push({
          kind: 'close',
          tagName: parsed.tagName,
          start: closeMatch.index,
          end: closeMatch.index + closeMatch[0].length,
          selfClosing: false,
          attrs: new Map(),
        });
        i = closeMatch.index + closeMatch[0].length;
      } else {
        i = len;
      }
    }
  }

  return tags;
}

/**
 * Finds the exact open/close span of an element matching `data-ue-id="<ueId>"`.
 * Quote-aware and HTML-comment-aware (handles `>` in attributes and `<!-- </div> -->` comments).
 */
export function findElementSpanByUeId(html: string, ueId: string): HtmlElementSpan | null {
  const tags = scanHtmlTags(html);
  for (let idx = 0; idx < tags.length; idx += 1) {
    const tag = tags[idx]!;
    if (tag.kind !== 'open' || tag.attrs.get('data-ue-id') !== ueId) continue;

    const isVoid = VOID_TAGS.has(tag.tagName) || tag.selfClosing;
    if (isVoid) {
      return {
        tagName: tag.tagName,
        openStart: tag.start,
        openEnd: tag.end,
        closeStart: tag.end,
        closeEnd: tag.end,
        isVoid: true,
        attrs: tag.attrs,
      };
    }

    let depth = 1;
    for (let j = idx + 1; j < tags.length; j += 1) {
      const next = tags[j]!;
      if (next.tagName !== tag.tagName) continue;
      if (next.kind === 'close') {
        depth -= 1;
        if (depth === 0) {
          return {
            tagName: tag.tagName,
            openStart: tag.start,
            openEnd: tag.end,
            closeStart: next.start,
            closeEnd: next.end,
            isVoid: false,
            attrs: tag.attrs,
          };
        }
      } else if (!next.selfClosing && !VOID_TAGS.has(next.tagName)) {
        depth += 1;
      }
    }
    throw new Error(`Unclosed <${tag.tagName} data-ue-id="${ueId}"> element`);
  }
  return null;
}

function findStyleBlockSpan(
  html: string,
  styleId: string,
): { openStart: number; openEnd: number; closeStart: number; closeEnd: number } | null {
  const tags = scanHtmlTags(html);
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i]!;
    if (tag.kind === 'open' && tag.tagName === 'style' && tag.attrs.get('id') === styleId) {
      const closeTag = tags[i + 1];
      if (closeTag && closeTag.kind === 'close' && closeTag.tagName === 'style') {
        return {
          openStart: tag.start,
          openEnd: tag.end,
          closeStart: closeTag.start,
          closeEnd: closeTag.end,
        };
      }
    }
  }
  return null;
}

/**
 * Quote-, comment-, and `url(...)`-aware CSS declaration splitter.
 * Preserves semicolons inside quoted strings and `url(data:image/svg+xml;base64,...)`.
 */
export function parseCssDeclarations(ruleBody: string): Map<string, string> {
  const declMap = new Map<string, string>();
  const len = ruleBody.length;
  let i = 0;
  let segStart = 0;
  let parenDepth = 0;
  let quote: string | null = null;

  const commit = (endIdx: number): void => {
    const raw = ruleBody.slice(segStart, endIdx).trim();
    if (!raw) return;
    // Strip leading/trailing CSS comments from property name if any
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!stripped) return;
    const colonIdx = raw.indexOf(':');
    if (colonIdx <= 0) return;
    const prop = raw.slice(0, colonIdx).replace(/\/\*[\s\S]*?\*\//g, '').trim();
    const val = raw.slice(colonIdx + 1).trim();
    if (prop) declMap.set(prop, val);
  };

  while (i < len) {
    const ch = ruleBody[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '/' && ruleBody[i + 1] === '*') {
      const endComment = ruleBody.indexOf('*/', i + 2);
      i = endComment === -1 ? len : endComment + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      commit(i);
      segStart = i + 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  commit(len);
  return declMap;
}

/**
 * Quote-, comment-, and parenthesis-aware top-level CSS rule finder.
 * Locates exact `{ ... }` span for `selector` without breaking on `}` inside strings/comments.
 */
function findCssRuleSpan(
  cssBody: string,
  targetSelector: string,
): { ruleStart: number; bodyStart: number; bodyEnd: number; ruleEnd: number } | null {
  for (const { selector, ...span } of cssRuleSpans(cssBody)) {
    if (selector === targetSelector) return span;
  }
  return null;
}

// Keep declaration locations in the original source. Nested blocks stay opaque.
export function* cssRuleSpans(cssBody: string) {
  const len = cssBody.length;
  let i = 0;

  while (i < len) {
    // Skip whitespace and comments before selector
    while (i < len) {
      if (isWhitespace(cssBody[i]!)) {
        i += 1;
      } else if (cssBody[i] === '/' && cssBody[i + 1] === '*') {
        const endC = cssBody.indexOf('*/', i + 2);
        i = endC === -1 ? len : endC + 2;
      } else {
        break;
      }
    }
    if (i >= len) break;

    const ruleStart = i;
    let quote: string | null = null;
    let parenDepth = 0;
    let openBrace = -1;

    while (i < len) {
      const ch = cssBody[i]!;
      if (quote) {
        if (ch === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '/' && cssBody[i + 1] === '*') {
        const endC = cssBody.indexOf('*/', i + 2);
        i = endC === -1 ? len : endC + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '(') {
        parenDepth += 1;
        i += 1;
        continue;
      }
      if (ch === ')' && parenDepth > 0) {
        parenDepth -= 1;
        i += 1;
        continue;
      }
      if (ch === ';' && parenDepth === 0) {
        // At-rule statement like @import / @layer tokens;
        i += 1;
        openBrace = -2;
        break;
      }
      if (ch === '{' && parenDepth === 0) {
        openBrace = i;
        break;
      }
      i += 1;
    }

    if (openBrace === -2) continue;
    if (openBrace === -1) break;

    const selectorText = cssBody.slice(ruleStart, openBrace).replace(/\/\*[\s\S]*?\*\//g, '').trim();

    // Scan matching closing brace respecting strings, comments, parens, and nested braces
    i = openBrace + 1;
    const bodyStart = i;
    let braceDepth = 1;
    quote = null;
    while (i < len && braceDepth > 0) {
      const ch = cssBody[i]!;
      if (quote) {
        if (ch === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '/' && cssBody[i + 1] === '*') {
        const endC = cssBody.indexOf('*/', i + 2);
        i = endC === -1 ? len : endC + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth -= 1;
      i += 1;
    }

    const bodyEnd = braceDepth === 0 ? i - 1 : i;
    const ruleEnd = i;
    yield { selector: selectorText, ruleStart, bodyStart, bodyEnd, ruleEnd };
  }
}

export function extractUeNodeMap(html: string): Map<string, { tag: string; text: string; style: string }> {
  const map = new Map<string, { tag: string; text: string; style: string }>();
  const tags = scanHtmlTags(html);
  for (let i = 0; i < tags.length; i += 1) {
    const tag = tags[i]!;
    if (tag.kind !== 'open') continue;
    const ueId = tag.attrs.get('data-ue-id');
    if (!ueId) continue;
    const nextPos = tags[i + 1]?.start ?? html.length;
    const rawText = html.slice(tag.end, nextPos);
    const text = rawText.replace(/<!--[\s\S]*?-->/g, '').trim();
    map.set(ueId, {
      tag: tag.tagName,
      text,
      style: tag.attrs.get('style') ?? '',
    });
  }
  return map;
}

export function computeStructuralDiff(beforeHtml: string, afterHtml: string): StructuralDiffEntry[] {
  const beforeMap = extractUeNodeMap(beforeHtml);
  const afterMap = extractUeNodeMap(afterHtml);
  const diffs: StructuralDiffEntry[] = [];
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort();

  for (const ueId of allIds) {
    const b = beforeMap.get(ueId);
    const a = afterMap.get(ueId);
    if (!b && a) {
      diffs.push({ ueId, kind: 'added', tagAfter: a.tag, textAfter: a.text, styleAfter: a.style });
    } else if (b && !a) {
      diffs.push({ ueId, kind: 'removed', tagBefore: b.tag, textBefore: b.text, styleBefore: b.style });
    } else if (b && a && (b.tag !== a.tag || b.text !== a.text || b.style !== a.style)) {
      diffs.push({
        ueId,
        kind: 'changed',
        tagBefore: b.tag,
        tagAfter: a.tag,
        textBefore: b.text,
        textAfter: a.text,
        styleBefore: b.style,
        styleAfter: a.style,
      });
    }
  }
  return diffs;
}

export async function getDiffPair(
  workspaceRoot: string,
  opts: {
    mode: 'git' | 'boards' | 'live';
    boardId: string;
    compareBoardId?: string;
    gitRef?: string;
    liveScreenshotPath?: string;
  },
): Promise<Record<string, unknown>> {
  const current = readBoardSource(workspaceRoot, opts.boardId);
  let beforeHtml = '';
  let beforeLabel = '';
  let beforeHash: string | undefined;
  let afterImageDataUri: string | undefined;

  if (opts.mode === 'boards') {
    if (!opts.compareBoardId) throw new Error('compareBoardId is required for mode="boards"');
    const other = readBoardSource(workspaceRoot, opts.compareBoardId);
    beforeHtml = other.source;
    beforeLabel = other.board.label;
    beforeHash = other.contentHash;
  } else if (opts.mode === 'git') {
    const ref = opts.gitRef?.trim() || 'HEAD';
    const relFromWorkspace = relative(resolve(workspaceRoot), resolveDesignPath(workspaceRoot, current.board.file))
      .split('\\')
      .join('/');
    try {
      beforeHtml = execFileSync('git', ['show', `${ref}:${relFromWorkspace}`], {
        cwd: workspaceRoot,
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      beforeLabel = `${current.board.label} (${ref})`;
      beforeHash = shortHash(beforeHtml);
    } catch {
      beforeHtml = '';
      beforeLabel = `${current.board.label} (${ref} — not found in git)`;
    }
  } else {
    beforeHtml = current.source;
    beforeLabel = `${current.board.label} (Design)`;
    beforeHash = current.contentHash;
    if (opts.liveScreenshotPath && existsSync(opts.liveScreenshotPath)) {
      const mime = inferMimeType(opts.liveScreenshotPath);
      afterImageDataUri = `data:${mime};base64,${readFileSync(opts.liveScreenshotPath).toString('base64')}`;
    }
  }

  const structuralDiff = opts.mode === 'live' ? [] : computeStructuralDiff(beforeHtml, current.source);
  const result: DiffPairResult = {
    mode: opts.mode,
    boardId: opts.boardId,
    before: {
      label: beforeLabel,
      ...(beforeHash ? { contentHash: beforeHash } : {}),
      html: beforeHtml,
    },
    after: {
      label: opts.mode === 'live' ? 'Live App Screenshot' : current.board.label,
      contentHash: current.contentHash,
      html: current.source,
      ...(afterImageDataUri ? { imageDataUri: afterImageDataUri } : {}),
    },
    structuralDiff,
    summary: {
      added: structuralDiff.filter((d) => d.kind === 'added').length,
      removed: structuralDiff.filter((d) => d.kind === 'removed').length,
      changed: structuralDiff.filter((d) => d.kind === 'changed').length,
    },
  };
  return result as unknown as Record<string, unknown>;
}

function findAttrSpanInOpenTag(
  openTag: string,
  name: string,
): { attrStart: number; attrEnd: number; quote: '"' | "'" | ''; rawValue: string } | null {
  const len = openTag.length;
  let i = 1; // skip '<'
  while (i < len && isTagNameChar(openTag[i]!)) i += 1;

  while (i < len) {
    while (i < len && isWhitespace(openTag[i]!)) i += 1;
    if (i >= len || openTag[i] === '>' || (openTag[i] === '/' && openTag[i + 1] === '>')) break;

    const attrStart = i;
    while (
      i < len &&
      !isWhitespace(openTag[i]!) &&
      openTag[i] !== '=' &&
      openTag[i] !== '>' &&
      openTag[i] !== '/'
    ) {
      i += 1;
    }
    if (i === attrStart) {
      i += 1;
      continue;
    }
    const attrName = openTag.slice(attrStart, i).toLowerCase();
    while (i < len && isWhitespace(openTag[i]!)) i += 1;

    let quote: '"' | "'" | '' = '';
    let rawValue = '';
    if (i < len && openTag[i] === '=') {
      i += 1;
      while (i < len && isWhitespace(openTag[i]!)) i += 1;
      if (i < len && (openTag[i] === '"' || openTag[i] === "'")) {
        quote = openTag[i] as '"' | "'";
        i += 1;
        const valStart = i;
        while (i < len && openTag[i] !== quote) i += 1;
        rawValue = openTag.slice(valStart, i);
        if (i < len && openTag[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (
          i < len &&
          !isWhitespace(openTag[i]!) &&
          openTag[i] !== '>' &&
          !(openTag[i] === '/' && openTag[i + 1] === '>')
        ) {
          i += 1;
        }
        rawValue = openTag.slice(valStart, i);
      }
    }

    if (attrName === name) {
      return { attrStart, attrEnd: i, quote, rawValue };
    }
  }
  return null;
}

// Read a declared button face, never a minimum hit target.
function inlineButton(style: Map<string,string>) {
  const height = style.get('height') ?? '', radius = style.get('border-radius') ?? '';
  const size = style.get('font-size') ?? '', weight = style.get('font-weight') ?? '';
  const fill = style.get('background-color') ?? style.get('background') ?? '';
  const px = /^\d{1,3}(?:\.\d{1,4})?px$/;
  if (!px.test(height) || !parseFloat(height) || !px.test(radius) || !px.test(size) || !parseFloat(size) ||
      !isRoleColor(fill) || /^rgba\(.*,\s*0(?:\.0+)?\s*\)$|^#(?:[\da-f]{3}0|[\da-f]{6}00)$/i.test(fill) ||
      style.has('background-clip') || style.has('min-height') || style.has('max-height')) return;
  const padding = /^(?:0|0px)\s+(\d{1,3}(?:\.\d{1,4})?px)$/.exec(style.get('padding') ?? '');
  return {height,radius,size,...(/^[1-9]00$/.test(weight)?{weight}:{}),
    ...(padding?{inset:padding[1]}:{})};
}

// Imported fragments often have no named tokens. Report a bounded sample of
// literal styles on real opening tags, never the page text or arbitrary CSS.
export function inlineReference(source: string) {
  const hex = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
  const size = /^\d{1,4}(?:\.\d{1,5})?(?:px|rem|em)$/;
  const fills = new Map<string, number>(),
    type = new Map<string, number>();
  const remember = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);
  const sampleSource = source.slice(0, 262144);
  const tokens = scanHtmlTags(sampleSource);
  const tags: { tag: ScannedTag; style: Map<string,string> }[] = [];
  const reading = new Map<string, { kind: string; size: string; lineHeight: string }>();
  const actions = new Map<string, NonNullable<ReturnType<typeof inlineButton>>>();
  type Face = NonNullable<ReturnType<typeof inlineButton>> & { fill: string; ink?: string };
  type ActionGroup = { layout: 'peers' | 'stack'; buttons: Face[] };
  const actionGroups = new Map<string,ActionGroup>();
  const parents: { direction: string; children: number; labels: number; buttons: Face[] }[] = [];
  const ancestors: string[] = [];
  let hiddenAt = -1;
  for (const [i, tag] of tokens.entries()) {
    if (tags.length >= 600) break;
    const name = tag.tagName;
    if (tag.kind === 'close') {
      const start = ancestors.lastIndexOf(name);
      if (start !== -1) parents.length = ancestors.length = start;
      if (hiddenAt >= ancestors.length) hiddenAt = -1;
      continue;
    }
    if (RAW_TEXT_TAGS.has(name)) continue;
    const style = parseCssDeclarations(tag.attrs.get('style') ?? '');
    const hidden = hiddenAt >= 0 || ['template','noscript','svg'].includes(name) ||
      tag.attrs.has('hidden') || tag.attrs.get('aria-hidden') === 'true' ||
      style.get('display') === 'none' || style.get('visibility') === 'hidden' || style.get('opacity') === '0';
    const parent = parents.at(-1);
    if (!hidden && parent) parent.children++;
    if (!tag.selfClosing && !isVoidTag(name)) {
      parents.push({
        direction: ['flex','inline-flex'].includes(style.get('display') ?? '') && !style.has('flex-flow')
          ? (style.get('flex-direction') ?? 'row') : '',
        children:0, labels:0, buttons:[],
      });
      if (hidden && hiddenAt < 0) hiddenAt = ancestors.length;
      ancestors.push(name);
    }
    if (hidden) continue;
    tags.push({tag,style});
    // Keep measures from one declaration together. Never assemble a font and
    // leading from unrelated frequency lists or emit any reference copy.
    const kind = name === 'p' ? 'paragraph' : /^h[1-6]$/.test(name) ? name : name === 'button' ? 'button' : '';
    if (!kind || !sampleSource.slice(tag.end, tokens[i+1]?.start).replace(/<!--[\s\S]*?-->/g,'').trim()) continue;
    if (kind==='button' && parent?.direction &&
        tokens[i+1]?.kind==='close' && tokens[i+1]?.tagName==='button') {
      // Count even unmeasurable text buttons. A missing declaration on a
      // sibling must not turn a peer action into a row style for the product.
      parent.labels++;
      const button = inlineButton(style);
      if (button) {
        const fill = style.get('background-color') ?? style.get('background')!;
        const ink = style.get('color') ?? '';
        parent.buttons.push({...button,fill,...(isRoleColor(ink)?{ink}:{})});
        const last = tokens[i+2]?.kind==='close' && tokens[i+2]?.tagName===ancestors.at(-2);
        if (last && parent.children>1 && parent.labels===parent.buttons.length) {
          const row = parent.direction==='row';
          if (row && parent.labels===1) actions.set(JSON.stringify(button),button);
          else if ((row && parent.labels===parent.children) || parent.direction==='column') {
            if (parent.labels<=4) {
              const group: ActionGroup = {layout:row?'peers':'stack',buttons:parent.buttons.slice()};
              actionGroups.set(JSON.stringify(group),group);
            }
          }
        }
      }
    }
    if (kind === 'paragraph' && ancestors.some(a => ['nav','button','code','pre'].includes(a))) continue;
    const font = style.get('font-size') ?? '', leading = style.get('line-height') ?? '';
    if (!size.test(font) || !parseFloat(font) || !parseFloat(leading) ||
        !(size.test(leading) || /^\d(?:\.\d{1,5})?$/.test(leading) || /^\d{1,3}(?:\.\d{1,5})?%$/.test(leading))) continue;
    reading.set([kind,font,leading].join('/'), {kind,size:font,lineHeight:leading});
  }
  const body = tags.findIndex(t => t.tag.tagName === 'body');
  let canvas: string | undefined, ink: string | undefined;
  for (const {tag,style} of tags.slice(Math.max(0,body))) {
    const fill = style.get('background-color') ?? style.get('background') ?? '',
      radius = style.get('border-radius') ?? '';
    const color = style.get('color') ?? '',
      font = style.get('font-size') ?? '';
    if (tag === tags[0]?.tag || tag === tags[body]?.tag || tag === tags[body + 1]?.tag) {
      if (hex.test(fill)) canvas ??= fill;
      if (hex.test(color)) ink ??= color;
    }
    if (hex.test(fill) && size.test(radius)) remember(fills, fill + ' ' + radius);
    if (size.test(font)) remember(type, font);
  }
  const sample = (m: Map<string, number>, limit: number) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([v]) => v);
  return canvas || ink || fills.size || type.size
    ? {
        ...(canvas ? { canvas } : {}),
        ...(ink ? { ink } : {}),
        surfaces: sample(fills, 5),
        fontSizes: sample(type, 6),
        ...(actions.size ? { trailingButtons:[...actions.values()].slice(0,4) } : {}),
        ...(actionGroups.size ? { actionGroups:[...actionGroups.values()].slice(0,3) } : {}),
        ...(reading.size ? { reading: [...reading.values()].sort((a,b)=>
          Number(b.kind==='paragraph')-Number(a.kind==='paragraph')).slice(0,8) } : {}),
      }
    : undefined;
}

/** Resolve only document or outer element attributes, never selectors, comments or nested examples. */
export function declaredSurfaceMode(source:string):'light'|'dark'|undefined {
  const elements=scanHtmlTags(source).filter(t=>t.kind==='open'&&!RAW_TEXT_TAGS.has(t.tagName));
  const body=elements.findIndex(t=>t.tagName==='body');
  const candidates=body>=0?[elements.find(t=>t.tagName==='html'),elements[body],elements[body+1]]:[elements[0]];
  for(const el of candidates) {
    if(!el)continue;
    const mode=el.attrs.get('data-surface-mode')??(/^ag-(ios|android|miniprogram|window)-frame$/.test(el.tagName)
      ? el.attrs.get('theme')??el.attrs.get('appearance'):undefined);
    if(mode?.toLowerCase()==='dark')return 'dark';
    if(mode?.toLowerCase()==='light')return 'light';
  }
}

/** Only the outer surface can request a mobile layout. Ignore embedded demos and quoted markup. */
export function requestsMobileReflow(source: string): boolean {
  if (!source.includes('data-mobile-layout')) return false;
  const first = scanHtmlTags(source).find(tag => tag.kind === 'open' && !RAW_TEXT_TAGS.has(tag.tagName));
  return !!first && !first.tagName.startsWith('ag-') && first.attrs.get('data-mobile-layout') === 'reflow';
}

/** Change the actual outer attribute, leaving nested media, comments and quoted text alone. */
export function themeMarkup(source: string, mode: 'light' | 'dark'): string {
  const first = scanHtmlTags(source).find(tag => tag.kind === 'open' && !['style', 'script'].includes(tag.tagName));
  if (!first) throw Error('Expected a board root with data-surface-mode.');
  const span = findAttrSpanInOpenTag(source.slice(first.start, first.end), 'data-surface-mode');
  if (!span || !/^(light|dark)$/i.test(span.rawValue) || span.rawValue.toLowerCase() === mode) {
    throw Error('Provide an opposite data-surface-mode on the board root and styles for both themes.');
  }
  const end = first.start + span.attrEnd - span.quote.length;
  return source.slice(0, end - span.rawValue.length) + mode + source.slice(end);
}

/**
 * Keeps any existing inline `style="..."` attribute on `[data-ue-id="<ueId>"]` in sync
 * with patched properties so stale inline declarations (e.g. `style="font-size:26px;"`)
 * never override `<style id="ue-overrides">` across reloads or exports.
 * Preserves all unrelated inline declarations including `url(data:image/svg+xml;base64,...)`.
 */
function syncInlineStyleAttributeInHtml(
  html: string,
  ueId: string,
  styles: Record<string, string | null>,
): string {
  const span = findElementSpanByUeId(html, ueId);
  if (!span || !span.attrs.has('style')) return html;

  const openTag = html.slice(span.openStart, span.openEnd);
  const styleAttr = findAttrSpanInOpenTag(openTag, 'style');
  if (!styleAttr) return html;

  const inlineDecls = parseCssDeclarations(styleAttr.rawValue);
  if (inlineDecls.size === 0) return html;

  const findExistingKey = (propLower: string): string | undefined => {
    for (const k of inlineDecls.keys()) {
      if (k.toLowerCase() === propLower) return k;
    }
    return undefined;
  };

  let changed = false;
  for (const [prop, val] of Object.entries(styles)) {
    const cleanProp = prop.trim();
    if (!cleanProp) continue;
    const lower = cleanProp.toLowerCase();
    const existingKey = findExistingKey(lower);

    if (existingKey !== undefined) {
      if (val === null || val === '') {
        inlineDecls.delete(existingKey);
      } else {
        inlineDecls.set(existingKey, val.trim());
      }
      changed = true;
      continue;
    }

    // Handle shorthand/longhand collision (e.g. inline `background:` vs patched `background-color:`)
    if (lower === 'background-color' && val !== null && val !== '') {
      const bgKey = findExistingKey('background');
      if (bgKey !== undefined) {
        inlineDecls.set(cleanProp, val.trim());
        changed = true;
      }
    } else if (lower === 'background' && val !== null && val !== '') {
      const bgColKey = findExistingKey('background-color');
      if (bgColKey !== undefined) {
        inlineDecls.delete(bgColKey);
        inlineDecls.set(cleanProp, val.trim());
        changed = true;
      }
    }
  }

  if (!changed) return html;

  const serialized = [...inlineDecls.entries()].map(([k, v]) => `${k}: ${v};`).join(' ');
  let updatedOpenTag: string;
  if (!serialized) {
    // Remove empty style attribute cleanly along with a single leading space if present
    const removeStart =
      styleAttr.attrStart > 0 && isWhitespace(openTag[styleAttr.attrStart - 1]!)
        ? styleAttr.attrStart - 1
        : styleAttr.attrStart;
    updatedOpenTag = `${openTag.slice(0, removeStart)}${openTag.slice(styleAttr.attrEnd)}`;
  } else {
    const attrText =
      styleAttr.quote === "'" && !serialized.includes("'")
        ? `style='${serialized}'`
        : `style="${escapeHtmlAttr(serialized)}"`;
    updatedOpenTag = `${openTag.slice(0, styleAttr.attrStart)}${attrText}${openTag.slice(styleAttr.attrEnd)}`;
  }

  return `${html.slice(0, span.openStart)}${updatedOpenTag}${html.slice(span.openEnd)}`;
}

export function patchElementStylesInHtml(
  html: string,
  ueId: string,
  styles: Record<string, string | null>,
): string {
  const syncedHtml = syncInlineStyleAttributeInHtml(html, ueId, styles);
  const selector = `[data-ue-id="${ueId}"]`;
  const styleSpan = findStyleBlockSpan(syncedHtml, 'ue-overrides');
  let cssBody = styleSpan ? syncedHtml.slice(styleSpan.openEnd, styleSpan.closeStart) : '';

  const existingRule = findCssRuleSpan(cssBody, selector);
  const declMap = existingRule
    ? parseCssDeclarations(cssBody.slice(existingRule.bodyStart, existingRule.bodyEnd))
    : new Map<string, string>();

  for (const [prop, val] of Object.entries(styles)) {
    const cleanProp = prop.trim();
    if (!cleanProp) continue;
    if (val === null || val === '') {
      declMap.delete(cleanProp);
    } else {
      declMap.set(cleanProp, val.trim());
    }
  }

  const serializedDecls = [...declMap.entries()].map(([k, v]) => `  ${k}: ${v};`).join('\n');
  const newRule = serializedDecls.length > 0 ? `${selector} {\n${serializedDecls}\n}` : '';

  if (existingRule) {
    cssBody = `${cssBody.slice(0, existingRule.ruleStart)}${newRule}${cssBody.slice(existingRule.ruleEnd)}`.trim();
  } else if (newRule) {
    cssBody = cssBody.trim() ? `${cssBody.trim()}\n${newRule}` : newRule;
  }

  const newStyleTag = `<style id="ue-overrides">\n${cssBody}\n</style>`;
  if (styleSpan) {
    return `${syncedHtml.slice(0, styleSpan.openStart)}${newStyleTag}${syncedHtml.slice(styleSpan.closeEnd)}`;
  }

  const tags = scanHtmlTags(syncedHtml);
  const headClose = tags.find((t) => t.kind === 'close' && t.tagName === 'head');
  if (headClose) {
    return `${syncedHtml.slice(0, headClose.start)}${newStyleTag}\n${syncedHtml.slice(headClose.start)}`;
  }
  return `${syncedHtml.trimEnd()}\n${newStyleTag}\n`;
}

export function patchElementTextInHtml(html: string, ueId: string, newText: string): string {
  const span = findElementSpanByUeId(html, ueId);
  if (!span) {
    throw new Error(`Element with data-ue-id="${ueId}" not found in board HTML`);
  }
  if (span.isVoid) {
    throw new Error(`Cannot patch text on void element <${span.tagName} data-ue-id="${ueId}">`);
  }
  return `${html.slice(0, span.openEnd)}${escapeHtmlText(newText)}${html.slice(span.closeStart)}`;
}

function defaultInsertedElementSpec(
  kind: ElementInsertKind,
  text?: string,
): { tag: string; extraAttrs: string; content: string; defaultStyles: Record<string, string> } {
  const sysFont =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif';
  switch (kind) {
    case 'text':
      return {
        tag: 'p',
        extraAttrs: 'data-ue-kind="text"',
        content: escapeHtmlText(text ?? 'New text'),
        defaultStyles: {
          margin: '0',
          'font-family': sysFont,
          'font-size': '15px',
          'line-height': '1.45',
          color: 'var(--ag-color-ink, #141413)',
        },
      };
    case 'frame':
      return {
        tag: 'section',
        extraAttrs: 'data-ue-kind="frame"',
        content: text !== undefined ? escapeHtmlText(text) : '',
        defaultStyles: {
          display: 'flex',
          'flex-direction': 'column',
          gap: '12px',
          padding: '16px',
          'min-height': '96px',
          'border-radius': 'var(--ag-radius-md, 14px)',
          background: 'var(--ag-color-surface-elevated, #FFFFFF)',
          border: '1px solid var(--ag-color-border, #E6E4DD)',
          'box-sizing': 'border-box',
        },
      };
    case 'rect':
      return {
        tag: 'div',
        extraAttrs: 'data-ue-kind="rect" role="presentation"',
        content: text !== undefined ? escapeHtmlText(text) : '',
        defaultStyles: {
          width: '120px',
          height: '80px',
          'border-radius': 'var(--ag-radius-sm, 8px)',
          background: 'var(--ag-color-accent, #3B82F6)',
          'box-sizing': 'border-box',
        },
      };
    case 'sticky':
      return {
        tag: 'aside',
        extraAttrs: 'data-ue-kind="sticky"',
        content: escapeHtmlText(text ?? 'Sticky note'),
        defaultStyles: {
          padding: '12px 14px',
          'border-radius': '10px',
          background: '#FEF3C7',
          color: '#141413',
          border: '1px solid #F59E0B',
          'font-family': sysFont,
          'font-size': '13px',
          'line-height': '1.4',
          'max-width': '220px',
          'box-sizing': 'border-box',
        },
      };
  }
}

function collectAllUeIds(html: string): Set<string> {
  const ids = new Set<string>();
  for (const tag of scanHtmlTags(html)) {
    if (tag.kind !== 'open') continue;
    const id = tag.attrs.get('data-ue-id');
    if (id) ids.add(id);
  }
  return ids;
}

function resolveUniqueUeId(html: string, kind: ElementInsertKind, requested?: string): string {
  const existing = collectAllUeIds(html);
  const base =
    requested && requested.trim()
      ? requested.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
      : `ue-${kind}-${shortHash12(`${kind}:${html.length}:${html.slice(0, 64)}`).slice(0, 6)}`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function findRootInsertionIndex(html: string): number {
  const tags = scanHtmlTags(html);
  const bodyClose = tags.find((t) => t.kind === 'close' && t.tagName === 'body');
  if (bodyClose) return bodyClose.start;

  const overrideSpan = findStyleBlockSpan(html, 'ue-overrides');
  const limit = overrideSpan ? overrideSpan.openStart : html.length;
  const containerTags = new Set(['main', 'section', 'article', 'div']);

  // Find the last closing container tag before #ue-overrides (or EOF)
  for (let i = tags.length - 1; i >= 0; i -= 1) {
    const tag = tags[i]!;
    if (tag.end > limit) continue;
    if (tag.kind === 'close' && (containerTags.has(tag.tagName) || tag.tagName.startsWith('ag-'))) {
      const trailing = html.slice(tag.end, limit).replace(/<!--[\s\S]*?-->/g, '').trim();
      if (trailing === '') return tag.start;
      break;
    }
  }

  return limit;
}

function countInsertedElements(html: string): number {
  let count = 0;
  for (const tag of scanHtmlTags(html)) {
    if (tag.kind === 'open' && tag.attrs.has('data-ue-kind')) {
      count += 1;
    }
  }
  return count;
}

function findRootContainerOpenTag(html: string): ScannedTag | null {
  const tags = scanHtmlTags(html);
  const overrideSpan = findStyleBlockSpan(html, 'ue-overrides');
  const limit = overrideSpan ? overrideSpan.openStart : html.length;
  const bodyOpenIdx = tags.findIndex((t) => t.kind === 'open' && t.tagName === 'body');
  const containerTags = new Set(['main', 'section', 'article', 'div']);

  // Prefer the first top-level container element (inside <body> if present, else root of fragment)
  const searchStart = bodyOpenIdx !== -1 ? bodyOpenIdx + 1 : 0;
  for (let i = searchStart; i < tags.length; i += 1) {
    const tag = tags[i]!;
    if (tag.start >= limit) break;
    if (tag.kind === 'open' && !tag.selfClosing && (containerTags.has(tag.tagName) || tag.tagName.startsWith('ag-'))) {
      return tag;
    }
  }
  return bodyOpenIdx !== -1 ? tags[bodyOpenIdx]! : null;
}

/**
 * Ensures the target container open tag declares `position` (adding `position: relative;` if absent)
 * without disturbing any existing inline styles or attributes so absolutely positioned children
 * stay strictly anchored inside the board bounds.
 */
function ensureOpenTagPositionRelative(html: string, openStart: number, openEnd: number): string {
  const openTag = html.slice(openStart, openEnd);
  const parsed = parseTagAt(openTag, 0);
  if (!parsed || parsed.kind !== 'open') return html;

  const existingStyle = parsed.attrs.get('style');
  if (existingStyle !== undefined) {
    const decls = parseCssDeclarations(existingStyle);
    for (const key of decls.keys()) {
      if (key.toLowerCase() === 'position') return html; // Already positioned
    }
    const styleAttrRe = /(\bstyle\s*=\s*)(["'])([\s\S]*?)(\2)/i;
    const match = styleAttrRe.exec(openTag);
    if (match && match.index !== undefined) {
      const val = match[3] ?? '';
      const trimmed = val.trim();
      const sep = trimmed.length === 0 ? '' : trimmed.endsWith(';') ? '' : ';';
      const nextVal = `${trimmed}${sep}position:relative;`;
      const nextOpenTag = `${openTag.slice(0, match.index)}${match[1]}${match[2]}${nextVal}${match[4]}${openTag.slice(match.index + match[0].length)}`;
      return `${html.slice(0, openStart)}${nextOpenTag}${html.slice(openEnd)}`;
    }
  }

  const nextOpenTag = openTag.endsWith('/>')
    ? `${openTag.slice(0, -2).trimEnd()} style="position:relative;" />`
    : `${openTag.slice(0, -1).trimEnd()} style="position:relative;">`;
  return `${html.slice(0, openStart)}${nextOpenTag}${html.slice(openEnd)}`;
}

export function insertElementInHtml(
  html: string,
  input: {
    elementKind: ElementInsertKind;
    parentUeId?: string;
    ueId?: string;
    text?: string;
    styles?: Record<string, string>;
  },
): { html: string; ueId: string } {
  const existingInsertedCount = countInsertedElements(html);
  const resolvedUeId = resolveUniqueUeId(html, input.elementKind, input.ueId);
  const spec = defaultInsertedElementSpec(input.elementKind, input.text);
  const snippet = `<${spec.tag} data-ue-id="${escapeHtmlAttr(resolvedUeId)}" ${spec.extraAttrs}>${spec.content}</${spec.tag}>`;

  // Ensure the insertion container has `position: relative` so absolutely positioned
  // elements float strictly inside the board instead of being pushed below flex/height:100% bounds.
  let workingHtml = html;
  if (input.parentUeId) {
    const preParent = findElementSpanByUeId(workingHtml, input.parentUeId);
    if (!preParent) {
      throw new Error(`Parent element with data-ue-id="${input.parentUeId}" not found in board HTML`);
    }
    if (preParent.isVoid) {
      throw new Error(`Cannot insert child into void element <${preParent.tagName} data-ue-id="${input.parentUeId}">`);
    }
    workingHtml = ensureOpenTagPositionRelative(workingHtml, preParent.openStart, preParent.openEnd);
  } else {
    const rootTag = findRootContainerOpenTag(workingHtml);
    if (rootTag) {
      workingHtml = ensureOpenTagPositionRelative(workingHtml, rootTag.start, rootTag.end);
    }
  }

  let insertedHtml: string;
  if (input.parentUeId) {
    const parentSpan = findElementSpanByUeId(workingHtml, input.parentUeId)!;
    insertedHtml = `${workingHtml.slice(0, parentSpan.closeStart)}\n  ${snippet}\n${workingHtml.slice(parentSpan.closeStart)}`;
  } else {
    const idx = findRootInsertionIndex(workingHtml);
    const before = workingHtml.slice(0, idx);
    const after = workingHtml.slice(idx);
    const sepBefore = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
    const sepAfter = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
    insertedHtml = `${before}${sepBefore}${snippet}${sepAfter}${after}`;
  }

  const cascadeStep = existingInsertedCount % 8;
  const defaultOffsetPx = 48 + cascadeStep * 24;
  const callerStyles: Record<string, string> = {};
  if (input.styles) {
    for (const [k, v] of Object.entries(input.styles)) {
      const cleanK = k.trim();
      if (!cleanK) continue;
      if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(v)) continue;
      callerStyles[cleanK] = v;
    }
  }

  const callerPosKey = Object.keys(callerStyles).find((k) => k.toLowerCase() === 'position');
  const callerPos = callerPosKey ? callerStyles[callerPosKey]?.trim().toLowerCase() : undefined;
  const useAbsolute = !callerPos || callerPos === 'absolute';

  const mergedStyles: Record<string, string | null> = { ...spec.defaultStyles };
  if (useAbsolute) {
    mergedStyles['position'] = 'absolute';
    const hasHorizontal = Object.keys(callerStyles).some((k) => k.toLowerCase() === 'left' || k.toLowerCase() === 'right');
    const hasVertical = Object.keys(callerStyles).some((k) => k.toLowerCase() === 'top' || k.toLowerCase() === 'bottom');
    const hasZ = Object.keys(callerStyles).some((k) => k.toLowerCase() === 'z-index');
    if (!hasHorizontal) mergedStyles['left'] = `${defaultOffsetPx}px`;
    if (!hasVertical) mergedStyles['top'] = `${defaultOffsetPx}px`;
    if (!hasZ) mergedStyles['z-index'] = '20';
  }
  for (const [k, v] of Object.entries(callerStyles)) {
    mergedStyles[k] = v;
  }

  const finalHtml = patchElementStylesInHtml(insertedHtml, resolvedUeId, mergedStyles);
  return { html: finalHtml, ueId: resolvedUeId };
}

export function deleteElementInHtml(html: string, ueId: string): string {
  const span = findElementSpanByUeId(html, ueId);
  if (!span) {
    throw new Error(`Element with data-ue-id="${ueId}" not found in board HTML`);
  }
  const removedFragment = html.slice(span.openStart, span.closeEnd);
  const removedIds = collectAllUeIds(removedFragment);
  removedIds.add(ueId);

  let out = `${html.slice(0, span.openStart)}${html.slice(span.closeEnd)}`;

  const styleSpan = findStyleBlockSpan(out, 'ue-overrides');
  if (styleSpan) {
    let cssBody = out.slice(styleSpan.openEnd, styleSpan.closeStart);
    for (const deadId of removedIds) {
      const selector = `[data-ue-id="${deadId}"]`;
      let ruleSpan = findCssRuleSpan(cssBody, selector);
      while (ruleSpan) {
        cssBody = `${cssBody.slice(0, ruleSpan.ruleStart)}${cssBody.slice(ruleSpan.ruleEnd)}`.trim();
        ruleSpan = findCssRuleSpan(cssBody, selector);
      }
    }
    const replacement = cssBody ? `<style id="ue-overrides">\n${cssBody}\n</style>` : '';
    out = `${out.slice(0, styleSpan.openStart)}${replacement}${out.slice(styleSpan.closeEnd)}`;
  }
  return out;
}

export function toggleElementLockInHtml(html: string, ueId: string, locked: boolean): string {
  const span = findElementSpanByUeId(html, ueId);
  if (!span) {
    throw new Error(`Element with data-ue-id="${ueId}" not found in board HTML`);
  }
  const openTag = html.slice(span.openStart, span.openEnd);
  const stripped = openTag.replace(/\s*\bdata-ue-locked(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/gi, '');
  let nextOpenTag = stripped;
  if (locked) {
    if (stripped.endsWith('/>')) {
      nextOpenTag = `${stripped.slice(0, -2).trimEnd()} data-ue-locked="true" />`;
    } else {
      nextOpenTag = `${stripped.slice(0, -1).trimEnd()} data-ue-locked="true">`;
    }
  }
  return `${html.slice(0, span.openStart)}${nextOpenTag}${html.slice(span.openEnd)}`;
}

export function createBoardHtmlReader(
  workspaceRoot: string,
  getBoard: (boardId: string) => BoardEntry,
  boardContentCache: Map<string, string>,
): (boardId: string, expectedContentHash?: string) => string {
  return (boardId: string, expectedContentHash?: string): string => {
    const board = getBoard(boardId);
    assertBoardMutable(board);
    if (!boardContentCache.has(boardId)) {
      const raw = readFileSync(resolveDesignPath(workspaceRoot, board.file), 'utf8');
      const actualHash = shortHash(raw);
      if (expectedContentHash && expectedContentHash !== actualHash) {
        const err = new Error(
          `Stale board contentHash for ${boardId}: expected ${expectedContentHash}, actual ${actualHash}`,
        ) as Error & { code?: string };
        err.code = 'OCC_CONFLICT';
        throw err;
      }
      boardContentCache.set(boardId, raw);
    }
    return boardContentCache.get(boardId)!;
  };
}

export function applyBoardOrElementOp(
  op: ApplyOp,
  getBoard: (id: string) => BoardEntry,
  getBoardHtml: (id: string, expectedHash?: string) => string,
  boardContentCache: Map<string, string>,
  dirtyBoardIds: Set<string>,
  changedBoardIds: Set<string>,
  insertedUeIds: string[],
): boolean {
  switch (op.type) {
    case 'board.move': {
      const b = getBoard(op.boardId);
      b.x = op.x;
      b.y = op.y;
      changedBoardIds.add(op.boardId);
      return true;
    }
    case 'board.resize': {
      const b = getBoard(op.boardId);
      assertBoardMutable(b);
      b.w = Math.max(120, Math.round(op.w));
      b.h = Math.max(120, Math.round(op.h));
      changedBoardIds.add(op.boardId);
      return true;
    }
    case 'board.lock':
      getBoard(op.boardId).locked = op.locked;
      changedBoardIds.add(op.boardId);
      return true;
    case 'board.hide':
      getBoard(op.boardId).hidden = op.hidden;
      changedBoardIds.add(op.boardId);
      return true;
    case 'el.setText':
      boardContentCache.set(op.boardId, patchElementTextInHtml(getBoardHtml(op.boardId, op.expectedContentHash), op.ueId, op.text));
      dirtyBoardIds.add(op.boardId);
      changedBoardIds.add(op.boardId);
      return true;
    case 'el.setStyle':
      boardContentCache.set(op.boardId, patchElementStylesInHtml(getBoardHtml(op.boardId, op.expectedContentHash), op.ueId, op.styles));
      dirtyBoardIds.add(op.boardId);
      changedBoardIds.add(op.boardId);
      return true;
    case 'el.insert': {
      const { html: updated, ueId } = insertElementInHtml(getBoardHtml(op.boardId, op.expectedContentHash), {
        elementKind: op.elementKind,
        parentUeId: op.parentUeId,
        ueId: op.ueId,
        text: op.text,
        styles: op.styles,
      });
      insertedUeIds.push(ueId);
      boardContentCache.set(op.boardId, updated);
      dirtyBoardIds.add(op.boardId);
      changedBoardIds.add(op.boardId);
      return true;
    }
    case 'el.delete':
      boardContentCache.set(op.boardId, deleteElementInHtml(getBoardHtml(op.boardId, op.expectedContentHash), op.ueId));
      dirtyBoardIds.add(op.boardId);
      changedBoardIds.add(op.boardId);
      return true;
    case 'el.toggleLock':
      boardContentCache.set(op.boardId, toggleElementLockInHtml(getBoardHtml(op.boardId, op.expectedContentHash), op.ueId, op.locked));
      dirtyBoardIds.add(op.boardId);
      changedBoardIds.add(op.boardId);
      return true;
    default:
      return false;
  }
}
