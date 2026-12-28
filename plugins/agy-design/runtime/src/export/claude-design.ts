import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { findChromiumBinary, RawCdpClient } from './cdp.ts';
import { parseCssVariables, readJsonSafe } from './handoff.ts';
import type { HandoffBoard, HandoffFlowEdge } from './handoff.ts';
import { loadCustomPrivacyTerms, scanAndRedactText } from './privacy.ts';
import type { PrivacyFinding, PrivacyMode } from './privacy.ts';
import { sanitizeAndInlineHtmlFragment } from './standalone-html.ts';
import { createZipBuffer } from './zip.ts';
import type { ZipEntryInput } from './zip.ts';

export type ClaudeExportFormat =
  | 'claude-design'
  | 'claude-bundle'
  | 'claude-canvas-html'
  | 'claude-design-system';

export interface ClaudeExportPage {
  id: string;
  name: string;
  order?: number;
}

export interface ClaudeExportBoard extends HandoffBoard {
  x?: number;
  y?: number;
  rev?: number;
  pageId?: string;
  notes?: string;
  relFile?: string;
}

export interface LoadedDesignWorkspace {
  workspaceRoot: string;
  projectName: string;
  pages?: readonly ClaudeExportPage[];
  boards: readonly ClaudeExportBoard[];
  flows: readonly HandoffFlowEdge[];
  tokensJson: Record<string, unknown>;
  tokensCss: string;
  designMd?: string;
  ueSpecJson?: Record<string, unknown>;
  tweaksDoc?: unknown;
}

export interface ClaudeExportOptions {
  format: ClaudeExportFormat;
  outDir?: string;
  outputPath?: string;
  privacyMode?: PrivacyMode;
  includePreviews?: boolean;
}

export interface ClaudeExportResult {
  outputPath: string;
  format: string;
  warnings: string[];
  stats: Record<string, number | string>;
  modeUsed: 'full' | 'degraded';
  privacyAudit: {
    mode: PrivacyMode;
    findings: number;
    redactions: number;
  };
}

interface StarterFrameSpec {
  tag: string;
  className: string;
  defaultW: number;
  defaultH: number;
  platform: string;
  radius: number;
  chromeBefore: (attrs: Record<string, string>) => string;
  chromeAfter: (attrs: Record<string, string>) => string;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function slugify(input: string): string {
  const clean = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'project';
}

function shortSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rawAttrs)) !== null) {
    const key = m[1]?.toLowerCase();
    if (!key) continue;
    out[key] = m[2] ?? m[3] ?? m[4] ?? 'true';
  }
  return out;
}

function formatAttrs(attrs: Record<string, string>, omitKeys: readonly string[] = []): string {
  const skip = new Set(omitKeys.map((k) => k.toLowerCase()));
  const parts: string[] = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (skip.has(k.toLowerCase())) continue;
    parts.push(`${k}="${escapeHtml(v)}"`);
  }
  return parts.join(' ');
}

function formatScreenLabel(screenIndex?: number, label?: string): string {
  const idx = typeof screenIndex === 'number' && screenIndex >= 1 ? Math.floor(screenIndex) : 1;
  const numPrefix = String(idx).padStart(2, '0');
  const trimmed = (label ?? '').trim();
  if (!trimmed) return `${numPrefix} Screen`;
  if (/^\d{2}\s+/.test(trimmed)) return trimmed;
  return `${numPrefix} ${trimmed}`;
}

/**
 * Safely unwraps CSS `@layer <name> { ... }` blocks while preserving inner declarations
 * and cascade order so Claude Design parsers never choke on layered stylesheets.
 */
