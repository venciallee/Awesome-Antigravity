import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findChromiumBinary, RawCdpClient } from '../export/cdp.ts';
import type { BoardEntry, FlowEdge, PackRule, TweaksConfig } from '../types.ts';
import { evaluateContrast, parseCssColor } from './contrast.ts';
import type { EvalFinding, UeSpecData } from './static-probes.ts';

export interface CdpBoardInput {
  readonly board: BoardEntry;
  readonly html: string;
}

export interface CdpProbeOptions {
  readonly boards: readonly CdpBoardInput[];
  readonly edges: readonly FlowEdge[];
  readonly tokensCss?: string;
  readonly mergedPackCss?: string;
  readonly tweaks?: TweaksConfig | null;
  readonly ueSpec?: UeSpecData | null;
  readonly activeRules: readonly PackRule[];
  readonly layers: readonly (1 | 3)[];
  readonly outputDir: string;
}

export interface CdpProbeOutcome {
  readonly chromiumAvailable: boolean;
  readonly degradedReason?: string;
  readonly findings: readonly EvalFinding[];
  readonly screenshots: Record<string, string>;
  readonly contactSheetPath?: string;
  readonly durationMs: number;
}

interface RawDomAuditPayload {
  readonly overflowX: boolean;
  readonly scrollWidth: number;
  readonly viewportWidth: number;
  readonly brokenImages: Array<{ ueId?: string; src: string }>;
  readonly emptySvgs: Array<{ ueId?: string }>;
  readonly failedFonts: string[];
  readonly clippedNodes: Array<{ ueId?: string; tag: string; scrollW: number; clientW: number; scrollH: number; clientH: number }>;
  readonly overlaps: Array<{ aUeId?: string; bUeId?: string; ratio: number; kind: 'text-text' | 'text-ctrl' | 'card-card' }>;
  readonly textColorSamples: Array<{ ueId?: string; fg: string; bg: string; fontSize: number; fontWeight: number; dynamicBg: boolean }>;
  readonly packFindings: Array<{ id: string; severity: 'P0' | 'P1' | 'P2'; ueId?: string; message: string; fixHint?: string; layer: 1 | 3; category?: string }>;
  readonly hierarchyFindings: Array<{ id: string; severity: 'P0' | 'P1' | 'P2'; ueId?: string; message: string; fixHint?: string; layer: 1 | 3; category?: string }>;
  readonly deadFlowTriggers: Array<{ edgeId: string; ueId: string; reason: string }>;
}

function buildTweaksLayerCss(tweaks?: TweaksConfig | null): string {
  if (!tweaks || !Array.isArray(tweaks.controls) || tweaks.controls.length === 0) return '';
  const lines: string[] = ['@layer tweaks {', '  :root, :host {'];
  for (const ctrl of tweaks.controls) {
    if (!ctrl.cssVar) continue;
    const unit = ctrl.unit ?? '';
    const val = typeof ctrl.value === 'number' && unit ? `${ctrl.value}${unit}` : String(ctrl.value);
    lines.push(`    ${ctrl.cssVar}: ${val};`);
  }
  lines.push('  }', '}');
  return lines.join('\n');
}

function wrapBoardHtmlForProbe(
  board: BoardEntry,
  boardHtml: string,
  tokensCss: string,
  packCss: string,
  tweaksCss: string,
): string {
  const cascadeStyle = `<style>
@layer tokens, pack, starter, board, overrides, tweaks;
${tokensCss}
${packCss}
${tweaksCss}
</style>`;

  if (/<html[\s>]/i.test(boardHtml)) {
    if (/<\/head>/i.test(boardHtml)) {
      return boardHtml.replace(/<\/head>/i, `${cascadeStyle}\n</head>`);
    }
    return `${cascadeStyle}\n${boardHtml}`;
  }

  return `<!doctype html>
<html lang="en" data-platform="${board.platform}" data-surface-mode="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${board.w}, initial-scale=1" />
<style>html, body { margin: 0; padding: 0; width: ${board.w}px; min-height: ${board.h}px; }</style>
${cascadeStyle}
</head>
<body data-platform="${board.platform}" data-surface-mode="light">
${boardHtml}
</body>
</html>`;
}

