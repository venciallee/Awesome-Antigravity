import { readManifest, collectReferencedComponentNames } from '../storage/workspace.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CompileDiagnostic, ComponentMeta } from '../types.ts';
import {
  assertBoardMutable,
  atomicWriteFile,
  atomicWriteJson,
  ensureDesignWorkspace,
  escapeHtmlText,
  getDesignDir,
  patchBoard,
  readBoardSource,
  resolveDesignPath,
  shortHash,
} from '../storage/workspace.ts';

import { withBoardLock, sha256Hex } from '../storage/topology.ts';

const MAX_PART_DEPTH = 6;

function sanitizeComponentName(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) throw new Error(`Invalid component name: "${raw}"`);
  return clean;
}

export function getComponentPath(workspaceRoot: string, name: string): string {
  const safe = sanitizeComponentName(name);
  return join(getDesignDir(workspaceRoot), 'components', `${safe}.html`);
}

export function getComponentCssPath(workspaceRoot: string, name: string): string {
  const safe = sanitizeComponentName(name);
  return join(getDesignDir(workspaceRoot), 'components', `${safe}.css`);
}

function getComponentMetaPath(workspaceRoot: string, name: string): string {
  const safe = sanitizeComponentName(name);
  return join(getDesignDir(workspaceRoot), 'components', `${safe}.meta.json`);
}

function getPartDepsPath(workspaceRoot: string): string {
  return join(getDesignDir(workspaceRoot), '.cache', 'part-deps.json');
}

function extractPropsAndSlots(html: string): { props: string[]; slots: string[] } {
  const props = new Set<string>();
  const slots = new Set<string>();
  for (const m of html.matchAll(/\{\{\s*([a-zA-Z0-9_-]+)(?:\|[^}]*)?\s*\}\}/g)) {
    if (m[1]) props.add(m[1]);
  }
  for (const m of html.matchAll(/\bdata-if\s*=\s*["']!?([a-zA-Z0-9_-]+)["']/gi)) {
    if (m[1]) props.add(m[1]);
  }
  for (const m of html.matchAll(/<slot\b([^>]*)>/gi)) {
    const nameMatch = (m[1] ?? '').match(/\bname\s*=\s*["']([^"']+)["']/i);
    slots.add(nameMatch?.[1] ?? 'default');
  }
  return { props: [...props].sort(), slots: [...slots].sort() };
}

interface ComponentEdit {
    expectedHash?: string;
    name: string;
    html: string;
    css?: string;
    codeRef?: string;
    version?: number;
    styleScope?: 'global' | 'consumers';
    previewOnly?: boolean;
}

export function upsertComponent(workspaceRoot: string, input: ComponentEdit) {
  if (input.previewOnly) return writeComponent(workspaceRoot, input);
  ensureDesignWorkspace(workspaceRoot);
  return withBoardLock(workspaceRoot, 'component-' + sanitizeComponentName(input.name),
    () => writeComponent(workspaceRoot, input));
}

function writeComponent(workspaceRoot: string, input: ComponentEdit) {
  const safeName = sanitizeComponentName(input.name);
  const compPath = getComponentPath(workspaceRoot, safeName);
  const compCssPath = getComponentCssPath(workspaceRoot, safeName);
  const metaPath = getComponentMetaPath(workspaceRoot, safeName);

  const baseHash = sha256Hex(JSON.stringify([compPath, compCssPath, metaPath].map(file =>
    existsSync(file) ? sha256Hex(readFileSync(file)) : null)));
  if (input.expectedHash !== undefined && input.expectedHash !== baseHash) {
    throw Error('Component changed. Preview the impact again before saving.');
  }
  const hadStyle = existsSync(compCssPath);
  const prevMeta = existsSync(metaPath)
    ? (JSON.parse(readFileSync(metaPath, 'utf8')) as ComponentMeta)
    : null;

  const content = input.html.endsWith('\n') ? input.html : `${input.html}\n`;
  let newCss: string | undefined;

  let cssFile: string | undefined;
  let cssContentForHash = '';
  if (typeof input.css === 'string') {
    const trimmedCss = input.css.trim();
    const cssOut = trimmedCss ? `${trimmedCss}\n` : '';
    newCss = cssOut;
    cssFile = `components/${safeName}.css`;
    cssContentForHash = cssOut;
  } else if (existsSync(compCssPath)) {
    cssFile = `components/${safeName}.css`;
    cssContentForHash = readFileSync(compCssPath, 'utf8');
  }

  const { props, slots } = extractPropsAndSlots(content);
  const meta: ComponentMeta = {
    name: safeName,
    file: `components/${safeName}.html`,
    styleScope: input.styleScope ?? prevMeta?.styleScope ?? (prevMeta || hadStyle ? 'global' : 'consumers'),
    version: input.version ?? (prevMeta ? prevMeta.version + 1 : 1),
    contentHash: shortHash(cssContentForHash ? `${content}\n/*css*/\n${cssContentForHash}` : content),
    ...(input.codeRef ?? prevMeta?.codeRef ? { codeRef: input.codeRef ?? prevMeta?.codeRef } : {}),
    props,
    slots,
    updatedAt: new Date().toISOString(),
  };
  const dependentBoardIds = Object.values(readManifest(workspaceRoot).boards).filter(b => {
    if (b.approvedBuild && (b.status === 'approved' || b.status === 'implemented')) return false;
    const file = resolveDesignPath(workspaceRoot,b.file);
    if (!existsSync(file)) return false;
    const wasGlobal = hadStyle && prevMeta?.styleScope !== 'consumers';
    const global = !!cssFile && meta.styleScope === 'global';
    if (global !== wasGlobal || (global && input.css !== undefined)) return true;
    return collectReferencedComponentNames(workspaceRoot,readFileSync(file,'utf8')).includes(safeName);
  }).map(b=>b.id).sort();
  if (!input.previewOnly) {
    atomicWriteFile(compPath, content);
    if (newCss !== undefined) atomicWriteFile(compCssPath, newCss);
    atomicWriteJson(metaPath, meta);
  }
  return { meta, baseHash, dependentBoardIds, ...(cssFile ? { cssFile } : {}) };
}

export function listComponents(workspaceRoot: string): ComponentMeta[] {
  const dir = join(getDesignDir(workspaceRoot), 'components');
  if (!existsSync(dir)) return [];
  const results: ComponentMeta[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.html')) continue;
    const compName = name.slice(0, -'.html'.length);
    const metaPath = getComponentMetaPath(workspaceRoot, compName);
    if (existsSync(metaPath)) {
      try {
        results.push(JSON.parse(readFileSync(metaPath, 'utf8')) as ComponentMeta);
        continue;
      } catch {
        // Reconstruct from HTML below
      }
    }
    const html = readFileSync(join(dir, name), 'utf8');
    const { props, slots } = extractPropsAndSlots(html);
    results.push({
      name: compName,
      file: `components/${name}`,
      version: 1,
      contentHash: shortHash(html),
      props,
      slots,
      updatedAt: new Date().toISOString(),
    });
  }
  return results;
}

export function readPartDeps(workspaceRoot: string): Record<string, string[]> {
  const p = getPartDepsPath(workspaceRoot);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Record<string, string[]>;
  } catch {
    return {};
  }
}