export function unwrapCssLayers(css: string): string {
  // Strip bare layer order statements like `@layer tokens, pack, starter, board;`
  let input = css.replace(/@layer\s+[^{};]+;/g, '');
  let out = '';
  let i = 0;

  while (i < input.length) {
    const match = /^@layer\b[^{};]*\{/.exec(input.slice(i));
    if (!match) {
      out += input[i];
      i++;
      continue;
    }
    let cursor = i + match[0].length;
    let depth = 1;
    const bodyStart = cursor;
    while (cursor < input.length && depth > 0) {
      const ch = input[cursor];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      cursor++;
    }
    const inner = input.slice(bodyStart, Math.max(bodyStart, cursor - 1));
    out += unwrapCssLayers(inner);
    i = cursor;
  }

  return out;
}

function resolveIosPresetDimensions(preset?: string): { w: number; h: number } {
  const key = (preset ?? '').toLowerCase();
  if (key.includes('pro-max')) return { w: 440, h: 956 };
  if (key.includes('ipad')) return { w: 834, h: 1194 };
  if (key.includes('se')) return { w: 375, h: 667 };
  return { w: 393, h: 852 };
}

function resolveAndroidPresetDimensions(preset?: string): { w: number; h: number } {
  const key = (preset ?? '').toLowerCase();
  if (key.includes('expanded') || key.includes('tablet')) return { w: 840, h: 1180 };
  if (key.includes('medium') || key.includes('fold')) return { w: 700, h: 840 };
  return { w: 412, h: 915 };
}

const STARTER_SPECS: readonly StarterFrameSpec[] = [
  {
    tag: 'ag-ios-frame',
    className: 'cd-frame cd-ios-frame',
    defaultW: 393,
    defaultH: 852,
    platform: 'ios',
    radius: 44,
    chromeBefore: (attrs) => {
      const time = escapeHtml(attrs['time'] ?? '9:41');
      return (
        `<div class="cd-ios-statusbar" data-ue-chrome="true" style="position:relative;height:59px;padding:14px 24px 0;display:flex;align-items:flex-start;justify-content:space-between;font:600 15px/1 -apple-system,BlinkMacSystemFont,sans-serif;pointer-events:none;">` +
        `<span>${time}</span>` +
        `<span style="position:absolute;top:11px;left:50%;transform:translateX(-50%);width:126px;height:37px;border-radius:9999px;background:#000000;" aria-hidden="true"></span>` +
        `<span style="font-size:12px;letter-spacing:0.04em;">5G 100%</span>` +
        `</div>`
      );
    },
    chromeAfter: () =>
      `<div class="cd-ios-home-indicator" data-ue-chrome="true" style="position:absolute;left:50%;bottom:8px;transform:translateX(-50%);width:134px;height:5px;border-radius:9999px;background:currentColor;opacity:0.35;pointer-events:none;" aria-hidden="true"></div>`,
  },
  {
    tag: 'ag-android-frame',
    className: 'cd-frame cd-android-frame',
    defaultW: 412,
    defaultH: 915,
    platform: 'android',
    radius: 36,
    chromeBefore: (attrs) => {
      const time = escapeHtml(attrs['time'] ?? '9:41');
      return (
        `<div class="cd-android-statusbar" data-ue-chrome="true" style="position:relative;height:36px;padding:8px 20px 0;display:flex;align-items:center;justify-content:space-between;font:500 13px/1 Roboto,system-ui,sans-serif;pointer-events:none;">` +
        `<span>${time}</span>` +
        `<span style="position:absolute;top:10px;left:50%;transform:translateX(-50%);width:14px;height:14px;border-radius:9999px;background:#111111;" aria-hidden="true"></span>` +
        `<span>5G 100%</span>` +
        `</div>`
      );
    },
    chromeAfter: () =>
      `<div class="cd-android-gesturebar" data-ue-chrome="true" style="position:absolute;left:50%;bottom:8px;transform:translateX(-50%);width:108px;height:4px;border-radius:9999px;background:currentColor;opacity:0.35;pointer-events:none;" aria-hidden="true"></div>`,
  },
  {
    tag: 'ag-miniprogram-frame',
    className: 'cd-frame cd-miniprogram-frame',
    defaultW: 375,
    defaultH: 812,
    platform: 'miniprogram',
    radius: 38,
    chromeBefore: (attrs) => {
      const title = escapeHtml(attrs['title'] ?? 'MiniProgram');
      return (
        `<div class="cd-mp-header" data-ue-chrome="true" style="position:relative;padding-top:44px;height:88px;display:flex;align-items:center;justify-content:center;font:600 17px/44px -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;">` +
        `<span style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${title}</span>` +
        `<div class="cd-mp-capsule" data-role="miniprogram-capsule" style="position:absolute;top:50px;right:7px;width:87px;height:32px;border-radius:16px;border:1px solid rgba(0,0,0,0.12);background:rgba(255,255,255,0.72);display:flex;align-items:center;justify-content:space-evenly;font-size:13px;pointer-events:none;" aria-label="MiniProgram Capsule"><span>•••</span><span style="width:1px;height:16px;background:rgba(0,0,0,0.16);"></span><span>◎</span></div>` +
        `</div>`
      );
    },
    chromeAfter: () =>
      `<div class="cd-mp-home-indicator" data-ue-chrome="true" style="position:absolute;left:50%;bottom:8px;transform:translateX(-50%);width:134px;height:5px;border-radius:9999px;background:currentColor;opacity:0.32;pointer-events:none;" aria-hidden="true"></div>`,
  },
  {
    tag: 'ag-web-shell',
    className: 'cd-frame cd-web-shell',
    defaultW: 1440,
    defaultH: 900,
    platform: 'web',
    radius: 0,
    chromeBefore: () => '',
    chromeAfter: () => '',
  },
  {
    tag: 'ag-window-frame',
    className: 'cd-frame cd-window-frame',
    defaultW: 1280,
    defaultH: 800,
    platform: 'web',
    radius: 12,
    chromeBefore: (attrs) => {
      const title = escapeHtml(attrs['title'] ?? 'Window');
      return (
        `<div class="cd-window-bar" data-ue-chrome="true" style="height:36px;padding:0 14px;display:flex;align-items:center;gap:8px;border-bottom:1px solid rgba(0,0,0,0.08);background:rgba(245,245,247,0.92);font:500 12px/1 -apple-system,BlinkMacSystemFont,sans-serif;">` +
        `<span style="width:12px;height:12px;border-radius:9999px;background:#FF5F56;display:inline-block;"></span>` +
        `<span style="width:12px;height:12px;border-radius:9999px;background:#FFBD2E;display:inline-block;"></span>` +
        `<span style="width:12px;height:12px;border-radius:9999px;background:#27C93F;display:inline-block;"></span>` +
        `<span style="margin-left:8px;opacity:0.75;">${title}</span>` +
        `</div>`
      );
    },
    chromeAfter: () => '',
  },
  {
    tag: 'ag-deck-stage',
    className: 'cd-frame cd-deck-stage',
    defaultW: 1280,
    defaultH: 720,
    platform: 'deck',
    radius: 0,
    chromeBefore: () => '',
    chromeAfter: () => '',
  },
  {
    tag: 'ag-doc-page',
    className: 'cd-frame cd-doc-page',
    defaultW: 794,
    defaultH: 1123,
    platform: 'doc',
    radius: 0,
    chromeBefore: () => '',
    chromeAfter: () => '',
  },
];

function flattenSimpleStarterTags(html: string): string {
  let out = html;

  // <ag-image-slot ...> -> semantic <figure>
  out = out.replace(
    /<ag-image-slot\b([^>]*)>([\s\S]*?)<\/ag-image-slot>/gi,
    (_m, rawAttrs: string, inner: string) => {
      const attrs = parseAttributes(rawAttrs);
      const ratio = attrs['ratio'] ?? attrs['aspect'] ?? '16/9';
      const alt = escapeHtml(attrs['alt'] ?? attrs['label'] ?? 'Media placeholder');
      const src = attrs['src'];
      const extraAttrs = formatAttrs(attrs, ['ratio', 'aspect', 'src', 'alt', 'label', 'style']);
      const style = `position:relative;aspect-ratio:${escapeHtml(ratio)};overflow:hidden;border-radius:12px;background:#E5E5EA;display:grid;place-items:center;${attrs['style'] ?? ''}`;
      const body = src
        ? `<img src="${escapeHtml(src)}" alt="${alt}" style="width:100%;height:100%;object-fit:cover;display:block;"/>`
        : inner.trim() || `<figcaption style="font-size:12px;opacity:0.65;">${alt}</figcaption>`;
      return `<figure class="cd-image-slot" data-agy-starter="ag-image-slot" style="${escapeHtml(style)}"${extraAttrs ? ` ${extraAttrs}` : ''}>${body}</figure>`;
    },
  );
  out = out.replace(/<ag-image-slot\b([^>]*)\/>/gi, (_m, rawAttrs: string) => {
    const attrs = parseAttributes(rawAttrs);
    const ratio = attrs['ratio'] ?? attrs['aspect'] ?? '16/9';
    const alt = escapeHtml(attrs['alt'] ?? attrs['label'] ?? 'Media placeholder');
    const extraAttrs = formatAttrs(attrs, ['ratio', 'aspect', 'alt', 'label', 'style']);
    const style = `position:relative;aspect-ratio:${escapeHtml(ratio)};overflow:hidden;border-radius:12px;background:#E5E5EA;display:grid;place-items:center;${attrs['style'] ?? ''}`;
    return `<figure class="cd-image-slot" data-agy-starter="ag-image-slot" style="${escapeHtml(style)}"${extraAttrs ? ` ${extraAttrs}` : ''}><figcaption style="font-size:12px;opacity:0.65;">${alt}</figcaption></figure>`;
  });

  // <ag-ios-navbar>, <ag-ios-tabbar>, <ag-ios-sheet>, <ag-flow-canvas>, <ag-flow-cell>, <ag-tweaks-panel>
  const simpleMap: Array<[string, string, string]> = [
    ['ag-ios-navbar', 'header', 'cd-ios-navbar'],
    ['ag-ios-tabbar', 'nav', 'cd-ios-tabbar'],
    ['ag-ios-sheet', 'aside', 'cd-ios-sheet'],
    ['ag-flow-canvas', 'div', 'cd-flow-canvas'],
    ['ag-flow-cell', 'div', 'cd-flow-cell'],
    ['ag-tweaks-panel', 'aside', 'cd-tweaks-panel'],
  ];

  for (const [agTag, semanticTag, cls] of simpleMap) {
    const pairRe = new RegExp(`<${agTag}\\b([^>]*)>([\\s\\S]*?)<\\/${agTag}>`, 'gi');
    out = out.replace(pairRe, (_m, rawAttrs: string, inner: string) => {
      const attrs = parseAttributes(rawAttrs);
      const existingClass = attrs['class'] ? `${cls} ${attrs['class']}` : cls;
      const extraAttrs = formatAttrs(attrs, ['class']);
      return `<${semanticTag} class="${escapeHtml(existingClass)}" data-agy-starter="${agTag}"${extraAttrs ? ` ${extraAttrs}` : ''}>${inner}</${semanticTag}>`;
    });
    const selfRe = new RegExp(`<${agTag}\\b([^>]*)\\/>`, 'gi');
    out = out.replace(selfRe, (_m, rawAttrs: string) => {
      const attrs = parseAttributes(rawAttrs);
      const existingClass = attrs['class'] ? `${cls} ${attrs['class']}` : cls;
      const extraAttrs = formatAttrs(attrs, ['class']);
      return `<${semanticTag} class="${escapeHtml(existingClass)}" data-agy-starter="${agTag}"${extraAttrs ? ` ${extraAttrs}` : ''}></${semanticTag}>`;
    });
  }

  return out;
}

/**
 * Compiles AGY Design `<ag-*>` Shadow DOM starter elements into clean Light-DOM
 * semantic HTML+CSS so any browser, coding agent, or Claude Design can immediately
 * render & edit every artboard with zero custom-element runtime dependency.
 */
export function flattenAgyStartersToSemanticHtml(
  html: string,
  meta?: { label?: string; screenIndex?: number; platform?: string },
): string {
  let out = html;

  // 1. Unwrap @layer directives inside <style> blocks
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs: string, css: string) => {
    return `<style${attrs}>${unwrapCssLayers(css)}</style>`;
  });

  const screenLabel = formatScreenLabel(meta?.screenIndex, meta?.label);
  let stampedScreenLabel = false;

  // 2. Flatten primary frame/stage starters
  for (const spec of STARTER_SPECS) {
    const re = new RegExp(`<${spec.tag}\\b([^>]*)>([\\s\\S]*?)<\\/${spec.tag}>`, 'gi');
    out = out.replace(re, (_m, rawAttrs: string, inner: string) => {
      const attrs = parseAttributes(rawAttrs);
      const dims =
        spec.tag === 'ag-ios-frame'
          ? resolveIosPresetDimensions(attrs['preset'])
          : spec.tag === 'ag-android-frame'
            ? resolveAndroidPresetDimensions(attrs['preset'])
            : {
                w: Number(attrs['width'] ?? spec.defaultW) || spec.defaultW,
                h: Number(attrs['height'] ?? spec.defaultH) || spec.defaultH,
              };
      const surfaceMode = attrs['surface-mode'] ?? attrs['data-surface-mode'] ?? 'light';
      const platform = attrs['data-platform'] ?? meta?.platform ?? spec.platform;
      const existingClass = attrs['class'] ? `${spec.className} ${attrs['class']}` : spec.className;
      const baseStyle =
        `position:relative;width:${dims.w}px;min-height:${dims.h}px;` +
        (spec.radius > 0 ? `border-radius:${spec.radius}px;overflow:hidden;` : '') +
        `${attrs['style'] ?? ''}`;
      const labelAttr = attrs['data-screen-label'] ?? screenLabel;
      stampedScreenLabel = true;

      const extraAttrs = formatAttrs(attrs, [
        'class',
        'style',
        'data-platform',
        'data-surface-mode',
        'data-screen-label',
        'surface-mode',
      ]);

      // Stamp 1-indexed labels on deck slides when flattening <ag-deck-stage>
      let processedInner = inner;
      if (spec.tag === 'ag-deck-stage') {
        let slideIdx = 0;
        processedInner = processedInner.replace(/<section\b([^>]*)>/gi, (full, secAttrs: string) => {
          slideIdx++;
          if (/data-screen-label=/i.test(secAttrs)) return full;
          return `<section${secAttrs} data-screen-label="${escapeHtml(formatScreenLabel(slideIdx, `Slide ${slideIdx}`))}">`;
        });
      }

      return (
        `<div class="${escapeHtml(existingClass)}" data-agy-starter="${spec.tag}" ` +
        `data-platform="${escapeHtml(platform)}" data-surface-mode="${escapeHtml(surfaceMode)}" ` +
        `data-screen-label="${escapeHtml(labelAttr)}" style="${escapeHtml(baseStyle)}"` +
        `${extraAttrs ? ` ${extraAttrs}` : ''}>` +
        `${spec.chromeBefore(attrs)}` +
        `<div class="cd-frame-content" style="position:relative;min-height:100%;">${processedInner}</div>` +
        `${spec.chromeAfter(attrs)}` +
        `</div>`
      );
    });
  }

  // 3. Flatten secondary starters (<ag-image-slot>, <ag-ios-navbar>, <ag-ios-tabbar>, etc.)
  out = flattenSimpleStarterTags(out);

  // 4. Ensure top-level element has 1-indexed data-screen-label even when no <ag-*-frame> was used
  if (!stampedScreenLabel && !/data-screen-label=/i.test(out)) {
    if (/<body\b[^>]*>/i.test(out)) {
      out = out.replace(/<body\b([^>]*)>/i, `<body$1 data-screen-label="${escapeHtml(screenLabel)}">`);
    } else if (/^(\s*<[a-zA-Z][a-zA-Z0-9-]*\b)([^>]*>)/.test(out)) {
      out = out.replace(/^(\s*<[a-zA-Z][a-zA-Z0-9-]*\b)([^>]*>)/, `$1 data-screen-label="${escapeHtml(screenLabel)}"$2`);
    }
  }

  return out;
}

