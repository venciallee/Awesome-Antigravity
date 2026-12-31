import type { BoardEntry, PackRule, UeIdNodeSummary } from '../types.ts';
import { evaluateContrast, parseCssColor, wcagRelativeLuminance } from './contrast.ts';
import { scanHtmlTags, isVoidTag } from '../storage/html-patcher.ts';
import { motionChecker } from './motion-values.ts';

export interface EvalFinding {
  readonly id: string;
  readonly severity: 'P0' | 'P1' | 'P2';
  readonly boardId: string;
  readonly ueId?: string;
  readonly message: string;
  readonly fixHint?: string;
  readonly layer: 0 | 1 | 3;
  readonly category?: string;
  readonly textScaleCapture?: { file:string; percent:number; sha256:string };
}

export interface StaticProbeMetrics {
  readonly dtar: number | null;
  readonly slopFlags: number;
  readonly ueIdCoverage: number;
  readonly externalUrlCount: number;
}

export interface StaticProbeBoardResult {
  readonly boardId: string;
  readonly findings: readonly EvalFinding[];
  readonly metrics: StaticProbeMetrics;
}

export interface LayoutAndTypographyGuardrailsConfig {
  readonly maxDistinctFontSizes?: number;
  readonly maxFontFamilies?: number;
  readonly maxFocalHeroesPerViewport?: number;
  readonly maxPrimarySolidCtasPerViewport?: number;
  readonly maxBadgesPerCard?: number;
  readonly maxBadgesPerListRow?: number;
  readonly maxNestedBorderedCards?: number;
  readonly maxDataPointsPerListRow?: number;
  readonly minSectionToItemGapRatio?: number;
  readonly forbidGridAutoFlowDense?: boolean;
  readonly minNegativeSpacePct?: {
    readonly editorial?: number;
    readonly mobile?: number;
    readonly saasBento?: number;
    readonly proTelemetry?: number;
  };
  readonly cjkMixedRules?: {
    readonly latinFirstFontStack?: boolean;
    readonly minBodyLineHeight?: number;
    readonly maxSmallTextWeightPx14?: number;
    readonly maxProseMeasureEm?: number;
  };
  readonly tableNumericRules?: {
    readonly align?: string;
    readonly tabularNums?: boolean;
  };
  readonly dynamicTypeScaleResilience?: number;
  readonly maxAxisDriftPx?: number;
  readonly maxContiguousVoidPct?: number;
  readonly minVerticalCoveragePct?: number;
}

export interface EditorialOpenTableRulesConfig {
  readonly forbidHeaderBg?: boolean;
  readonly forbidVerticalBorders?: boolean;
  readonly forbidLastRowBottomBorder?: boolean;
  readonly requireVerticalAlignTop?: boolean;
  readonly flushLeftWithProse?: boolean;
  readonly minColumnGutterPx?: number;
}

export interface TableGuardrailsConfig {
  readonly headerMatchesCellAlignment?: boolean;
  readonly rightAlignNumericColumns?: boolean;
  readonly requireTabularNums?: boolean;
  readonly forbidVerticalCageWithZebra?: boolean;
  readonly requireOpaqueStickySurfaces?: boolean;
  readonly requireSeparateBorderCollapse?: boolean;
  readonly maxDesktopVisibleColumns?: number;
  readonly maxMobileStickyColPct?: number;
  readonly minTouchTargetPx?: number;
  readonly forbidHoverOnlyCriticalActionsOnTouch?: boolean;
  readonly densityRowHeightsPx?: {
    readonly compact?: readonly [number, number];
    readonly default?: readonly [number, number];
    readonly comfortable?: readonly [number, number];
  };
  readonly requireEmptyOrFilterResetAction?: boolean;
  readonly editorialOpenTableRules?: EditorialOpenTableRulesConfig;
}

export interface UeSpecData {
  readonly typography?: {
    readonly scale?: ReadonlyArray<{ readonly name?: string; readonly sizePx?: number }>;
  };
  readonly spacing?: {
    readonly baseUnitPx?: number;
    readonly scalePx?: readonly number[];
  };
  readonly motion?: {
    readonly durationsMs?: Record<string, number>;
    readonly easings?: Record<string, string>;
  };
  readonly layoutAndTypographyGuardrails?: LayoutAndTypographyGuardrailsConfig;
  readonly tableGuardrails?: TableGuardrailsConfig;
}

export interface StaticProbeContext {
  readonly board: BoardEntry;
  readonly html: string;
  readonly rawSource?: string;
  readonly tokensCss?: string;
  readonly tokenValues?: ReadonlySet<string>;
  readonly activeRules?: readonly PackRule[];
  readonly ueSpec?: UeSpecData | null;
  readonly allowEmoji?: boolean;
  readonly isWireframe?: boolean;
}

function extractCssFromHtml(html: string): string {
  const blocks: string[] = [];
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = styleRegex.exec(html)) !== null) {
    if (m[1]) blocks.push(m[1]);
  }
  const inlineRegex = /\bstyle\s*=\s*["']([^"']+)["']/gi;
  while ((m = inlineRegex.exec(html)) !== null) {
    if (m[1]) blocks.push(`inline { ${m[1].trim().replace(/;+$/, '')}; }`);
  }
  return blocks.join('\n');
}