export function recordBoardPartDeps(
  workspaceRoot: string,
  boardId: string,
  referencedParts: string[],
): void {
  const deps = readPartDeps(workspaceRoot);
  // Remove old references for this boardId
  for (const part of Object.keys(deps)) {
    deps[part] = (deps[part] ?? []).filter((id) => id !== boardId);
    if (deps[part]!.length === 0) delete deps[part];
  }
  for (const part of referencedParts) {
    const arr = deps[part] ?? [];
    if (!arr.includes(boardId)) arr.push(boardId);
    arr.sort();
    deps[part] = arr;
  }
  mkdirSync(join(getDesignDir(workspaceRoot), '.cache'), { recursive: true });
  atomicWriteJson(getPartDepsPath(workspaceRoot), deps);
}

export function computeReferencedComponentHashes(workspaceRoot: string, rawHtml: string): string {
  const parts = new Set<string>();
  const queue: string[] = [];

  function scanForParts(html: string): void {
    for (const m of html.matchAll(/<ag-part\b[^>]*\b(?:src|name)\s*=\s*["']([^"']+)["']/gi)) {
      if (m[1]) {
        const clean = m[1].trim().toLowerCase();
        if (!parts.has(clean)) {
          parts.add(clean);
          queue.push(clean);
        }
      }
    }
  }

  scanForParts(rawHtml);
  while (queue.length > 0) {
    const name = queue.shift()!;
    const p = getComponentPath(workspaceRoot, name);
    if (existsSync(p)) {
      scanForParts(readFileSync(p, 'utf8'));
    }
  }

  const pairs: string[] = [];
  for (const name of [...parts].sort()) {
    const p = getComponentPath(workspaceRoot, name);
    const cp = getComponentCssPath(workspaceRoot, name);
    const htmlHash = existsSync(p) ? shortHash(readFileSync(p, 'utf8')) : 'missing';
    const cssHash = existsSync(cp) ? `:${shortHash(readFileSync(cp, 'utf8'))}` : '';
    pairs.push(`${name}:${htmlHash}${cssHash}`);
  }
  return pairs.join('|');
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrString)) !== null) {
    const key = m[1];
    if (!key) continue;
    const val = m[2] ?? m[3] ?? m[4] ?? 'true';
    attrs[key.toLowerCase()] = val;
  }
  return attrs;
}