/** Backwards-compatible alias for `flattenAgyStartersToSemanticHtml`. */
export const flattenAgyStartersForClaude = flattenAgyStartersToSemanticHtml;

interface NormalizedTweakControl {
  key: string;
  label: string;
  type: 'color' | 'number' | 'select' | 'boolean' | 'text';
  value: string | number | boolean;
  cssVar?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

function normalizeTweaksDoc(tweaksDoc: unknown): NormalizedTweakControl[] {
  const out: NormalizedTweakControl[] = [];
  if (!tweaksDoc || typeof tweaksDoc !== 'object') {
    return [
      { key: 'accentColor', label: 'Accent Color', type: 'color', value: '#0071E3', cssVar: '--accent' },
      { key: 'surfaceMode', label: 'Surface Mode', type: 'select', value: 'light', options: ['light', 'dark'] },
    ];
  }

  const rec = tweaksDoc as Record<string, unknown>;
  const valuesMap = (rec['values'] && typeof rec['values'] === 'object' ? rec['values'] : {}) as Record<
    string,
    unknown
  >;
  const controlsRaw = Array.isArray(rec['controls'])
    ? rec['controls']
    : Array.isArray(rec['tweaks'])
      ? rec['tweaks']
      : null;

  if (controlsRaw) {
    for (const item of controlsRaw) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const key = String(c['key'] ?? c['id'] ?? '').trim();
      if (!key) continue;
      const rawVal = valuesMap[key] ?? c['value'] ?? c['default'] ?? '';
      const rawType = String(c['type'] ?? '').toLowerCase();
      const type: NormalizedTweakControl['type'] =
        rawType === 'color'
          ? 'color'
          : rawType === 'number' || rawType === 'range' || typeof rawVal === 'number'
            ? 'number'
            : rawType === 'boolean' || rawType === 'toggle' || typeof rawVal === 'boolean'
              ? 'boolean'
              : rawType === 'select' || Array.isArray(c['options'])
                ? 'select'
                : 'text';
      const cssVar = typeof c['cssVar'] === 'string' ? c['cssVar'] : typeof c['var'] === 'string' ? c['var'] : undefined;
      out.push({
        key,
        label: String(c['label'] ?? key),
        type,
        value:
          typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean'
            ? rawVal
            : String(rawVal ?? ''),
        cssVar,
        unit: typeof c['unit'] === 'string' ? c['unit'] : undefined,
        min: typeof c['min'] === 'number' ? c['min'] : undefined,
        max: typeof c['max'] === 'number' ? c['max'] : undefined,
        step: typeof c['step'] === 'number' ? c['step'] : undefined,
        options: Array.isArray(c['options']) ? c['options'].map((o) => String(o)) : undefined,
      });
    }
  } else {
    for (const [k, v] of Object.entries(rec)) {
      if (k.startsWith('$') || k === 'schemaVersion' || k === 'rev' || k === 'updatedAt') continue;
      if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
      const type: NormalizedTweakControl['type'] =
        typeof v === 'boolean'
          ? 'boolean'
          : typeof v === 'number'
            ? 'number'
            : /^#[0-9a-fA-F]{3,8}$/.test(v)
              ? 'color'
              : 'text';
      out.push({ key: k, label: k, type, value: v });
    }
  }

  return out.length > 0
    ? out
    : [
        { key: 'accentColor', label: 'Accent Color', type: 'color', value: '#0071E3', cssVar: '--accent' },
        { key: 'surfaceMode', label: 'Surface Mode', type: 'select', value: 'light', options: ['light', 'dark'] },
      ];
}

/**
 * Transpiles AGY `.design/tweaks.json` into Claude Design's verified Tweaks runtime protocol:
 * - Strictly ONE valid double-quoted JSON block inside `/*EDITMODE-BEGIN*\/.../*EDITMODE-END*\/`
 * - Registers `window.addEventListener('message', ...)` STRICTLY BEFORE posting `__edit_mode_available`
 * - Handles `__activate_edit_mode`, `__deactivate_edit_mode`, and emits `__edit_mode_set_keys`
 */