function stripScriptAndStyle(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function checkExternalUrlsAndCsp(boardId: string, html: string): { findings: EvalFinding[]; count: number } {
  const findings: EvalFinding[] = [];
  let count = 0;

  // Check external http(s) references in src, href, @import, url(...)
  // Allow standard SVG/HTML XML namespace URIs (xmlns="http://www.w3.org/...")
  const patterns: Array<{ regex: RegExp; label: string }> = [
    { regex: /<(?:script|img|iframe|video|audio|source)\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi, label: 'external media/script src' },
    { regex: /<link\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi, label: 'external stylesheet/link href' },
    { regex: /@import\s+(?:url\()?["']?(https?:\/\/[^"')\s]+)["']?\)?/gi, label: 'external CSS @import' },
    { regex: /url\(\s*["']?(https?:\/\/[^"')\s]+)["']?\s*\)/gi, label: 'external CSS url()' },
  ];

  const foundUrls = new Set<string>();
  for (const { regex } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = regex.exec(html)) !== null) {
      const url = m[1];
      if (!url) continue;
      if (/^https?:\/\/www\.w3\.org\//i.test(url)) continue;
      foundUrls.add(url);
    }
  }

  count = foundUrls.size;
  if (count > 0) {
    const sample = Array.from(foundUrls).slice(0, 3).join(', ');
    findings.push({
      id: 'L1-CSP-EXT',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: `Found ${count} external HTTP(S) resource reference(s) blocked by Antigravity MCP App default-src 'none' CSP: ${sample}`,
      fixHint: 'Inline local assets as data: URIs, remove CDN links, and rely on pre-bundled starters/tokens.',
    });
  }

  // Block eval / new Function / localStorage / srcdoc
  if (/\beval\s*\(|\bnew\s+Function\s*\(/i.test(html)) {
    findings.push({
      id: 'L1-CSP-EVAL',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: 'Dynamic code execution (eval / new Function) is forbidden under strict CSP.',
      fixHint: 'Replace dynamic eval with declarative HTML/CSS or static JS handlers.',
    });
  }

  if (/\blocalStorage\b|\bsessionStorage\b/.test(html)) {
    findings.push({
      id: 'L1-NO-STORAGE',
      severity: 'P1',
      boardId,
      layer: 0,
      category: 'mcp-app',
      message: 'Browser localStorage/sessionStorage is non-persistent or unavailable inside isolated Antigravity MCP App frames.',
      fixHint: 'Persist state via .design/tweaks.json or MCP app-only server tools (design_app_apply_ops).',
    });
  }

  if (/<iframe\b[^>]*\bsrcdoc\s*=/i.test(html)) {
    findings.push({
      id: 'L1-NO-SRCDOC',
      severity: 'P0',
      boardId,
      layer: 0,
      category: 'csp',
      message: 'Nested <iframe srcdoc> is disallowed under Antigravity MCP App CSP (use Open Shadow DOM isolation).',
      fixHint: 'Remove nested iframe srcdoc and render artboard content directly inside the Shadow DOM host.',
    });
  }

  return { findings, count };
}

function checkUeIdCoverage(boardId: string, html: string): { findings: EvalFinding[]; coverage: number } {
  const findings: EvalFinding[] = [];
  const markup = stripScriptAndStyle(html);

  const idRegex = /\bdata-ue-id\s*=\s*["']([^"']+)["']/gi;
  const seen = new Map<string, number>();
  let m: RegExpExecArray | null;
  while ((m = idRegex.exec(markup)) !== null) {
    const id = m[1];
    if (!id) continue;
    seen.set(id, (seen.get(id) ?? 0) + 1);
  }

  const duplicates = Array.from(seen.entries())
    .filter(([, cnt]) => cnt > 1)
    .map(([id]) => id);
  if (duplicates.length > 0) {
    findings.push({
      id: 'L0-UEID-DUP',
      severity: 'P1',
      boardId,
      ueId: duplicates[0],
      layer: 0,
      category: 'anchoring',
      message: `Duplicate data-ue-id attribute(s) detected: ${duplicates.slice(0, 5).join(', ')}.`,
      fixHint: 'Ensure every data-ue-id is unique within a board so inline comments and surgical patches anchor cleanly.',
    });
  }

  // Interactive + semantic elements should have data-ue-id coverage
  const keyTags = markup.match(/<(?:section|header|main|nav|footer|button|a|form|article)\b[^>]*>/gi) ?? [];
  const taggedKey = keyTags.filter((tag) => /\bdata-ue-id\s*=/.test(tag)).length;
  const coverage = keyTags.length === 0 ? 1 : taggedKey / keyTags.length;

  if (keyTags.length >= 3 && coverage < 0.5) {
    findings.push({
      id: 'L0-UEID-COV',
      severity: 'P2',
      boardId,
      layer: 0,
      category: 'anchoring',
      message: `Low data-ue-id coverage (${Math.round(coverage * 100)}% of key semantic/interactive elements).`,
      fixHint: 'Stamp stable data-ue-id attributes on primary sections, cards, and interactive controls.',
    });
  }

  return { findings, coverage };
}

function computeDtar(
  boardId: string,
  css: string,
  tokenValues?: ReadonlySet<string>,
  isWireframe?: boolean,
): { findings: EvalFinding[]; dtar: number | null } {
  const findings: EvalFinding[] = [];
  if (isWireframe) return { findings, dtar: null };

  const trackedProps = new Set([
    'color',
    'background-color',
    'background',
    'border-color',
    'fill',
    'stroke',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'gap',
    'row-gap',
    'column-gap',
    'border-radius',
    'font-size',
    'font-family',
  ]);

  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const declRegex = /([a-z-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
  let total = 0;
  let bound = 0;
  let variableUses = 0;
  let literalMatches = 0;
  const unmatched = { paint: 0, spacing: 0, radius: 0, type: 0 };
  let m: RegExpExecArray | null;

  while ((m = declRegex.exec(cleaned)) !== null) {
    const prop = m[1]?.toLowerCase().trim();
    const val = m[2]?.trim();
    if (!prop || !val || !trackedProps.has(prop)) continue;
    if (/^(?:inherit|initial|unset|none|auto|transparent|currentcolor|0|0px|100%)$/i.test(val)) continue;

    total += 1;
    const usesVar = /\bvar\(\s*--[a-zA-Z0-9_-]+/.test(val);
    const matchesKnownToken = tokenValues !== undefined && tokenValues.has(val.toLowerCase());
    // Also count 4px/8px grid spacing/radius literals as compliant when no tokenValues set is supplied
    const onSpacingGrid =
      tokenValues === undefined &&
      (prop.startsWith('padding') || prop.startsWith('margin') || prop.includes('gap') || prop === 'border-radius') &&
      /^(?:\d+(?:\.\d+)?px\s*)+$/.test(val) &&
      val
        .split(/\s+/)
        .every((tok) => {
          const n = parseFloat(tok);
          return !Number.isNaN(n) && (n % 4 === 0 || n === 999 || n === 9999);
        });

    if (usesVar || matchesKnownToken || onSpacingGrid) {
      bound += 1;
      if (usesVar) variableUses++;
      else if (matchesKnownToken) literalMatches++;
    } else if (prop.startsWith('font-')) unmatched.type++;
    else if (prop === 'border-radius') unmatched.radius++;
    else if (/^(padding|margin)|gap$/.test(prop)) unmatched.spacing++;
    else unmatched.paint++;
  }

  if (total < 4) return { findings, dtar: null };
  const dtar = Math.round((bound / total) * 1000) / 1000;

  if (tokenValues !== undefined && tokenValues.size > 0 && dtar < 0.9) {
    findings.push({
      id: 'L1-TOK-DTAR',
      severity: dtar < 0.65 ? 'P1' : 'P2',
      boardId,
      layer: 0,
      category: 'tokens',
      message: `Design Token Adherence Rate (DTAR) is ${Math.round(dtar * 100)}% (target >= 90% when tokens are indexed).`,
      fixHint: [
        'Unmatched declarations: ' + Object.entries(unmatched).map(([key,n]) => key+' '+n).join(', ') + '.',
        'Of '+total+', '+variableUses+' use variables and '+literalMatches+' match token values literally.',
        'Neither proves inheritance. Compare the relevant project roles and test a theme change before rebinding.',
      ].join(' '),
    });
  }

  return { findings, dtar };
}

// Count siblings within their actual list, control or conditional panel.
// A button's label must not become a peer of unrelated badges outside it.
function largestBadgeGroup(html: string) {
  const stack: {tag:string; group:{count:number}}[]=[];
  const base={count:0};
  let max=0;
  for(const tag of scanHtmlTags(html)) {
    const {tagName:name,attrs}=tag;
    if(tag.kind==='close'){
      while(stack.length && stack.pop()!.tag!==name) { /* close nested elements */ }
      continue;
    }
    const parent=stack.at(-1)?.group ?? base;
    const role=attrs.get('role')?.toLowerCase();
    const control= /^(button|a|select|summary)$/.test(name) ||
      attrs.has('data-action') || attrs.has('tabindex') || attrs.has('data-flow-to') ||
      /^(button|link|checkbox|radio|switch|tab|option)$/.test(role ?? '');
    const boundary=control || attrs.has('hidden') || /^(main|section|article|li|tr|dialog|template)$/.test(name) ||
      /^(dialog|group|radiogroup|tablist|listitem|tabpanel|row)$/.test(role ?? '');
    const group=boundary ? {count:0} : parent;
    if(!control && !role && /^(span|div|small)$/.test(name) &&
      /\b(?:badge|pill|chip|tag)\b/i.test(attrs.get('class')??'')) max=Math.max(max,++group.count);
    if(!tag.selfClosing&&!isVoidTag(name))stack.push({tag:name,group});
  }
  return max;
}

function checkAntiSlop(
  boardId: string,
  html: string,
  css: string,
  allowEmoji?: boolean,
): { findings: EvalFinding[]; slopFlags: number } {
  const findings: EvalFinding[] = [];
  let slopFlags = 0;

  // Distinct decorative treatments on peer surfaces are a review cue.
  // Multiple stops, palette values and artwork are not evidence by themselves.
  const blocks = parseSimpleCssRuleBlocks(css);
  const surfaces = blocks.filter(b => /(?:^|[.#\s_-])(?:hero|card|panel|tile)(?:$|[.#\s,_-])/i.test(b.selector));
  const gradients = new Set<string>();
  for (const { body } of surfaces) {
    const gradient = /(?:^|;)\s*background(?:-image)?\s*:\s*(linear-gradient\([^;]+)/i.exec(body)?.[1];
    if (gradient) gradients.add(gradient.replace(/\s+/g, '').toLowerCase());
  }
  if (gradients.size >= 2) {
    slopFlags++;
    findings.push({
      id: 'SLOP-GRADIENT-CARD', severity: 'P2', boardId, layer: 0, category: 'anti-slop',
      message: 'Multiple distinct gradients on content surfaces. Check emphasis in the rendered view.',
      fixHint: 'Check the text at both ends of each gradient and whether peer surfaces compete with the main action.',
    });
  }

  if (blocks.some(({body}) =>
    /(?:^|;)\s*border-radius\s*:\s*(?:[6-9]|[1-9]\d)px/i.test(body) &&
    /(?:^|;)\s*border-left(?:-width)?\s*:\s*(?:[3-9]|[1-9]\d)px/i.test(body))) {
    slopFlags++;
    findings.push({
      id: 'SLOP-LEFT-ACCENT', severity: 'P2', boardId, layer: 0, category: 'anti-slop',
      message: 'A rounded surface uses a prominent leading edge.',
      fixHint: 'If the edge communicates status, verify that text or shape conveys the same information without color.',
    });
  }

  // 3. SLOP-EMOJI: raw Unicode emoji in UI chrome when not explicitly opted-in
  if (!allowEmoji) {
    const visibleText = stripScriptAndStyle(html).replace(/<[^>]+>/g, ' ');
    // Count pictographs, not checkmarks, arrows or repeated text symbols.
    const emojiMatches = visibleText.match(/\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu) ?? [];
    if (emojiMatches.length >= 3) {
      slopFlags += 1;
      findings.push({
        id: 'SLOP-EMOJI',
        severity: 'P1',
        boardId,
        layer: 0,
        category: 'anti-slop',
        message: `Found ${emojiMatches.length} raw Unicode emojis in UI content without brand opt-in.`,
        fixHint: 'Replace decorative emojis with crisp inline SVG icons or clean typography.',
      });
    }
  }

  // A single named face without a fallback is fragile on another device.
  const missingFallback = blocks.some(({body}) => {
    const family = /(?:^|;)\s*font-family\s*:\s*([^;]+)/i.exec(body)?.[1]?.trim();
    return family && !/[,()]|^(?:inherit|initial|unset|revert(?:-layer)?|sans-serif|serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|emoji|math|fangsong)$/i.test(family);
  });
  if (missingFallback) {
    slopFlags++;
    findings.push({
      id: 'SLOP-GENERIC-FONT', severity: 'P2', boardId, layer: 0, category: 'typography',
      message: 'A font family has no explicit fallback.',
      fixHint: 'Add a compatible fallback and compare line breaks when the preferred face is unavailable.',
    });
  }

  // Compare passive badges within a group. A toolbar full of toggles
  // and independent tags across unrelated sections are different cases.
  const badgeCount = largestBadgeGroup(html);
  if (badgeCount >= 8) {
    slopFlags++;
    findings.push({
      id: 'SLOP-PILL-OVERLOAD', severity: 'P2', boardId, layer: 0, category: 'anti-slop',
      message: 'Found ' + badgeCount + ' candidate badges in one group.',
      fixHint: 'Verify that the important status remains easy to identify among its peers.',
    });
  }

  // 6. SLOP-LOREM: placeholder filler copy
  const textOnly = stripScriptAndStyle(html).replace(/<[^>]+>/g, ' ');
  if (/\b(?:lorem\s+ipsum|dolor\s+sit\s+amet|john\s+doe|jane\s+doe|insert\s+text\s+here|placeholder\s+text)\b/i.test(textOnly)) {
    slopFlags += 1;
    findings.push({
      id: 'SLOP-LOREM',
      severity: 'P1',
      boardId,
      layer: 0,
      category: 'anti-slop',
      message: 'Filler placeholder copy (Lorem ipsum / John Doe) detected in design output.',
      fixHint: 'Replace dummy copy with realistic, domain-authentic content or explicit structural placeholders.',
    });
  }

  return { findings, slopFlags };
}

function checkDeckCanonicalRules(board: BoardEntry, css: string): EvalFinding[] {
  const findings: EvalFinding[] = [];
  if (board.platform !== 'deck') return findings;

  // Canonical deck resolution is 1280x720 (9525 EMU/px); scale 1.5x if 1920x1080
  const scaleFactor = board.w >= 1800 ? 1.5 : 1.0;
  const minCaptionPx = Math.round(14 * scaleFactor);
  const fontRegex = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px/gi;
  let m: RegExpExecArray | null;
  const tooSmall: number[] = [];

  while ((m = fontRegex.exec(css)) !== null) {
    const px = Number(m[1]);
    if (!Number.isNaN(px) && px > 0 && px < minCaptionPx) {
      tooSmall.push(px);
    }
  }

  if (tooSmall.length > 0) {
    const lowest = Math.min(...tooSmall);
    findings.push({
      id: 'L1-DECK-TYPE-MIN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'typography',
      message: `Slide deck text size ${lowest}px falls below canonical ${board.w}x${board.h} caption floor (${minCaptionPx}px; body target >= ${Math.round(18 * scaleFactor)}px).`,
      fixHint: `Raise slide text sizes to >= ${Math.round(18 * scaleFactor)}px for body and >= ${minCaptionPx}px for captions so PPTX export renders at legible physical pt.`,
    });
  }

  return findings;
}

/**
 * Defense-in-depth platform scoping for Design Pack rules so iOS/Android/MiniProgram
 * rules never false-positive on boards of a different platform in mixed workspaces.
 */
export function isPackRuleApplicableToPlatform(rule: PackRule, platform: string): boolean {
  const p = platform.toLowerCase();
  const explicitPlatforms = Array.isArray((rule as Record<string, unknown>)['platforms'])
    ? ((rule as Record<string, unknown>)['platforms'] as unknown[])
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.toLowerCase())
    : null;
  if (explicitPlatforms && explicitPlatforms.length > 0 && !explicitPlatforms.includes(p)) {
    return false;
  }
  const id = String(rule.id ?? '').toUpperCase();
  if (id.startsWith('IOS-')) return p === 'ios';
  if (id.startsWith('AND-') || id.startsWith('M3-')) return p === 'android';
  if (id.startsWith('MP-')) return p === 'miniprogram';
  return true;
}

// A no-preference media query opts into movement. Exclude only the
// declarations it actually guards when checking for missing fallbacks.
function unguardedMotion(css: string): string {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const query = /@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)\s*\{/gi;
  let result = '';
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = query.exec(source))) {
    let depth = 1;
    let pos = query.lastIndex;
    for (; pos < source.length && depth; pos++) {
      if (source[pos] === '{') depth++;
      if (source[pos] === '}') depth--;
    }
    if (depth) break;
    result += source.slice(start, match.index);
    start = query.lastIndex = pos;
  }
  return result + source.slice(start);
}

function evaluateSinglePackStaticRule(
  boardId: string,
  html: string,
  css: string,
  rule: PackRule,
): EvalFinding | null {
  if ((rule as Record<string, unknown>)['disabled'] === true) return null;
  const check = rule.check;
  if (!check || typeof check !== 'object') return null;

  const checkType = check['type'];
  if (typeof checkType !== 'string' || !checkType.startsWith('static-')) return null;

  const severity = rule.severity === 'P0' || rule.severity === 'P1' || rule.severity === 'P2' ? rule.severity : 'P1';
  const makeFinding = (extra?: string): EvalFinding => ({
    id: rule.id,
    severity,
    boardId,
    layer: 0,
    category: rule.category,
    message: extra ? `${rule.message} (${extra})` : rule.message,
    fixHint: rule.fixHint,
  });

  if (checkType === 'static-css-forbid-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const unlessPattern = check['unlessPattern'];
    try {
      const re = new RegExp(pattern, flags);
      if (re.test(css)) {
        if (typeof unlessPattern === 'string' && new RegExp(unlessPattern, flags).test(css)) {
          return null;
        }
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-css-require-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const whenPattern = check['whenPattern'];
    const checked = rule.id === 'WEB-MOTION-01' || rule.id === 'IOS-MOTION-01' ? unguardedMotion(css) : css;
    try {
      if (typeof whenPattern === 'string' && !new RegExp(whenPattern, flags).test(checked)) {
        return null;
      }
      if (!new RegExp(pattern, flags).test(checked)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-html-forbid-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    try {
      if (new RegExp(pattern, flags).test(html)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-html-require-regex') {
    const pattern = check['pattern'];
    if (typeof pattern !== 'string') return null;
    const flags = typeof check['flags'] === 'string' ? check['flags'] : 'i';
    const whenPattern = check['whenPattern'];
    try {
      if (typeof whenPattern === 'string' && !new RegExp(whenPattern, flags).test(html)) {
        return null;
      }
      if (!new RegExp(pattern, flags).test(html)) {
        return makeFinding();
      }
    } catch {
      return null;
    }
    return null;
  }

  if (checkType === 'static-token-floor') {
    const property = check['property'];
    const minPx = check['minPx'];
    if (typeof property !== 'string' || typeof minPx !== 'number') return null;
    const exemptRegex = typeof check['exemptRegex'] === 'string' ? new RegExp(check['exemptRegex'], 'i') : null;
    const escapedProp = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const propRegex = new RegExp(`${escapedProp}\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)px`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = propRegex.exec(css)) !== null) {
      const val = Number(m[1]);
      if (Number.isNaN(val) || val <= 0 || val >= minPx) continue;
      if (exemptRegex) {
        const contextSlice = css.slice(Math.max(0, m.index - 80), m.index + m[0].length);
        if (exemptRegex.test(contextSlice)) continue;
      }
      return makeFinding(`found ${property}: ${val}px < ${minPx}px`);
    }
    return null;
  }

  return null;
}

/**
 * Fallback static checks for critical platform invariants when Chromium is absent
 * (nested backdrop-filter, raw 100vh, MiniProgram capsule overlap hint, concentric radius).
 */
function checkStaticPlatformHeuristics(
  board: BoardEntry,
  html: string,
  css: string,
  existingIds: ReadonlySet<string>,
): EvalFinding[] {
  const findings: EvalFinding[] = [];

  // Raw 100vh on web/mobile without 100dvh/100svh fallback
  if (
    (board.platform === 'web' || board.platform === 'ios' || board.platform === 'android') &&
    !existingIds.has('WEB-VH-01') &&
    /\b100vh\b/i.test(css) &&
    !/\b100(?:d|s)vh\b/i.test(css)
  ) {
    findings.push({
      id: 'L0-NO-RAW-100VH',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'layout',
      message: 'Raw 100vh detected without 100dvh/100svh fallback (causes mobile browser chrome clipping).',
      fixHint: 'Use 100dvh or 100cqh inside artboard container queries instead of raw 100vh.',
    });
  }

  // Static nested backdrop-filter heuristic (two nested elements both declaring backdrop-filter inline or glass-on-glass classes)
  if (
    board.platform === 'ios' &&
    /<[^>]+backdrop-filter[^>]*>[\s\S]{0,600}<[^>]+backdrop-filter/i.test(html)
  ) {
    findings.push({
      id: 'L0-GLASS-NESTED',
      severity: 'P0',
      boardId: board.id,
      layer: 0,
      category: 'materials',
      message: 'Potential nested backdrop-filter (glass-on-glass) detected in iOS Liquid Glass markup.',
      fixHint: 'Keep Liquid Glass strictly single-plane on floating navigation controls; use opaque surfaces or pure gradient fade behind glass.',
    });
  }

  return findings;
}

function checkUeSpecCompliance(
  board: BoardEntry,
  css: string,
  ueSpec?: UeSpecData | null,
): EvalFinding[] {
  const findings: EvalFinding[] = [];
  if (!ueSpec) return findings;
  // Skip the visual spec sheet itself
  if (board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html')) {
    return findings;
  }

  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const declRegex = /([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/g;

  // 1. SPEC-TYPE-SCALE: font-size literal px not in ue-spec typography.scale[].sizePx (±0.5px)
  const allowedFontSizes = (ueSpec.typography?.scale ?? [])
    .map((s) => s.sizePx)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));

  // 2. SPEC-SPACING-GRID: padding/margin/gap literal px not divisible by baseUnitPx and not in scalePx
  const baseUnitPx =
    typeof ueSpec.spacing?.baseUnitPx === 'number' && ueSpec.spacing.baseUnitPx > 0
      ? ueSpec.spacing.baseUnitPx
      : 4;
  const allowedSpacingSet = new Set(
    (ueSpec.spacing?.scalePx ?? []).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)),
  );
  const spacingProps = new Set([
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'padding-inline',
    'padding-block',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'margin-inline',
    'margin-inline-start',
    'margin-inline-end',
    'margin-block',
    'gap',
    'row-gap',
    'column-gap',
  ]);

  // 4. SPEC-MOTION-TOKEN: durationsMs & easings
  const allowedDurationsMs = Object.values(ueSpec.motion?.durationsMs ?? {}).filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const checkMotion = motionChecker(allowedDurationsMs, Object.values(ueSpec.motion?.easings ?? {}));
  const motionProps = new Set([
    'transition',
    'transition-duration',
    'transition-timing-function',
    'animation',
    'animation-duration',
    'animation-timing-function',
  ]);

  const badTypeSizes: number[] = [];
  const badSpacings: number[] = [];
  const rawHexColors: string[] = [];
  const badMotions: string[] = [];

  let m: RegExpExecArray | null;
  while ((m = declRegex.exec(cleaned)) !== null) {
    const prop = m[1]?.toLowerCase().trim();
    const val = m[2]?.trim();
    if (!prop || !val) continue;
    // Ignore CSS custom property declarations themselves (--my-token: ...)
    if (prop.startsWith('--')) continue;

    // 1. Type scale check
    if (prop === 'font-size' && allowedFontSizes.length > 0 && !/\bvar\(\s*--text-/.test(val)) {
      const pxMatch = /^([0-9]+(?:\.[0-9]+)?)px$/i.exec(val);
      if (pxMatch && pxMatch[1] !== undefined) {
        const px = Number(pxMatch[1]);
        const matchesScale = allowedFontSizes.some((allowed) => Math.abs(allowed - px) <= 0.5);
        if (!matchesScale) badTypeSizes.push(px);
      }
    }

    // A display glyph may overhang its rail. Only consider a small negative
    // leading inset on a heading with a known size in the same rule.
    if (spacingProps.has(prop)) {
      const literal = val.replace(/var\(\s*--space-[^)]*\)/gi, '');
      const pxRegex = /(-?(?:\d*\.)?\d+)px\b/gi;
      let pm: RegExpExecArray | null;
      while ((pm = pxRegex.exec(literal)) !== null) {
        const px = Math.abs(Number(pm[1]));
        if (px === 0) continue;
        const onGrid = Math.abs(px % baseUnitPx) < 0.01 || Math.abs(baseUnitPx - (px % baseUnitPx)) < 0.01;
        if (onGrid || allowedSpacingSet.has(px)) continue;
        if ((prop === 'margin-left' || prop === 'margin-inline-start') && Number(pm[1]) < 0) {
          const open = cleaned.lastIndexOf('{', m.index);
          const previous = Math.max(cleaned.lastIndexOf('}', open), cleaned.lastIndexOf('{', open - 1));
          const selector = cleaned.slice(previous + 1, open).trim();
          const rule = cleaned.slice(open + 1, cleaned.indexOf('}', m.index));
          const size = /(?:^|;)\s*font-size\s*:\s*([\d.]+)px\b/i.exec(rule);
          if (/^h[1-6](?:[.#][\w-]+)*$/i.test(selector) && px <= Number(size?.[1]) * 0.075) continue;
        }
        badSpacings.push(px);
      }
    }

    // 3. Color token check (strip var(...) fallback args so var(--color-x, #fff) is allowed)
    const valWithoutVarCalls = val.replace(/\bvar\([^)]*\)/g, '');
    const hexRegex = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
    let hm: RegExpExecArray | null;
    while ((hm = hexRegex.exec(valWithoutVarCalls)) !== null) {
      rawHexColors.push(hm[0]);
    }

    if (motionProps.has(prop)) badMotions.push(...checkMotion(prop, val));
  }

  if (badTypeSizes.length > 0) {
    const uniq = Array.from(new Set(badTypeSizes)).slice(0, 5);
    findings.push({
      id: 'SPEC-TYPE-SCALE',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-scale font-size literal(s) [${uniq.map((n) => `${n}px`).join(', ')}] not in .design/ue-spec.json typography.scale.`,
      fixHint: 'Bind typography to var(--text-*) or use exact sizePx steps declared in .design/ue-spec.json.',
    });
  }

  if (badSpacings.length > 0) {
    const uniq = Array.from(new Set(badSpacings)).slice(0, 5);
    findings.push({
      id: 'SPEC-SPACING-GRID',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-grid spacing literal(s) [${uniq.map((n) => `${n}px`).join(', ')}] violate ue-spec ${baseUnitPx}px grid / scalePx.`,
      fixHint: `Use var(--space-*) tokens or multiples of ${baseUnitPx}px defined in .design/ue-spec.json.`,
    });
  }

  if (rawHexColors.length > 0) {
    const uniq = Array.from(new Set(rawHexColors)).slice(0, 5);
    findings.push({
      id: 'SPEC-COLOR-TOKEN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Hard-coded hex color(s) [${uniq.join(', ')}] found while .design/ue-spec.json is active.`,
      fixHint: 'Replace raw hex literals with semantic var(--color-*) tokens from .design/tokens.css.',
    });
  }

  if (badMotions.length > 0) {
    const uniq = Array.from(new Set(badMotions)).slice(0, 5);
    findings.push({
      id: 'SPEC-MOTION-TOKEN',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'ue-spec',
      message: `Off-spec motion literal(s) [${uniq.join(', ')}] do not match .design/ue-spec.json durationsMs/easings.`,
      fixHint: 'Bind transitions and animations to var(--dur-*) and var(--ease-*) tokens from .design/tokens.css.',
    });
  }

  return findings;
}

const CJK_FONT_RE =
  /\b(?:pingfang|microsoft\s+yahei|yahei|hiragino\s+sans|noto\s+(?:sans|serif)\s+cjk|songti|stsong|simsun|simhei|source\s+han|heiti|stheiti|wenquanyi|fangsong|kaiti)\b/i;

const LATIN_FONT_RE =
  /\b(?:-apple-system|blinkmacsystemfont|sf\s+pro|sf\s+mono|segoe\s+ui|helvetica|arial|inter|roboto|georgia|new\s+york|iowan|times|menlo|consolas|ui-sans-serif|ui-serif|ui-monospace|system-ui|jetbrains|ibm\s+plex|dm\s+sans|plus\s+jakarta|playfair|newsreader|geist)\b/i;

const STATIC_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

interface CssRuleBlock {
  readonly selector: string;
  readonly body: string;
}

function parseSimpleCssRuleBlocks(css: string): CssRuleBlock[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks: CssRuleBlock[] = [];
  const blockRe = /([^{}@][^{}]*?)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(cleaned)) !== null) {
    const selector = (m[1] ?? '').trim();
    const body = (m[2] ?? '').trim();
    if (!selector || !body) continue;
    blocks.push({ selector, body });
  }
  return blocks;
}

function cssBlockIsBorderedCard(body: string): boolean {
  const hasVisibleBorder =
    /(?:^|[;\s])border(?:-(?:top|bottom|left|right))?\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(
      body,
    );
  const hasRadius =
    /border-radius\s*:\s*(?:(?:[6-9]|[1-9]\d)px|var\(\s*--radius-)/i.test(body);
  const hasBg =
    /background(?:-color)?\s*:\s*(?!transparent\b|none\b)[^;{}]+/i.test(body);
  return hasVisibleBorder && hasRadius && hasBg;
}

const STATIC_SHELL_TOKEN_RE =
  /(?:^|[-_\s])(?:root|shell|stage|phone|device|frame|split|diff|viewport|mockup|bezel|window)(?:$|[-_\s])/i;

function cssBlockIsViewportWidthShell(body: string, boardW: number): boolean {
  if (/(?:^|[;\s])width\s*:\s*(?:9[0-9]|100)%/i.test(body)) return true;
  if (/(?:^|[;\s])width\s*:\s*(?:9[0-9]|100)(?:vw|cqw)\b/i.test(body)) return true;
  const pxMatch = /(?:^|[;\s])width\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(body);
  if (pxMatch?.[1] && boardW > 0 && Number(pxMatch[1]) >= boardW * 0.9) return true;
  return false;
}

function detectStaticNestedBorderedCards(
  html: string,
  cssBlocks: readonly CssRuleBlock[],
  maxDepth: number,
  boardW = 1280,
): { found: boolean; ueId?: string; depth: number } {
  const borderedCardClasses = new Set<string>();
  const viewportShellClasses = new Set<string>();
  for (const blk of cssBlocks) {
    const isCardBlock = cssBlockIsBorderedCard(blk.body);
    const isWideShell = cssBlockIsViewportWidthShell(blk.body, boardW);
    for (const sel of blk.selector.split(',')) {
      const clsMatches = sel.match(/\.([a-zA-Z0-9_-]+)/g);
      if (clsMatches) {
        for (const cls of clsMatches) {
          const name = cls.slice(1);
          if (isCardBlock) borderedCardClasses.add(name);
          if (isWideShell) viewportShellClasses.add(name);
        }
      }
    }
  }

  const markup = stripScriptAndStyle(html);
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  const containerTags = new Set(['div', 'section', 'article', 'aside', 'li', 'form', 'figure']);
  const stack: Array<{ tag: string; isCard: boolean; ignored: boolean }> = [];
  let cardDepth = 0;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(markup)) !== null) {
    const isClose = m[1] === '/';
    const tag = (m[2] ?? '').toLowerCase();
    const attrs = m[3] ?? '';
    const isSelfClosing = attrs.trimEnd().endsWith('/') || STATIC_VOID_TAGS.has(tag);

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const popped = stack.pop();
        if (popped?.isCard) cardDepth = Math.max(0, cardDepth - 1);
        if (popped?.tag === tag) break;
      }
      continue;
    }

    const parentIgnored = stack.some((s) => s.ignored);
    const selfIgnored =
      /\bdata-ue-chrome\s*=\s*["']true["']/i.test(attrs) ||
      /\bdata-eval-ignore\s*=\s*["'][^"']*(?:all|nest)[^"']*["']/i.test(attrs) ||
      /\baria-hidden\s*=\s*["']true["']/i.test(attrs);
    const ignored = parentIgnored || selfIgnored;

    let isCard = false;
    if (!ignored && containerTags.has(tag)) {
      const classAttr = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const idAttr = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const roleAttr = /\bdata-role\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const classes = classAttr.split(/\s+/).filter(Boolean);
      const inlineStyle = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const isShell =
        STATIC_SHELL_TOKEN_RE.test(`${classAttr} ${idAttr} ${roleAttr}`) ||
        classes.some((c) => viewportShellClasses.has(c)) ||
        (inlineStyle !== '' && cssBlockIsViewportWidthShell(inlineStyle, boardW));
      if (!isShell) {
        isCard =
          classes.some((c) => borderedCardClasses.has(c)) ||
          (inlineStyle !== '' && cssBlockIsBorderedCard(inlineStyle));
      }
    }

    if (isCard) {
      cardDepth += 1;
      if (cardDepth > maxDepth) {
        const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
        return { found: true, ueId, depth: cardDepth };
      }
    }

    if (!isSelfClosing) {
      stack.push({ tag, isCard, ignored });
    } else if (isCard) {
      cardDepth = Math.max(0, cardDepth - 1);
    }
  }

  return { found: false, depth: 0 };
}

function checkLayoutAndTypographyStatic(
  board: BoardEntry,
  html: string,
  css: string,
  ueSpec?: UeSpecData | null,
): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  const guard = ueSpec?.layoutAndTypographyGuardrails;
  const maxDistinctFontSizes = guard?.maxDistinctFontSizes ?? 6;
  const maxFontFamilies = guard?.maxFontFamilies ?? 3;
  const maxNestedBorderedCards = guard?.maxNestedBorderedCards ?? 1;
  const forbidDense = guard?.forbidGridAutoFlowDense ?? true;
  const latinFirst = guard?.cjkMixedRules?.latinFirstFontStack ?? true;
  const minCjkLineHeight = guard?.cjkMixedRules?.minBodyLineHeight ?? 1.55;
  const maxSmallWeight = guard?.cjkMixedRules?.maxSmallTextWeightPx14 ?? 600;

  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  // 1. HIER-DENSE-01: forbid grid-auto-flow: dense (breaks WCAG 1.3.2 / 2.4.3 Tab & reading order)
  if (forbidDense && /grid-auto-flow\s*:\s*[^;{}]*\bdense\b/i.test(cleanedCss)) {
    findings.push({
      id: 'HIER-DENSE-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'layout',
      message: 'grid-auto-flow: dense is forbidden because visual backfilling breaks DOM Tab and screen-reader order (WCAG 1.3.2 / 2.4.3).',
      fixHint: 'Use explicit 12-column grid spans (e.g. grid-column: span 7 / span 5) aligned 1:1 with DOM order.',
    });
  }

  // 2. HIER-NEST-01: nested bordered cards (card-in-card border soup; skip spec sheet demo)
  if (!isSpecSheet) {
    const nest = detectStaticNestedBorderedCards(html, cssBlocks, maxNestedBorderedCards, board.w);
    if (nest.found) {
      findings.push({
        id: 'HIER-NEST-01',
        severity: 'P0',
        boardId: board.id,
        ...(nest.ueId ? { ueId: nest.ueId } : {}),
        layer: 0,
        category: 'hierarchy',
        message: `Nested bordered card depth ${nest.depth} exceeds ceiling <= ${maxNestedBorderedCards} (card-in-card border soup).`,
        fixHint: 'Use 1 inset grouped container with borderless inner rows separated by 0.5-1px hairlines or tinted fills.',
      });
    }
  }

  // A CJK-first stack only affects this check when both scripts share the UI.
  const visibleText = stripScriptAndStyle(html).replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '').replace(/<[^>]+>/g, ' ');
  const cjkCharCount = (visibleText.match(/[\u4E00-\u9FFF]/g) ?? []).length;
  if (latinFirst && cjkCharCount && /[a-z0-9]/i.test(visibleText)) {
    const fontDeclRe = /(?:font-family|--font-[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
    let fm: RegExpExecArray | null;
    while ((fm = fontDeclRe.exec(cleanedCss)) !== null) {
      const stackRaw = (fm[1] ?? '').trim();
      if (!stackRaw || stackRaw.startsWith('var(')) continue;
      const parts = stackRaw.split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
      const firstCjkIdx = parts.findIndex((p) => CJK_FONT_RE.test(p));
      if (firstCjkIdx === -1) continue;
      const firstLatinIdx = parts.findIndex((p) => LATIN_FONT_RE.test(p));
      if (firstCjkIdx === 0 || (firstLatinIdx !== -1 && firstCjkIdx < firstLatinIdx)) {
        findings.push({
          id: 'TYPE-CJK-01',
          severity: 'P1',
          boardId: board.id,
          layer: 0,
          category: 'typography',
          message: `Mixed text uses a CJK-first stack (${parts[firstCjkIdx]}) under the Latin-first policy.`,
          fixHint: 'Check fallback glyphs and digit alignment against the project’s mixed-script font policy.',
        });
        break;
      }
    }
  }

  // 4. TYPE-CJK-02: CJK/mixed typography anti-patterns (break-all, cramped line-height, bold <=14px)
  const hasCjkContext = cjkCharCount > 0 || /:lang\(\s*zh|class\s*=\s*["'][^"']*cjk/i.test(html) || /:lang\(\s*zh|\.cjk-/i.test(cleanedCss);

  if (hasCjkContext) {
    const cjkReasons: string[] = [];
    if (/word-break\s*:\s*break-all\b/i.test(cleanedCss)) {
      cjkReasons.push('word-break: break-all chops embedded English words');
    }
    for (const blk of cssBlocks) {
      const selLower = blk.selector.toLowerCase();
      const isHeadingOrMicro = /\b(?:h[1-6]|kpi|metric|badge|pill|btn|button|title|hero|heading|eyebrow|num)\b/.test(selLower);
      const isCjkProseRule =
        /:lang\(\s*zh\b|\bcjk-prose\b/.test(selLower) ||
        (cjkCharCount >= 12 && /\b(?:body|p|prose|article|content|desc|copy)\b/.test(selLower));

      if (isCjkProseRule && !isHeadingOrMicro) {
        const lhMatch = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)(?:;|(?=\s*\}))/i.exec(blk.body);
        if (lhMatch && lhMatch[1] !== undefined) {
          const lh = Number(lhMatch[1]);
          if (lh > 0 && lh < minCjkLineHeight) {
            cjkReasons.push(`cramped CJK prose line-height ${lh} < ${minCjkLineHeight}`);
          }
        }
      }

      // Small-text (<= 14px) font-weight >= 700 (above maxSmallWeight)
      const fsMatch = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
      const fwMatch = /font-weight\s*:\s*(bold|[0-9]{3})\b/i.exec(blk.body);
      if (fsMatch?.[1] && fwMatch?.[1]) {
        const fsPx = Number(fsMatch[1]);
        const fw = fwMatch[1].toLowerCase() === 'bold' ? 700 : Number(fwMatch[1]);
        if (fsPx <= 14 && fw > maxSmallWeight && (isCjkProseRule || /\bcjk[-_]/.test(selLower))) {
          cjkReasons.push(`small CJK/mixed text ${fsPx}px uses heavy weight ${fw} (> ${maxSmallWeight})`);
        }
      }
    }

    if (cjkReasons.length > 0) {
      findings.push({
        id: 'TYPE-CJK-02',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: `CJK/mixed typography violation: ${Array.from(new Set(cjkReasons)).slice(0, 3).join('; ')}.`,
        fixHint: 'Use word-break: normal + overflow-wrap: anywhere, CJK prose line-height 1.65-1.75, and cap <=14px CJK weight at 500-600.',
      });
    }
  }

  // 5. HIER-SCALE-01: distinct font-size tiers <= maxDistinctFontSizes & font families <= maxFontFamilies
  if (!isSpecSheet) {
    const distinctSizes = new Set<number>();
    const distinctFamilies = new Set<string>();
    for (const blk of cssBlocks) {
      if (/:root\b|:host\b/.test(blk.selector)) continue;
      const fsRe = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)(px|rem)\b/gi;
      let sm: RegExpExecArray | null;
      while ((sm = fsRe.exec(blk.body)) !== null) {
        const raw = Number(sm[1]);
        const px = sm[2]?.toLowerCase() === 'rem' ? Math.round(raw * 16) : Math.round(raw);
        if (px > 0) distinctSizes.add(px);
      }

      const ffRe = /font-family\s*:\s*([^;{}]+?)(?:;|(?=\s*\}))/gi;
      let fm: RegExpExecArray | null;
      while ((fm = ffRe.exec(blk.body)) !== null) {
        const val = (fm[1] ?? '').trim();
        if (!val || /^(?:inherit|initial|unset)$/i.test(val)) continue;
        const primary = val.split(',')[0]?.trim().replace(/^["']|["']$/g, '').toLowerCase() ?? '';
        if (primary) distinctFamilies.add(primary);
      }
    }

    const scaleViolations: string[] = [];
    if (distinctSizes.size > maxDistinctFontSizes) {
      scaleViolations.push(`${distinctSizes.size} distinct font-size values (max ${maxDistinctFontSizes})`);
    }
    if (distinctFamilies.size > maxFontFamilies) {
      scaleViolations.push(`${distinctFamilies.size} distinct font families (max ${maxFontFamilies})`);
    }
    if (scaleViolations.length > 0) {
      findings.push({
        id: 'HIER-SCALE-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'hierarchy',
        message: `Typography sprawl: ${scaleViolations.join(' and ')}.`,
        fixHint: 'Consolidate typography onto a single modular type scale (<= 6 sizes) and <= 2-3 font families.',
      });
    }
  }

  // 6. TYPE-CLAMP-01: -webkit-line-clamp with rigid height: or cramped px line-height (< 1.2 * fontSize)
  for (const blk of cssBlocks) {
    if (!/(?:-webkit-)?line-clamp\s*:/i.test(blk.body)) continue;
    const hasRigidHeight = /(?:^|[;\s])height\s*:\s*[0-9]+(?:\.[0-9]+)?(?:px|rem|em)\b/i.test(blk.body);
    if (hasRigidHeight) {
      findings.push({
        id: 'TYPE-CLAMP-01',
        severity: 'P0',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: '-webkit-line-clamp combined with rigid height: clips lines and descenders under 1.35x Dynamic Type.',
        fixHint: 'Remove rigid height: on clamped text; use unitless line-height >= 1.35 and padding-bottom: 0.08em.',
      });
      break;
    }
    const fsM = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
    const lhPxM = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(blk.body);
    const lhUnitlessM = /line-height\s*:\s*([0-9]+(?:\.[0-9]+)?)(?:;|(?=\s*\}))/i.exec(blk.body);
    if (
      (fsM?.[1] && lhPxM?.[1] && Number(lhPxM[1]) < Number(fsM[1]) * 1.2) ||
      (lhUnitlessM?.[1] && Number(lhUnitlessM[1]) < 1.2)
    ) {
      findings.push({
        id: 'TYPE-CLAMP-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'typography',
        message: 'Clamped text declares line-height < 1.2x font-size, clipping descenders (g/p/y) and CJK bottom strokes.',
        fixHint: 'Use unitless line-height: 1.4-1.5 and padding-bottom: 0.08em on .clamp-2 blocks.',
      });
      break;
    }
  }

  return findings;
}

function isTranslucentCssBg(body: string): boolean {
  if (/background(?:-color)?\s*:\s*transparent\b/i.test(body)) return true;
  const rgbaRe = /background(?:-color)?\s*:[^;{}]*rgba\(\s*[0-9.]+\s*[,\s]\s*[0-9.]+\s*[,\s]\s*[0-9.]+\s*[,/]\s*([0-9.]+%?)\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = rgbaRe.exec(body)) !== null) {
    const raw = m[1] ?? '1';
    const alpha = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    if (!Number.isNaN(alpha) && alpha < 0.99) return true;
  }
  const hslaRe = /background(?:-color)?\s*:[^;{}]*hsla\([^,)]+,[^,)]+,[^,)]+[,/]\s*([0-9.]+%?)\s*\)/gi;
  while ((m = hslaRe.exec(body)) !== null) {
    const raw = m[1] ?? '1';
    const alpha = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    if (!Number.isNaN(alpha) && alpha < 0.99) return true;
  }
  return false;
}

function hasExplicitSolidBg(body: string): boolean {
  const bgMatch = /background(?:-color)?\s*:\s*([^;{}]+?)(?:;|(?=\s*\}|$))/i.exec(body);
  if (!bgMatch?.[1]) return false;
  const val = bgMatch[1].trim().toLowerCase();
  if (!val || val === 'none' || val === 'transparent' || val === 'inherit' || val === 'initial') return false;
  if (/^rgba\(\s*0\s*[,\s]\s*0\s*[,\s]\s*0\s*[,/]\s*0\s*\)$/.test(val)) return false;
  return true;
}

function hasVerticalCellBorderCss(body: string): boolean {
  if (/border-(?:left|right)(?:-width)?\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(body)) {
    return true;
  }
  if (/(?:^|[;\s])border\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid|dashed)/i.test(body)) {
    return true;
  }
  return false;
}

function checkTableStaticGuardrails(
  board: BoardEntry,
  html: string,
  css: string,
  ueSpec?: UeSpecData | null,
): EvalFinding[] {
  const findings: EvalFinding[] = [];
  if (board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html')) {
    return findings;
  }

  const markup = stripScriptAndStyle(html);
  const tableRe = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  const tables: Array<{
    attrs: string;
    inner: string;
    variant: 'editorial-open' | 'saas-operational' | 'editable-grid';
    ueId?: string;
    startIndex: number;
  }> = [];

  let tm: RegExpExecArray | null;
  while ((tm = tableRe.exec(markup)) !== null) {
    const attrs = tm[1] ?? '';
    const inner = tm[2] ?? '';
    const rawVariant = /\bdata-table-variant\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase().trim();
    const classAttr = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
    let variant: 'editorial-open' | 'saas-operational' | 'editable-grid' = 'saas-operational';
    if (rawVariant === 'editorial-open' || /\bag-table-open\b/.test(classAttr)) {
      variant = 'editorial-open';
    } else if (rawVariant === 'editable-grid' || /\bag-table-grid\b/.test(classAttr)) {
      variant = 'editable-grid';
    }
    const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    tables.push({ attrs, inner, variant, ueId, startIndex: tm.index });
  }

  if (tables.length === 0) return findings;

  const tg = ueSpec?.tableGuardrails;
  const openRules = tg?.editorialOpenTableRules;
  const requireSeparate = tg?.requireSeparateBorderCollapse ?? true;
  const requireOpaqueSticky = tg?.requireOpaqueStickySurfaces ?? true;
  const requireTabular = tg?.requireTabularNums ?? true;
  const forbidZebraCage = tg?.forbidVerticalCageWithZebra ?? true;

  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  const hasOperationalTable = tables.some((t) => t.variant !== 'editorial-open');
  const hasNonGridOperationalTable = tables.some((t) => t.variant === 'saas-operational');
  const openTables = tables.filter((t) => t.variant === 'editorial-open');

  // 1. TABLE-STICKY-01 (P0): sticky th/td requires border-collapse: separate & opaque background
  if (hasOperationalTable) {
    const stickyCellBlocks = cssBlocks.filter(
      (b) =>
        /position\s*:\s*sticky\b/i.test(b.body) &&
        /\b(?:th|td|thead|tfoot)\b|is-sticky/i.test(b.selector),
    );
    const hasInlineStickyCell = /<(?:th|td|thead)\b[^>]*style\s*=\s*["'][^"']*position\s*:\s*sticky/i.test(markup);

    if (stickyCellBlocks.length > 0 || hasInlineStickyCell) {
      const reasons: string[] = [];
      if (requireSeparate && /border-collapse\s*:\s*collapse\b/i.test(cleanedCss)) {
        reasons.push('border-collapse: collapse breaks sticky header/column borders');
      }
      if (requireOpaqueSticky) {
        const hasTranslucentStickyBlock = stickyCellBlocks.some((b) => isTranslucentCssBg(b.body));
        const hasTranslucentInlineSticky =
          /<(?:th|td|thead)\b[^>]*style\s*=\s*["'][^"']*position\s*:\s*sticky[^"']*background(?:-color)?\s*:\s*(?:transparent|rgba\([^)]*,\s*0?\.[0-9]+\s*\))/i.test(
            markup,
          );
        if (hasTranslucentStickyBlock || hasTranslucentInlineSticky) {
          reasons.push('sticky th/td uses translucent or transparent background (scrolling rows bleed through)');
        }
      }
      if (reasons.length > 0) {
        const opTable = tables.find((t) => t.variant !== 'editorial-open');
        findings.push({
          id: 'TABLE-STICKY-01',
          severity: 'P0',
          boardId: board.id,
          ...(opTable?.ueId ? { ueId: opTable.ueId } : {}),
          layer: 0,
          category: 'table',
          message: `Sticky table defect: ${reasons.join('; ')}.`,
          fixHint: 'Set border-collapse: separate; border-spacing: 0; and use 100% opaque backgrounds (or color-mix) on sticky cells.',
        });
      }
    }
  }

  // 2. TABLE-TABULAR-01 (P1): operational tables with numeric/currency cells require tabular-nums / tnum
  if (hasOperationalTable && requireTabular) {
    const numericCellRe = /(?:[$€£¥]\s*[0-9]|[0-9][\d,.]*%|[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+\.[0-9]+)/;
    let numericTable: (typeof tables)[number] | undefined;
    for (const tbl of tables) {
      if (tbl.variant === 'editorial-open') continue;
      const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
      let dm: RegExpExecArray | null;
      while ((dm = tdRe.exec(tbl.inner)) !== null) {
        const text = (dm[1] ?? '').replace(/<[^>]+>/g, ' ').trim();
        if (numericCellRe.test(text)) {
          numericTable = tbl;
          break;
        }
      }
      if (numericTable) break;
    }

    if (numericTable) {
      const hasTabularInCss =
        /tabular-nums/i.test(cleanedCss) ||
        /font-feature-settings\s*:[^;{}]*["']tnum["']/i.test(cleanedCss);
      const hasTabularClass = /\b(?:tabular-nums|ag-table-saas|drb-kpi|ag-tabular)\b/.test(markup);
      if (!hasTabularInCss && !hasTabularClass) {
        findings.push({
          id: 'TABLE-TABULAR-01',
          severity: 'P1',
          boardId: board.id,
          ...(numericTable.ueId ? { ueId: numericTable.ueId } : {}),
          layer: 0,
          category: 'table',
          message: 'Operational table contains numeric/currency cells without font-variant-numeric: tabular-nums (or "tnum").',
          fixHint: 'Apply font-variant-numeric: tabular-nums lining-nums and text-align: right on numeric table columns.',
        });
      }
    }
  }

  // 3. TABLE-ZEBRA-01 (P2): forbid combining zebra striping + vertical cell borders on non-grid tables
  if (hasNonGridOperationalTable && forbidZebraCage) {
    const hasZebra = cssBlocks.some(
      (b) =>
        /tr\s*:nth-child\(\s*(?:even|odd|2n(?:\+1)?)\s*\)/i.test(b.selector) &&
        hasExplicitSolidBg(b.body),
    );
    const hasVerticalCellBorders = cssBlocks.some(
      (b) =>
        /\b(?:td|th)\b/i.test(b.selector) &&
        !/is-sticky/i.test(b.selector) &&
        hasVerticalCellBorderCss(b.body),
    );
    if (hasZebra && hasVerticalCellBorders) {
      const tbl = tables.find((t) => t.variant === 'saas-operational');
      findings.push({
        id: 'TABLE-ZEBRA-01',
        severity: 'P2',
        boardId: board.id,
        ...(tbl?.ueId ? { ueId: tbl.ueId } : {}),
        layer: 0,
        category: 'table',
        message: 'Non-spreadsheet table combines zebra striping with vertical cell borders (high visual grid-cage noise).',
        fixHint: 'Remove zebra striping and vertical borders; rely on 1px horizontal hairlines and subtle hover tint.',
      });
    }
  }

  // 4. TABLE-OPEN-01 (P1): Claude-style editorial-open borderless table craft checks
  if (openTables.length > 0) {
    const forbidHeaderBg = openRules?.forbidHeaderBg ?? true;
    const forbidVertical = openRules?.forbidVerticalBorders ?? true;
    const borderedCardClasses = new Set<string>();
    for (const blk of cssBlocks) {
      if (!/(?:^|[;\s])border\s*:\s*(?!none\b|0\b|0px\b)[^;{}]*(?:[1-9]\d*(?:\.\d+)?px|solid)/i.test(blk.body)) {
        continue;
      }
      for (const sel of blk.selector.split(',')) {
        const cls = sel.match(/\.([a-zA-Z0-9_-]*card[a-zA-Z0-9_-]*)/gi);
        if (cls) {
          for (const c of cls) borderedCardClasses.add(c.slice(1).toLowerCase());
        }
      }
    }

    for (const tbl of openTables) {
      const reasons: string[] = [];

      // (a) Header solid background fill
      if (forbidHeaderBg) {
        const inlineHeaderBg =
          /<(?:thead|th)\b[^>]*style\s*=\s*["']([^"']+)["']/gi;
        let hm: RegExpExecArray | null;
        while ((hm = inlineHeaderBg.exec(tbl.inner)) !== null) {
          if (hasExplicitSolidBg(hm[1] ?? '')) {
            reasons.push('thead/th sets a solid background fill (editorial-open headers must be transparent)');
            break;
          }
        }
        if (reasons.length === 0) {
          const cssHeaderBg = cssBlocks.some((b) => {
            const sel = b.selector.toLowerCase();
            const targetsOpenHeader =
              (/(?:editorial-open|ag-table-open)/.test(sel) && /\b(?:thead|th)\b/.test(sel)) ||
              (!hasOperationalTable && /\b(?:thead|th)\b/.test(sel));
            return targetsOpenHeader && hasExplicitSolidBg(b.body);
          });
          if (cssHeaderBg) {
            reasons.push('thead/th sets a solid background fill (editorial-open headers must be transparent)');
          }
        }
      }

      // (b) Vertical cell borders
      if (forbidVertical) {
        const inlineVert = /<(?:table|th|td)\b[^>]*style\s*=\s*["']([^"']+)["']/gi;
        let vm: RegExpExecArray | null;
        const fullTbl = `<table ${tbl.attrs}>${tbl.inner}`;
        while ((vm = inlineVert.exec(fullTbl)) !== null) {
          if (hasVerticalCellBorderCss(vm[1] ?? '')) {
            reasons.push('vertical cell borders detected on editorial-open table');
            break;
          }
        }
        if (!reasons.some((r) => r.includes('vertical'))) {
          const cssVert = cssBlocks.some((b) => {
            const sel = b.selector.toLowerCase();
            const targetsOpenCells =
              (/(?:editorial-open|ag-table-open)/.test(sel) && /\b(?:table|th|td)\b/.test(sel)) ||
              (!hasOperationalTable && /\b(?:table|th|td)\b/.test(sel));
            return targetsOpenCells && hasVerticalCellBorderCss(b.body);
          });
          if (cssVert) {
            reasons.push('vertical cell borders detected on editorial-open table');
          }
        }
      }

      // (c) Wrapped in a bordered card container
      const beforeTable = markup.slice(Math.max(0, tbl.startIndex - 320), tbl.startIndex);
      const openTags = [...beforeTable.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)];
      const closeCount = (beforeTable.match(/<\/[a-zA-Z][a-zA-Z0-9-]*>/g) ?? []).length;
      const nearestAncestor = openTags[openTags.length - 1];
      if (nearestAncestor && openTags.length > closeCount) {
        const ancAttrs = nearestAncestor[2] ?? '';
        const ancClass = (/\bclass\s*=\s*["']([^"']+)["']/i.exec(ancAttrs)?.[1] ?? '').toLowerCase();
        const ancInline = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(ancAttrs)?.[1] ?? '';
        const hasCardClassWithBorder = ancClass
          .split(/\s+/)
          .some((c) => c.includes('card') && (borderedCardClasses.has(c) || hasVerticalCellBorderCss(ancInline)));
        if (hasCardClassWithBorder) {
          reasons.push('editorial-open table is wrapped inside a bordered card container');
        }
      }

      if (reasons.length > 0) {
        findings.push({
          id: 'TABLE-OPEN-01',
          severity: 'P1',
          boardId: board.id,
          ...(tbl.ueId ? { ueId: tbl.ueId } : {}),
          layer: 0,
          category: 'table',
          message: `Editorial borderless table violation: ${reasons.join('; ')}.`,
          fixHint: 'Keep editorial-open tables chromeless: transparent header, zero vertical borders, flush-left with prose, and no outer card frame.',
        });
        break;
      }
    }
  }

  return findings;
}

const INLINE_SCRIPT_LOGIC_RE =
  /\b(?:fetch\s*\(|XMLHttpRequest\b|document\.(?:querySelector|querySelectorAll|getElementById|getElementsBy|createElement|body\b)|\.addEventListener\s*\(|\.innerHTML\s*=|\.outerHTML\s*=|\.textContent\s*=|\.classList\.(?:add|remove|toggle|replace)\s*\(|\.setAttribute\s*\(|\.removeAttribute\s*\(|useState\s*\(|(?:const|let|var)\s+state\s*=)/;

const NON_EXECUTABLE_SCRIPT_TYPE_RE =
  /\btype\s*=\s*["']\s*(?:application\/(?:ld\+)?json|importmap|text\/template)\s*["']/i;

const INLINE_EVENT_HANDLER_RE = /\b(on(?:click|input|change|submit))\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;

export function checkArchitectureSeparation(
  board: BoardEntry,
  html: string,
  rawSource?: string,
): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const source = rawSource ?? html;
  const withoutComments = source.replace(/<!--[\s\S]*?-->/g, ' ');

  // 1. ARCH-UI-LOGIC-01 (P1): forbid interactive JS logic or inline DOM event handlers inside board HTML
  const logicReasons: string[] = [];

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = scriptRe.exec(withoutComments)) !== null) {
    const attrs = sm[1] ?? '';
    const body = sm[2] ?? '';
    if (NON_EXECUTABLE_SCRIPT_TYPE_RE.test(attrs)) continue;
    const nonEmptyLines = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('//'));
    if (nonEmptyLines.length === 0) continue;

    if (nonEmptyLines.length > 10) {
      logicReasons.push(`inline <script> has ${nonEmptyLines.length} non-empty lines (> 10)`);
      break;
    }
    if (INLINE_SCRIPT_LOGIC_RE.test(body)) {
      logicReasons.push('inline <script> contains state/fetch/DOM mutation logic');
      break;
    }
  }

  const markupOnly = stripScriptAndStyle(source);
  const tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\b([^>]*)>/g;
  const foundHandlers = new Set<string>();
  let tm: RegExpExecArray | null;
  while ((tm = tagRe.exec(markupOnly)) !== null) {
    const attrs = tm[1] ?? '';
    let hm: RegExpExecArray | null;
    INLINE_EVENT_HANDLER_RE.lastIndex = 0;
    while ((hm = INLINE_EVENT_HANDLER_RE.exec(attrs)) !== null) {
      if (hm[1]) foundHandlers.add(hm[1].toLowerCase());
    }
  }
  if (foundHandlers.size > 0) {
    logicReasons.push(`inline DOM event handler attribute(s): ${Array.from(foundHandlers).sort().join(', ')}`);
  }

  if (logicReasons.length > 0) {
    findings.push({
      id: 'ARCH-UI-LOGIC-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'architecture',
      message: `UI/Logic separation violation in board HTML: ${logicReasons.join('; ')}.`,
      fixHint:
        'Keep .design/boards/<id>.html pure declarative UI with data-action="..." / data-ue-id="..." and move interactive JS into .design/logic/<id>.js (via design_upsert_board({ ..., logicJs })).',
    });
  }

  // 2. ARCH-COMP-MOD-01 (P2 advisory): flag un-tokenized inline <style> bloat (> 40 lines without var(--*))
  //    or > 500-line boards without component/CSS modularization
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  if (!isSpecSheet) {
    const modReasons: string[] = [];
    const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
    let inlineStyleLines = 0;
    let usesCssVarToken = false;
    let stm: RegExpExecArray | null;
    while ((stm = styleRe.exec(withoutComments)) !== null) {
      const attrs = stm[1] ?? '';
      if (/\bid\s*=\s*["']ue-overrides["']/i.test(attrs)) continue;
      const body = stm[2] ?? '';
      const nonEmpty = body
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      inlineStyleLines += nonEmpty.length;
      if (/\bvar\(\s*--[a-zA-Z0-9_-]+/.test(body)) {
        usesCssVarToken = true;
      }
    }

    if (inlineStyleLines > 40 && !usesCssVarToken) {
      modReasons.push(`${inlineStyleLines} lines of inline <style> without var(--*) token usage`);
    }

    const totalLines = source.split('\n').length;
    const hasExternalCss = Boolean((board as unknown as { cssFile?: string }).cssFile);
    const hasComponentReuse =
      /<ag-part\b/i.test(markupOnly) || /\bdata-component\s*=\s*["'][^"']+["']/i.test(markupOnly);
    if (totalLines > 500 && !hasComponentReuse && !hasExternalCss) {
      modReasons.push(
        `board source is ${totalLines} lines (> 500) without modularizing repeated sections into .design/components/ (<ag-part>) or .design/boards/<id>.css`,
      );
    }

    if (modReasons.length > 0) {
      findings.push({
        id: 'ARCH-COMP-MOD-01',
        severity: 'P2',
        boardId: board.id,
        layer: 0,
        category: 'architecture',
        message: `Component/style modularity advisory: ${modReasons.join('; ')}.`,
        fixHint:
          'Bind styles to var(--*) from .design/tokens.css, move screen CSS into .design/boards/<id>.css, and extract repeated UI into .design/components/ (<ag-part>).',
      });
    }
  }

  return findings;
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.replace(/^#/, '').trim();
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0]! + clean[0]!, 16),
      g: parseInt(clean[1]! + clean[1]!, 16),
      b: parseInt(clean[2]! + clean[2]!, 16),
    };
  }
  if (clean.length === 6) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return null;
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h: h * 360, s, l };
}

function segmentsStrictlyIntersect(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number },
): boolean {
  const eps = 2;
  const sharesEndpoint =
    (Math.hypot(a.x1 - b.x1, a.y1 - b.y1) <= eps) ||
    (Math.hypot(a.x1 - b.x2, a.y1 - b.y2) <= eps) ||
    (Math.hypot(a.x2 - b.x1, a.y2 - b.y1) <= eps) ||
    (Math.hypot(a.x2 - b.x2, a.y2 - b.y2) <= eps);
  if (sharesEndpoint) return false;

  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

  const d1 = cross(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d2 = cross(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  const d3 = cross(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d4 = cross(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);

  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function segmentPiercesRectInterior(
  seg: { x1: number; y1: number; x2: number; y2: number },
  rect: { x: number; y: number; w: number; h: number },
): boolean {
  const margin = 4;
  const rx1 = rect.x + margin;
  const ry1 = rect.y + margin;
  const rx2 = rect.x + rect.w - margin;
  const ry2 = rect.y + rect.h - margin;
  if (rx2 <= rx1 || ry2 <= ry1) return false;

  // Parametric Liang-Barsky clipping against shrunk interior box
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, seg.x1 - rx1],
    [dx, rx2 - seg.x1],
    [-dy, seg.y1 - ry1],
    [dy, ry2 - seg.y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  // Ignore tiny touches near endpoints; require meaningful traversal inside the box
  return t1 - t0 > 0.08 && t0 > 0.02 && t1 < 0.98;
}

function checkTechnicalDiagramStatic(board: BoardEntry, html: string): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const svgRe = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;
  let sm: RegExpExecArray | null;

  while ((sm = svgRe.exec(html)) !== null) {
    const svgAttrs = sm[1] ?? '';
    const svgInner = sm[2] ?? '';
    const isExplicitDiagram = /\bdata-diagram\s*=\s*["']true["']/i.test(svgAttrs);
    const rectTags = svgInner.match(/<rect\b[^>]*>/gi) ?? [];
    const edgeCount = (svgInner.match(/<(?:line|polyline|path)\b[^>]*>/gi) ?? []).length;

    if (!isExplicitDiagram && !(rectTags.length >= 4 && edgeCount >= 2)) continue;

    const reasons: string[] = [];
    const nodeRects: Array<{ x: number; y: number; w: number; h: number }> = [];
    const saturatedHueBuckets = new Set<number>();

    for (const rTag of rectTags) {
      const x = Number(/\bx\s*=\s*["'](-?[0-9.]+)["']/i.exec(rTag)?.[1] ?? '0');
      const y = Number(/\by\s*=\s*["'](-?[0-9.]+)["']/i.exec(rTag)?.[1] ?? '0');
      const w = Number(/\bwidth\s*=\s*["']([0-9.]+)["']/i.exec(rTag)?.[1] ?? '0');
      const h = Number(/\bheight\s*=\s*["']([0-9.]+)["']/i.exec(rTag)?.[1] ?? '0');
      const isCanvasBg = w >= 500 && h >= 300;
      if (!isCanvasBg && w >= 40 && h >= 20) {
        nodeRects.push({ x, y, w, h });
        const fillHex = /\bfill\s*=\s*["'](#[0-9a-fA-F]{3,6})["']/i.exec(rTag)?.[1];
        if (fillHex) {
          const rgb = parseHexToRgb(fillHex);
          if (rgb) {
            const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
            if (hsl.s > 0.72 && hsl.l > 0.15 && hsl.l < 0.85) {
              saturatedHueBuckets.add(Math.floor(hsl.h / 30));
            }
          }
        }
      }
    }

    // A background, a frame and decorative strokes can intersect inside an
    // illustration. Require actual nodes or diagram semantics in this case.
    const subject = /\bdata-composition\s*=\s*["']subject["']/i.test(svgAttrs);
    const diagramMarks = /<(?:text|marker|foreignObject)\b|\b(?:marker-(?:end|start)|data-(?:node|edge))\s*=/i;
    if (!isExplicitDiagram && subject && !nodeRects.length && !diagramMarks.test(svgInner)) continue;

    const lines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    const lineRe = /<line\b([^>]*)>/gi;
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(svgInner)) !== null) {
      const attrs = lm[1] ?? '';
      const x1 = Number(/\bx1\s*=\s*["'](-?[0-9.]+)["']/i.exec(attrs)?.[1]);
      const y1 = Number(/\by1\s*=\s*["'](-?[0-9.]+)["']/i.exec(attrs)?.[1]);
      const x2 = Number(/\bx2\s*=\s*["'](-?[0-9.]+)["']/i.exec(attrs)?.[1]);
      const y2 = Number(/\by2\s*=\s*["'](-?[0-9.]+)["']/i.exec(attrs)?.[1]);
      if ([x1, y1, x2, y2].every((n) => Number.isFinite(n))) {
        lines.push({ x1, y1, x2, y2 });
      }
    }

    let crossingPairs = 0;
    for (let i = 0; i < lines.length; i += 1) {
      for (let j = i + 1; j < lines.length; j += 1) {
        if (segmentsStrictlyIntersect(lines[i]!, lines[j]!)) {
          crossingPairs += 1;
        }
      }
    }
    const declaredGraph = isExplicitDiagram || /\sdata-(?:edge|node)\s*=/i.test(svgInner);
    if (crossingPairs > 0) {
      reasons.push(`${crossingPairs} crossing ${declaredGraph ? 'diagram edge' : 'line'} pair(s)`);
    }

    const piercingCount = lines.filter((seg) =>
      nodeRects.some((rect) => segmentPiercesRectInterior(seg, rect)),
    ).length;
    if (piercingCount > 0) {
      reasons.push(`${piercingCount} line(s) crossing rectangle interiors`);
    }

    if (saturatedHueBuckets.size >= 4) {
      reasons.push(`${saturatedHueBuckets.size} distinct high-saturation hue bands across rectangles`);
    }

    if (reasons.length > 0) {
      const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(svgAttrs)?.[1];
      findings.push({
        id: 'DIAG-SVG-01',
        severity: 'P1',
        boardId: board.id,
        ...(ueId ? { ueId } : {}),
        layer: 0,
        category: 'diagram',
        message: `${declaredGraph ? 'Diagram' : 'Possible diagram'} review: ${reasons.join('; ')}.`,
        fixHint: [
          !declaredGraph && 'Confirm which shapes actually communicate connections. Preserve intentional intersections in illustrations, maps and plots.',
          (crossingPairs || piercingCount) && 'Trace related nodes in the render. Reroute ambiguous connectors without changing their meaning.',
          saturatedHueBuckets.size >= 4 && 'Check whether the fills compete for attention. Keep meaningful categories distinguishable.',
        ].filter(Boolean).join(' '),
      });
      break;
    }
  }

  return findings;
}

function checkTechDocsWallStatic(board: BoardEntry, html: string, css: string): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const markup = stripScriptAndStyle(html);
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pm: RegExpExecArray | null;
  let maxParaChars = 0;
  let maxParaWords = 0;
  let longParaCount = 0;

  while ((pm = pRe.exec(markup)) !== null) {
    const text = (pm[2] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (text.length > maxParaChars) maxParaChars = text.length;
    const words = text.split(/\s+/).length;
    if (words > maxParaWords) maxParaWords = words;
    if (text.length >= 220) longParaCount += 1;
  }

  const reasons: string[] = [];
  if (maxParaChars >= 750 || maxParaWords >= 125) {
    reasons.push(`unbroken wall-of-text paragraph (${maxParaChars} chars / ${maxParaWords} words)`);
  }

  const isTechDoc = /\bdata-doc-type\s*=\s*["']tech-docs["']/i.test(markup) || board.platform === 'doc';
  if (isTechDoc && (longParaCount >= 2 || maxParaChars >= 450)) {
    const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);
    const proseBlocks = cssBlocks.filter((b) =>
      /\b(?:prose|doc-body|doc-content|article|p)\b/i.test(b.selector),
    );
    const hasOverwideMeasure = proseBlocks.some((b) => {
      if (/max-width\s*:\s*none\b/i.test(b.body)) return true;
      const chM = /max-width\s*:\s*([0-9]+(?:\.[0-9]+)?)ch\b/i.exec(b.body);
      if (chM?.[1] && Number(chM[1]) >= 90) return true;
      const pxM = /max-width\s*:\s*([0-9]+(?:\.[0-9]+)?)px\b/i.exec(b.body);
      if (pxM?.[1] && Number(pxM[1]) >= 1000) return true;
      return false;
    });
    if (hasOverwideMeasure) {
      reasons.push('prose container max-width exceeds comfortable reading measure (>= 90ch / >= 1000px or none)');
    }
  }

  if (reasons.length > 0) {
    findings.push({
      id: 'DOCS-WALL-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'readability',
      message: `Technical documentation readability defect: ${reasons.join('; ')}.`,
      fixHint:
        'Break long prose into scannable 3-5 line paragraphs with subheadings/code/callouts and constrain prose measure to 60-75ch.',
    });
  }

  return findings;
}

function checkFlowEdgeStatesStatic(board: BoardEntry, html: string, css: string): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const markup = stripScriptAndStyle(html);
  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  // 1. FLOW-EMPTY-01 (P1): Actionable Empty State Rule (explain context + provide CTA or calibration/unlock prerequisite)
  const emptyRe =
    /<(section|div|article|main|aside)\b([^>]*(?:data-state\s*=\s*["']empty["']|class\s*=\s*["'][^"']*\bempty-state\b[^"']*["'])[^>]*)>([\s\S]*?)<\/\1>/gi;
  let em: RegExpExecArray | null;
  while ((em = emptyRe.exec(markup)) !== null) {
    const attrs = em[2] ?? '';
    const inner = em[3] ?? '';
    const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const hasCta =
      /<button\b/i.test(inner) ||
      /<a\b[^>]*\bhref\s*=/i.test(inner) ||
      /\brole\s*=\s*["']button["']/i.test(inner) ||
      /\bdata-action\s*=/i.test(inner);
    const hasPrerequisiteGuidance =
      /\bdata-empty-reason\s*=\s*["'](?:calibrating|locked)["']/i.test(attrs) ||
      /\b(?:calibrat|unlock|takes\s+a\s+week|minimum\s+of|available\s+after)\b/i.test(text);

    const emptyReasons: string[] = [];
    if (text.length < 24) {
      emptyReasons.push(`bare stub copy ("${text.slice(0, 32)}") without plain-language explanation`);
    }
    if (!hasCta && !hasPrerequisiteGuidance) {
      emptyReasons.push('missing primary next-step CTA or explicit unlock/calibration prerequisite');
    }

    if (emptyReasons.length > 0) {
      const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      findings.push({
        id: 'FLOW-EMPTY-01',
        severity: 'P1',
        boardId: board.id,
        ...(ueId ? { ueId } : {}),
        layer: 0,
        category: 'flow-state',
        message: `Dead-end empty state detected: ${emptyReasons.join('; ')}.`,
        fixHint:
          'Follow the 3-part empty-state pattern: explain why the view is empty in plain language, add a calm visual anchor, and provide a clear primary CTA or unlock condition.',
      });
      break;
    }
  }

  // 2. FLOW-PAYWALL-01 (P0): Dark-pattern paywall (obscured dismiss control or microscopic/faded billing terms)
  const hasPaywall =
    /\bdata-pattern\s*=\s*["']paywall["']/i.test(markup) ||
    /\bclass\s*=\s*["'][^"']*\bpaywall\b/i.test(markup);

  if (hasPaywall) {
    const paywallReasons: string[] = [];
    for (const blk of cssBlocks) {
      const sel = blk.selector.toLowerCase();
      if (/\b(?:dismiss|paywall-close|close-btn)\b/.test(sel)) {
        const opM = /opacity\s*:\s*([0-9.]+)/i.exec(blk.body);
        if (opM?.[1] && Number(opM[1]) < 0.35) {
          paywallReasons.push(`dismiss control opacity ${opM[1]} < 0.35 (hidden close dark pattern)`);
        }
        const fsM = /font-size\s*:\s*([0-9.]+)px\b/i.exec(blk.body);
        if (fsM?.[1] && Number(fsM[1]) < 11) {
          paywallReasons.push(`dismiss control font-size ${fsM[1]}px < 11px`);
        }
        const dimM = /(?:^|[;\s])(?:width|height)\s*:\s*([0-9.]+)px\b/i.exec(blk.body);
        if (dimM?.[1] && Number(dimM[1]) < 20) {
          paywallReasons.push(`dismiss control size ${dimM[1]}px < 20px`);
        }
        if (/pointer-events\s*:\s*none|visibility\s*:\s*hidden/i.test(blk.body)) {
          paywallReasons.push('dismiss control is disabled or hidden');
        }
      }
      if (/\b(?:terms|fine-print|renewal|billing-note)\b/.test(sel)) {
        const fsM = /font-size\s*:\s*([0-9.]+)px\b/i.exec(blk.body);
        if (fsM?.[1] && Number(fsM[1]) < 11) {
          paywallReasons.push(`billing/renewal terms font-size ${fsM[1]}px < 11px`);
        }
        const opM = /opacity\s*:\s*([0-9.]+)/i.exec(blk.body);
        if (opM?.[1] && Number(opM[1]) < 0.45) {
          paywallReasons.push(`billing/renewal terms opacity ${opM[1]} < 0.45`);
        }
      }
    }

    if (paywallReasons.length > 0) {
      findings.push({
        id: 'FLOW-PAYWALL-01',
        severity: 'P0',
        boardId: board.id,
        layer: 0,
        category: 'flow-ethics',
        message: `Dark-pattern paywall violation: ${Array.from(new Set(paywallReasons)).join('; ')}.`,
        fixHint:
          'Keep paywall dismiss controls clearly visible (>= 24px target, full contrast) and display renewal/cancellation terms at >= 12px with WCAG AA contrast.',
      });
    }
  }

  // 3. FLOW-STATE-01 (P1): 5-State Lifecycle Completeness & Recoverable Error State Contract
  const hasFiveStateContract = /\bdata-flow-contract\s*=\s*["']5-state["']/i.test(markup);
  const stateReasons: string[] = [];
  if (hasFiveStateContract) {
    const requiredStates = ['ideal', 'empty', 'calibrating', 'loading', 'error'];
    const declaredStates = new Set<string>();
    const stateAttrRe = /\bdata-state\s*=\s*["']([^"']+)["']/gi;
    let stm: RegExpExecArray | null;
    while ((stm = stateAttrRe.exec(markup)) !== null) {
      if (stm[1]) declaredStates.add(stm[1].trim().toLowerCase());
    }
    const missingStates = requiredStates.filter((s) => !declaredStates.has(s));
    if (missingStates.length > 0) {
      stateReasons.push(`5-state flow contract missing state(s): ${missingStates.join(', ')}`);
    }
  }

  const errRe =
    /<(section|div|article|main|aside)\b([^>]*\bdata-state\s*=\s*["']error["'][^>]*)>([\s\S]*?)<\/\1>/gi;
  let erm: RegExpExecArray | null;
  while ((erm = errRe.exec(markup)) !== null) {
    const inner = erm[3] ?? '';
    const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const hasRecovery =
      /<button\b/i.test(inner) ||
      /<a\b[^>]*\bhref\s*=/i.test(inner) ||
      /\brole\s*=\s*["']button["']/i.test(inner) ||
      /\bdata-action\s*=/i.test(inner);
    if (text.length < 24 || !hasRecovery) {
      stateReasons.push(
        !hasRecovery
          ? 'error state lacks a visible recovery/retry action control'
          : `bare error stub ("${text.slice(0, 32)}") without plain-language cause`,
      );
      break;
    }
  }

  if (stateReasons.length > 0) {
    findings.push({
      id: 'FLOW-STATE-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'flow-state',
      message: `Lifecycle state contract defect: ${stateReasons.join('; ')}.`,
      fixHint:
        'Cover Ideal/Empty/Calibrating/Loading/Error states cleanly and ensure every error panel explains what failed in plain language with a recovery button.',
    });
  }

  // 4. P9-RFC-01 (P1): P9 Design RFC Framing Completeness (North Star + Non-Goals + >= 2 Divergent Options)
  const isDesignRfc = /\bdata-doc-type\s*=\s*["']design-rfc["']/i.test(markup);
  if (isDesignRfc) {
    const rfcReasons: string[] = [];
    if (!/\bdata-rfc-section\s*=\s*["']north-star["']/i.test(markup)) {
      rfcReasons.push('missing North Star metric section (data-rfc-section="north-star")');
    }
    if (!/\bdata-rfc-section\s*=\s*["']non-goals["']/i.test(markup)) {
      rfcReasons.push('missing explicit Non-Goals section (data-rfc-section="non-goals")');
    }
    const optionMatches = markup.match(/\bdata-rfc-option\s*=\s*["'][^"']+["']/gi) ?? [];
    if (optionMatches.length < 2) {
      rfcReasons.push(`only ${optionMatches.length} architectural option(s) explored (P9 RFC requires >= 2 divergent directions with tradeoffs)`);
    }
    if (rfcReasons.length > 0) {
      findings.push({
        id: 'P9-RFC-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'strategy',
        message: `P9 Design RFC framing incomplete: ${rfcReasons.join('; ')}.`,
        fixHint:
          'Define the North Star metric, explicit Non-Goals, and at least 2 strategically divergent design directions with an explicit tradeoff comparison before locking a single UI.',
      });
    }
  }

  return findings;
}

// Limit static contrast estimates to simple literal declarations. The browser
// audit owns the cascade, inherited surfaces and the final WCAG verdict.
function darkHeadingContrast(markup: string, blocks: CssRuleBlock[]) {
  const attrs = /<h1\b([^>]*)>/i.exec(markup)?.[1];
  if (attrs === undefined) return null;
  const classes = new Set(/\bclass\s*=\s*["']([^"']*)/i.exec(attrs)?.[1]?.split(/\s+/));
  const matchesHeading = (selector: string) => {
    if (/^h1$/i.test(selector)) return true;
    const cls = /^(?:h1)?\.([\w-]+)$/i.exec(selector)?.[1];
    return cls !== undefined && classes.has(cls);
  };
  const declarations = (matches: (selector: string) => boolean) => blocks
    .filter(b => b.selector.split(',').some(s => matches(s.trim())))
    .map(b => b.body).join(';');
  const root = declarations(s => /^(html|body|:root|:host|\.ag-board-root)$/i.test(s));
  const title = declarations(matchesHeading) + ';' + (/\bstyle\s*=\s*["']([^"']*)/i.exec(attrs)?.[1] ?? '');
  const value = (source: string, property: RegExp) => source.split(';').reverse()
    .map(d => property.exec(d)?.[1]?.trim()).find(v => v !== undefined);
  const backdrop = value(root + ';' + title, /^\s*background(?:-color|-image)?\s*:\s*(.+)/i);
  const ink = value(title, /^\s*color\s*:\s*(.+)/i);
  const bg = parseCssColor(backdrop ?? '');
  const fg = parseCssColor(ink ?? '');
  if (!fg || !bg || bg.a !== 1 || wcagRelativeLuminance(bg) >= 0.12) return null;
  return evaluateContrast(fg, bg);
}

export function checkAntiMediocrityAndAssetProbes(
  board: BoardEntry,
  html: string,
  css: string,
): EvalFinding[] {
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  if (isSpecSheet) return [];

  const findings: EvalFinding[] = [];
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const cleanedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const cssBlocks = parseSimpleCssRuleBlocks(cleanedCss);

  // Repeated peer sections can flatten the hierarchy. List entries and controls serve a different purpose.
  const isMobileOrApp =
    board.platform === 'ios' ||
    board.platform === 'android' ||
    board.platform === 'miniprogram' ||
    board.w <= 480;
  if (isMobileOrApp) {
    const borderedCardClasses = new Set<string>();
    const hasPanelBorder = (body: string) =>
      /(?:^|;)\s*border\s*:\s*(?!0(?:px)?\b)(?=[^;]*\b(?:solid|dashed|dotted|double)\b)[^;]+/i.test(body);
    const nonCardClassRe = /(?:^|[-_])(?:btn|button|input|tab|nav|pill|badge|chip|shell|frame|phone|modal|toast|sheet|dock|bar|fab)(?:$|[-_])/i;

    for (const blk of cssBlocks) {
      const hasBoxBorder = hasPanelBorder(blk.body);
      if (!hasBoxBorder) continue;
      // .grid .card styles the card, not every node with class grid.
      for (const selector of blk.selector.split(',')) {
        const subject = selector.trim().split(/[\s>+~]+/).at(-1) ?? '';
        const cls = /^\.([\w-]+)$/.exec(subject)?.[1];
        if (cls && !nonCardClassRe.test(cls)) borderedCardClasses.add(cls);
      }
    }

    // Count sibling panels per parent, resetting at real section boundaries.
    // A heading elsewhere on the board cannot exempt a different group.
    const parents = [{ tag: '', peers: 0, ignored: false }];
    let borderedCardCount = 0;
    for (const tag of markup.matchAll(/<(\/?)([a-z][\w-]*)\b([^>]*)>/gi)) {
      const name = tag[2]!.toLowerCase();
      const attrs = tag[3] ?? '';
      if (tag[1]) {
        if (parents.length > 1 && parents.at(-1)?.tag === name) parents.pop();
        continue;
      }
      const parent = parents.at(-1)!;
      const ignored = parent.ignored || /\b(?:data-ue-chrome|aria-hidden)\s*=\s*["']true["']|\bdata-eval-ignore\s*=/i.test(attrs);
      if (!STATIC_VOID_TAGS.has(name) && !attrs.endsWith('/')) parents.push({tag: name, peers: 0, ignored});
      if (ignored) continue;
      if (/^h[1-6]$/.test(name) || /\brole=["']heading["']/i.test(attrs)) parent.peers = 0;
      if (!/^(section|article|div)$/.test(name)) continue;
      const clsAttr = /\bclass\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
      const classes = clsAttr.split(/\s+/).filter(Boolean);
      const styleAttr = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';

      if (/\brole\s*=\s*["'](?:listitem|option|row|tab|button)["']/i.test(attrs)) continue;
      const inlineHasBorder = hasPanelBorder(styleAttr);
      if (classes.some(c => borderedCardClasses.has(c)) || inlineHasBorder) {
        borderedCardCount = Math.max(borderedCardCount, ++parent.peers);
      }
    }

    if (borderedCardCount >= 6) {
      findings.push({
        id: 'TASTE-CARDSOUP-01',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: 'taste',
        message: `Found ${borderedCardCount} sibling panels without intervening section headings. Check which decision leads.`,
        fixHint: 'Group related panels by task and preserve real list semantics. Check hierarchy at use size.',
      });
    }
  }

  const titleContrast = darkHeadingContrast(markup, cssBlocks);
  if (titleContrast && (!titleContrast.passesAALarge || !titleContrast.passesApcaLarge)) {
    findings.push({
      id: 'TASTE-COLOR-MUD-01', severity: 'P1', boardId: board.id, layer: 0, category: 'taste',
      message: `Dark heading contrast estimate: ${titleContrast.wcagRatio}:1, APCA Lc ${titleContrast.apcaLc}. Check the rendered surface.`,
      fixHint: 'Verify the actual backdrop and increase text separation where needed. Check WCAG and APCA separately.',
    });
  }

  // 3. ASSET-GAME-01 (P1): Game UI faking character portraits / inventory item art with crude hand-coded SVG wireframes
  const gameSignalPatterns: RegExp[] = [
    /\bbattle\s*pass\b/i,
    /\b(?:character|hero)\s*(?:portrait|sheet|select|avatar)\b/i,
    /\b(?:inventory|backpack\s*slots|loadout|equip(?:ment)?)\b/i,
    /\b(?:quest\s*log|active\s*quests|boss\s*raid|guild)\b/i,
    /\b(?:xp\s*bar|mana\s*bar|hit\s*points|stamina)\b/i,
    /\b(?:cozy\s*(?:farm|sim|village)|loot\s*chest|game\s*hud)\b/i,
  ];
  const explicitGameTag =
    /\bdata-(?:genre|domain)\s*=\s*["']game["']|\bdata-modality\s*=\s*["']game-hud["']|\bdata-pack\s*=\s*["'][^"']*game-ui[^"']*["']/i.test(
      html,
    );
  const gameSignalHits = gameSignalPatterns.filter((re) => re.test(html)).length;
  if (explicitGameTag || gameSignalHits >= 2) {
    const hasRealVisualAsset =
      /<img\b[^>]*\bsrc\s*=\s*["'][^"']+["']|<ag-image-slot\b|<ag-three-stage\b|<video\b/i.test(markup);
    const svgRe = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;
    let crudeArtSvgCount = 0;
    let firstSvgUeId: string | undefined;
    let sm: RegExpExecArray | null;
    while ((sm = svgRe.exec(markup)) !== null) {
      const attrs = sm[1] ?? '';
      const body = sm[2] ?? '';
      const widthM = /\bwidth\s*=\s*["']?(\d+)/i.exec(attrs);
      const heightM = /\bheight\s*=\s*["']?(\d+)/i.exec(attrs);
      const vbM = /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)/i.exec(attrs);
      const maxDim = Math.max(
        widthM ? Number(widthM[1]) : 0,
        heightM ? Number(heightM[1]) : 0,
        vbM ? Math.max(Number(vbM[1]), Number(vbM[2])) : 0,
      );
      const isArtSlot =
        /(?:portrait|character|avatar|hero-art|sprite|item-art|item-slot|weapon|armor|potion|pet|npc|relic|chest|boss|mascot|skin)/i.test(
          attrs,
        );
      const primCount = (body.match(/<(?:circle|ellipse|rect|polygon|line|path)\b/gi) ?? []).length;
      if ((isArtSlot || maxDim >= 48) && primCount >= 2) {
        crudeArtSvgCount += 1;
        if (!firstSvgUeId) {
          firstSvgUeId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
        }
      }
    }
    if (crudeArtSvgCount >= 1 && !hasRealVisualAsset) {
      findings.push({
        id: 'ASSET-GAME-01',
        severity: 'P1',
        boardId: board.id,
        ...(firstSvgUeId ? { ueId: firstSvgUeId } : {}),
        layer: 0,
        category: 'assets',
        message: `Game UI fakes character/item art using ${crudeArtSvgCount} hand-coded inline SVG wireframe(s) without real <img>, <ag-image-slot>, or <ag-three-stage> visual assets.`,
        fixHint:
          'Generate real portrait/item raster art into .design/assets/ (referenced via <img> or <ag-image-slot>) or mount an interactive <ag-three-stage> 3D model instead of wireframe SVG stick figures.',
      });
    }
  }

  // 4. FLOW-MOTION-01 (P1): Copy promising live animation / 360° spin / breathing glow without real motion/3D/video
  const isDocOrRfc = /\bdata-doc-type\s*=\s*["'](?:design-rfc|tech-docs)["']/i.test(markup);
  if (!isDocOrRfc) {
    const visibleCopy = markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const motionPromiseRe =
      /(?:入场动画|开场动画|出场动画|待机呼吸光效|呼吸光效|粒子特效|骨骼动画|实时光追|360°\s*(?:旋览|旋转|全景|展示|预览)|360\s*deg(?:ree)?\s*(?:spin|rotation|orbit|view)|live\s+animation|animated\s+(?:intro|entrance|preview|hero|transition)|interactive\s+3d\s+(?:spin|turntable|orbit))/i;
    const promiseMatch = motionPromiseRe.exec(visibleCopy);
    if (promiseMatch) {
      const hasRealMotion =
        /@keyframes\s+[a-zA-Z0-9_-]+/i.test(cleanedCss) ||
        /<(?:video|ag-motion-stage|ag-three-stage)\b/i.test(markup) ||
        board.renderMode === 'webgl-3d';
      if (!hasRealMotion) {
        findings.push({
          id: 'FLOW-MOTION-01',
          severity: 'P1',
          boardId: board.id,
          layer: 0,
          category: 'flow-motion',
          message: `Honesty violation: visible copy promises "${promiseMatch[0]}" while the board contains zero @keyframes, <video>, <ag-motion-stage>, or <ag-three-stage>.`,
          fixHint:
            'Either implement real CSS @keyframes / <video> / <ag-motion-stage> / <ag-three-stage> motion or remove unbuilt animation/360° claims from visible UI copy.',
        });
      }
    }
  }

  // 5. COPY-META-LEAK-01 (P1): Leaked internal design-system / scaffold / debug / prompt-leakage copy in visible UI text
  const proseMarkup = markup.replace(/<(?:code|pre)\b[^>]*>[\s\S]*?<\/(?:code|pre)>/gi, ' ');
  const visibleProse = proseMarkup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const metaLeakReasons: string[] = [];
  if (/Style-Agnostic\s+Scaffold/i.test(visibleProse)) {
    metaLeakReasons.push('scaffold placeholder "Style-Agnostic Scaffold"');
  }
  const statusCodeM = /状态编码\s*[:：][^。\n]{0,24}/.exec(visibleProse);
  if (statusCodeM) {
    metaLeakReasons.push(`internal design-system note "${statusCodeM[0].trim()}"`);
  }
  const slotRefM = /对照\s*[:：]\s*主手/.exec(visibleProse);
  if (slotRefM) {
    metaLeakReasons.push(`prototype debug caption "${slotRefM[0]}"`);
  }
  if (board.platform !== 'deck') {
    const vpDimM = /(?:^|[\s·•|/(-])((?:1440|1280|393|375)\s*[×x]\s*(?:900|852|812|720))(?:$|[\s·•|/)])/.exec(
      visibleProse,
    );
    if (vpDimM?.[1]) {
      metaLeakReasons.push(`leaked viewport dimensions "${vpDimM[1]}" in visible UI text`);
    }
  }
  const navTabRe =
    /<(?:nav\b[^>]*>[\s\S]*?<\/nav>|(?:button|a)\b[^>]*\brole\s*=\s*["']tab["'][^>]*>[\s\S]*?<\/(?:button|a)>)/gi;
  let nm: RegExpExecArray | null;
  let hasMaterialPromptTab = false;
  while ((nm = navTabRe.exec(proseMarkup)) !== null) {
    const tabItemRe = /<(?:button|a|span)\b[^>]*>([\s\S]*?)<\/(?:button|a|span)>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tabItemRe.exec(nm[0])) !== null) {
      const label = (tm[1] ?? '').replace(/<[^>]+>/g, '').trim();
      if (label === '材质') {
        hasMaterialPromptTab = true;
        break;
      }
    }
    if (hasMaterialPromptTab) break;
  }
  if (hasMaterialPromptTab) {
    metaLeakReasons.push('bottom navigation tab literally labeled "材质" (prompt leakage)');
  }
  if (metaLeakReasons.length > 0) {
    findings.push({
      id: 'COPY-META-LEAK-01',
      severity: 'P1',
      boardId: board.id,
      layer: 0,
      category: 'copy-hygiene',
      message: `Leaked internal scaffold/debug/prompt copy in visible UI: ${metaLeakReasons.join('; ')}.`,
      fixHint:
        'Remove internal design-system jargon, viewport pixel dimensions, prototype captions, and prompt-leaked tab names ("材质") from user-facing copy.',
    });
  }

  // 6. ASSET-DUP-01 (P1): Same raster image src duplicated >= 3 times across distinct <img> elements on one board
  const imgTagRe = /<img\b([^>]*)>/gi;
  const rasterCounts = new Map<string, { count: number; firstUeId?: string }>();
  let im: RegExpExecArray | null;
  while ((im = imgTagRe.exec(markup)) !== null) {
    const attrs = im[1] ?? '';
    const srcM = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const src = srcM?.[1]?.trim() ?? '';
    if (!src) continue;
    const isRasterPath = /\.(?:png|jpe?g|webp)(?:[?#]|$)/i.test(src);
    const isLargeDataRaster = /^data:image\/(?:png|jpeg|webp);/i.test(src) && src.length > 200;
    if (!isRasterPath && !isLargeDataRaster) continue;

    // Ignore tiny decorative icons (<= 28px)
    const wAttr = /\bwidth\s*=\s*["']?(\d+)/i.exec(attrs)?.[1];
    const hAttr = /\bheight\s*=\s*["']?(\d+)/i.exec(attrs)?.[1];
    const styleAttr = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? '';
    const wStyle = /(?:^|;)\s*width\s*:\s*([0-9.]+)px\b/i.exec(styleAttr)?.[1];
    const hStyle = /(?:^|;)\s*height\s*:\s*([0-9.]+)px\b/i.exec(styleAttr)?.[1];
    const wNum = wAttr ? Number(wAttr) : wStyle ? Number(wStyle) : undefined;
    const hNum = hAttr ? Number(hAttr) : hStyle ? Number(hStyle) : undefined;
    if ((wNum !== undefined && wNum <= 28) || (hNum !== undefined && hNum <= 28)) continue;

    const existing = rasterCounts.get(src);
    const ueId = /\bdata-ue-id\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (existing) {
      existing.count += 1;
    } else {
      rasterCounts.set(src, { count: 1, firstUeId: ueId });
    }
  }
  for (const [src, info] of rasterCounts.entries()) {
    if (info.count >= 3) {
      const displaySrc = src.startsWith('data:') ? `${src.slice(0, 32)}...` : src.slice(0, 64);
      findings.push({
        id: 'ASSET-DUP-01',
        severity: 'P1',
        boardId: board.id,
        ...(info.firstUeId ? { ueId: info.firstUeId } : {}),
        layer: 0,
        category: 'assets',
        message: `Duplicate raster asset "${displaySrc}" reused ${info.count} times across distinct <img> slots (ceiling <= 2).`,
        fixHint:
          'Generate distinct item/tier/portrait artwork for each inventory or reward slot instead of repeating identical raster assets 3+ times.',
      });
      break;
    }
  }

  return findings;
}

export function runStaticProbesForBoard(ctx: StaticProbeContext): StaticProbeBoardResult {
  const { board, html, rawSource, tokenValues, activeRules, ueSpec, allowEmoji, isWireframe } = ctx;
  const css = extractCssFromHtml(html);
  const findings: EvalFinding[] = [];

  // Check CSP / forbidden browser constructs against rawSource (before compiler strips external URLs/iframes)
  // as well as compiled html (in case an expanded <ag-part> introduced an external ref).
  const csp = checkExternalUrlsAndCsp(board.id, rawSource ? `${rawSource}\n${html}` : html);
  findings.push(...csp.findings);

  const ueid = checkUeIdCoverage(board.id, html);
  findings.push(...ueid.findings);

  const dtarRes = computeDtar(board.id, css, tokenValues, isWireframe);
  findings.push(...dtarRes.findings);

  const slop = checkAntiSlop(board.id, html, css, allowEmoji);
  findings.push(...slop.findings);

  findings.push(...checkDeckCanonicalRules(board, css));
  findings.push(...checkUeSpecCompliance(board, css, ueSpec));
  findings.push(...checkLayoutAndTypographyStatic(board, html, css, ueSpec));
  findings.push(...checkTableStaticGuardrails(board, html, css, ueSpec));
  findings.push(...checkArchitectureSeparation(board, html, rawSource));
  findings.push(...checkTechnicalDiagramStatic(board, html));
  findings.push(...checkTechDocsWallStatic(board, html, css));
  findings.push(...checkFlowEdgeStatesStatic(board, html, css));
  findings.push(...checkAntiMediocrityAndAssetProbes(board, html, css));

  const emittedRuleIds = new Set<string>(findings.map((f) => f.id));
  if (activeRules && activeRules.length > 0) {
    for (const rule of activeRules) {
      if (!isPackRuleApplicableToPlatform(rule, board.platform)) continue;
      // The web pack's regex alone cannot see mixed text or project overrides.
      if (rule.id === 'WEB-CJK-STACK-01' && !emittedRuleIds.has('TYPE-CJK-01')) continue;
      const finding = evaluateSinglePackStaticRule(board.id, html, css, rule);
      if (finding) {
        findings.push(finding);
        emittedRuleIds.add(finding.id);
      }
    }
  }

  findings.push(...checkStaticPlatformHeuristics(board, html, css, emittedRuleIds));

  return {
    boardId: board.id,
    findings,
    metrics: {
      dtar: dtarRes.dtar,
      slopFlags: slop.slopFlags,
      ueIdCoverage: Math.round(ueid.coverage * 1000) / 1000,
      externalUrlCount: csp.count,
    },
  };
}

/** Advisory only. A replay of the delivered board decides whether an action works. */
// Compare the compiled controls because the author may have omitted an ID
// that the previous compiler generated. A label match is only a repair hint.
export function controlChanges(boardId:string, before: UeIdNodeSummary[], after: UeIdNodeSummary[]): EvalFinding[] {
  const buttons = (items: UeIdNodeSummary[]) => items.filter(item =>
    item.tag === 'button' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(item.ueId));
  const previous=buttons(before), next=buttons(after);
  const ids = new Set(next.map(item=>item.ueId));
  const missing = previous.filter(item=>!ids.has(item.ueId));
  if (!missing.length) return [];
  const unique = (list: UeIdNodeSummary[]) => {
    const byName = new Map<string,string | null>();
    for (const {label,ueId} of list) {
      if (!label?.trim()) continue;
      byName.set(label, byName.has(label) ? null : ueId);
    }
    return byName;
  };
  const names=unique(previous), replacements=unique(next);
  const originalIds=new Set(previous.map(item=>item.ueId));
  const detail=missing.slice(0,12).map(({ueId,label})=>{
    const candidate=label && names.get(label)===ueId && replacements.get(label);
    return candidate && !originalIds.has(candidate) ? ueId+' (possible rename to '+candidate+')' : ueId;
  });
  return [{
    id:'FLOW-BUTTON-CHANGE', severity:'P2', layer:0, category:'interaction', boardId,
    message:missing.length+' previous button ID(s) absent from compiled buttons: '+detail.join(', ')+'.',
    fixHint:'For unchanged actions restore the original data-ue-id and its references. Verify behavior, then replay the original plan. A possible rename is unverified. Explain intentional changes separately.',
  }];
}

export function checkController(boardId: string, logic: string, html = ''): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const warn = (id: string, message: string, fixHint: string) => {
    findings.push({ boardId, id, layer: 0, category: 'interaction', severity: 'P2', message, fixHint });
  };
  // Early author feedback only. Delegation and framework wiring cannot be
  // inferred from the absence of a static action attribute.
  if (html && logic.includes('onAction') && !/addEventListener|\bonclick\b|dataset\.action\s*=/.test(logic)) {
    const unbound = new Set<string>();
    for (const { kind, tagName, attrs } of scanHtmlTags(html)) {
      if (kind !== 'open' || tagName !== 'button' || attrs.get('type') !== 'button') continue;
      if (['disabled','hidden','inert','data-action','data-flow-to','data-flow-choice','onclick','popovertarget','commandfor'].some(k => attrs.has(k)) ||
          attrs.get('aria-disabled') === 'true') continue;
      const id = attrs.get('data-ue-id');
      if (id && /^[a-zA-Z0-9_.:-]{1,96}$/.test(id)) unbound.add(id);
    }
    if (unbound.size) warn('FLOW-UNBOUND',
      'No direct action mapping on '+unbound.size+' button(s). Check '+[...unbound].slice(0,12).join(', ')+'.',
      'Test real clicks. Preserve existing IDs, including generated IDs when revising markup. Make the promised outcome visible and reversible. Report unavailable operations honestly.');
  }
  // Only flag the concrete mismatch between a static control and a literal
  // registration. Dynamic actions must still be exercised in the browser.
  if (html && logic.includes('onAction') && !/dataset\.action\s*=|data-action/i.test(logic)) {
    const actions = new Set<string>();
    const controls = new Set<string>();
    for (const tag of scanHtmlTags(html)) {
      if (tag.kind === 'close') continue;
      const action = tag.attrs.get('data-action');
      const id = tag.attrs.get('data-ue-id');
      if (action) actions.add(action);
      if (id && (tag.tagName === 'button' || tag.attrs.get('role') === 'button')) controls.add(id);
    }
    const missing = new Set<string>();
    for (const match of logic.matchAll(/^\s*onAction\(\s*['"]([\w:.-]{1,96})['"]\s*,/gm)) {
      const name = match[1]!;
      if (controls.has(name) && !actions.has(name)) missing.add(name);
    }
    if (missing.size) {
      warn('FLOW-BINDING-01', 'Matching control IDs have no matching data-action for ' + [...missing].slice(0,5).join(', ') + '.',
        'Add data-action matching onAction to the trigger. data-ue-id alone identifies a layer. Replay each click.');
    }
  }
  const handler = /^\s*onAction\(\s*['"][^'"]+['"]\s*,\s*(?:async\s+)?\(?\s*(\w+)\s*\)?\s*=>\s*\{?([^{}]{0,400})/gm;
  for (const match of logic.matchAll(handler)) {
    const first = match[1];
    if (first && new RegExp('\\b' + first + '\\s*\\.\\s*(?:getAttribute|setAttribute|classList|dataset)\\b').test(match[2] ?? '')) {
      warn('FLOW-HANDLER-01', 'A click event appears to be used as a DOM element.',
        'Use onAction(name, (event, element) => ...), then replay the action on the preview.');
      break;
    }
  }
  const init = /^\s*export\s+default\s+function\s+(\w+)\s*\(\s*boardRoot\s*,\s*onAction\s*\)/.exec(logic);
  if (init && init[1] && !new RegExp('\\b' + init[1] + '\\s*\\(').test(logic.slice(init.index + init[0].length))) {
    warn('FLOW-INIT-01', 'The preview runs a classic script. A default export alone does not initialize the board.',
      'Register handlers at the top level or call the initializer once with boardRoot and onAction.');
  }
  return findings;
}