function partitionSlotChildren(innerHtml: string): { named: Record<string, string>; defaultSlot: string } {
  const named: Record<string, string> = {};
  let remaining = innerHtml;

  // Match elements carrying slot="<name>"
  const slotElRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*\bslot\s*=\s*["']([^"']+)["'][^>]*)(\/?)>/gi;
  let match: RegExpExecArray | null;
  const spans: Array<{ start: number; end: number; slotName: string; content: string }> = [];

  while ((match = slotElRe.exec(innerHtml)) !== null) {
    const tag = match[1]!;
    const attrs = match[2]!;
    const slotName = match[3]!;
    const selfClose = Boolean(match[4]);
    const start = match.index;
    const cleanedOpen = `<${tag}${attrs.replace(/\s*\bslot\s*=\s*["'][^"']*["']/i, '')}${selfClose ? '/>' : '>'}`;

    if (selfClose) {
      spans.push({ start, end: start + match[0].length, slotName, content: cleanedOpen });
      continue;
    }

    const scanRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
    scanRe.lastIndex = start + match[0].length;
    let depth = 1;
    let end = innerHtml.length;
    let scan: RegExpExecArray | null;
    while ((scan = scanRe.exec(innerHtml)) !== null) {
      if (scan[1]) {
        depth -= 1;
        if (depth === 0) {
          end = scan.index + scan[0].length;
          break;
        }
      } else if (!scan[0].endsWith('/>')) {
        depth += 1;
      }
    }
    const content = `${cleanedOpen}${innerHtml.slice(start + match[0].length, end)}`;
    spans.push({ start, end, slotName, content });
    slotElRe.lastIndex = end;
  }

  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const sp = spans[i]!;
    named[sp.slotName] = named[sp.slotName] ? `${sp.content}\n${named[sp.slotName]}` : sp.content;
    remaining = `${remaining.slice(0, sp.start)}${remaining.slice(sp.end)}`;
  }

  return { named, defaultSlot: remaining.trim() };
}