export function transpileTweaksToClaudeEditMode(tweaksDoc: unknown): string {
  const controls = normalizeTweaksDoc(tweaksDoc);
  const defaultsObj: Record<string, string | number | boolean> = {};
  const metaList: Array<{ key: string; label: string; type: string; cssVar?: string; unit?: string; min?: number; max?: number; step?: number; options?: string[] }> = [];

  for (const c of controls) {
    defaultsObj[c.key] = c.value;
    metaList.push({
      key: c.key,
      label: c.label,
      type: c.type,
      ...(c.cssVar ? { cssVar: c.cssVar } : {}),
      ...(c.unit ? { unit: c.unit } : {}),
      ...(typeof c.min === 'number' ? { min: c.min } : {}),
      ...(typeof c.max === 'number' ? { max: c.max } : {}),
      ...(typeof c.step === 'number' ? { step: c.step } : {}),
      ...(c.options ? { options: c.options } : {}),
    });
  }

  const defaultsJson = JSON.stringify(defaultsObj, null, 2);
  const metaJson = JSON.stringify(metaList);

  return [
    `<aside id="cd-tweaks-panel" hidden style="position:fixed;right:16px;bottom:16px;z-index:9999;width:272px;background:#1c1c1e;color:#f5f5f7;border:1px solid rgba(255,255,255,0.16);border-radius:14px;padding:14px;font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 16px 40px rgba(0,0,0,0.35);">`,
    `  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;"><strong>Tweaks</strong><button id="cd-tweaks-close" type="button" style="background:transparent;border:0;color:inherit;cursor:pointer;font-size:15px;">×</button></div>`,
    `  <div id="cd-tweaks-fields" style="display:flex;flex-direction:column;gap:10px;"></div>`,
    `</aside>`,
    `<script>`,
    `(function () {`,
    `  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/`,
    defaultsJson,
    `/*EDITMODE-END*/;`,
    `  const TWEAK_META = ${metaJson};`,
    `  const state = Object.assign({}, TWEAK_DEFAULTS);`,
    `  const panel = document.getElementById('cd-tweaks-panel');`,
    `  const fieldsEl = document.getElementById('cd-tweaks-fields');`,
    `  function applyTweak(key, value) {`,
    `    state[key] = value;`,
    `    const meta = TWEAK_META.find(function (m) { return m.key === key; });`,
    `    if (meta && meta.cssVar) {`,
    `      const raw = typeof value === 'number' && meta.unit ? String(value) + meta.unit : String(value);`,
    `      document.documentElement.style.setProperty(meta.cssVar, raw);`,
    `    }`,
    `    if (key === 'surfaceMode' || key === 'theme') {`,
    `      document.documentElement.setAttribute('data-surface-mode', String(value));`,
    `      document.querySelectorAll('[data-surface-mode]').forEach(function (el) { el.setAttribute('data-surface-mode', String(value)); });`,
    `    }`,
    `  }`,
    `  function renderFields() {`,
    `    if (!fieldsEl) return;`,
    `    fieldsEl.textContent = '';`,
    `    TWEAK_META.forEach(function (m) {`,
    `      const row = document.createElement('label');`,
    `      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';`,
    `      const span = document.createElement('span');`,
    `      span.textContent = m.label;`,
    `      row.appendChild(span);`,
    `      let input;`,
    `      if (m.type === 'select' && Array.isArray(m.options)) {`,
    `        input = document.createElement('select');`,
    `        m.options.forEach(function (opt) {`,
    `          const o = document.createElement('option');`,
    `          o.value = opt; o.textContent = opt;`,
    `          if (String(state[m.key]) === opt) o.selected = true;`,
    `          input.appendChild(o);`,
    `        });`,
    `      } else {`,
    `        input = document.createElement('input');`,
    `        input.type = m.type === 'boolean' ? 'checkbox' : m.type === 'color' ? 'color' : m.type === 'number' ? 'range' : 'text';`,
    `        if (m.type === 'boolean') input.checked = Boolean(state[m.key]);`,
    `        else input.value = String(state[m.key]);`,
    `        if (typeof m.min === 'number') input.min = String(m.min);`,
    `        if (typeof m.max === 'number') input.max = String(m.max);`,
    `        if (typeof m.step === 'number') input.step = String(m.step);`,
    `      }`,
    `      input.addEventListener('input', function () {`,
    `        const next = m.type === 'boolean' ? input.checked : m.type === 'number' ? Number(input.value) : input.value;`,
    `        applyTweak(m.key, next);`,
    `        const edits = {}; edits[m.key] = next;`,
    `        window.parent.postMessage({ type: '__edit_mode_set_keys', edits: edits }, '*');`,
    `      });`,
    `      row.appendChild(input);`,
    `      fieldsEl.appendChild(row);`,
    `    });`,
    `  }`,
    `  Object.keys(state).forEach(function (k) { applyTweak(k, state[k]); });`,
    `  renderFields();`,
    `  // Register message listener first, then announce edit mode availability`,
    `  window.addEventListener('message', function (ev) {`,
    `    const msg = ev && ev.data;`,
    `    if (!msg || typeof msg !== 'object') return;`,
    `    if (msg.type === '__activate_edit_mode' && panel) panel.hidden = false;`,
    `    if (msg.type === '__deactivate_edit_mode' && panel) panel.hidden = true;`,
    `  });`,
    `  const closeBtn = document.getElementById('cd-tweaks-close');`,
    `  if (closeBtn && panel) closeBtn.addEventListener('click', function () { panel.hidden = true; });`,
    `  window.parent.postMessage({ type: '__edit_mode_available' }, '*');`,
    `})();`,
    `</script>`,
  ].join('\n');
}

/**
 * Prepends the idempotent round-trip provenance header comment and stamps
 * `data-agy-sync-id` + `data-agy-source-sha` onto the board root element.
 */