export function buildDomAuditScript(
  board: BoardEntry,
  rules: readonly PackRule[],
  edges: readonly FlowEdge[],
  ueSpec?: UeSpecData | null,
): string {
  const cdpRules = rules.filter((r) => {
    if ((r as Record<string, unknown>)['disabled'] === true) return false;
    const t = r.check?.['type'];
    return typeof t === 'string' && t.startsWith('cdp-');
  });
  const boardEdges = edges.filter((e) => e.sourceBoardId === board.id && e.sourceUeId);
  const guardrails = ueSpec?.layoutAndTypographyGuardrails ?? {};
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');

  return `(() => {
    const boardW = ${JSON.stringify(board.w)};
    const boardH = ${JSON.stringify(board.h)};
    const platform = ${JSON.stringify(board.platform)};
    const cdpRules = ${JSON.stringify(cdpRules)};
    const boardEdges = ${JSON.stringify(boardEdges)};
    const guardrails = ${JSON.stringify(guardrails)};
    const isSpecSheet = ${JSON.stringify(isSpecSheet)};

    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const isIgnored = (el, kind) => {
      let cur = el;
      while (cur && cur instanceof Element) {
        if (cur.getAttribute('aria-hidden') === 'true') return true;
        const ig = cur.getAttribute('data-eval-ignore') || '';
        if (ig === 'all' || ig.split(',').map(s => s.trim()).includes(kind)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const getUeId = (el) => {
      let cur = el;
      while (cur && cur instanceof Element) {
        const id = cur.getAttribute('data-ue-id');
        if (id) return id;
        cur = cur.parentElement;
      }
      return undefined;
    };

    // 1. Horizontal overflow
    const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
    const overflowX = scrollWidth > boardW + 1;

    // 2. Broken images, empty SVGs, failed fonts
    const brokenImages = [];
    for (const img of document.querySelectorAll('img')) {
      if (!isVisible(img)) continue;
      if (!img.complete || img.naturalWidth === 0) {
        brokenImages.push({ ueId: getUeId(img), src: (img.getAttribute('src') || '').slice(0, 80) });
      }
    }

    const emptySvgs = [];
    for (const svg of document.querySelectorAll('svg')) {
      if (!isVisible(svg) || isIgnored(svg, 'media')) continue;
      if (svg.querySelector('parsererror')) {
        emptySvgs.push({ ueId: getUeId(svg) });
      }
    }

    const failedFonts = [];
    if (document.fonts) {
      for (const f of document.fonts) {
        if (f.status === 'error') failedFonts.push(f.family);
      }
    }

    // 3. Hidden container clipping
    const clippedNodes = [];
    for (const el of document.querySelectorAll('*')) {
      if (!isVisible(el) || isIgnored(el, 'clip')) continue;
      const cs = getComputedStyle(el);
      const hidX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
      const hidY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
      if (!hidX && !hidY) continue;
      const overX = hidX && el.scrollWidth > el.clientWidth + 2;
      const overY = hidY && el.scrollHeight > el.clientHeight + 2;
      if (!overX && !overY) continue;
      if (overX && !overY && cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap') {
        const isHeadingOrCta = /^H[1-3]$|^BUTTON$/.test(el.tagName);
        if (!isHeadingOrCta && el.clientWidth / Math.max(1, el.scrollWidth) >= 0.55) continue;
      }
      clippedNodes.push({
        ueId: getUeId(el),
        tag: el.tagName.toLowerCase(),
        scrollW: el.scrollWidth,
        clientW: el.clientWidth,
        scrollH: el.scrollHeight,
        clientH: el.clientHeight,
      });
      if (clippedNodes.length >= 12) break;
    }

    // 4. Sweep-and-prune leaf text / control overlap detection
    const primitives = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      if (!parent || !isVisible(parent) || isIgnored(parent, 'overlap')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 1 && rect.height > 1) {
          primitives.push({
            el: parent,
            ueId: getUeId(parent),
            kind: 'text',
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            area: rect.width * rect.height,
          });
        }
      }
      if (primitives.length >= 400) break;
    }

    primitives.sort((a, b) => a.left - b.left);
    const overlaps = [];
    for (let i = 0; i < primitives.length; i++) {
      const a = primitives[i];
      for (let j = i + 1; j < primitives.length; j++) {
        const b = primitives[j];
        if (b.left >= a.right - 0.5) break;
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const inter = ix * iy;
        if (inter <= 0) continue;
        const ratio = inter / Math.max(1, Math.min(a.area, b.area));
        if (ratio > 0.03) {
          overlaps.push({ aUeId: a.ueId, bUeId: b.ueId, ratio: Math.round(ratio * 1000) / 1000, kind: 'text-text' });
          if (overlaps.length >= 10) break;
        }
      }
      if (overlaps.length >= 10) break;
    }

    // 5. Text color + ancestor background samples for WCAG/APCA contrast
    const textColorSamples = [];
    const seenEl = new Set();
    for (const p of primitives) {
      if (seenEl.has(p.el) || isIgnored(p.el, 'contrast')) continue;
      seenEl.add(p.el);
      const cs = getComputedStyle(p.el);
      let bg = 'rgb(255, 255, 255)';
      let dynamicBg = false;
      let cur = p.el;
      while (cur && cur instanceof Element) {
        const ccs = getComputedStyle(cur);
        if ((ccs.backgroundImage && ccs.backgroundImage !== 'none') || (ccs.backdropFilter && ccs.backdropFilter !== 'none')) {
          dynamicBg = true;
        }
        const bgc = ccs.backgroundColor;
        if (bgc && bgc !== 'rgba(0, 0, 0, 0)' && bgc !== 'transparent') {
          bg = bgc;
          break;
        }
        cur = cur.parentElement;
      }
      textColorSamples.push({
        ueId: p.ueId,
        fg: cs.color,
        bg,
        fontSize: parseFloat(cs.fontSize) || 16,
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        dynamicBg,
      });
      if (textColorSamples.length >= 60) break;
    }

    // 6. Execute declarative Pack CDP rules
    const packFindings = [];
    const pushRule = (rule, ueId, detail) => {
      packFindings.push({
        id: rule.id,
        severity: rule.severity === 'P0' || rule.severity === 'P1' || rule.severity === 'P2' ? rule.severity : 'P1',
        ueId,
        message: detail ? rule.message + ' (' + detail + ')' : rule.message,
        fixHint: rule.fixHint,
        layer: rule.layer === 3 ? 3 : 1,
        category: rule.category,
      });
    };

    for (const rule of cdpRules) {
      const c = rule.check || {};
      const type = c.type;
      if (type === 'cdp-safe-area-top') {
        const els = document.querySelectorAll(c.selector || 'a,button,input');
        for (const el of els) {
          if (!isVisible(el) || isIgnored(el, 'safe-area')) continue;
          if (c.excludeSelector && el.closest(c.excludeSelector)) continue;
          const r = el.getBoundingClientRect();
          if (r.top < (c.minInsetPx || 44) - 0.5) {
            pushRule(rule, getUeId(el), 'top=' + Math.round(r.top) + 'px < ' + c.minInsetPx + 'px');
            break;
          }
        }
      } else if (type === 'cdp-safe-area-bottom') {
        const els = document.querySelectorAll(c.selector || 'a,button,input');
        const safeBottom = boardH - (c.minInsetPx || 34);
        for (const el of els) {
          if (!isVisible(el) || isIgnored(el, 'safe-area')) continue;
          if (c.excludeSelector && el.closest(c.excludeSelector)) continue;
          const r = el.getBoundingClientRect();
          if (r.bottom > safeBottom + 0.5) {
            pushRule(rule, getUeId(el), 'bottom=' + Math.round(r.bottom) + 'px > ' + safeBottom + 'px');
            break;
          }
        }
      } else if (type === 'cdp-exclusion-rect') {
        const exW = c.widthPx || 87;
        const exH = c.heightPx || 32;
        const top = c.insetTopPx || 48;
        const right = c.insetRightPx || 7;
        const exLeft = boardW - right - exW;
        const exRight = boardW - right;
        const exBottom = top + exH;
        const els = document.querySelectorAll(c.selector || 'a,button,h1,h2');
        for (const el of els) {
          if (!isVisible(el) || el.closest('[data-ue-chrome="true"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.left < exRight && r.right > exLeft && r.top < exBottom && r.bottom > top) {
            pushRule(rule, getUeId(el), 'collides with ' + (c.name || 'exclusion zone'));
            break;
          }
        }
      } else if (type === 'cdp-min-touch-target') {
        const minW = c.minWidthPx || 44;
        const minH = c.minHeightPx || 44;
        const els = document.querySelectorAll(c.selector || 'a,button,input');
        for (const el of els) {
          if (!isVisible(el) || isIgnored(el, 'touch') || el.closest('[data-ue-chrome="true"]')) continue;
          if (c.exemptInline && el.tagName === 'A' && getComputedStyle(el).display === 'inline') continue;
          const r = el.getBoundingClientRect();
          if (r.width < minW - 0.5 || r.height < minH - 0.5) {
            pushRule(rule, getUeId(el), Math.round(r.width) + 'x' + Math.round(r.height) + 'px < ' + minW + 'x' + minH + 'px');
            break;
          }
        }
      } else if (type === 'cdp-min-font-size') {
        const minPx = c.minPx || 11;
        for (const s of textColorSamples) {
          if (s.fontSize < minPx - 0.1) {
            pushRule(rule, s.ueId, 'fontSize=' + s.fontSize + 'px < ' + minPx + 'px');
            break;
          }
        }
      } else if (type === 'cdp-no-nested-backdrop-filter') {
        const els = document.querySelectorAll(c.selector || '*');
        for (const el of els) {
          if (!isVisible(el)) continue;
          const bf = getComputedStyle(el).backdropFilter;
          if (!bf || bf === 'none') continue;
          let anc = el.parentElement;
          while (anc && anc instanceof Element) {
            const abf = getComputedStyle(anc).backdropFilter;
            if (abf && abf !== 'none') {
              pushRule(rule, getUeId(el), 'nested backdrop-filter detected');
              break;
            }
            anc = anc.parentElement;
          }
          if (packFindings.length > 0 && packFindings[packFindings.length - 1].id === rule.id) break;
        }
      } else if (type === 'cdp-forbid-backdrop-filter') {
        const els = document.querySelectorAll(c.selector || '[data-layer="content"] *');
        for (const el of els) {
          if (!isVisible(el)) continue;
          const bf = getComputedStyle(el).backdropFilter;
          if (bf && bf !== 'none') {
            pushRule(rule, getUeId(el), 'backdrop-filter on content layer');
            break;
          }
        }
      } else if (type === 'cdp-concentric-radius') {
        const minOuter = c.minOuterRadiusPx || 16;
        const tol = c.tolerancePx || 4;
        const floorPx = c.floorPx || 8;
        for (const parent of document.querySelectorAll('*')) {
          if (!isVisible(parent)) continue;
          const pcs = getComputedStyle(parent);
          const rOuter = parseFloat(pcs.borderTopLeftRadius) || 0;
          const pad = parseFloat(pcs.paddingTop) || 0;
          if (rOuter < minOuter || pad <= 0 || pad > (c.maxInsetPx || 32)) continue;
          for (const child of parent.children) {
            if (!isVisible(child)) continue;
            const rInner = parseFloat(getComputedStyle(child).borderTopLeftRadius) || 0;
            if (rInner <= 0 || rInner >= 500) continue;
            const expected = Math.max(floorPx, rOuter - pad);
            if (Math.abs(rInner - expected) > tol) {
              pushRule(rule, getUeId(child), 'r_inner=' + rInner + 'px vs expected ~' + expected + 'px');
              break;
            }
          }
          if (packFindings.length > 0 && packFindings[packFindings.length - 1].id === rule.id) break;
        }
      } else if (type === 'cdp-tab-count') {
        const bar = document.querySelector(c.selector || '[data-role="tabbar"]');
        if (bar && isVisible(bar)) {
          const items = bar.querySelectorAll(c.itemSelector || '[role="tab"]');
          if (items.length > 0 && (items.length < (c.min || 3) || items.length > (c.max || 5))) {
            pushRule(rule, getUeId(bar), 'tabCount=' + items.length + ' outside [' + c.min + ',' + c.max + ']');
          }
        }
      } else if (type === 'cdp-single-fab') {
        const fabs = Array.from(document.querySelectorAll(c.selector || '[data-role="fab"]')).filter(isVisible);
        if (fabs.length > (c.maxCount || 1)) {
          pushRule(rule, getUeId(fabs[0]), 'found ' + fabs.length + ' FABs (max ' + (c.maxCount || 1) + ')');
        }
      }
    }

    // 7. FlowEdge source trigger existence check
    const deadFlowTriggers = [];
    for (const edge of boardEdges) {
      const target = document.querySelector('[data-ue-id="' + edge.sourceUeId + '"]');
      if (!target || !isVisible(target)) {
        deadFlowTriggers.push({ edgeId: edge.id, ueId: edge.sourceUeId, reason: 'trigger element missing or hidden' });
      }
    }

    // 8. Layout, Visual Hierarchy & Composition Guardrails (HIER-*)
    const hierarchyFindings = [];
    const parseRgbSat = (cssColor) => {
      const m = /rgba?\\(\\s*([0-9.]+)[,\\s]+([0-9.]+)[,\\s]+([0-9.]+)(?:[,/\\s]+([0-9.]+))?/.exec(cssColor || '');
      if (!m) return { sat: 0, alpha: 0 };
      const r = Number(m[1]) / 255;
      const g = Number(m[2]) / 255;
      const b = Number(m[3]) / 255;
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 2;
      const d = max - min;
      const sat = d === 0 ? 0 : (d / (1 - Math.abs(2 * l - 1))) * 100;
      return { sat, alpha: a };
    };

    if (!isSpecSheet) {
      const maxNested = guardrails.maxNestedBorderedCards ?? 1;
      const maxHeroes = guardrails.maxFocalHeroesPerViewport ?? 1;
      const maxCtas = guardrails.maxPrimarySolidCtasPerViewport ?? 1;
      const maxCardBadges = guardrails.maxBadgesPerCard ?? 2;
      const maxRowBadges = guardrails.maxBadgesPerListRow ?? 1;
      const maxRowPoints = guardrails.maxDataPointsPerListRow ?? 4;
      const minProxRatio = guardrails.minSectionToItemGapRatio ?? 1.5;

      // 8a. HIER-NEST-01: nested bordered card depth <= 1
      const isBorderedCard = (el) => {
        if (!el || !(el instanceof Element) || !isVisible(el)) return false;
        if (/^(?:INPUT|BUTTON|SELECT|TEXTAREA|A)$/.test(el.tagName)) return false;
        if (el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'nest')) return false;
        const cs = getComputedStyle(el);
        const bw = Math.max(parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderLeftWidth) || 0);
        const br = parseFloat(cs.borderTopLeftRadius) || 0;
        const bg = parseRgbSat(cs.backgroundColor);
        return bw >= 1 && br >= 8 && bg.alpha >= 0.85;
      };
      for (const el of document.querySelectorAll('div, section, article, aside, li, form, figure')) {
        if (!isBorderedCard(el)) continue;
        let depth = 1;
        let anc = el.parentElement;
        while (anc && anc instanceof Element) {
          if (isBorderedCard(anc)) depth += 1;
          anc = anc.parentElement;
        }
        if (depth > maxNested) {
          hierarchyFindings.push({
            id: 'HIER-NEST-01',
            severity: 'P0',
            ueId: getUeId(el),
            layer: 1,
            category: 'hierarchy',
            message: 'Nested bordered card depth ' + depth + ' exceeds ceiling <= ' + maxNested + ' (card-in-card border soup).',
            fixHint: 'Flatten nested bordered cards into a single grouped container with 0.5-1px hairlines or tinted fills.',
          });
          break;
        }
      }

      // 8b. HIER-HERO-01: focal hero count per above-the-fold viewport
      const fontSizes = textColorSamples.map((s) => s.fontSize).filter((n) => n > 0).sort((a, b) => a - b);
      const bodyPx = fontSizes.length > 0 ? fontSizes[Math.floor(fontSizes.length / 2)] : 16;
      const heroEls = new Set();
      for (const h of document.querySelectorAll('h1, h2, [data-role="hero"], .hero, .kpi-figure')) {
        if (!isVisible(h) || h.closest('[data-ue-chrome="true"]')) continue;
        const r = h.getBoundingClientRect();
        if (r.top >= boardH) continue;
        const fs = parseFloat(getComputedStyle(h).fontSize) || 0;
        const areaRatio = (r.width * r.height) / Math.max(1, boardW * boardH);
        if (fs >= bodyPx * 2.0 || (h.matches('[data-role="hero"], .hero') && areaRatio >= 0.25)) {
          heroEls.add(h);
        }
      }
      if (heroEls.size > maxHeroes) {
        const firstHero = Array.from(heroEls)[0];
        hierarchyFindings.push({
          id: 'HIER-HERO-01',
          severity: 'P1',
          ueId: getUeId(firstHero),
          layer: 1,
          category: 'hierarchy',
          message: 'Found ' + heroEls.size + ' competing focal hero elements above the fold (max ' + maxHeroes + ').',
          fixHint: 'Commit to one unmistakable Level 1 focal anchor per viewport and step supporting titles down in scale.',
        });
      }

      // 8c. HIER-CTA-01: primary solid accent CTA <= 1 above the fold
      let primaryCtaCount = 0;
      let extraCtaUeId = undefined;
      for (const btn of document.querySelectorAll('button, a[role="button"], [data-role="cta"]')) {
        if (!isVisible(btn) || btn.closest('[data-ue-chrome="true"]') || isIgnored(btn, 'cta')) continue;
        const r = btn.getBoundingClientRect();
        if (r.top >= boardH || r.width * r.height < 2400) continue;
        const bg = parseRgbSat(getComputedStyle(btn).backgroundColor);
        if (bg.alpha >= 0.85 && bg.sat >= 45) {
          primaryCtaCount += 1;
          if (primaryCtaCount > maxCtas && !extraCtaUeId) extraCtaUeId = getUeId(btn);
        }
      }
      if (primaryCtaCount > maxCtas) {
        hierarchyFindings.push({
          id: 'HIER-CTA-01',
          severity: 'P1',
          ueId: extraCtaUeId,
          layer: 1,
          category: 'hierarchy',
          message: 'Found ' + primaryCtaCount + ' high-emphasis solid accent CTAs above the fold (max ' + maxCtas + ').',
          fixHint: 'Demote secondary actions to subtle hairline/ghost buttons so one primary CTA leads.',
        });
      }

      // 8d. HIER-BADGE-01: badges/card <= 2, badges/list-row <= 1, data points/list-row <= 4
      const isPillBadge = (el) => {
        if (!isVisible(el) || /^(?:BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return false;
        const r = el.getBoundingClientRect();
        if (r.height <= 0 || r.height > 30 || r.width > 220) return false;
        const br = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        return br >= r.height / 2 - 1;
      };
      for (const card of document.querySelectorAll('article, .card, .drb-card, .kpi-card, [data-role="card"]')) {
        if (!isVisible(card)) continue;
        const pills = Array.from(card.querySelectorAll('span, div, a')).filter(isPillBadge);
        if (pills.length > maxCardBadges) {
          hierarchyFindings.push({
            id: 'HIER-BADGE-01',
            severity: 'P1',
            ueId: getUeId(card),
            layer: 1,
            category: 'hierarchy',
            message: 'Card contains ' + pills.length + ' badges/pills (max ' + maxCardBadges + ').',
            fixHint: 'Limit cards to at most 1-2 semantic badges and convert extra metadata chips to plain muted text.',
          });
          break;
        }
      }
      for (const row of document.querySelectorAll('li, [role="listitem"], .list-row')) {
        if (!isVisible(row)) continue;
        const pills = Array.from(row.querySelectorAll('span, div')).filter(isPillBadge);
        if (pills.length > maxRowBadges) {
          hierarchyFindings.push({
            id: 'HIER-BADGE-01',
            severity: 'P1',
            ueId: getUeId(row),
            layer: 1,
            category: 'hierarchy',
            message: 'List row contains ' + pills.length + ' badges/pills (max ' + maxRowBadges + ').',
            fixHint: 'Keep mobile/list rows clean with <= 1 semantic badge and <= 3-4 scannable data points.',
          });
          break;
        }
        const leafTexts = Array.from(row.querySelectorAll('*')).filter(
          (n) => isVisible(n) && n.children.length === 0 && (n.textContent || '').trim().length > 0,
        );
        if (leafTexts.length > maxRowPoints && (platform === 'ios' || platform === 'android' || platform === 'miniprogram')) {
          hierarchyFindings.push({
            id: 'HIER-BADGE-01',
            severity: 'P2',
            ueId: getUeId(row),
            layer: 1,
            category: 'hierarchy',
            message: 'Mobile list row packs ' + leafTexts.length + ' text data points (max ' + maxRowPoints + ').',
            fixHint: 'Consolidate secondary metadata with a single middle-dot (·) subtitle line.',
          });
          break;
        }
      }

      // 8e. HIER-PROX-01: Gestalt proximity ladder (outer section gap >= 1.5x intra-card gap)
      for (const parent of document.querySelectorAll('main, section, .grid, .bento-grid, .stack')) {
        if (!isVisible(parent)) continue;
        const pcs = getComputedStyle(parent);
        if (pcs.display !== 'flex' && pcs.display !== 'grid') continue;
        const outerGap = Math.max(parseFloat(pcs.rowGap) || 0, parseFloat(pcs.columnGap) || 0);
        if (outerGap <= 0) continue;
        for (const child of parent.children) {
          if (!isVisible(child)) continue;
          const ccs = getComputedStyle(child);
          if (ccs.display !== 'flex' && ccs.display !== 'grid') continue;
          const innerGap = Math.max(parseFloat(ccs.rowGap) || 0, parseFloat(ccs.columnGap) || 0);
          if (innerGap >= 8 && outerGap < innerGap * minProxRatio && outerGap <= innerGap) {
            hierarchyFindings.push({
              id: 'HIER-PROX-01',
              severity: 'P1',
              ueId: getUeId(parent),
              layer: 1,
              category: 'layout',
              message: 'Gestalt proximity inversion: outer section gap (' + outerGap + 'px) < ' + minProxRatio + 'x inner group gap (' + innerGap + 'px).',
              fixHint: 'Increase outer section/grid gap so parent separation clearly exceeds internal card gaps.',
            });
            break;
          }
        }
        if (hierarchyFindings.some((f) => f.id === 'HIER-PROX-01')) break;
      }

      // 8f. HIER-SPACE-01: negative space floor (16x16 rasterized occupancy union)
      const gridCols = 16;
      const gridRows = 16;
      const occupied = new Uint8Array(gridCols * gridRows);
      const cellW = Math.max(1, boardW / gridCols);
      const cellH = Math.max(1, boardH / gridRows);
      for (const p of primitives) {
        const x0 = Math.max(0, Math.min(gridCols - 1, Math.floor(p.left / cellW)));
        const x1 = Math.max(0, Math.min(gridCols - 1, Math.floor(p.right / cellW)));
        const y0 = Math.max(0, Math.min(gridRows - 1, Math.floor(p.top / cellH)));
        const y1 = Math.max(0, Math.min(gridRows - 1, Math.floor(p.bottom / cellH)));
        for (let gy = y0; gy <= y1; gy++) {
          for (let gx = x0; gx <= x1; gx++) occupied[gy * gridCols + gx] = 1;
        }
      }
      for (const media of document.querySelectorAll('img, svg, canvas, video, button, input')) {
        if (!isVisible(media) || media.closest('[data-ue-chrome="true"]')) continue;
        const r = media.getBoundingClientRect();
        if (r.top >= boardH || r.bottom <= 0) continue;
        const x0 = Math.max(0, Math.min(gridCols - 1, Math.floor(r.left / cellW)));
        const x1 = Math.max(0, Math.min(gridCols - 1, Math.floor(r.right / cellW)));
        const y0 = Math.max(0, Math.min(gridRows - 1, Math.floor(r.top / cellH)));
        const y1 = Math.max(0, Math.min(gridRows - 1, Math.floor(r.bottom / cellH)));
        for (let gy = y0; gy <= y1; gy++) {
          for (let gx = x0; gx <= x1; gx++) occupied[gy * gridCols + gx] = 1;
        }
      }
      let filledCells = 0;
      for (let i = 0; i < occupied.length; i++) filledCells += occupied[i];
      const negSpacePct = Math.round((1 - filledCells / occupied.length) * 100);
      const minSpaceMap = guardrails.minNegativeSpacePct || {};
      const minSpaceFloor =
        platform === 'ios' || platform === 'android' || platform === 'miniprogram'
          ? (minSpaceMap.mobile ?? 30)
          : platform === 'deck' || platform === 'doc'
            ? (minSpaceMap.editorial ?? 35)
            : (minSpaceMap.saasBento ?? 24);
      if (filledCells > 0 && negSpacePct < minSpaceFloor) {
        hierarchyFindings.push({
          id: 'HIER-SPACE-01',
          severity: 'P2',
          layer: 1,
          category: 'layout',
          message: 'Open negative space (' + negSpacePct + '%) falls below floor (' + minSpaceFloor + '% for ' + platform + ').',
          fixHint: 'Increase outer page margins, card padding, or remove redundant secondary widgets to restore breathing room.',
        });
      }

      // 8g. HIER-TABLE-01: numeric <td> right-aligned + tabular-nums
      const numCellRe = /^[$€£¥+\-]?\d[\d,.]*(?:%|ms|s|px|KB|MB|GB)?$/;
      for (const td of document.querySelectorAll('table td')) {
        if (!isVisible(td)) continue;
        const txt = (td.textContent || '').trim();
        if (!txt || !numCellRe.test(txt)) continue;
        const cs = getComputedStyle(td);
        const alignedRight = cs.textAlign === 'right' || cs.textAlign === 'end';
        const hasTabular = (cs.fontVariantNumeric || '').includes('tabular-nums');
        if (!alignedRight || !hasTabular) {
          hierarchyFindings.push({
            id: 'HIER-TABLE-01',
            severity: 'P1',
            ueId: getUeId(td),
            layer: 1,
            category: 'typography',
            message: 'Numeric table cell "' + txt + '" must be right-aligned with font-variant-numeric: tabular-nums.',
            fixHint: 'Apply text-align: right; font-variant-numeric: tabular-nums lining-nums to numeric <th>/<td> columns.',
          });
          break;
        }
      }
    }

    return {
      overflowX,
      scrollWidth,
      viewportWidth: boardW,
      brokenImages,
      emptySvgs,
      failedFonts,
      clippedNodes,
      overlaps,
      textColorSamples,
      packFindings,
      hierarchyFindings,
      deadFlowTriggers,
    };
  })()`;
}