function applyDataIf(html: string, props: Record<string, string>): string {
  let out = html;
  let changed = true;
  let guard = 0;

  while (changed && guard < 40) {
    changed = false;
    guard += 1;
    const re = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*\bdata-if\s*=\s*["'](!?)([a-zA-Z0-9_-]+)["'][^>]*)(\/?)>/i;
    const m = re.exec(out);
    if (!m || m.index === undefined) break;

    const tag = m[1]!;
    const attrs = m[2]!;
    const negated = m[3] === '!';
    const propKey = (m[4] ?? '').toLowerCase();
    const selfClose = Boolean(m[5]);
    const rawVal = props[propKey];
    const truthy = Boolean(rawVal && rawVal !== 'false' && rawVal !== '0');
    const keep = negated ? !truthy : truthy;

    const start = m.index;
    const cleanedAttrs = attrs.replace(/\s*\bdata-if\s*=\s*["'][^"']*["']/i, '');

    if (keep) {
      const replacement = `<${tag}${cleanedAttrs}${selfClose ? '/>' : '>'}`;
      out = `${out.slice(0, start)}${replacement}${out.slice(start + m[0].length)}`;
      changed = true;
      continue;
    }

    if (selfClose) {
      out = `${out.slice(0, start)}${out.slice(start + m[0].length)}`;
      changed = true;
      continue;
    }

    const scanRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
    scanRe.lastIndex = start + m[0].length;
    let depth = 1;
    let end = out.length;
    let scan: RegExpExecArray | null;
    while ((scan = scanRe.exec(out)) !== null) {
      if (scan[1]) {
        depth -= 1;
        if (depth === 0) {
          end = scan.index + scan[0].length;
          break;
        }
      } else if (!scan[0].endsWith('/>')) {
        depth += 1;
      }
    }
    out = `${out.slice(0, start)}${out.slice(end)}`;
    changed = true;
  }

  return out;
}

function namespacePartUeIds(
  templateMarkup: string,
  instId: string,
  partName: string,
  partHash: string,
): string {
  // Prefix every data-ue-id inside the component definition with `<instId>::`
  let out = templateMarkup.replace(
    /\bdata-ue-id\s*=\s*(["'])([^"']+)\1/gi,
    (_m, q: string, childId: string) => `data-ue-id=${q}${instId}::${childId}${q}`,
  );

  // Stamp provenance attributes on the first root element
  out = out.replace(
    /^(\s*<[a-zA-Z][a-zA-Z0-9-]*\b)([^>]*?)(\/?)>/,
    (_m, open: string, attrs: string, selfClose: string) => {
      const hasUeId = /\bdata-ue-id\s*=/i.test(attrs);
      const rootUe = hasUeId ? '' : ` data-ue-id="${instId}"`;
      return `${open}${attrs}${rootUe} data-ag-part-instance="${instId}" data-ag-part-def="${partName}" data-ag-part-hash="${partHash.slice(0, 8)}"${selfClose}>`;
    },
  );

  return out;
}

function findNextAgPartTag(
  html: string,
): { start: number; end: number; attrsRaw: string; innerHtml: string } | null {
  const openRe = /<ag-part\b([^>]*?)(\/?)>/i;
  const m = openRe.exec(html);
  if (!m || m.index === undefined) return null;

  const start = m.index;
  const attrsRaw = m[1] ?? '';
  const selfClose = Boolean(m[2]);
  if (selfClose) {
    return { start, end: start + m[0].length, attrsRaw, innerHtml: '' };
  }

  const scanRe = /<(\/)?ag-part\b[^>]*>/gi;
  scanRe.lastIndex = start + m[0].length;
  let depth = 1;
  let closeStart = -1;
  let closeEnd = -1;
  let scan: RegExpExecArray | null;
  while ((scan = scanRe.exec(html)) !== null) {
    if (scan[1]) {
      depth -= 1;
      if (depth === 0) {
        closeStart = scan.index;
        closeEnd = scan.index + scan[0].length;
        break;
      }
    } else if (!scan[0].endsWith('/>')) {
      depth += 1;
    }
  }
  if (closeStart === -1) {
    return { start, end: start + m[0].length, attrsRaw, innerHtml: '' };
  }
  return {
    start,
    end: closeEnd,
    attrsRaw,
    innerHtml: html.slice(start + m[0].length, closeStart),
  };
}

export interface ExpandPartialsResult {
  html: string;
  componentCss: string;
  referencedParts: string[];
  diagnostics: CompileDiagnostic[];
}

export function expandPartialsInHtml(
  workspaceRoot: string,
  rawHtml: string,
  opts?: { boardId?: string; onlyInstanceUeId?: string },
): ExpandPartialsResult {
  const diagnostics: CompileDiagnostic[] = [];
  const referencedParts = new Set<string>();
  const componentStyles = new Map<string, string>();
  let instanceCounter = 0;

  function expandRecursive(input: string, depth: number, stack: Set<string>): string {
    let out = input;
    let cursorOffset = 0;

    while (true) {
      const slice = out.slice(cursorOffset);
      const found = findNextAgPartTag(slice);
      if (!found) break;

      const absStart = cursorOffset + found.start;
      const absEnd = cursorOffset + found.end;
      const attrs = parseAttributes(found.attrsRaw);
      const rawName = attrs.src ?? attrs.name ?? '';
      const partName = rawName ? rawName.trim().toLowerCase() : '';
      instanceCounter += 1;
      const instId = attrs['data-ue-id'] ?? `part-${partName || 'anon'}-${instanceCounter}`;

      // When detaching a single instance, skip other instances verbatim
      if (opts?.onlyInstanceUeId && instId !== opts.onlyInstanceUeId) {
        cursorOffset = absEnd;
        continue;
      }

      if (!partName) {
        diagnostics.push({
          level: 'error',
          code: 'PART_MISSING_NAME',
          message: '<ag-part> missing required src="..." or name="..." attribute.',
        });
        cursorOffset = absEnd;
        continue;
      }

      if (depth >= MAX_PART_DEPTH) {
        diagnostics.push({
          level: 'error',
          code: 'PART_MAX_DEPTH',
          message: `Component expansion exceeded max depth (${MAX_PART_DEPTH}) at "${partName}".`,
        });
        const stub = `<div data-ue-id="${instId}" data-ag-part-error="max-depth">Max depth exceeded: ${escapeHtmlText(partName)}</div>`;
        out = `${out.slice(0, absStart)}${stub}${out.slice(absEnd)}`;
        cursorOffset = absStart + stub.length;
        continue;
      }

      if (stack.has(partName)) {
        diagnostics.push({
          level: 'error',
          code: 'PART_CYCLE_DETECTED',
          message: `Cycle detected in <ag-part> expansion: ${[...stack, partName].join(' -> ')}`,
        });
        const stub = `<div data-ue-id="${instId}" data-ag-part-error="cycle">Cycle detected: ${escapeHtmlText(partName)}</div>`;
        out = `${out.slice(0, absStart)}${stub}${out.slice(absEnd)}`;
        cursorOffset = absStart + stub.length;
        continue;
      }

      const compPath = getComponentPath(workspaceRoot, partName);
      if (!existsSync(compPath)) {
        diagnostics.push({
          level: 'warning',
          code: 'PART_NOT_FOUND',
          message: `Reusable component "${partName}" not found at .design/components/${partName}.html`,
        });
        const stub = `<div data-ue-id="${instId}" data-ag-part-missing="${escapeHtmlText(partName)}">Missing component: ${escapeHtmlText(partName)}</div>`;
        out = `${out.slice(0, absStart)}${stub}${out.slice(absEnd)}`;
        cursorOffset = absStart + stub.length;
        continue;
      }

      referencedParts.add(partName);
      const rawDef = readFileSync(compPath, 'utf8');
      const partHash = shortHash(rawDef);

      // Extract component <style> blocks + sibling .design/components/<name>.css once per component name
      const extractedCss: string[] = [];
      let templateBody = rawDef.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, css: string) => {
        const trimmed = css.trim();
        if (trimmed) extractedCss.push(trimmed);
        return '';
      });
      const compCssPath = getComponentCssPath(workspaceRoot, partName);
      if (existsSync(compCssPath)) {
        const siblingCss = readFileSync(compCssPath, 'utf8').trim();
        if (siblingCss && !extractedCss.includes(siblingCss)) {
          extractedCss.push(siblingCss);
        }
      }
      templateBody = templateBody.replace(/<!--\s*@ag-component[\s\S]*?-->/gi, '').trim();
      if (extractedCss.length > 0 && !componentStyles.has(partName)) {
        componentStyles.set(partName, `/* component: ${partName} */\n${extractedCss.join('\n')}`);
      }

      // Collect props: `prop-title="..."` -> `title` (also accept bare non-reserved attrs)
      const props: Record<string, string> = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('prop-')) {
          props[k.slice('prop-'.length)] = v;
        } else if (k !== 'src' && k !== 'name' && k !== 'data-ue-id' && k !== 'slot') {
          props[k] = v;
        }
      }

      // 1. Apply conditional data-if blocks
      let expanded = applyDataIf(templateBody, props);

      // 2. Substitute {{key|fallback}} / {{key}} with HTML-escaped prop values (ZERO eval)
      expanded = expanded.replace(
        /\{\{\s*([a-zA-Z0-9_-]+)(?:\|([^}]*))?\s*\}\}/g,
        (_m, key: string, fallback: string | undefined) => {
          const val = props[key.toLowerCase()];
          return escapeHtmlText(val !== undefined ? val : (fallback ?? ''));
        },
      );

      // 3. Namespace component-owned data-ue-id BEFORE injecting board-owned slot children!
      expanded = namespacePartUeIds(expanded, instId, partName, partHash);

      // 4. Expand nested <ag-part> inside the component template
      const nextStack = new Set(stack);
      nextStack.add(partName);
      expanded = expandRecursive(expanded, depth + 1, nextStack);

      // 5. Project named & default slots from instance children
      const expandedInnerChildren = expandRecursive(found.innerHtml, depth + 1, stack);
      const { named, defaultSlot } = partitionSlotChildren(expandedInnerChildren);
      expanded = expanded.replace(
        /<slot\b([^>]*)>([\s\S]*?)<\/slot>|<slot\b([^>]*)\/>/gi,
        (_m, a1: string | undefined, fallbackSlot: string | undefined, a2: string | undefined) => {
          const slotAttrs = a1 ?? a2 ?? '';
          const nameMatch = slotAttrs.match(/\bname\s*=\s*["']([^"']+)["']/i);
          if (nameMatch?.[1]) {
            return named[nameMatch[1]] ?? (fallbackSlot ?? '');
          }
          return defaultSlot || (fallbackSlot ?? '');
        },
      );

      out = `${out.slice(0, absStart)}${expanded}${out.slice(absEnd)}`;
      cursorOffset = absStart + expanded.length;
    }

    return out;
  }

  const expandedHtml = expandRecursive(rawHtml, 0, new Set());
  const partsList = [...referencedParts].sort();

  if (opts?.boardId && !opts.onlyInstanceUeId) {
    recordBoardPartDeps(workspaceRoot, opts.boardId, partsList);
  }

  const cssBody = [...componentStyles.values()].join('\n\n');
  const componentCss = cssBody ? `@layer component {\n${cssBody}\n}` : '';

  return {
    html: expandedHtml,
    componentCss,
    referencedParts: partsList,
    diagnostics,
  };
}