export function stampClaudeRoundTripHeader(
  html: string,
  info: {
    boardId: string;
    syncId: string;
    rev: number;
    sha256: string;
    platform?: string;
    w?: number;
    h?: number;
    pageId?: string;
    pageName?: string;
  },
): string {
  const cleanHtml = html.replace(/^\s*<!--\s*agy-design:sync\b[^>]*-->\s*/i, '');
  const extras = [
    info.platform ? `platform=${info.platform}` : '',
    typeof info.w === 'number' ? `w=${info.w}` : '',
    typeof info.h === 'number' ? `h=${info.h}` : '',
    info.pageId ? `page=${info.pageId}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const headerComment = `<!-- agy-design:sync v=1 board=${info.boardId} uid=${info.syncId} rev=${info.rev} sha256=${info.sha256}${extras ? ` ${extras}` : ''} -->`;

  const pageAttrs =
    (info.pageId ? ` data-page-id="${escapeHtml(info.pageId)}"` : '') +
    (info.pageName ? ` data-page="${escapeHtml(info.pageName)}"` : '');

  const stampAttrOnTag = (input: string): string => {
    const injectIntoTag = (openTag: string): string => {
      let next = openTag.replace(/\s+data-agy-sync-id=["'][^"']*["']/gi, '');
      next = next.replace(/\s+data-agy-source-sha=["'][^"']*["']/gi, '');
      next = next.replace(/\s+data-agy-board=["'][^"']*["']/gi, '');
      if (info.pageId) next = next.replace(/\s+data-page-id=["'][^"']*["']/gi, '');
      if (info.pageName) next = next.replace(/\s+data-page=["'][^"']*["']/gi, '');
      return next.replace(
        />$/,
        ` data-agy-sync-id="${escapeHtml(info.syncId)}" data-agy-board="${escapeHtml(info.boardId)}" data-agy-source-sha="${escapeHtml(info.sha256)}"${pageAttrs}>`,
      );
    };

    if (/<div\b[^>]*data-agy-starter=/i.test(input)) {
      return input.replace(/<div\b[^>]*data-agy-starter=[^>]*>/i, (m) => injectIntoTag(m));
    }
    if (/<body\b[^>]*>/i.test(input)) {
      return input.replace(/<body\b[^>]*>/i, (m) => injectIntoTag(m));
    }
    if (/<(?:section|main|article|div)\b[^>]*>/i.test(input)) {
      return input.replace(/<(?:section|main|article|div)\b[^>]*>/i, (m) => injectIntoTag(m));
    }
    return `<div data-agy-sync-id="${escapeHtml(info.syncId)}" data-agy-board="${escapeHtml(info.boardId)}" data-agy-source-sha="${escapeHtml(info.sha256)}"${pageAttrs}>${input}</div>`;
  };

  return `${headerComment}\n${stampAttrOnTag(cleanHtml)}`;
}

function updateClaudeSyncMap(
  workspaceRoot: string,
  format: string,
  outputPath: string,
  boardLedger: Record<string, { syncId: string; sha256: string; exportedAt: string; format: string }>,
): void {
  const syncMapPath = join(workspaceRoot, '.design', 'sync-map.json');
  mkdirSync(dirname(syncMapPath), { recursive: true });
  const existing = existsSync(syncMapPath) ? readJsonSafe(syncMapPath) : {};
  const existingFigma =
    existing['figma'] && typeof existing['figma'] === 'object'
      ? (existing['figma'] as Record<string, unknown>)
      : { nodes: {} };
  const existingClaude =
    existing['claude'] && typeof existing['claude'] === 'object'
      ? (existing['claude'] as Record<string, unknown>)
      : {};
  const prevBoards =
    existingClaude['boards'] && typeof existingClaude['boards'] === 'object'
      ? (existingClaude['boards'] as Record<string, unknown>)
      : {};

  const mergedBoards: Record<string, unknown> = { ...prevBoards };
  for (const [k, v] of Object.entries(boardLedger)) {
    mergedBoards[k] = v;
  }
  const sortedBoards: Record<string, unknown> = {};
  for (const k of Object.keys(mergedBoards).sort()) {
    sortedBoards[k] = mergedBoards[k];
  }

  const nextDoc: Record<string, unknown> = {
    ...existing,
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    figma: existingFigma,
    claude: {
      lastExportFormat: format,
      lastExportPath: relative(workspaceRoot, outputPath).replaceAll('\\', '/'),
      boards: sortedBoards,
    },
  };

  const tmp = `${syncMapPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(nextDoc, null, 2)}\n`, 'utf8');
  renameSync(tmp, syncMapPath);
}

function extractBodyAndStyles(html: string): { styles: string; body: string } {
  const styles: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = styleRe.exec(html)) !== null) {
    if (m[1]?.trim()) styles.push(unwrapCssLayers(m[1]));
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const bodyRaw = bodyMatch?.[1] ?? html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  return {
    styles: styles.join('\n'),
    body: bodyRaw.trim(),
  };
}

function collectReferencedLocalAssets(
  htmlList: readonly string[],
  workspaceRoot: string,
): Array<{ relOutPath: string; absPath: string }> {
  const seen = new Set<string>();
  const collected: Array<{ relOutPath: string; absPath: string }> = [];
  const designDir = join(workspaceRoot, '.design');
  const refRe = /(?:src|href)=["']([^"']+)["']/gi;

  for (const html of htmlList) {
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(html)) !== null) {
      const ref = (m[1] ?? '').split('?')[0]?.split('#')[0]?.trim() ?? '';
      if (!ref || ref.startsWith('data:') || ref.startsWith('blob:') || /^https?:\/\//i.test(ref) || ref.startsWith('#')) {
        continue;
      }
      const candidates = [
        resolve(designDir, ref),
        resolve(workspaceRoot, ref),
        resolve(join(designDir, 'boards'), ref),
      ];
      for (const absPath of candidates) {
        const rel = relative(workspaceRoot, absPath);
        if (rel.startsWith('..') || !existsSync(absPath) || !statSync(absPath).isFile()) continue;
        if (seen.has(absPath)) break;
        seen.add(absPath);
        const ext = extname(absPath).toLowerCase() || '.bin';
        const hash = createHash('sha256').update(readFileSync(absPath)).digest('hex').slice(0, 12);
        collected.push({ relOutPath: `assets/asset-${hash}${ext}`, absPath });
        break;
      }
    }
  }

  return collected;
}

function buildClaudeImportPrompt(
  projectName: string,
  boards: ReadonlyArray<{
    id: string;
    syncId: string;
    title: string;
    platform: string;
    x: number;
    y: number;
    w: number;
    h: number;
    label: string;
    pageName?: string;
  }>,
  flows: readonly HandoffFlowEdge[],
  hasPreviews: boolean,
  pages?: readonly ClaudeExportPage[],
): string {
  const hasPages = Boolean(pages && pages.length > 0);
  const boardRows = boards
    .map((b) =>
      hasPages
        ? `| \`${b.label}\` | ${b.pageName ?? 'Default'} | \`boards/${b.id}.html\` | \`${b.syncId}\` | ${b.platform} | (${b.x}, ${b.y}) · ${b.w}×${b.h} |`
        : `| \`${b.label}\` | \`boards/${b.id}.html\` | \`${b.syncId}\` | ${b.platform} | (${b.x}, ${b.y}) · ${b.w}×${b.h} |`,
    )
    .join('\n');

  const flowRows =
    flows.length > 0
      ? flows
          .map((f) => `- \`${f.fromBoard}\` (${f.triggerUeId ?? 'tap'}) -> \`${f.toBoard ?? f.branches?.[0]?.toBoard ?? 'next'}\``)
          .join('\n')
      : '- No explicit flow edges defined.';

  const pagesBlock = hasPages
    ? [
        `## Pages (${pages!.length})`,
        ...pages!.map((p, i) => `${i + 1}. **${p.name}** (\`${p.id}\`)`),
        ``,
      ]
    : [];

  return [
    `# Claude Design Import Brief — ${projectName}`,
    ``,
    `## Instructions`,
    `1. Read \`design-system/tokens.css\`, \`design-system/DESIGN.md\`, and every \`boards/*.html\` file **first** as exact code truth.`,
    hasPreviews
      ? `2. Use \`previews/*.png\` as visual verification ground truth after reading the HTML/CSS.`
      : `2. Reconstruct directly from the flattened HTML/CSS boards and resolved tokens.`,
    `3. Preserve exact CSS custom properties, typography scale, spacing rhythm, and contrast ratios — do not substitute generic default palettes.`,
    `4. Keep \`data-agy-sync-id\`, \`data-ue-id\`, \`data-screen-label\`, \`data-page-id\`, \`data-page\`, and the top \`<!-- agy-design:sync ... -->\` comment intact so future re-imports back into AGY Design diff cleanly without duplicating boards or losing page organization.`,
    `5. Expose tweakable parameters from \`tweaks/tweaks.json\` via Claude Design's \`/*EDITMODE-BEGIN*/\` Tweaks protocol.`,
    ``,
    ...pagesBlock,
    `## Artboards (1-Indexed)`,
    hasPages
      ? `| Screen Label | Page | File | Sync ID | Platform | Geometry |`
      : `| Screen Label | File | Sync ID | Platform | Geometry |`,
    hasPages
      ? `| :--- | :--- | :--- | :--- | :--- | :--- |`
      : `| :--- | :--- | :--- | :--- | :--- |`,
    boardRows,
    ``,
    `## Interactive Navigation Flows`,
    flowRows,
    ``,
  ].join('\n');
}