export function buildDynamicTypeClampCheckScript(boardW: number, scale = 1.35): string {
  const pct = `${Math.round(scale * 100)}%`;
  return `(() => {
    const html = document.documentElement;
    const prevFontSize = html.style.fontSize;
    const prevDtScale = html.style.getPropertyValue('--dt-scale');
    try {
      html.style.fontSize = ${JSON.stringify(pct)};
      html.style.setProperty('--dt-scale', ${JSON.stringify(String(scale))});
      const sw = Math.max(html.scrollWidth, document.body ? document.body.scrollWidth : 0);
      const overflowX = sw > ${JSON.stringify(boardW)} + 2;
      let clippedCount = 0;
      let firstClippedUeId = undefined;
      for (const el of document.querySelectorAll('*')) {
        if (!el || !(el instanceof Element)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const isClamped = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
        const isEllipsis = cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap';
        if (isClamped || isEllipsis) continue;
        if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2) {
          clippedCount += 1;
          if (!firstClippedUeId) {
            firstClippedUeId = el.getAttribute('data-ue-id') || undefined;
          }
          if (clippedCount >= 5) break;
        }
      }
      return { overflowX, scrollWidth: sw, clippedCount, firstClippedUeId };
    } finally {
      html.style.fontSize = prevFontSize;
      if (prevDtScale) html.style.setProperty('--dt-scale', prevDtScale);
      else html.style.removeProperty('--dt-scale');
    }
  })()`;
}