export function detachComponent(
  workspaceRoot: string,
  boardId: string,
  instanceUeId: string,
): { boardId: string; instanceUeId: string; detached: boolean; contentHash: string } {
  const { board, source } = readBoardSource(workspaceRoot, boardId);
  assertBoardMutable(board);

  const expanded = expandPartialsInHtml(workspaceRoot, source, { onlyInstanceUeId: instanceUeId });
  if (expanded.html === source) {
    throw new Error(`No <ag-part data-ue-id="${instanceUeId}"> found in board "${boardId}"`);
  }

  // Strip provenance linkage from the detached instance so it is now independent board markup
  let detachedHtml = expanded.html
    .replace(/\s*\bdata-ag-part-instance\s*=\s*["'][^"']*["']/gi, '')
    .replace(/\s*\bdata-ag-part-def\s*=\s*["'][^"']*["']/gi, '')
    .replace(/\s*\bdata-ag-part-hash\s*=\s*["'][^"']*["']/gi, '');

  if (expanded.componentCss) {
    const styleBlock = `<style data-detached-from="${instanceUeId}">\n${expanded.componentCss}\n</style>`;
    if (/<\/head>/i.test(detachedHtml)) {
      detachedHtml = detachedHtml.replace(/<\/head>/i, () => `${styleBlock}\n</head>`);
    } else {
      detachedHtml = `${styleBlock}\n${detachedHtml}`;
    }
  }

  const { board: updated } = patchBoard(workspaceRoot, { boardId, html: detachedHtml });
  return { boardId, instanceUeId, detached: true, contentHash: updated.contentHash };
}