function buildDesignSystemSpecimens(
  projectName: string,
  tokensCss: string,
  tokensJson: Record<string, unknown>,
  workspaceRoot: string,
): Record<string, string> {
  const cleanTokensCss = unwrapCssLayers(tokensCss || ':root { --bg: #FFFFFF; --ink: #141413; --accent: #0071E3; }');
  const vars = parseCssVariables(cleanTokensCss);

  const colorEntries: Array<[string, string]> = [];
  const spacingEntries: Array<[string, string]> = [];
  for (const [k, v] of vars.entries()) {
    if (/^#[0-9a-fA-F]{3,8}$|^rgba?\(/i.test(v)) colorEntries.push([k, v]);
    else if (/^\d+(?:\.\d+)?px$/i.test(v) && /(space|gap|pad|margin|radius|r-|shape|touch)/i.test(k)) {
      spacingEntries.push([k, v]);
    }
  }
  if (colorEntries.length === 0) {
    colorEntries.push(['--bg-canvas', '#FFFFFF'], ['--bg-subtle', '#F5F5F7'], ['--ink-primary', '#1D1D1F'], ['--accent', '#0071E3']);
  }
  if (spacingEntries.length === 0) {
    spacingEntries.push(['--space-2', '8px'], ['--space-4', '16px'], ['--space-6', '24px'], ['--radius-card', '16px']);
  }

  const shellWrap = (title: string, group: string, body: string): string =>
    `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8"/>\n<title>${escapeHtml(projectName)} — ${escapeHtml(title)}</title>\n` +
    `<style>\n${cleanTokensCss}\nbody{margin:0;padding:32px;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:var(--bg-primary,#FFFFFF);color:var(--label-primary,#141413);}\n` +
    `.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:16px;margin-top:20px;}\n` +
    `.card{border:1px solid rgba(0,0,0,0.1);border-radius:12px;padding:14px;background:var(--bg-surface,#FFFFFF);}\n</style>\n</head>\n` +
    `<body data-ds-group="${escapeHtml(group)}">\n<h1 style="margin:0 0 8px;font-size:24px;">${escapeHtml(title)}</h1>\n<p style="margin:0;opacity:0.65;font-size:13px;">Design System Group: ${escapeHtml(group)}</p>\n${body}\n</body>\n</html>\n`;

  const colorsHtml = shellWrap(
    'Color Palette & Semantic Tokens',
    'Colors',
    `<div class="grid">${colorEntries
      .slice(0, 32)
      .map(
        ([k, v]) =>
          `<div class="card"><div style="height:56px;border-radius:8px;background:${escapeHtml(v)};border:1px solid rgba(0,0,0,0.08);"></div><div style="margin-top:8px;font:600 12px/1.3 ui-monospace,monospace;">${escapeHtml(k)}</div><div style="font-size:12px;opacity:0.7;">${escapeHtml(v)}</div></div>`,
      )
      .join('')}</div>`,
  );

  const typeHtml = shellWrap(
    'Typography Scale & Optical Hierarchy',
    'Type',
    `<div style="display:flex;flex-direction:column;gap:16px;margin-top:24px;">` +
      `<div class="card"><div style="font-size:34px;font-weight:700;line-height:1.2;letter-spacing:-0.02em;">Display Headline 34px · 标题排版</div><code style="font-size:12px;opacity:0.7;">Large Title / Display · 34px / 700</code></div>` +
      `<div class="card"><div style="font-size:22px;font-weight:600;line-height:1.28;">Section Heading 22px · 分节标题</div><code style="font-size:12px;opacity:0.7;">Title 2 · 22px / 600</code></div>` +
      `<div class="card"><div style="font-size:17px;line-height:1.5;">Body copy 17px — Crisp Latin-first mixed typography 中英混排清晰可读 1,240.00</div><code style="font-size:12px;opacity:0.7;">Body · 17px / 400 · tabular-nums</code></div>` +
      `<div class="card"><div style="font-size:13px;line-height:1.4;opacity:0.7;font-variant-numeric:tabular-nums;">Footnote & Metadata 13px · Updated 2026-01-15 · 99.98%</div><code style="font-size:12px;opacity:0.7;">Footnote · 13px / 400</code></div>` +
      `</div>`,
  );

  const spacingHtml = shellWrap(
    'Spacing Rhythm & Concentric Radii',
    'Spacing',
    `<div class="grid">${spacingEntries
      .slice(0, 24)
      .map(
        ([k, v]) =>
          `<div class="card"><div style="font:600 12px/1.3 ui-monospace,monospace;">${escapeHtml(k)}</div><div style="font-size:12px;opacity:0.7;margin:4px 0 10px;">${escapeHtml(v)}</div><div style="height:12px;width:min(100%,${escapeHtml(v)});background:var(--accent,#0071E3);border-radius:4px;"></div></div>`,
      )
      .join('')}</div>`,
  );

  // Pull reusable .design/components/*.html snippets if present
  const compDir = join(workspaceRoot, '.design', 'components');
  const compSnippets: string[] = [];
  if (existsSync(compDir)) {
    for (const f of readdirSync(compDir).filter((x) => x.endsWith('.html')).sort().slice(0, 8)) {
      const raw = readFileSync(join(compDir, f), 'utf8');
      compSnippets.push(`<div class="card"><div style="font:600 12px/1.3 ui-monospace,monospace;margin-bottom:8px;">${escapeHtml(f)}</div><div>${flattenAgyStartersToSemanticHtml(raw)}</div></div>`);
    }
  }
  const componentsBody =
    compSnippets.length > 0
      ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr));">${compSnippets.join('')}</div>`
      : `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));">` +
        `<div class="card"><div style="font-size:12px;opacity:0.7;margin-bottom:10px;">Primary Action</div><button type="button" style="min-height:44px;padding:0 20px;border-radius:9999px;border:0;background:var(--accent,#0071E3);color:#FFFFFF;font:600 15px/1 system-ui,sans-serif;">Save Changes</button></div>` +
        `<div class="card"><div style="font-size:12px;opacity:0.7;margin-bottom:10px;">Input Field</div><input type="text" value="Sample value" aria-label="Sample input" style="width:100%;min-height:44px;padding:0 12px;border-radius:10px;border:1px solid rgba(0,0,0,0.18);font-size:16px;"/></div>` +
        `</div>`;
  const componentsHtml = shellWrap('Core UI Components', 'Components', componentsBody);

  const tokenCount = Object.keys(tokensJson).length + vars.size;
  const brandHtml = shellWrap(
    'Brand Principles & Tone',
    'Brand',
    `<div class="card" style="margin-top:20px;max-width:68ch;line-height:1.6;">` +
      `<h2 style="margin:0 0 8px;font-size:18px;">${escapeHtml(projectName)}</h2>` +
      `<p style="margin:0 0 12px;">Content-first hierarchy, restrained semantic accents, tabular numeric clarity, and zero decorative clutter.</p>` +
      `<div style="font:500 12px/1.4 ui-monospace,monospace;opacity:0.7;">Exported token entries: ${tokenCount}</div>` +
      `</div>`,
  );

  return {
    'specimens/01-colors.html': colorsHtml,
    'specimens/02-typography.html': typeHtml,
    'specimens/03-spacing.html': spacingHtml,
    'specimens/04-components.html': componentsHtml,
    'specimens/05-brand.html': brandHtml,
  };
}

/**
 * Exports an AGY Design workspace to Claude Design in one of 3 practical targets:
 * - `claude-bundle` (alias `claude-design`): ZIP + folder with prompt, DS, flattened boards, tweaks, optional PNG previews
 * - `claude-canvas-html`: single-file offline multi-artboard HTML + /*EDITMODE-BEGIN*\/ Tweaks bridge
 * - `claude-design-system`: 5-group Design System specimens + tokens ZIP/folder
 */