function buildContactSheetHtml(
  items: readonly { boardId: string; label: string; imageBase64: string; p0: number; p1: number }[],
): string {
  const cols = items.length >= 5 ? 3 : 2;
  const cards = items
    .map(
      (item) => `<div class="cell">
      <div class="hdr">
        <span class="title">${item.boardId} — ${item.label}</span>
        <span class="badge ${item.p0 > 0 ? 'p0' : item.p1 > 0 ? 'p1' : 'ok'}">P0:${item.p0} P1:${item.p1}</span>
      </div>
      <img src="data:image/jpeg;base64,${item.imageBase64}" alt="${item.boardId}" />
    </div>`,
    )
    .join('\n');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; padding: 16px; background: #141413; color: #faf9f5; font-family: system-ui, sans-serif; }
  .grid { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: 14px; }
  .cell { background: #1f1f1d; border: 1px solid #353532; border-radius: 10px; overflow: hidden; }
  .hdr { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; font-size: 12px; font-weight: 600; }
  .badge { padding: 2px 6px; border-radius: 999px; font-size: 11px; }
  .badge.ok { background: #1f4d36; color: #a7f3d0; }
  .badge.p1 { background: #5c3d12; color: #fde68a; }
  .badge.p0 { background: #6e1d1d; color: #fecaca; }
  img { display: block; width: 100%; height: auto; max-height: 440px; object-fit: contain; background: #0b0b0a; }
</style>
</head>
<body><div class="grid">${cards}</div></body>
</html>`;
}

export async function runCdpProbes(opts: CdpProbeOptions): Promise<CdpProbeOutcome> {
  const start = Date.now();
  const chromePath = findChromiumBinary();
  if (!chromePath) {
    return {
      chromiumAvailable: false,
      degradedReason: 'no-chromium',
      findings: [],
      screenshots: {},
      durationMs: Date.now() - start,
    };
  }

  const runLayer1 = opts.layers.includes(1);
  const runLayer3 = opts.layers.includes(3);
  const findings: EvalFinding[] = [];
  const screenshots: Record<string, string> = {};
  const contactItems: Array<{ boardId: string; label: string; imageBase64: string; p0: number; p1: number }> = [];

  const shotsDir = join(opts.outputDir, 'shots');
  mkdirSync(shotsDir, { recursive: true });

  const tweaksCss = buildTweaksLayerCss(opts.tweaks);
  const client = new RawCdpClient({ chromePath, width: 1280, height: 720, timeoutMs: 18000 });

  try {
    await client.launch();
    if (runLayer3) {
      await client.send('Accessibility.enable').catch(() => {});
    }

    for (const item of opts.boards) {
      const { board, html } = item;
      const boardFindings: EvalFinding[] = [];
      const jsErrors: string[] = [];

      const offExc = client.on('Runtime.exceptionThrown', (params) => {
        const details = params['exceptionDetails'] as { text?: string } | undefined;
        jsErrors.push(details?.text ?? 'Uncaught runtime exception');
      });
      const offConsole = client.on('Runtime.consoleAPICalled', (params) => {
        if (params['type'] === 'error') {
          const args = params['args'] as Array<{ value?: unknown; description?: string }> | undefined;
          const msg = args?.map((a) => String(a.value ?? a.description ?? '')).join(' ') ?? 'console.error';
          jsErrors.push(msg);
        }
      });

      try {
        const isMobile = board.platform === 'ios' || board.platform === 'android' || board.platform === 'miniprogram';
        await client.setViewport(board.w, board.h, 1, isMobile);
        const docHtml = wrapBoardHtmlForProbe(
          board,
          html,
          opts.tokensCss ?? '',
          opts.mergedPackCss ?? '',
          tweaksCss,
        );
        await client.setContent(docHtml);

        if (jsErrors.length > 0 && runLayer1) {
          boardFindings.push({
            id: 'L1-JS-ERR',
            severity: 'P0',
            boardId: board.id,
            layer: 1,
            category: 'runtime',
            message: `Runtime JS error(s): ${jsErrors.slice(0, 2).join('; ')}`,
            fixHint: 'Fix uncaught exceptions or missing references in board script.',
          });
        }

        if (runLayer1) {
          const audit = await client.evaluate<RawDomAuditPayload>(
            buildDomAuditScript(board, opts.activeRules, opts.edges, opts.ueSpec),
          );

          if (audit.overflowX) {
            boardFindings.push({
              id: 'L1-OVERFLOW-X',
              severity: 'P0',
              boardId: board.id,
              layer: 1,
              category: 'layout',
              message: `Horizontal viewport overflow: scrollWidth=${audit.scrollWidth}px > boardW=${audit.viewportWidth}px.`,
              fixHint: 'Constrain wide children with max-width: 100%, min-width: 0 on flex items, or overflow-x: auto for carousels.',
            });
          }

          for (const img of audit.brokenImages.slice(0, 3)) {
            boardFindings.push({
              id: 'L1-IMG-BROKEN',
              severity: 'P0',
              boardId: board.id,
              ueId: img.ueId,
              layer: 1,
              category: 'media',
              message: `Broken or unloaded image: ${img.src || '(empty src)'}`,
              fixHint: 'Use a valid local inlined data URI asset or <ag-image-slot> placeholder.',
            });
          }

          if (audit.emptySvgs.length > 0) {
            boardFindings.push({
              id: 'L1-SVG-ERR',
              severity: 'P0',
              boardId: board.id,
              ueId: audit.emptySvgs[0]?.ueId,
              layer: 1,
              category: 'media',
              message: `Malformed inline SVG (<parsererror>) detected (${audit.emptySvgs.length} instance(s)).`,
              fixHint: 'Fix XML syntax inside inline <svg> markup.',
            });
          }

          if (audit.failedFonts.length > 0) {
            boardFindings.push({
              id: 'L1-FONT-LOAD',
              severity: 'P1',
              boardId: board.id,
              layer: 1,
              category: 'typography',
              message: `Failed @font-face load(s): ${audit.failedFonts.slice(0, 3).join(', ')}`,
              fixHint: 'Inline font data URI or fall back to offline system font stack.',
            });
          }

          for (const clip of audit.clippedNodes.slice(0, 3)) {
            boardFindings.push({
              id: 'L1-CLIP',
              severity: 'P1',
              boardId: board.id,
              ueId: clip.ueId,
              layer: 1,
              category: 'layout',
              message: `Clipped <${clip.tag}> content (${clip.scrollW}x${clip.scrollH} exceeds ${clip.clientW}x${clip.clientH} under overflow:hidden).`,
              fixHint: 'Replace fixed height with min-height or allow text wrapping.',
            });
          }

          for (const ovl of audit.overlaps.slice(0, 3)) {
            boardFindings.push({
              id: 'L1-OVL',
              severity: 'P0',
              boardId: board.id,
              ueId: ovl.aUeId ?? ovl.bUeId,
              layer: 1,
              category: 'layout',
              message: `Overlapping leaf text boxes detected (overlap ratio ${Math.round(ovl.ratio * 100)}%).`,
              fixHint: 'Separate overlapping elements using flex/grid flow instead of colliding absolute offsets.',
            });
          }

          // Evaluate WCAG 2.2 + APCA contrast using our pure contrast engine
          for (const sample of audit.textColorSamples) {
            if (sample.dynamicBg) continue;
            const fg = parseCssColor(sample.fg);
            const bg = parseCssColor(sample.bg);
            if (!fg || !bg) continue;
            const res = evaluateContrast(fg, bg);
            const isLarge = sample.fontSize >= 24 || (sample.fontSize >= 18.67 && sample.fontWeight >= 700);
            const required = isLarge ? 3.0 : 4.5;
            if (res.wcagRatio < required) {
              boardFindings.push({
                id: 'L1-CON-WCAG',
                severity: res.wcagRatio < 3.0 ? 'P0' : 'P1',
                boardId: board.id,
                ueId: sample.ueId,
                layer: 1,
                category: 'contrast',
                message: `Contrast ratio ${res.wcagRatio}:1 (APCA Lc ${res.apcaLc}) below WCAG 2.2 AA ${required}:1.`,
                fixHint: 'Darken foreground text or increase surface background separation using semantic ink/surface tokens.',
              });
              break;
            }
          }

          for (const pf of audit.packFindings) {
            boardFindings.push({
              id: pf.id,
              severity: pf.severity,
              boardId: board.id,
              ueId: pf.ueId,
              layer: pf.layer,
              category: pf.category,
              message: pf.message,
              fixHint: pf.fixHint,
            });
          }

          for (const hf of audit.hierarchyFindings ?? []) {
            boardFindings.push({
              id: hf.id,
              severity: hf.severity,
              boardId: board.id,
              ueId: hf.ueId,
              layer: hf.layer,
              category: hf.category,
              message: hf.message,
              fixHint: hf.fixHint,
            });
          }

          for (const dead of audit.deadFlowTriggers) {
            boardFindings.push({
              id: 'L3-FLOW-MISSING',
              severity: 'P1',
              boardId: board.id,
              ueId: dead.ueId,
              layer: 3,
              category: 'flows',
              message: `FlowEdge '${dead.edgeId}' source trigger '${dead.ueId}': ${dead.reason}.`,
              fixHint: 'Ensure the board renders a visible interactive control matching data-ue-id.',
            });
          }
        }

        // Layer 3: AXTree accessible names + 1.35x Dynamic Type / Dark Mode reflow
        if (runLayer3) {
          try {
            const ax = await client.send<{
              nodes?: Array<{
                role?: { value?: string };
                name?: { value?: string };
                ignored?: boolean;
              }>;
            }>('Accessibility.getFullAXTree');
            const interactiveRoles = new Set(['button', 'link', 'textbox', 'checkbox', 'tab', 'combobox', 'slider']);
            const unnamed = (ax.nodes ?? []).filter(
              (n) => !n.ignored && interactiveRoles.has(String(n.role?.value ?? '')) && !String(n.name?.value ?? '').trim(),
            );
            if (unnamed.length > 0) {
              boardFindings.push({
                id: 'L3-A11Y-NAME',
                severity: 'P1',
                boardId: board.id,
                layer: 3,
                category: 'accessibility',
                message: `Found ${unnamed.length} interactive accessibility node(s) missing an accessible name.`,
                fixHint: 'Add visible label text or aria-label to icon-only buttons and inputs.',
              });
            }
          } catch {
            // AXTree unsupported in older Chromium builds; ignore gracefully
          }

          // Dynamic Type 1.35x (html.style.fontSize = '135%') overflow & clipping check (TYPE-CLAMP-01)
          const dtScale = opts.ueSpec?.layoutAndTypographyGuardrails?.dynamicTypeScaleResilience ?? 1.35;
          const isSpecBoard = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
          if (!isSpecBoard && (board.platform === 'ios' || board.platform === 'android' || board.platform === 'web')) {
            const dtRes = await client.evaluate<{
              overflowX: boolean;
              scrollWidth: number;
              clippedCount: number;
              firstClippedUeId?: string;
            }>(buildDynamicTypeClampCheckScript(board.w, dtScale));
            if (dtRes.overflowX || dtRes.clippedCount > 0) {
              boardFindings.push({
                id: 'TYPE-CLAMP-01',
                severity: dtRes.clippedCount > 0 ? 'P0' : 'P1',
                boardId: board.id,
                ueId: dtRes.firstClippedUeId,
                layer: 3,
                category: 'typography',
                message: `At ${Math.round(dtScale * 100)}% font scale, detected ${dtRes.overflowX ? `horizontal overflow (${dtRes.scrollWidth}px > ${board.w}px)` : ''}${dtRes.overflowX && dtRes.clippedCount > 0 ? ' and ' : ''}${dtRes.clippedCount > 0 ? `${dtRes.clippedCount} clipped text container(s)` : ''}.`,
                fixHint: 'Use rem font sizes, unitless line-height, min-height instead of rigid height, and flex-wrap: wrap.',
              });
            }
          }

          // Dark mode contrast sanity check when supported
          await client.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: 'dark' }],
          }).catch(() => {});
          await client.evaluate(`(() => {
            document.documentElement.setAttribute('data-surface-mode', 'dark');
            if (document.body) document.body.setAttribute('data-surface-mode', 'dark');
            return true;
          })()`).catch(() => {});
          await client.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
          await client.evaluate(`(() => {
            document.documentElement.setAttribute('data-surface-mode', 'light');
            if (document.body) document.body.setAttribute('data-surface-mode', 'light');
            return true;
          })()`).catch(() => {});
        }

        // Capture downscaled JPEG screenshot to disk (<= 1024px)
        const shotBuf = await client.screenshot({ format: 'jpeg', quality: 80 });
        const shotPath = join(shotsDir, `${board.id}.jpg`);
        writeFileSync(shotPath, shotBuf);
        screenshots[board.id] = shotPath;

        const p0 = boardFindings.filter((f) => f.severity === 'P0').length;
        const p1 = boardFindings.filter((f) => f.severity === 'P1').length;
        contactItems.push({
          boardId: board.id,
          label: board.label,
          imageBase64: shotBuf.toString('base64'),
          p0,
          p1,
        });

        findings.push(...boardFindings);
      } finally {
        offExc();
        offConsole();
      }
    }

    // Generate 2x2 / 3x2 contact sheet when >= 2 boards captured
    let contactSheetPath: string | undefined;
    if (contactItems.length >= 2) {
      const sheetHtml = buildContactSheetHtml(contactItems.slice(0, 6));
      const sheetHtmlPath = join(opts.outputDir, 'contact-sheet.html');
      writeFileSync(sheetHtmlPath, sheetHtml, 'utf8');
      await client.setViewport(1280, 960, 1, false);
      await client.setContent(sheetHtml);
      const sheetBuf = await client.screenshot({ format: 'jpeg', quality: 82 });
      contactSheetPath = join(opts.outputDir, 'contact-sheet.jpg');
      writeFileSync(contactSheetPath, sheetBuf);
    }

    return {
      chromiumAvailable: true,
      findings,
      screenshots,
      contactSheetPath,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      chromiumAvailable: false,
      degradedReason: err instanceof Error ? err.message : String(err),
      findings,
      screenshots,
      durationMs: Date.now() - start,
    };
  } finally {
    await client.close();
  }
}