export function extractComponent(
  workspaceRoot: string,
  boardId: string,
  ueId: string,
  componentName: string,
): { meta: ComponentMeta; boardId: string; contentHash: string } {
  const { board, source } = readBoardSource(workspaceRoot, boardId);
  assertBoardMutable(board);

  const safeName = sanitizeComponentName(componentName);
  const openRe = new RegExp(
    `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bdata-ue-id\\s*=\\s*["']${ueId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`,
    'i',
  );
  const m = openRe.exec(source);
  if (!m || m.index === undefined) {
    throw new Error(`Element data-ue-id="${ueId}" not found in board "${boardId}"`);
  }

  const tag = m[1]!;
  const start = m.index;
  let end = start + m[0].length;
  if (!m[0].endsWith('/>')) {
    const scanRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
    scanRe.lastIndex = end;
    let depth = 1;
    let scan: RegExpExecArray | null;
    while ((scan = scanRe.exec(source)) !== null) {
      if (scan[1]) {
        depth -= 1;
        if (depth === 0) {
          end = scan.index + scan[0].length;
          break;
        }
      } else if (!scan[0].endsWith('/>')) {
        depth += 1;
      }
    }
  }

  const extractedMarkup = source.slice(start, end);
  const { meta } = upsertComponent(workspaceRoot, { name: safeName, html: extractedMarkup });
  const replacedHtml = `${source.slice(0, start)}<ag-part src="${safeName}" data-ue-id="${ueId}"></ag-part>${source.slice(end)}`;
  const { board: updated } = patchBoard(workspaceRoot, { boardId, html: replacedHtml });

  return { meta, boardId, contentHash: updated.contentHash };
}