export async function exportToClaudeDesign(
  workspace: LoadedDesignWorkspace,
  opts: ClaudeExportOptions,
): Promise<ClaudeExportResult> {
  const canonicalFormat: 'claude-bundle' | 'claude-canvas-html' | 'claude-design-system' =
    opts.format === 'claude-design' ? 'claude-bundle' : opts.format;

  // Mandatory cloud-upload privacy default: ALWAYS 'block' unless explicitly overridden
  const effectivePrivacyMode: PrivacyMode = opts.privacyMode ?? 'block';
  const customTerms = loadCustomPrivacyTerms(workspace.workspaceRoot);
  const warnings: string[] = [];
  const allPrivacyFindings: PrivacyFinding[] = [];
  let totalRedactions = 0;

  const scrubTextFile = (relLabel: string, content: string): string => {
    const res = scanAndRedactText(content, relLabel, customTerms, effectivePrivacyMode === 'redact');
    if (res.findings.length > 0) {
      allPrivacyFindings.push(...res.findings);
      totalRedactions += res.redactedCount;
    }
    return res.text;
  };

  const enforcePrivacyGate = (): void => {
    if (effectivePrivacyMode === 'block' && allPrivacyFindings.length > 0) {
      const sample = allPrivacyFindings
        .slice(0, 5)
        .map((f) => `${f.ruleId} in ${f.file} (${f.snippet})`)
        .join('; ');
      const err = new Error(
        `ERR_PRIVACY_BLOCKED: Cloud upload to Claude Design blocked (${allPrivacyFindings.length} finding(s)): ${sample}. Remove secrets/PII or pass privacyMode: "redact".`,
      ) as Error & { code?: string };
      err.code = 'ERR_PRIVACY_BLOCKED';
      throw err;
    }
    if (effectivePrivacyMode === 'warn' && allPrivacyFindings.length > 0) {
      warnings.push(
        `Cloud privacy warning (${allPrivacyFindings.length} finding(s) detected): verify no secrets/PII before uploading to Claude Design.`,
      );
    } else if (effectivePrivacyMode === 'redact' && totalRedactions > 0) {
      warnings.push(`Privacy gate redacted ${totalRedactions} sensitive match(es) for cloud upload.`);
    }
  };

  const designDir = join(workspace.workspaceRoot, '.design');
  const exportsDir = opts.outDir ?? join(designDir, 'exports');
  mkdirSync(exportsDir, { recursive: true });
  const slug = slugify(workspace.projectName);
  const nowIso = new Date().toISOString();

  const designMdRaw =
    workspace.designMd ??
    (existsSync(join(designDir, 'DESIGN.md')) ? readFileSync(join(designDir, 'DESIGN.md'), 'utf8') : `# ${workspace.projectName}\n\nDesign system exported from AGY Design.\n`);
  const ueSpecObj =
    workspace.ueSpecJson ??
    (existsSync(join(designDir, 'ue-spec.json')) ? readJsonSafe(join(designDir, 'ue-spec.json')) : undefined);
  const tweaksObj =
    workspace.tweaksDoc ??
    (existsSync(join(designDir, 'tweaks.json')) ? readJsonSafe(join(designDir, 'tweaks.json')) : undefined);

  // Resolve workspace pages for round-trip page preservation
  const workspacePages = Array.isArray(workspace.pages) ? workspace.pages : [];
  const pageNameById = new Map<string, string>(workspacePages.map((p) => [p.id, p.name]));

  // Flatten and stamp every board with round-trip sync headers
  const boardLedger: Record<string, { syncId: string; sha256: string; exportedAt: string; format: string }> = {};
  const processedBoards = workspace.boards.map((b, idx) => {
    const label = formatScreenLabel(idx + 1, b.title);
    const syncId = b.uid ?? b.id;
    const rev = typeof b.rev === 'number' ? b.rev : 1;
    const sha256 = shortSha256(b.html);
    const pageId = b.pageId ?? workspacePages[0]?.id;
    const pageName = pageId ? pageNameById.get(pageId) : undefined;
    const flattened = flattenAgyStartersToSemanticHtml(b.html, {
      label: b.title,
      screenIndex: idx + 1,
      platform: b.platform,
    });
    const stamped = stampClaudeRoundTripHeader(flattened, {
      boardId: b.id,
      syncId,
      rev,
      sha256,
      platform: b.platform,
      w: b.widthPx,
      h: b.heightPx,
      ...(pageId ? { pageId } : {}),
      ...(pageName ? { pageName } : {}),
    });
    const safeHtml = scrubTextFile(`boards/${b.id}.html`, stamped);
    const x = typeof b.x === 'number' ? b.x : idx * (b.widthPx + 80);
    const y = typeof b.y === 'number' ? b.y : 0;

    boardLedger[b.id] = { syncId, sha256, exportedAt: nowIso, format: canonicalFormat };
    return {
      ...b,
      syncId,
      rev,
      sha256,
      label,
      x,
      y,
      pageId,
      pageName,
      html: safeHtml,
    };
  });

  const safeTokensCss = scrubTextFile('design-system/tokens.css', unwrapCssLayers(workspace.tokensCss || ''));
  const safeTokensJson = scrubTextFile(
    'design-system/tokens.json',
    `${JSON.stringify(workspace.tokensJson ?? {}, null, 2)}\n`,
  );
  const safeDesignMd = scrubTextFile('design-system/DESIGN.md', designMdRaw);
  const safeUeSpecJson = ueSpecObj
    ? scrubTextFile('design-system/ue-spec.json', `${JSON.stringify(ueSpecObj, null, 2)}\n`)
    : null;
  const safeTweaksJson = scrubTextFile(
    'tweaks/tweaks.json',
    `${JSON.stringify(tweaksObj ?? {}, null, 2)}\n`,
  );

  // =========================================================================
  // TARGET 2: claude-canvas-html (Single-File Multi-Artboard HTML)
  // =========================================================================
  if (canonicalFormat === 'claude-canvas-html') {
    const outPath = opts.outputPath ?? join(exportsDir, `claude-canvas-${slug}.html`);
    mkdirSync(dirname(outPath), { recursive: true });

    const assetReg = {
      byHash: new Map<string, { id: string; mime: string; base64: string; refCount: number }>(),
      strippedExternalUrls: new Set<string>(),
      warnings: [] as string[],
    };

    const boardSections: string[] = [];
    const scopedStyles: string[] = [];

    for (const b of processedBoards) {
      const inlined = sanitizeAndInlineHtmlFragment(b.html, workspace.workspaceRoot, workspace.workspaceRoot, assetReg);
      const { styles, body } = extractBodyAndStyles(inlined);
      if (styles.trim()) {
        scopedStyles.push(`/* board: ${b.id} */\n${styles}`);
      }
      boardSections.push(
        `<!-- agy-design:sync v=1 board=${b.id} uid=${b.syncId} rev=${b.rev} sha256=${b.sha256} platform=${b.platform} w=${b.widthPx} h=${b.heightPx}${b.pageId ? ` page=${b.pageId}` : ''} -->\n` +
          `<article class="cd-canvas-artboard" data-artboard="${escapeHtml(b.id)}" data-agy-sync-id="${escapeHtml(b.syncId)}" data-agy-board="${escapeHtml(b.id)}" data-agy-source-sha="${escapeHtml(b.sha256)}" data-screen-label="${escapeHtml(b.label)}" data-platform="${escapeHtml(b.platform)}"${b.pageId ? ` data-page-id="${escapeHtml(b.pageId)}"` : ''}${b.pageName ? ` data-page="${escapeHtml(b.pageName)}"` : ''} data-width="${b.widthPx}" data-height="${b.heightPx}" style="width:${b.widthPx}px;min-height:${b.heightPx}px;">` +
          `<header class="cd-board-cap"><span>${escapeHtml(b.label)}${b.pageName ? ` · ${escapeHtml(b.pageName)}` : ''}</span><span>${b.widthPx}×${b.heightPx} · ${escapeHtml(b.platform)}</span></header>` +
          `<div class="cd-board-stage">${body}</div>` +
          `</article>`,
      );
    }

    const tweaksSnippet = scrubTextFile('tweaks-bridge', transpileTweaksToClaudeEditMode(tweaksObj));
    const pagesScriptTag =
      workspacePages.length > 0
        ? `<script type="application/json" id="agy-canvas-pages">${JSON.stringify(workspacePages).replace(/<\//g, '<\\/')}</script>`
        : '';

    const canvasHtmlRaw = [
      `<!DOCTYPE html>`,
      `<html lang="en">`,
      `<head>`,
      `<meta charset="utf-8"/>`,
      `<meta name="viewport" content="width=device-width, initial-scale=1"/>`,
      `<title>${escapeHtml(workspace.projectName)} — Claude Design Canvas</title>`,
      `<style id="agy-design-tokens">\n${safeTokensCss}\n</style>`,
      `<style id="cd-canvas-shell">`,
      `* { box-sizing: border-box; }`,
      `html, body { margin: 0; padding: 0; min-height: 100%; background: #f2f2f7; color: #1d1d1f; font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }`,
      `.cd-canvas-top { position: sticky; top: 0; z-index: 50; height: 48px; padding: 0 20px; display: flex; align-items: center; justify-content: space-between; background: rgba(255,255,255,0.92); border-bottom: 1px solid rgba(0,0,0,0.08); }`,
      `.cd-canvas-world { padding: 32px; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 40px; }`,
      `.cd-canvas-artboard { background: #ffffff; border-radius: 16px; border: 1px solid rgba(0,0,0,0.08); box-shadow: 0 12px 32px rgba(0,0,0,0.06); overflow: hidden; }`,
      `.cd-board-cap { height: 34px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; background: #f7f7f8; border-bottom: 1px solid rgba(0,0,0,0.06); color: #52525b; }`,
      `.cd-board-stage { position: relative; }`,
      `</style>`,
      scopedStyles.length > 0 ? `<style id="cd-board-styles">\n${scopedStyles.join('\n\n')}\n</style>` : '',
      `</head>`,
      `<body>`,
      `<header class="cd-canvas-top"><strong>${escapeHtml(workspace.projectName)}</strong><span style="font-size:12px;opacity:0.7;">${processedBoards.length} artboard(s) · Exported from AGY Design</span></header>`,
      `<main class="cd-canvas-world">`,
      boardSections.join('\n'),
      `</main>`,
      pagesScriptTag,
      tweaksSnippet,
      `</body>`,
      `</html>`,
    ]
      .filter(Boolean)
      .join('\n');

    const finalHtml = scrubTextFile('claude-canvas.html', canvasHtmlRaw);
    enforcePrivacyGate();

    writeFileSync(outPath, finalHtml, 'utf8');
    const bytes = Buffer.byteLength(finalHtml, 'utf8');
    if (bytes > 2 * 1024 * 1024) {
      warnings.push(`Single-file HTML is ${(bytes / (1024 * 1024)).toFixed(2)} MiB (> 2 MiB); consider claude-bundle for large media projects.`);
    }
    updateClaudeSyncMap(workspace.workspaceRoot, canonicalFormat, outPath, boardLedger);

    return {
      outputPath: outPath,
      format: opts.format,
      warnings,
      stats: {
        boards: processedBoards.length,
        bytes,
        inlinedAssets: assetReg.byHash.size,
        strippedExternalUrls: assetReg.strippedExternalUrls.size,
      },
      modeUsed: 'full',
      privacyAudit: {
        mode: effectivePrivacyMode,
        findings: allPrivacyFindings.length,
        redactions: totalRedactions,
      },
    };
  }

  // =========================================================================
  // TARGET 3: claude-design-system (5-Group Design System Specimens + ZIP)
  // =========================================================================
  if (canonicalFormat === 'claude-design-system') {
    const bundleDir =
      opts.outputPath && !opts.outputPath.endsWith('.zip')
        ? opts.outputPath
        : join(exportsDir, `claude-ds-${slug}`);
    const zipPath =
      opts.outputPath && opts.outputPath.endsWith('.zip')
        ? opts.outputPath
        : join(exportsDir, `claude-ds-${slug}.zip`);

    const rawSpecimens = buildDesignSystemSpecimens(
      workspace.projectName,
      safeTokensCss,
      workspace.tokensJson ?? {},
      workspace.workspaceRoot,
    );
    const dsPrompt = scrubTextFile(
      'CLAUDE-DS-PROMPT.md',
      [
        `# Claude Design System Package — ${workspace.projectName}`,
        ``,
        `Use this package in Claude Design's **"Create / Choose design system"** workflow:`,
        `1. Load \`tokens.css\`, \`tokens.json\`, and \`DESIGN.md\` as canonical design tokens.`,
        `2. Register the 5 HTML specimens under Claude Design's 5 canonical groups:`,
        `   - \`specimens/01-colors.html\` -> \`Colors\``,
        `   - \`specimens/02-typography.html\` -> \`Type\``,
        `   - \`specimens/03-spacing.html\` -> \`Spacing\``,
        `   - \`specimens/04-components.html\` -> \`Components\``,
        `   - \`specimens/05-brand.html\` -> \`Brand\``,
        ``,
      ].join('\n'),
    );

    const textFiles: Array<[string, string]> = [
      ['CLAUDE-DS-PROMPT.md', dsPrompt],
      ['tokens.css', safeTokensCss],
      ['tokens.json', safeTokensJson],
      ['DESIGN.md', safeDesignMd],
    ];
    if (safeUeSpecJson) textFiles.push(['ue-spec.json', safeUeSpecJson]);
    for (const [relPath, html] of Object.entries(rawSpecimens)) {
      textFiles.push([relPath, scrubTextFile(relPath, html)]);
    }

    enforcePrivacyGate();

    mkdirSync(bundleDir, { recursive: true });
    const zipEntries: ZipEntryInput[] = [];
    for (const [relPath, content] of textFiles) {
      const target = join(bundleDir, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
      zipEntries.push({ name: relPath, data: content });
    }

    const zipBuf = createZipBuffer(zipEntries);
    mkdirSync(dirname(zipPath), { recursive: true });
    writeFileSync(zipPath, zipBuf);
    updateClaudeSyncMap(workspace.workspaceRoot, canonicalFormat, zipPath, boardLedger);

    return {
      outputPath: zipPath,
      format: opts.format,
      warnings,
      stats: {
        specimens: 5,
        files: textFiles.length,
        bytes: zipBuf.length,
        bundleDir,
      },
      modeUsed: 'full',
      privacyAudit: {
        mode: effectivePrivacyMode,
        findings: allPrivacyFindings.length,
        redactions: totalRedactions,
      },
    };
  }

  // =========================================================================
  // TARGET 1: claude-bundle (Default Self-Contained Claude Handoff Dir + ZIP)
  // =========================================================================
  const bundleDir =
    opts.outputPath && !opts.outputPath.endsWith('.zip')
      ? opts.outputPath
      : join(exportsDir, `claude-design-${slug}`);
  const zipPath =
    opts.outputPath && opts.outputPath.endsWith('.zip')
      ? opts.outputPath
      : join(exportsDir, `claude-design-${slug}.zip`);

  // Optional CDP PNG previews (gracefully skipped when Chromium is unavailable)
  const previewEntries: Array<{ relPath: string; data: Buffer }> = [];
  let modeUsed: 'full' | 'degraded' = 'full';
  if (opts.includePreviews) {
    const chromePath = findChromiumBinary();
    if (chromePath) {
      const cdp = new RawCdpClient({ chromePath, width: 1280, height: 800, deviceScaleFactor: 1 });
      try {
        await cdp.launch();
        for (const b of processedBoards) {
          await cdp.setViewport(Math.min(1600, b.widthPx), Math.min(1600, b.heightPx), 1, false);
          await cdp.setContent(b.html);
          const png = await cdp.screenshot({ format: 'png' });
          previewEntries.push({ relPath: `previews/${b.id}.png`, data: png });
        }
      } catch (err) {
        modeUsed = 'degraded';
        warnings.push(`Chromium preview capture skipped (${String(err)}); code + tokens exported cleanly.`);
      } finally {
        await cdp.close();
      }
    } else {
      modeUsed = 'degraded';
      warnings.push('Chromium not found: exported Claude Design code + token bundle without PNG previews.');
    }
  }

  const promptMd = scrubTextFile(
    'CLAUDE-IMPORT-PROMPT.md',
    buildClaudeImportPrompt(
      workspace.projectName,
      processedBoards.map((b) => ({
        id: b.id,
        syncId: b.syncId,
        title: b.title,
        platform: b.platform,
        x: b.x,
        y: b.y,
        w: b.widthPx,
        h: b.heightPx,
        label: b.label,
        ...(b.pageName ? { pageName: b.pageName } : {}),
      })),
      workspace.flows,
      previewEntries.length > 0,
      workspacePages,
    ),
  );

  const manifestDoc = {
    schemaVersion: 1,
    source: 'agy-design',
    format: canonicalFormat,
    projectName: workspace.projectName,
    exportedAt: nowIso,
    privacyScrubbed: effectivePrivacyMode !== 'warn',
    ...(workspacePages.length > 0 ? { pages: workspacePages } : {}),
    boards: processedBoards.map((b) => ({
      id: b.id,
      syncId: b.syncId,
      label: b.label,
      title: b.title,
      platform: b.platform,
      x: b.x,
      y: b.y,
      w: b.widthPx,
      h: b.heightPx,
      rev: b.rev,
      sha256: b.sha256,
      ...(b.pageId ? { pageId: b.pageId } : {}),
      ...(b.pageName ? { pageName: b.pageName } : {}),
      file: `boards/${b.id}.html`,
      ...(previewEntries.some((p) => p.relPath === `previews/${b.id}.png`) ? { preview: `previews/${b.id}.png` } : {}),
    })),
    flows: workspace.flows,
  };
  const safeManifestJson = scrubTextFile('manifest.json', `${JSON.stringify(manifestDoc, null, 2)}\n`);
  const safeTweaksSnippet = scrubTextFile(
    'tweaks/tweaks-claude-snippet.html',
    transpileTweaksToClaudeEditMode(tweaksObj),
  );

  enforcePrivacyGate();

  const textEntries: Array<[string, string]> = [
    ['CLAUDE-IMPORT-PROMPT.md', promptMd],
    ['manifest.json', safeManifestJson],
    ['design-system/tokens.css', safeTokensCss],
    ['design-system/tokens.json', safeTokensJson],
    ['design-system/DESIGN.md', safeDesignMd],
    ['tweaks/tweaks.json', safeTweaksJson],
    ['tweaks/tweaks-claude-snippet.html', safeTweaksSnippet],
  ];
  if (safeUeSpecJson) textEntries.push(['design-system/ue-spec.json', safeUeSpecJson]);
  for (const b of processedBoards) {
    textEntries.push([`boards/${b.id}.html`, b.html]);
  }

  const localAssets = collectReferencedLocalAssets(
    processedBoards.map((b) => b.html),
    workspace.workspaceRoot,
  );

  mkdirSync(bundleDir, { recursive: true });
  const zipEntries: ZipEntryInput[] = [];

  for (const [relPath, content] of textEntries) {
    const target = join(bundleDir, relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    zipEntries.push({ name: relPath, data: content });
  }

  for (const asset of localAssets) {
    const buf = readFileSync(asset.absPath);
    const target = join(bundleDir, asset.relOutPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, buf);
    zipEntries.push({ name: asset.relOutPath, data: buf });
  }

  for (const prev of previewEntries) {
    const target = join(bundleDir, prev.relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, prev.data);
    zipEntries.push({ name: prev.relPath, data: prev.data });
  }

  const zipBuf = createZipBuffer(zipEntries);
  mkdirSync(dirname(zipPath), { recursive: true });
  writeFileSync(zipPath, zipBuf);
  updateClaudeSyncMap(workspace.workspaceRoot, canonicalFormat, zipPath, boardLedger);

  return {
    outputPath: zipPath,
    format: opts.format,
    warnings,
    stats: {
      boards: processedBoards.length,
      assets: localAssets.length,
      previews: previewEntries.length,
      files: zipEntries.length,
      bytes: zipBuf.length,
      bundleDir,
    },
    modeUsed,
    privacyAudit: {
      mode: effectivePrivacyMode,
      findings: allPrivacyFindings.length,
      redactions: totalRedactions,
    },
  };
}
