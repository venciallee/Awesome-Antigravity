import {observePage,                } from './observation.js';
import { createHash } from 'node:crypto';
import { themeDestinations } from '../storage/theme-links.js';
import { unionArea, visibleBounds } from './geometry.js';
import { keyboardPath } from './keyboard.js';
import {reflowStudy,                  } from './reflow-study.js';
import { widthStudy } from './width-study.js';
import { lineStudy, trialWrap } from './line-study.js';
import { listStudy } from './collection.js';
import { readComposition,                 } from './composition.js';
import { actionSpacing } from './action-spacing.js';
import { measureRows } from './row-layout.js';
import { renderedStyles,                     } from './rendered-styles.js';
import { inspectLabelInsets,labelFindings } from './control-layout.js';
import { readControlSurface,                    } from './action-coverage.js';
import { reflowSurfaceCss } from '../export/preview-layout.js';
import { isRoleColor } from '../shared/role-color.js';
import { describeRole } from './role-states.js';
import { factIdentity } from './frame-facts.js';
import { readRelationships, runJourneys,                                                   } from './continuity.js';
import { mountImages } from './preview-assets.js';
import { expandHostSelectorsForLightDom } from '../compiler/index.js';
import { resolvePreviewSurfaceMode } from '../compiler/preview.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findChromiumBinary, RawCdpClient } from '../export/cdp.js';
                                                                                
import { evaluateContrast, parseCssColor } from './contrast.js';
import { isPackRuleApplicableToPlatform } from './static-probes.js';
import { auditPlayback } from './playback.js';
                                                                   
import { auditActions, isolatePreview, exposedHiddenAction } from './action-probes.js';
import { auditViewports } from './viewport-probes.js';
                                                           
                                                                              
                                                                  

                                
                                                                                                
                             
                        
                                  
                                  
                              
                                       
                                               
                                            
                                             
                                  
 

                                  
                                
                                  
                                                              
                                               
                                
                                 
                                            
                                      
                              
                                  
                                        
                                      
                                            
                                      
                             
                                 
                                                                                    
 

                                  
                                              
                                                 
                                                                          
                                                
                                                 
                                 
                                        
                                              
                                       
                                      
                                   
                                            
                                               
                                              
                                     
                                                         
                              
 

/**
 * Returns true when WEB-FOCUS-02 ("Sticky/fixed header without scroll-padding-top")
 * is applicable to a board/element. Mobile native platforms (iOS/Android/MiniProgram)
 * use bottom-fixed tab bars and FABs, never web sticky keyboard headers; on web,
 * only top-anchored sticky/fixed elements (rect.top < vh * 0.35) qualify.
 */
export function isWebFocus02Applicable(
  platform        ,
  rect                                                  ,
  viewportHeight         ,
)          {
  if (String(platform).toLowerCase() !== 'web') return false;
  if (!rect || !viewportHeight || viewportHeight <= 0) return true;
  return rect.top < viewportHeight * 0.35 && rect.height > 0 && rect.height < viewportHeight * 0.5 && rect.bottom > 0;
}

                              
                              
                               
                                 
                                        
                                                               
                                               
                                 
                                                                                                                                   
                                                                                                                             
                                                                                                                                        
                                                                                                                                                                
                                            
                                                                                                                                                                     
                                                                                                                                                                 
                                                                                     
 

function buildTweaksLayerCss(tweaks                      )         {
  if (!tweaks || !Array.isArray(tweaks.controls) || tweaks.controls.length === 0) return '';
  const lines           = ['@layer tweaks {', '  :root, :host {'];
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
  board            ,
  boardHtml        ,
  tokensCss        ,
  packCss        ,
  tweaksCss        ,
)         {
  const mode = resolvePreviewSurfaceMode(boardHtml, board.dominantBg);
  const cascadeStyle = `<style>
@layer tokens, pack, starter, board, overrides, tweaks;
${expandHostSelectorsForLightDom(tokensCss)}
${expandHostSelectorsForLightDom(packCss)}
${expandHostSelectorsForLightDom(tweaksCss)}
</style>`;

  if (/<html[\s>]/i.test(boardHtml)) {
    if (/<\/head>/i.test(boardHtml)) {
      return boardHtml.replace(/<\/head>/i, `${cascadeStyle}\n</head>`);
    }
    return `${cascadeStyle}\n${boardHtml}`;
  }

  // A short fragment can leave part of the authored artboard exposed. Use
  // its backdrop as in the standalone viewer, below all authored styles.
  // Never interpolate arbitrary metadata into the probe stylesheet.
  const fill = typeof board.dominantBg === 'string' ? parseCssColor(board.dominantBg) : null;
  const backdrop = fill && [fill.r, fill.g, fill.b, fill.a].every(Number.isFinite)
    ? `rgba(${fill.r},${fill.g},${fill.b},${fill.a})` : mode === 'dark' ? '#0D0E12' : '#FFFFFF';
  return `<!doctype html>
<html lang="en" data-platform="${board.platform}" data-surface-mode="${mode}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=${board.w}, initial-scale=1" />
<style>${reflowSurfaceCss(board)}
@layer reset { :where(html) { background-color: ${backdrop}; } }
html, body { margin: 0; padding: 0; width: ${board.w}px; min-height: ${board.h}px; }</style>
${cascadeStyle}
</head>
<body class="ag-board-root" data-platform="${board.platform}" data-surface-mode="${mode}">
${boardHtml}
</body>
</html>`;
}

// Measure hardware independently from the logical content, including slotted overflow.
function contentWidth(){
 const frames=Array.from(document.querySelectorAll             ('ag-ios-frame,ag-android-frame')).filter(el=>el.shadowRoot?.querySelector('.hardware'));
 const restore=frames.map(el=>el.getAttribute('style'));
 let width=0;
 try{
  for(const el of frames){
   const panel=el.shadowRoot?.querySelector             ('[part=viewport]');
   if(panel && panel.scrollWidth>panel.clientWidth+1)width=Math.max(width,document.documentElement.clientWidth+panel.scrollWidth-panel.clientWidth);
   el.style.setProperty('overflow','clip','important');
  }
  return Math.max(width,document.documentElement.scrollWidth,document.body?.scrollWidth||0);
 }finally{
  frames.forEach((el,i)=>{const value=restore[i];if(value==null)el.removeAttribute('style');else el.setAttribute('style',value)});
 }
}
const geometryChecks = (preview = false) => `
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
    const scrollWidth = (${contentWidth.toString()})();
    const overflowX = scrollWidth > boardW + 1;

    // 2. Broken images, empty SVGs, failed fonts
    const brokenImages = [];
    for (const img of document.querySelectorAll('img')) {
      if (!isVisible(img)) continue;
      if (!img.complete || img.naturalWidth === 0 || (img.naturalWidth === 1 && img.naturalHeight === 1 && img.getBoundingClientRect().width >= 48 && img.getBoundingClientRect().height >= 48 && !isIgnored(img, 'media'))) {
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
      // Native text editing scrolls the value within a single-line field.
      // Its outer box and vertical clipping still count in preview checks.
      if (${preview} && overX && !overY && el.matches('input:is([type=text],[type=search],:not([type])):read-write')) continue;
      if (overX && !overY && cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap') {
        const isHeadingOrCta = /^H[1-3]$|^BUTTON$/.test(el.tagName);
        if (!isHeadingOrCta && el.clientWidth / Math.max(1, el.scrollWidth) >= 0.55) continue;
      }
      // Keep an actionable anchor even when the clipping box itself
      // has only a generated frame ID. Do not return copy or CSS selectors.
      const parentStyle = ${preview} && el.parentElement && getComputedStyle(el.parentElement);
      const column = parentStyle && parentStyle.display.includes('flex') && parentStyle.flexDirection.startsWith('column');
      const child = ${preview} && overY && Array.from(el.querySelectorAll('button[data-ue-id],input[data-ue-id],[role=button][data-ue-id],a[data-ue-id]'))
        .find(e=>isVisible(e) && !isIgnored(e,'clip') && e.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom + 2);
      clippedNodes.push({
        ...(parentStyle ? {
          overX, overY, nowrap:cs.whiteSpace==='nowrap', parentLayout:parentStyle.display,
          columnShrink: !!column && parseFloat(cs.flexShrink)>0 && !['absolute','fixed'].includes(cs.position),
          scrollParent: ['scroll','auto'].includes(parentStyle.overflowY),
          ...(child ? {control:getUeId(child)} : {}),
        } : {}),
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
    // Ranges include rows outside a scrolling list. A sibling below the
    // scrollport cannot share those pixels. Retain collisions within the
    // list, including those revealed when the reader scrolls further.
    const outsideScrollport = (text, other, left, top, right, bottom) => {
      for (let p = text; p && p !== document.body && !p.contains(other); p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
          const bounds = p.getBoundingClientRect();
          if (top >= bounds.bottom || bottom <= bounds.top) return true;
        }
        if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
          const bounds = p.getBoundingClientRect();
          if (left >= bounds.right || right <= bounds.left) return true;
        }
        // Out-of-flow descendants can escape their ancestor's clipping.
        if (style.position === 'absolute' || style.position === 'fixed') break;
      }
      return false;
    };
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
          const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
          const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
          if (outsideScrollport(a.el, b.el, left, top, right, bottom) ||
              outsideScrollport(b.el, a.el, left, top, right, bottom)) continue;
          overlaps.push({ aUeId: a.ueId, bUeId: b.ueId, ratio: Math.round(ratio * 1000) / 1000, kind: 'text-text' });
          if (overlaps.length >= 10) break;
        }
      }
      if (overlaps.length >= 10) break;
    }

`;

export function buildDomAuditScript(
  board            ,
  rules                     ,
  edges                     ,
  ueSpec                    ,
)         {
  const cdpRules = rules.filter((r) => {
    if ((r                           )['disabled'] === true) return false;
    const t = r.check?.['type'];
    return typeof t === 'string' && t.startsWith('cdp-');
  });
  const boardEdges = edges.filter((e) => e.sourceBoardId === board.id && e.sourceUeId);
  const guardrails = ueSpec?.layoutAndTypographyGuardrails ?? {};
  const tableGuardrails = ueSpec?.tableGuardrails ?? {};
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');

  return `(() => {
    const boardW = ${JSON.stringify(board.w)};
    const boardH = ${JSON.stringify(board.h)};
    const platform = ${JSON.stringify(board.platform)};
    const cdpRules = ${JSON.stringify(cdpRules)};
    const boardEdges = ${JSON.stringify(boardEdges)};
    const guardrails = ${JSON.stringify(guardrails)};
    const tableGuardrails = ${JSON.stringify(tableGuardrails)};
    const isSpecSheet = ${JSON.stringify(isSpecSheet)};

    ${geometryChecks()}
    // 5. Text color + true back-to-front ancestor-chain alpha compositing for WCAG/APCA contrast
    const parseRgba = (cssColor) => {
      const m = /rgba?\\(\\s*([0-9.]+)[,\\s]+([0-9.]+)[,\\s]+([0-9.]+)(?:[,/\\s]+([0-9.]+%?))?\\s*\\)/.exec(cssColor || '');
      if (!m) return null;
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      let a = 1;
      if (m[4] !== undefined) {
        a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : Number(m[4]);
      }
      if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null;
      return { r, g, b, a: Math.max(0, Math.min(1, a)) };
    };

    const effectiveBg = (el) => {
      const layers = [];
      let dynamicBg = false;
      let cur = el;
      while (cur && cur instanceof Element) {
        const ccs = getComputedStyle(cur);
        if ((ccs.backgroundImage && ccs.backgroundImage !== 'none') || (ccs.backdropFilter && ccs.backdropFilter !== 'none')) {
          dynamicBg = true;
        }
        const rgba = parseRgba(ccs.backgroundColor);
        if (rgba && rgba.a > 0) {
          layers.push(rgba);
          if (rgba.a >= 0.999) break;
        }
        cur = cur.parentElement;
      }
      if (layers.length === 0) {
        return { bg: 'rgb(255, 255, 255)', dynamicBg };
      }
      const deepest = layers[layers.length - 1];
      let out = deepest.a >= 0.999
        ? { r: deepest.r, g: deepest.g, b: deepest.b }
        : { r: 255, g: 255, b: 255 };
      const startIdx = deepest.a >= 0.999 ? layers.length - 2 : layers.length - 1;
      for (let idx = startIdx; idx >= 0; idx--) {
        const fg = layers[idx];
        out = {
          r: fg.r * fg.a + out.r * (1 - fg.a),
          g: fg.g * fg.a + out.g * (1 - fg.a),
          b: fg.b * fg.a + out.b * (1 - fg.a),
        };
      }
      return {
        bg: 'rgb(' + Math.round(out.r) + ', ' + Math.round(out.g) + ', ' + Math.round(out.b) + ')',
        dynamicBg,
      };
    };

    const textColorSamples = [];
    const seenEl = new Set();
    for (const p of primitives) {
      if (seenEl.has(p.el) || isIgnored(p.el, 'contrast')) continue;
      seenEl.add(p.el);
      const cs = getComputedStyle(p.el);
      const resolved = effectiveBg(p.el);
      textColorSamples.push({
        ueId: p.ueId,
        fg: cs.color,
        bg: resolved.bg,
        fontSize: parseFloat(cs.fontSize) || 16,
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        dynamicBg: resolved.dynamicBg,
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

    // Layout coordinates include rows beyond the visible part of a list.
    // Only a real scrollport entirely clear of this inset can protect a
    // descendant. Out-of-flow elements can escape ancestor clipping.
    const protectedByScrollport = (el, edge, limit) => {
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (p !== el && /^(auto|scroll)$/.test(style.overflowY) &&
            p.clientHeight > 0 && p.scrollHeight > p.clientHeight) {
          const rect = p.getBoundingClientRect();
          if (edge === 'top' ? rect.top >= limit : rect.bottom <= limit) return true;
        }
        if (style.position === 'fixed' || style.position === 'absolute') break;
      }
      return false;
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
          if (r.top < (c.minInsetPx || 44) - 0.5 && !protectedByScrollport(el, 'top', c.minInsetPx || 44)) {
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
          if (r.bottom > safeBottom + 0.5 && !protectedByScrollport(el, 'bottom', safeBottom)) {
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
      const targets = document.querySelectorAll('[data-ue-id='+CSS.escape(edge.sourceUeId)+']');
      const target = targets[0];
      if (targets.length !== 1 || !isVisible(target) || !target.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
          target.closest(':disabled,[hidden],[inert],[aria-disabled=true]')) {
        deadFlowTriggers.push({ edgeId: edge.id, ueId: edge.sourceUeId,
          reason: targets.length===1?'trigger unavailable on entry':'trigger missing or ambiguous' });
      }
    }

    // 8. Layout, Visual Hierarchy & Composition Guardrails (HIER-*)
    const hierarchyFindings = [];
    let density;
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

      // 8a. HIER-NEST-01: nested bordered card depth <= 1 (exempt device frames & viewport/layout shells)
      const SHELL_TOKEN_RE = /(?:^|[-_\\s])(?:root|shell|stage|phone|device|frame|split|diff|viewport|mockup|bezel|window)(?:$|[-_\\s])/i;
      const isShellContainer = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width >= boardW * 0.9) return true;
        const tokens = [
          typeof el.className === 'string' ? el.className : '',
          el.id || '',
          el.getAttribute('data-role') || '',
        ].join(' ');
        return SHELL_TOKEN_RE.test(tokens);
      };
      const isBorderedCard = (el) => {
        if (!el || !(el instanceof Element) || !isVisible(el)) return false;
        if (/^(?:INPUT|BUTTON|SELECT|TEXTAREA|A|MAIN)$/.test(el.tagName)) return false;
        if (el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'nest')) return false;
        if (isShellContainer(el)) return false;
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
      // Do not let display headings inflate their own comparison baseline.
      const prose = (root, selector) => Array.from(root.querySelectorAll(selector))
        .filter(el => isVisible(el) && !el.closest('h1, header, nav, [data-ue-chrome="true"]') && el.textContent.trim())
        .slice(0, 20).map(el => ({el, size: parseFloat(getComputedStyle(el).fontSize)}))
        .filter(s => s.size >= 12 && s.size <= 20)
        .sort((a,b) => a.size - b.size);
      const bodySamples = prose(document, 'p, li, td');
      const bodyPx = bodySamples[Math.floor(bodySamples.length / 2)]?.size || parseFloat(getComputedStyle(document.body).fontSize) || 16;
      const heroEls = new Set();
      for (const h of document.querySelectorAll('h1, h2, [data-role="hero"], .hero, .kpi-figure')) {
        if (!isVisible(h) || h.closest('[data-ue-chrome="true"]')) continue;
        const r = h.getBoundingClientRect();
        if (r.top >= boardH || r.bottom <= 0 || r.right <= 0 || r.left >= boardW) continue;
        const fs = parseFloat(getComputedStyle(h).fontSize) || 0;
        const areaRatio = (r.width * r.height) / Math.max(1, boardW * boardH);
        if (fs >= bodyPx * 2.0 || (h.matches('[data-role="hero"], .hero') && areaRatio >= 0.25)) {
          // A framed subject and its title describe a single focal group.
          if (!h.matches('[data-role="hero"], .hero')) {
            // Replace the wrapper, retaining independent sibling headlines.
            heroEls.delete(h.closest('[data-role="hero"], .hero'));
          }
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

      // Compare the fill to its surroundings. A neutral primary can carry
      // as much emphasis as an accent. Ignore navigation within a widget.
      const luminance = ({r,g,b}) => {
        const channel = v => v <= 10.31475 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4;
        return .2126 * channel(r) + .7152 * channel(g) + .0722 * channel(b);
      };
      const prominentAction = (btn, minAlpha) => {
        if (btn.matches(':disabled, [aria-disabled="true"], [role="tab"], [role="radio"], [role="option"], [role="switch"], [aria-pressed]') ||
            btn.closest('[role="tablist"], [role="radiogroup"], [inert]')) return false;
        const style = getComputedStyle(btn);
        const fill = parseRgba(style.backgroundColor);
        if (!fill || fill.a < minAlpha) return false;
        const surface = effectiveBg(btn.parentElement);
        const behind = parseRgba(surface.bg);
        if (!behind || surface.dynamicBg) return btn.matches('[data-role="cta"], [data-primary="true"]');
        const a = luminance(parseRgba(effectiveBg(btn).bg));
        const b = luminance(behind);
        return (Math.max(a,b) + .05) / (Math.min(a,b) + .05) >= 3;
      };
      // Mutually exclusive states can be shown side by side for review.
      // Check every state against shared actions, never against its alternatives.
      const actionGroups = (selector, ignore, minAlpha, matchesSize) => {
        const groups = new Map();
        for (const btn of document.querySelectorAll(selector)) {
          if (!isVisible(btn) || btn.closest('[data-ue-chrome="true"]') || isIgnored(btn, ignore)) continue;
          const r = btn.getBoundingClientRect();
          if (r.top >= boardH || r.bottom <= 0 || r.right <= 0 || r.left >= boardW ||
              !matchesSize(r) || !prominentAction(btn, minAlpha)) continue;
          const state = btn.closest('[data-flow-contract="5-state"] [data-state]');
          const scope = state?.dataset.state || '';
          if (!groups.has(scope)) groups.set(scope, new Map());
          const href = btn.getAttribute('href')?.trim();
          const plainLink = btn.tagName === 'A' && href && href !== '#' &&
            !btn.matches('[data-action], [data-flow-to], [download]');
          const key = plainLink ? JSON.stringify([btn.href, btn.target, btn.getAttribute('aria-label') || btn.innerText.trim()]) : btn;
          groups.get(scope).set(key, btn);
        }
        const shared = groups.get('') || new Map();
        let largest = shared;
        for (const [scope, group] of groups) {
          if (!scope) continue;
          const combined = new Map([...shared, ...group]);
          if (combined.size > largest.size) largest = combined;
        }
        return Array.from(largest.values());
      };
      const primaryActions = actionGroups('button, a[href], a[role="button"], [data-role="cta"]', 'cta', .85,
        r => r.width * r.height >= 2400);
      if (primaryActions.length > maxCtas) {
        hierarchyFindings.push({
          id: 'HIER-CTA-01',
          severity: 'P1',
          ueId: getUeId(primaryActions[maxCtas]),
          layer: 1,
          category: 'hierarchy',
          message: 'Found ' + primaryActions.length + ' competing high-emphasis actions above the fold (max ' + maxCtas + ').',
          fixHint: 'Check the intended decision and reduce the emphasis of unrelated or secondary actions.',
        });
      }

      // 8d. HIER-BADGE-01: badges/card <= 2, badges/list-row <= 1, data points/list-row <= 4
      // A visible ordinal belongs to the list structure. Require the whole
      // sequence to agree with HTML numbering, including explicit resets.
      const ordinals = new WeakSet();
      for (const list of document.querySelectorAll('ol')) {
        const items = Array.from(list.children).filter(li => li.tagName === 'LI');
        if (items.length < 2) continue;
        const delta = list.reversed ? -1 : 1;
        let number = list.reversed && !list.hasAttribute('start') ? items.length : list.start;
        const markers = [];
        for (const item of items) {
          if (item.hasAttribute('value')) number = item.value;
          const first = Array.from(item.childNodes).find(n => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim()));
          if (!first || first.nodeType !== 1 || !first.matches('span,div') || first.children.length ||
              first.textContent.trim() !== String(number) || item.textContent.trim() === String(number)) break;
          markers.push(first);
          number += delta;
        }
        if (markers.length === items.length) for (const marker of markers) ordinals.add(marker);
      }
      const isPillBadge = (el) => {
        if (ordinals.has(el) || !isVisible(el) || el.closest('button, input, select, textarea, a[href], [role="tablist"], [role="button"], [role="radio"]')) return false;
        if (!el.textContent.trim() && !el.hasAttribute('aria-label')) return false;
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

      // Compare only axes occupied by actual peers. A single flex row
      // can declare a row gap that contributes no vertical separation.
      const occupiedGaps = (el) => {
        const cs = getComputedStyle(el);
        if (!['flex','inline-flex','grid','inline-grid'].includes(cs.display)) return [];
        const rects = Array.from(el.children)
          .filter(child => isVisible(child) && !['fixed','absolute'].includes(getComputedStyle(child).position))
          .map(child => child.getBoundingClientRect());
        if (rects.length < 2) return [];
        const first = rects[0];
        const rows = rects.some(r => r.top >= first.bottom || r.bottom <= first.top);
        const columns = rects.some(r => r.left >= first.right || r.right <= first.left);
        const vertical = cs.writingMode.startsWith('vertical');
        return [
          rows ? parseFloat(vertical ? cs.columnGap : cs.rowGap) : 0,
          columns ? parseFloat(vertical ? cs.rowGap : cs.columnGap) : 0,
        ];
      };
      for (const parent of document.querySelectorAll('main, section, .grid, .bento-grid, .stack')) {
        if (!isVisible(parent)) continue;
        const outer = occupiedGaps(parent);
        if (!outer.some(gap => gap > 0)) continue;
        for (const child of parent.children) {
          if (!isVisible(child)) continue;
          const inner = occupiedGaps(child);
          const axis = outer.findIndex((gap,i) => gap > 0 && inner[i] >= 8 && gap < inner[i] * minProxRatio && gap <= inner[i]);
          if (axis < 0) continue;
          hierarchyFindings.push({
            id: 'HIER-PROX-01', severity: 'P1', ueId: getUeId(parent), layer: 1, category: 'layout',
            message: 'Group separation on the ' + (axis ? 'horizontal' : 'vertical') + ' axis (' + outer[axis] + 'px) does not exceed its internal gap (' + inner[axis] + 'px).',
            fixHint: 'Compare spacing between peers and within each group along the same axis.',
          });
          break;
        }
        if (hierarchyFindings.some((f) => f.id === 'HIER-PROX-01')) break;
      }

      // The scene is content for vertical coverage, but not a HUD control.
      // A decoded reference or a painted stage can fill the board. A blank
      // surface, interactive overlay or unmarked web image cannot.
      const sceneMedia = new Set();
      if (['game','motion','web'].includes(platform) || cdpRules.some(rule => rule.id === 'GAME-TARGET-01')) {
        for (const media of document.querySelectorAll('canvas, img[data-banana-concept]')) {
          if (!isVisible(media)) continue;
          const still = media.tagName === 'IMG';
          if (still && (!media.naturalWidth || !media.dataset.bananaConcept?.trim())) continue;
          const r = media.getBoundingClientRect();
          const w = Math.min(r.right, boardW) - Math.max(0, r.left);
          const h = Math.min(r.bottom, boardH) - Math.max(0, r.top);
          if (w < boardW * 0.75 || h < boardH * 0.6) continue;
          if (media.closest('a, button, [role=button], [data-action], [data-ue-chrome=true]')) continue;
          if (!media.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
          const sw = still ? media.naturalWidth : media.width;
          const sh = still ? media.naturalHeight : media.height;
          if (still && getComputedStyle(media).objectFit === 'contain' &&
              Math.min(r.width / sw,r.height / sh) ** 2 * sw * sh < boardW * boardH * 0.45) continue;
          try {
            const sample = document.createElement('canvas');
            sample.width = 24;
            sample.height = 16;
            const ctx = sample.getContext('2d');
            const sx = Math.max(0, -r.left) * sw / r.width;
            const sy = Math.max(0, -r.top) * sh / r.height;
            ctx.drawImage(media, sx, sy, w * sw / r.width, h * sh / r.height,
              0, 0, sample.width, sample.height);
            const rgba = ctx.getImageData(0, 0, sample.width, sample.height).data;
            const colors = new Set();
            let painted = 0;
            for (let i = 0; i < rgba.length; i += 4) {
              if (rgba[i + 3] < 128) continue;
              painted++;
              colors.add((rgba[i] >> 3) * 1024 + (rgba[i+1] >> 3) * 32 + (rgba[i+2] >> 3));
            }
            if (painted >= sample.width * sample.height * 0.8 && colors.size >= 12) {
              sceneMedia.add(media);
              if (still) continue;
              // A non-interactive backdrop under that same canvas has no
              // additional HUD footprint. Never exempt an independent image.
              for (const img of media.parentElement.querySelectorAll(':scope > img[aria-hidden="true"]')) {
                if (!isVisible(img) || !img.naturalWidth || getComputedStyle(img).pointerEvents !== 'none') continue;
                const box = img.getBoundingClientRect();
                if (Math.abs(box.left - r.left) <= 1 && Math.abs(box.top - r.top) <= 1 &&
                    Math.abs(box.width - r.width) <= 1 && Math.abs(box.height - r.height) <= 1) sceneMedia.add(img);
              }
            } else {
              hierarchyFindings.push({
                id: 'GAME-SCENE-REVIEW-01', severity: 'P2', layer: 1, category: 'assets',
                ueId: getUeId(media), message: 'Large surface is transparent or nearly uniform. Verify the rendered scene and assets.',
              });
            }
          } catch {
            // Keep the original geometry checks if this surface cannot be sampled.
          }
        }
      }

      // 8f. HIER-SPACE-01: clipped union of text lines and interactive boxes.
      // Keep noninteractive content images separate from surrounding controls.
      const clipBox = (${visibleBounds.toString()})(boardW,boardH);
      const areaOf = ${unionArea.toString()};
      const uiBoxes = [], artBoxes = [];
      for (const p of primitives) {
        if (sceneMedia.has(p.el)) continue;
        const box = clipBox(p.el,p,true);
        if(box)uiBoxes.push(box);
      }
      const game = cdpRules.some(rule => rule.id === 'GAME-TARGET-01');
      // An illustration has the same role whether embedded as an image
      // or drawn inline. Never infer artwork from an SVG box alone.
      const interactiveMedia = 'a, button, [role="button"], [role="link"], [role="slider"], [data-action], [tabindex], [onclick]';
      const artDetails = new Map();
      function isContentImage(media) {
        if (game || !media.closest('figure, picture, [data-role="hero-stage"], [data-composition="subject"]') ||
            media.closest(interactiveMedia)) return false;
        if (media.tagName === 'IMG') return media.naturalWidth > 0;
        if (media.localName !== 'svg' ||
            media.querySelector(interactiveMedia + ',foreignObject,animate,animateTransform,animateMotion')) return false;
        // The author may identify a single illustration on its enclosing frame.
        // Keep the same restrictions on controls, painted shapes and visibility.
        const frame = media.parentElement;
        const role = media.getAttribute('role');
        const namedImage = role === 'img' &&
          (media.getAttribute('aria-label')?.trim() || media.querySelector('title')?.textContent?.trim());
        const namedFrame = !role && frame?.matches('figure,[role="img"],[data-composition="subject"]') &&
          frame.getAttribute('aria-label')?.trim() && !frame.matches('[role]:not([role="img"]):not([role="figure"])') &&
          frame.childElementCount === 1 && !Array.from(frame.childNodes).some(node => node.nodeType === 3 && node.textContent.trim());
        if (!namedImage && !namedFrame) return false;
        const bounds = media.getBoundingClientRect();
        const painted = (value, opacity) =>
          value !== 'none' && !(value.startsWith('rgba(') && value.endsWith(', 0)')) && Number(opacity) > 0;
        let hasPaint = false;
        const details = [];
        for (const shape of media.querySelectorAll('rect,circle,ellipse,polygon,path')) {
          if (shape.closest('defs,clipPath,mask,pattern,symbol') || !isVisible(shape) ||
              !shape.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
          const style = getComputedStyle(shape);
          if (!painted(style.fill, style.fillOpacity) &&
              !(painted(style.stroke, style.strokeOpacity) && parseFloat(style.strokeWidth) > 0)) continue;
          const box = shape.getBoundingClientRect();
          if (box.left >= bounds.right || box.right <= bounds.left ||
              box.top >= bounds.bottom || box.bottom <= bounds.top) continue;
          hasPaint = true;
          if (bounds.height < boardH * 0.8) break;
          // Count visible details of a large illustration, never its outer
          // viewport or a flat background, when estimating vertical gaps.
          if (box.width < 24 || box.height < 12 || box.height >= boardH * 0.8) continue;
          const clipped = clipBox(shape, box);
          if (clipped) details.push(clipped);
          if (details.length >= 128) break;
        }
        if (details.length) artDetails.set(media, details);
        return hasPaint;
      }
      for (const media of document.querySelectorAll('img, svg, canvas, video, button, input, select, textarea, [role=button]')) {
        if (sceneMedia.has(media) || !isVisible(media) || media.closest('[data-ue-chrome="true"]')) continue;
        const box=clipBox(media,media.getBoundingClientRect());
        if(box) (isContentImage(media)?artBoxes:uiBoxes).push(box);
      }
      const frameArea = Math.max(1, boardW * boardH);
      const used=areaOf(uiBoxes);
      const total=artBoxes.length?areaOf(uiBoxes.concat(artBoxes)):used;
      const negSpacePct = Math.round(100*(1-total/frameArea));
      const uiSpacePct = Math.round(100*(1-used/frameArea));
      const minSpaceMap = guardrails.minNegativeSpacePct || {};
      const minSpaceFloor =
        platform === 'ios' || platform === 'android' || platform === 'miniprogram'
          ? (minSpaceMap.mobile ?? 30)
          : platform === 'deck' || platform === 'doc'
            ? (minSpaceMap.editorial ?? 35)
            : (minSpaceMap.saasBento ?? 24);
      density={ openPct:negSpacePct,excludingArtworkPct:uiSpacePct,floorPct:minSpaceFloor,partial:primitives.length>=400 };
      if (total > 0 && negSpacePct < minSpaceFloor) {
        const severeFloor = Math.round(minSpaceFloor * 0.6);
        const severe = uiSpacePct < severeFloor;
        hierarchyFindings.push({
          id: 'HIER-SPACE-01',
          severity: severe ? 'P1' : 'P2',
          layer: 1,
          category: 'layout',
          message:
            'Area outside measured text, control and media boxes (' +
            negSpacePct +
            '%) falls ' +
            (severe ? 'severely ' : '') +
            'below floor (' +
            minSpaceFloor +
            '% for ' +
            platform +
            ').' + (uiSpacePct > negSpacePct ? ' Excluding noninteractive artwork bounds: ' + uiSpacePct + '% open.' : ''),
          fixHint: uiSpacePct > negSpacePct
            ? 'Inspect the composition inside the image. Check legibility of the surrounding controls separately.'
            : 'Check separation between groups and the visibility of the main action.',
        });
      }

      // 8f-2. HIER-AXIS-01: optical inner/outer text-rail alignment across vertically stacked sibling cards
      const maxAxisDriftPx = guardrails.maxAxisDriftPx ?? 3.5;
      const axisCandidates = new Map();
      const cardVisuals = [];
      for (const el of document.querySelectorAll('div, section, article, aside, ul, ol')) {
        if (!isVisible(el) || el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'axis')) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 40 || r.height >= boardH * 0.78 || r.width < 160 || r.top >= boardH || r.bottom <= 0) continue;
        const axisTokens = [
          typeof el.className === 'string' ? el.className : '',
          el.id || '',
          el.getAttribute('data-role') || '',
        ].join(' ');
        if (SHELL_TOKEN_RE.test(axisTokens)) continue;
        const cs = getComputedStyle(el);
        if (cs.position === 'fixed' || cs.position === 'sticky' || cs.position === 'absolute') continue;
        const bw = Math.max(parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderLeftWidth) || 0);
        const bg = parseRgbSat(cs.backgroundColor);
        const hasSurface = bw >= 0.5 || bg.alpha >= 0.85;
        if (!hasSurface) continue;
        const parent = el.parentElement;
        if (!parent || !isVisible(parent)) continue;
        const pr = parent.getBoundingClientRect();
        if (pr.width <= 0 || r.width < pr.width * 0.72) continue;
        if (!axisCandidates.has(parent)) axisCandidates.set(parent, []);
        axisCandidates.get(parent).push({ el, r, cs });
      }
      const mediaRects = [];
      for (const m of document.querySelectorAll('svg, img, [data-role="avatar"], [data-role="icon"]')) {
        if (!isVisible(m) || m.closest('[data-ue-chrome="true"]') || isIgnored(m, 'axis')) continue;
        const mr = m.getBoundingClientRect();
        if (mr.width > 4 && mr.height > 4) mediaRects.push({ el: m, left: mr.left, right: mr.right, top: mr.top, bottom: mr.bottom });
      }
      let axisReported = false;
      for (const [, group] of axisCandidates.entries()) {
        if (axisReported || group.length < 2) continue;
        group.sort((a, b) => a.r.top - b.r.top);
        const stacked = [];
        for (const item of group) {
          if (stacked.length === 0) {
            stacked.push(item);
          } else {
            const prev = stacked[stacked.length - 1];
            if (item.r.top >= prev.r.bottom - 2 && Math.abs(item.r.left - prev.r.left) <= 36) {
              stacked.push(item);
            }
          }
        }
        if (stacked.length < 2) continue;
        const outerLefts = stacked.map((s) => s.r.left);
        const outerRights = stacked.map((s) => s.r.right);
        const outerLeftDrift = Math.max(...outerLefts) - Math.min(...outerLefts);
        const outerRightDrift = Math.max(...outerRights) - Math.min(...outerRights);
        if (outerLeftDrift > maxAxisDriftPx || outerRightDrift > maxAxisDriftPx) {
          hierarchyFindings.push({
            id: 'HIER-AXIS-01',
            severity: 'P1',
            ueId: getUeId(stacked[1].el) || getUeId(stacked[0].el),
            layer: 1,
            category: 'alignment',
            message: 'Stacked cards drift on outer column rail (left drift ' + Math.round(outerLeftDrift) + 'px, right drift ' + Math.round(outerRightDrift) + 'px; max ' + maxAxisDriftPx + 'px).',
            fixHint: 'Align all stacked sibling cards to the exact same outer horizontal margin/grid column.',
          });
          axisReported = true;
          break;
        }
        const innerLeftSamples = [];
        const innerRightSamples = [];
        // A trailing button does not create a text rail at its container's
        // empty leading edge. Measure the occupied edge of a flex row.
        const rowExtent = (el, css) => {
          if (!css.display.includes('flex') || !css.flexDirection.startsWith('row') ||
              Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim())) return null;
          const rects = Array.from(el.children).filter(k => isVisible(k) &&
            !['absolute', 'fixed'].includes(getComputedStyle(k).position)).map(k => k.getBoundingClientRect());
          if (!rects.length) return null;
          return { left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)) };
        };
        for (const item of stacked) {
          const padL = parseFloat(item.cs.paddingLeft) || 0;
          const padR = parseFloat(item.cs.paddingRight) || 0;
          const borderL = parseFloat(item.cs.borderLeftWidth) || 0;
          const borderR = parseFloat(item.cs.borderRightWidth) || 0;
          let railL = null;
          let railR = null;
          if (padL >= 4 && padL <= 48) {
            railL = item.r.left + borderL + padL;
          } else {
            const kids = Array.from(item.el.children).filter((k) => isVisible(k) && !isIgnored(k, 'axis'));
            const kidLefts = [];
            for (const k of kids) {
              const kr = k.getBoundingClientRect();
              const kcs = getComputedStyle(k);
              const kPadL = parseFloat(kcs.paddingLeft) || 0;
              const kBorderL = parseFloat(kcs.borderLeftWidth) || 0;
              const edge = rowExtent(k, kcs)?.left ?? kr.left + kBorderL + kPadL;
              const inset = edge - item.r.left;
              if (inset >= 4 && inset <= 48) kidLefts.push(edge);
            }
            if (kidLefts.length > 0) railL = Math.min(...kidLefts);
          }
          if (padR >= 4 && padR <= 48) {
            railR = item.r.right - borderR - padR;
          } else {
            const kids = Array.from(item.el.children).filter((k) => isVisible(k) && !isIgnored(k, 'axis'));
            const kidRights = [];
            for (const k of kids) {
              const kr = k.getBoundingClientRect();
              const kcs = getComputedStyle(k);
              const kPadR = parseFloat(kcs.paddingRight) || 0;
              const kBorderR = parseFloat(kcs.borderRightWidth) || 0;
              const edge = rowExtent(k, kcs)?.right ?? kr.right - kBorderR - kPadR;
              const inset = item.r.right - edge;
              if (inset >= 4 && inset <= 48) kidRights.push(edge);
            }
            if (kidRights.length > 0) railR = Math.max(...kidRights);
          }
          if (railL !== null) innerLeftSamples.push({ el: item.el, x: railL });
          if (railR !== null) innerRightSamples.push({ el: item.el, x: railR });
        }
        if (innerLeftSamples.length >= 2) {
          const minX = Math.min(...innerLeftSamples.map((s) => s.x));
          const maxX = Math.max(...innerLeftSamples.map((s) => s.x));
          const drift = maxX - minX;
          if (drift > maxAxisDriftPx) {
            const offender = innerLeftSamples.reduce((a, b) => (b.x > a.x ? b : a));
            hierarchyFindings.push({
              id: 'HIER-AXIS-01',
              severity: 'P1',
              ueId: getUeId(offender.el),
              layer: 1,
              category: 'alignment',
              message: 'Stacked cards drift by ' + Math.round(drift) + 'px on inner left text rail (' + Math.round(minX) + 'px vs ' + Math.round(maxX) + 'px; max ' + maxAxisDriftPx + 'px).',
              fixHint: 'Use one consistent horizontal card padding token (e.g. 16px across all stacked cards and list containers) so inner text shares a single vertical optical axis.',
            });
            axisReported = true;
            break;
          }
        }
        if (!axisReported && innerRightSamples.length >= 2) {
          const minR = Math.min(...innerRightSamples.map((s) => s.x));
          const maxR = Math.max(...innerRightSamples.map((s) => s.x));
          const drift = maxR - minR;
          if (drift > maxAxisDriftPx) {
            const offender = innerRightSamples.reduce((a, b) => (b.x < a.x ? b : a));
            hierarchyFindings.push({
              id: 'HIER-AXIS-01',
              severity: 'P1',
              ueId: getUeId(offender.el),
              layer: 1,
              category: 'alignment',
              message: 'Stacked cards drift by ' + Math.round(drift) + 'px on inner right value rail (' + Math.round(minR) + 'px vs ' + Math.round(maxR) + 'px; max ' + maxAxisDriftPx + 'px).',
              fixHint: 'Keep right-edge padding identical across stacked cards and list rows so trailing values and badges align vertically.',
            });
            axisReported = true;
            break;
          }
        }
      }

      // 8f-3. HIER-HOLLOW-01: prevent genuinely unpopulated dead-void screens (> 56% contiguous vertical blank gap AND < 30% vertical content fill)
      const isIntentionalSparse =
        platform === 'deck' ||
        boardH < 400 ||
        Boolean(
          document.querySelector(
            '[data-role="empty-state"], [data-role="table-empty"], [data-modality="wireframe"], [data-modality="game-hud"], [data-role="hero-stage"], [data-layout="minimal-hero"], [data-layout="editorial"], [data-game-hud="true"], [data-eval-ignore*="hollow"]',
          ),
        );
      if (!isIntentionalSparse) {
        const maxVoidRatioLimit = (guardrails.maxContiguousVoidPct ?? 56) / 100;
        const minCoverageLimit = (guardrails.minVerticalCoveragePct ?? 30) / 100;
        const safeTop = platform === 'ios' ? 44 : platform === 'android' ? 24 : 0;
        const safeBottom = boardH - (platform === 'ios' ? 34 : 0);
        const usableH = Math.max(1, safeBottom - safeTop);

        const measureHollowInScope = (scopeRoot, scopeLabel) => {
          const intervals = [];
          const pushRect = (top, bottom) => {
            const y0 = Math.max(safeTop, Math.min(safeBottom, top));
            const y1 = Math.max(safeTop, Math.min(safeBottom, bottom));
            if (y1 - y0 >= 2) intervals.push([y0, y1]);
          };
          for (const [media, boxes] of artDetails) {
            if (!scopeRoot.contains(media) || isIgnored(media, 'hollow')) continue;
            for (const box of boxes) pushRect(box.top, box.bottom);
          }
          for (const scene of sceneMedia) {
            if (scopeRoot.contains(scene)) {
              const r = scene.getBoundingClientRect();
              pushRect(r.top, r.bottom);
            }
          }
          for (const p of primitives) {
            if (!scopeRoot.contains(p.el) || isIgnored(p.el, 'hollow')) continue;
            pushRect(p.top, p.bottom);
          }
          for (const el of scopeRoot.querySelectorAll('img, svg, canvas, video, button, input, select, textarea, table, li, article, section, div')) {
            if (!isVisible(el) || el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'hollow')) continue;
            const r = el.getBoundingClientRect();
            if (r.top >= safeBottom || r.bottom <= safeTop) continue;
            if (r.height >= boardH * 0.8) continue;
            const tag = el.tagName;
            if (/^(?:IMG|SVG|CANVAS|VIDEO|BUTTON|INPUT|SELECT|TEXTAREA|TABLE|LI)$/.test(tag)) {
              pushRect(r.top, r.bottom);
            } else if (r.height >= 24 && r.width >= 60) {
              const cs = getComputedStyle(el);
              const bw = Math.max(parseFloat(cs.borderTopWidth) || 0, parseFloat(cs.borderBottomWidth) || 0);
              const bg = parseRgbSat(cs.backgroundColor);
              if (bw >= 0.5 || (bg.alpha >= 0.85 && cs.backgroundColor !== getComputedStyle(document.body).backgroundColor)) {
                pushRect(r.top, r.bottom);
              }
            }
          }
          if (intervals.length === 0) return null;
          intervals.sort((a, b) => a[0] - b[0]);
          const merged = [intervals[0].slice()];
          for (let i = 1; i < intervals.length; i++) {
            const last = merged[merged.length - 1];
            if (intervals[i][0] <= last[1] + 4) {
              last[1] = Math.max(last[1], intervals[i][1]);
            } else {
              merged.push(intervals[i].slice());
            }
          }
          let coveredH = 0;
          let maxGap = 0;
          for (let i = 0; i < merged.length; i++) {
            coveredH += merged[i][1] - merged[i][0];
            if (i > 0) {
              maxGap = Math.max(maxGap, merged[i][0] - merged[i - 1][1]);
            }
          }
          const trailingGap = safeBottom - merged[merged.length - 1][1];
          maxGap = Math.max(maxGap, trailingGap);
          const voidRatio = maxGap / usableH;
          const covRatio = coveredH / usableH;
          if (voidRatio > maxVoidRatioLimit && covRatio < minCoverageLimit) {
            return {
              scopeLabel,
              ueId: getUeId(scopeRoot),
              voidPct: Math.round(voidRatio * 100),
              maxGapPx: Math.round(maxGap),
              covPct: Math.round(covRatio * 100),
            };
          }
          return null;
        };

        const mainPane = document.querySelector('main, [role="main"], [data-role="main-pane"]');
        let hollowHit = null;
        if (mainPane && isVisible(mainPane)) {
          const mr = mainPane.getBoundingClientRect();
          if (mr.width >= boardW * 0.5 && mr.height >= boardH * 0.6) {
            hollowHit = measureHollowInScope(mainPane, 'main pane');
          }
        }
        if (!hollowHit && document.body) {
          hollowHit = measureHollowInScope(document.body, 'viewport');
        }
        if (hollowHit) {
          hierarchyFindings.push({
            id: 'HIER-HOLLOW-01',
            severity: 'P1',
            ueId: hollowHit.ueId,
            layer: 1,
            category: 'hierarchy',
            message: 'Check vertical spacing in ' + hollowHit.scopeLabel + ': largest gap is ' + hollowHit.maxGapPx + 'px (' + hollowHit.voidPct + '% of usable height, threshold ' + Math.round(maxVoidRatioLimit * 100) + '%; vertical content coverage ' + hollowHit.covPct + '%).',
            fixHint: 'Check for missing content, a fixed spacer or an unreachable action. For a single decision or transient state, compare the focal group and its next action at short and tall sizes. Keep deliberate space. Never add unrelated content to meet a coverage target.',
          });
        }
      }

      // 8f-4. HIER-NAV-01: reject fake rounded "Back" pill buttons on iOS/Android detail screens
      if (platform === 'ios' || platform === 'android') {
        for (const btn of document.querySelectorAll('button, a[role="button"], a')) {
          if (!isVisible(btn) || btn.closest('[data-ue-chrome="true"]') || isIgnored(btn, 'nav')) continue;
          const r = btn.getBoundingClientRect();
          if (r.top >= 140 || r.left >= boardW * 0.45) continue;
          const txt = (btn.textContent || '').trim();
          if (!/^(?:back|返回)$/i.test(txt)) continue;
          if (btn.querySelector('svg')) continue;
          const cs = getComputedStyle(btn);
          const bg = parseRgbSat(cs.backgroundColor);
          const br = parseFloat(cs.borderTopLeftRadius) || 0;
          if (bg.alpha >= 0.45 && br >= 12) {
            hierarchyFindings.push({
              id: 'HIER-NAV-01',
              severity: 'P1',
              ueId: getUeId(btn),
              layer: 1,
              category: 'platform-idiom',
              message: 'Fake rounded pill "' + txt + '" button detected in mobile top navigation bar.',
              fixHint: 'Replace generic filled "Back" pills with an authentic iOS "< ParentTitle" chevron navigation control or Android Material 3 48x48dp "<-" icon TopAppBar.',
            });
            break;
          }
        }
      }

      // 8f-5. OVL-BOTTOM-BAR-01: floating/fixed bottom tab bar, composer, or action dock must not clip or cover underlying buttons/cards
      if (platform === 'ios' || platform === 'android' || platform === 'miniprogram' || boardW <= 500) {
        const bottomBars = [];
        const bottomBarSelector =
          'nav, footer, [role="tablist"], [data-role="tabbar"], [data-role="composer"], ' +
          '.tab-bar, .tabbar, .bottom-bar, .floating-tabbar, .dock, ' +
          '[class*="tab-dock"], [class*="tabbar-dock"], [class*="composer-dock"], [class*="composer-pill"], [class*="input-dock"], [class*="bottom-dock"]';
        const seenBars = new Set();
        for (const el of document.querySelectorAll(bottomBarSelector)) {
          if (!isVisible(el) || el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'overlap')) continue;
          const cs = getComputedStyle(el);
          if (cs.position !== 'fixed' && cs.position !== 'sticky' && cs.position !== 'absolute') continue;
          const r = el.getBoundingClientRect();
          if (r.height >= 36 && r.height <= 140 && r.width >= boardW * 0.45 && r.top >= boardH * 0.65 && r.bottom <= boardH + 8) {
            bottomBars.push({ el, r });
            seenBars.add(el);
          }
        }
        // Fallback: catch any positioned bottom-anchored floating dock/composer bar with non-transparent pill child
        if (bottomBars.length === 0) {
          for (const el of document.querySelectorAll('div, section, form')) {
            if (seenBars.has(el) || !isVisible(el) || el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'overlap')) continue;
            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'sticky' && cs.position !== 'absolute') continue;
            const r = el.getBoundingClientRect();
            if (r.height >= 40 && r.height <= 130 && r.width >= boardW * 0.55 && r.top >= boardH * 0.72 && r.bottom <= boardH + 8) {
              const hasInteractive = Boolean(el.querySelector('button, a, input, textarea, [role="button"]'));
              if (hasInteractive) {
                bottomBars.push({ el, r });
                seenBars.add(el);
              }
            }
          }
        }
        let occludedHit = null;
        for (const bar of bottomBars) {
          for (const target of document.querySelectorAll('button, a[role="button"], a, [data-ue-id]')) {
            if (!isVisible(target) || target === bar.el || bar.el.contains(target) || target.contains(bar.el)) continue;
            if (target.closest('[data-ue-chrome="true"]') || isIgnored(target, 'overlap')) continue;
            // Skip decorative fade siblings inside the same dock
            const tcs = getComputedStyle(target);
            if (tcs.pointerEvents === 'none') continue;
            const tr = target.getBoundingClientRect();
            // Focus on interactive buttons or leaf content blocks (skip full-screen scroll wrappers)
            const isInteractive = target.matches('button, a[role="button"], a');
            if (!isInteractive && (tr.height > boardH * 0.35 || tr.height < 12 || target.children.length > 0)) continue;
            if (tr.width < 24 || tr.height < 12) continue;
            const overlapX = Math.min(bar.r.right, tr.right) - Math.max(bar.r.left, tr.left);
            const overlapY = Math.min(bar.r.bottom, tr.bottom) - Math.max(bar.r.top, tr.top);
            if (overlapX >= 16 && overlapY >= 6) {
              occludedHit = {
                ueId: getUeId(target),
                barUeId: getUeId(bar.el),
                overlapY: Math.round(overlapY),
              };
              break;
            }
          }
          if (occludedHit) break;
        }
        if (occludedHit) {
          hierarchyFindings.push({
            id: 'OVL-BOTTOM-BAR-01',
            severity: 'P1',
            ueId: occludedHit.ueId,
            layer: 1,
            category: 'overlap',
            message: 'Floating bottom bar/composer (' + occludedHit.barUeId + ') overlaps underlying content (' + occludedHit.ueId + ') by ' + occludedHit.overlapY + 'px.',
            fixHint: 'Increase scroll container padding-bottom (>= dockHeight + safeBottom + 24px) or tighten above-the-fold vertical density so floating bottom chrome never slices buttons or cards.',
          });
        }
      }

      // 8f-5b. TYPE-COLLAPSE-01: catch collapsed primary screen <h1> headings (e.g. invalid CSS font shorthand assigned to font-size)
      const isSpecOrDoc = Boolean(document.querySelector('[data-ue-id="spec-root"], [data-screen-label*="Spec Sheet"]'));
      if (!isSpecOrDoc && (platform === 'ios' || platform === 'android' || platform === 'miniprogram' || platform === 'web')) {
        const h1 = document.querySelector('h1');
        if (h1 && isVisible(h1) && !h1.closest('[data-ue-chrome="true"]') && !isIgnored(h1, 'typography')) {
          const titleStyle = getComputedStyle(h1);
          const h1Size = parseFloat(titleStyle.fontSize);
          // Nearby prose is a better reference than controls or unrelated panels.
          const nearby = prose(h1.parentElement, 'p');
          const samples = nearby.length ? nearby : bodySamples;
          const sample = samples[Math.floor(samples.length / 2)];
          const medianBody = sample?.size || parseFloat(getComputedStyle(document.body).fontSize);
          const ratio = h1Size / medianBody;
          const neighbor = sample && getComputedStyle(sample.el);
          const heavier = neighbor && parseFloat(titleStyle.fontWeight) >= parseFloat(neighbor.fontWeight) + 150;
          const separated = neighbor && sample.el.parentElement === h1.parentElement &&
            sample.el.getBoundingClientRect().top - h1.getBoundingClientRect().bottom >= medianBody;
          const isolated = separated || (neighbor && neighbor.textAlign !== titleStyle.textAlign);
          const distinct = ratio >= 1.2 || (ratio > 1.1 && (heavier || isolated)) ||
            (ratio >= 1 && isolated && (heavier || (neighbor && neighbor.color !== titleStyle.color)));
          if (h1Size > 0 && !distinct && (sample || h1Size < medianBody)) {
            hierarchyFindings.push({
              id: 'TYPE-COLLAPSE-01',
              severity: 'P1',
              ueId: getUeId(h1),
              layer: 1,
              category: 'typography',
              message: 'Primary heading may have collapsed (' + h1Size + 'px vs ' + medianBody + 'px body). Check its rendered hierarchy.',
              fixHint: 'Inspect the resolved heading token for invalid font shorthand. Compare placement, weight and scale with nearby prose.',
            });
          }
        }
      }

      // 8f-5c. TYPE-KPI-WRAP-01: catch short numeric KPI/delta leaf figures wrapping across multiple vertical lines (e.g. 94 / .2 / %)
      if (!isSpecOrDoc) {
        const kpiNumRe = /^[+\\-$¥€£]?\\d[\\d,.]*%?$/;
        for (const el of document.querySelectorAll('span, div, strong, b, p, h1, h2, h3, td')) {
          if (!isVisible(el) || el.children.length > 0 || el.closest('[data-ue-chrome="true"]') || isIgnored(el, 'typography')) continue;
          const cs = getComputedStyle(el);
          const fs = parseFloat(cs.fontSize || '0');
          if (fs < 20) continue;
          const txt = (el.textContent || '').trim();
          if (!txt || txt.length > 12 || !kpiNumRe.test(txt)) continue;
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
          if (rects.length > 1) {
            const lineTops = [];
            for (const r of rects) {
              if (!lineTops.some((t) => Math.abs(t - r.top) <= 4)) {
                lineTops.push(r.top);
              }
            }
            if (lineTops.length > 1) {
              hierarchyFindings.push({
                id: 'TYPE-KPI-WRAP-01',
                severity: 'P1',
                ueId: getUeId(el),
                layer: 1,
                category: 'typography',
                message: 'Short numeric KPI "' + txt + '" (' + Math.round(fs) + 'px) wraps across ' + lineTops.length + ' lines.',
                fixHint: 'Apply white-space: nowrap, flex-shrink: 0, and responsive clamp() sizing on KPI figures so numerals never wrap mid-number.',
              });
              break;
            }
          }
        }
      }

      // 8f-5d. IOS-DOCK-MARGIN-01: catch mobile floating pill buttons in bottom 120px touching < 6px from left/right viewport edges
      if (!isSpecOrDoc && (platform === 'ios' || platform === 'android' || platform === 'miniprogram')) {
        for (const ctrl of document.querySelectorAll('button, a, [role="tab"], [role="button"]')) {
          if (!isVisible(ctrl) || ctrl.closest('[data-ue-chrome="true"]') || isIgnored(ctrl, 'dock-margin')) continue;
          const r = ctrl.getBoundingClientRect();
          if (r.bottom < boardH - 120 || r.top >= boardH || r.height < 24 || r.width < 36 || r.width >= boardW * 0.96) continue;
          const cs = getComputedStyle(ctrl);
          const br = Math.max(
            parseFloat(cs.borderTopLeftRadius) || 0,
            parseFloat(cs.borderBottomLeftRadius) || 0,
          );
          if (br < 16) continue;
          const isFloatingDockCtrl = Boolean(
            cs.position === 'fixed' ||
              cs.position === 'absolute' ||
              ctrl.closest('nav, [data-role="tabbar"], [role="tablist"], [class*="dock"], [class*="tabbar"]'),
          );
          if (!isFloatingDockCtrl) continue;
          const leftMargin = r.left;
          const rightMargin = boardW - r.right;
          if (leftMargin < 6 || rightMargin < 6) {
            hierarchyFindings.push({
              id: 'IOS-DOCK-MARGIN-01',
              severity: 'P1',
              ueId: getUeId(ctrl),
              layer: 1,
              category: 'layout',
              message: 'Mobile bottom floating pill button bleeds into viewport edge (left=' + Math.round(leftMargin) + 'px, right=' + Math.round(rightMargin) + 'px; minimum 6px, recommended >= 16px).',
              fixHint: 'Add horizontal inset padding (>= 16px) around bottom floating dock containers so rounded pills never touch viewport edges.',
            });
            break;
          }
        }
      }

      // 8f-6. CRAFT-CTA-SPAM-01: repeated high-emphasis actions on mobile
      const isSpecSheetBoard = Boolean(document.querySelector('[data-ue-id="spec-root"], [data-screen-label*="Spec Sheet"]'));
      if ((platform === 'ios' || platform === 'android' || platform === 'miniprogram' || boardW <= 500) && !isSpecSheetBoard) {
        const heavyAccentCtas = actionGroups('button, a[href], a[role="button"], .btn', 'cta-spam', .65,
          r => r.width >= 88 && r.height >= 30);
        if (heavyAccentCtas.length >= 3) {
          hierarchyFindings.push({
            id: 'CRAFT-CTA-SPAM-01',
            severity: 'P1',
            ueId: getUeId(heavyAccentCtas[0]),
            layer: 1,
            category: 'hierarchy',
            message: 'Mobile viewport stacks ' + heavyAccentCtas.length + ' high-emphasis actions. Check for competing decisions.',
            fixHint: 'Keep the main action clear and make secondary row operations accessible without giving them equal emphasis.',
          });
        }
      }

      // 8g. HIER-TABLE-01: numeric <td> right-aligned + tabular-nums (exempt editorial-open tables)
      const numCellRe = /^[$€£¥+\\-−]?\\d[\\d,.]*(?:%|ms|s|px|KB|MB|GB)?$/;
      for (const td of document.querySelectorAll('table td')) {
        if (!isVisible(td)) continue;
        const tblParent = td.closest('table');
        if (tblParent && (tblParent.getAttribute('data-table-variant') === 'editorial-open' || tblParent.classList.contains('ag-table-open'))) {
          continue;
        }
        const txt = (td.textContent || '').trim();
        if (!txt || !numCellRe.test(txt)) continue;
        const cs = getComputedStyle(td);
        const alignedRight = cs.textAlign === 'right' || cs.textAlign === 'end';
        const hasTabular = (cs.fontVariantNumeric || '').includes('tabular-nums') || (cs.fontFeatureSettings || '').includes('tnum');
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

    // 9. Enterprise 8-Rule Table Audit (TABLE-01..08) + Variant-Aware TABLE-OPEN-01
    const tableFindings = [];
    const pushTableFinding = (id, severity, ueId, message, fixHint) => {
      if (tableFindings.some((f) => f.id === id)) return;
      tableFindings.push({ id, severity, ueId, layer: 1, category: 'table', message, fixHint });
    };

    if (!isSpecSheet) {
      const numColRe = /^[$€£¥+\\-−]?\\d[\\d,.]*(?:%|ms|s|px|KB|MB|GB)?$/;
      const openRules = tableGuardrails.editorialOpenTableRules || {};
      const densityMap = tableGuardrails.densityRowHeightsPx || {
        compact: [30, 38],
        default: [42, 50],
        comfortable: [54, 68],
      };

      for (const table of document.querySelectorAll('table')) {
        if (!isVisible(table) || isIgnored(table, 'table')) continue;
        const tblUeId = getUeId(table);
        const rawVar = (table.getAttribute('data-table-variant') || '').toLowerCase();
        const variant =
          rawVar === 'editorial-open' || table.classList.contains('ag-table-open')
            ? 'editorial-open'
            : rawVar === 'editable-grid' || table.classList.contains('ag-table-grid')
              ? 'editable-grid'
              : 'saas-operational';

        // Variant A: Claude-style editorial-open borderless table (EXEMPT from enterprise sticky/numeric-right/zebra rules)
        if (variant === 'editorial-open') {
          const openIssues = [];
          const ths = Array.from(table.querySelectorAll('thead th, tr:first-child th')).filter(isVisible);
          if (openRules.forbidHeaderBg !== false) {
            for (const th of ths) {
              const bg = parseRgbSat(getComputedStyle(th).backgroundColor);
              if (bg.alpha > 0.02) {
                openIssues.push('th has non-transparent background (alpha=' + bg.alpha + ')');
                break;
              }
            }
          }
          if (openRules.forbidVerticalBorders !== false) {
            for (const cell of table.querySelectorAll('th, td')) {
              if (!isVisible(cell)) continue;
              const cs = getComputedStyle(cell);
              if ((parseFloat(cs.borderLeftWidth) || 0) > 0 || (parseFloat(cs.borderRightWidth) || 0) > 0) {
                openIssues.push('vertical cell borders found on editorial-open table');
                break;
              }
            }
          }
          if (openRules.requireVerticalAlignTop !== false) {
            for (const td of table.querySelectorAll('tbody td')) {
              if (!isVisible(td)) continue;
              const va = getComputedStyle(td).verticalAlign;
              if (va && va !== 'top') {
                openIssues.push('tbody td vertical-align is "' + va + '" (expected "top")');
                break;
              }
            }
          }
          if (openRules.forbidLastRowBottomBorder !== false) {
            const bodyRows = Array.from(table.querySelectorAll('tbody tr')).filter(isVisible);
            const lastRow = bodyRows[bodyRows.length - 1];
            if (lastRow) {
              for (const td of lastRow.querySelectorAll('td')) {
                if ((parseFloat(getComputedStyle(td).borderBottomWidth) || 0) > 0) {
                  openIssues.push('last tbody row retains a bottom border');
                  break;
                }
              }
            }
          }
          if (openIssues.length > 0) {
            pushTableFinding(
              'TABLE-OPEN-01',
              'P1',
              tblUeId,
              'Editorial-open table craft violation: ' + openIssues.join('; ') + '.',
              'Keep editorial-open tables chromeless: transparent header, zero vertical borders, vertical-align: top, and no bottom border on the last row.',
            );
          }
          continue;
        }

        // Variant B: Enterprise saas-operational / editable-grid (TABLE-01..TABLE-08)
        const theadRow = table.querySelector('thead tr');
        const thCells = theadRow ? Array.from(theadRow.children).filter((el) => el.tagName === 'TH' && isVisible(el)) : [];
        const tbody = table.querySelector('tbody');
        const bodyRows = tbody
          ? Array.from(tbody.querySelectorAll(':scope > tr')).filter(
              (tr) => isVisible(tr) && !tr.querySelector('[data-role="table-empty"]'),
            )
          : [];

        // TABLE-01 (TABLE-ALIGN-01): th === td alignment & >=70% numeric column right-aligned
        if (tableGuardrails.headerMatchesCellAlignment !== false || tableGuardrails.rightAlignNumericColumns !== false) {
          const normAlign = (a) => (a === 'start' ? 'left' : a === 'end' ? 'right' : a);
          const colCount = thCells.length;
          for (let col = 0; col < colCount; col++) {
            const th = thCells[col];
            const thAlign = normAlign(getComputedStyle(th).textAlign);
            const colTds = [];
            for (const tr of bodyRows) {
              const td = tr.children[col];
              if (td && isVisible(td)) colTds.push(td);
            }
            if (colTds.length === 0) continue;
            if (tableGuardrails.headerMatchesCellAlignment !== false) {
              const tdAlign = normAlign(getComputedStyle(colTds[0]).textAlign);
              if (thAlign !== tdAlign) {
                pushTableFinding(
                  'TABLE-ALIGN-01',
                  'P1',
                  getUeId(th) || tblUeId,
                  'Column ' + (col + 1) + ' header text-align (' + thAlign + ') mismatches cell text-align (' + tdAlign + ').',
                  'Ensure <th> text-align matches <td> text-align 100% on every column.',
                );
              }
            }
            if (tableGuardrails.rightAlignNumericColumns !== false) {
              const nonEmpty = colTds.map((td) => (td.textContent || '').trim()).filter(Boolean);
              const numericCount = nonEmpty.filter((txt) => numColRe.test(txt)).length;
              if (nonEmpty.length > 0 && numericCount / nonEmpty.length >= 0.7) {
                if (thAlign !== 'right' || normAlign(getComputedStyle(colTds[0]).textAlign) !== 'right') {
                  pushTableFinding(
                    'TABLE-ALIGN-01',
                    'P1',
                    getUeId(th) || tblUeId,
                    'Numeric column ' + (col + 1) + ' (' + Math.round((numericCount / nonEmpty.length) * 100) + '% numeric) is not right-aligned.',
                    'Set text-align: right on both <th> and <td> for quantitative numeric/currency/percentage columns.',
                  );
                }
              }
            }
          }
        }

        // TABLE-02 (TABLE-TABULAR-01): numeric cells + .tbl-count require tabular-nums / tnum
        if (tableGuardrails.requireTabularNums !== false) {
          for (const td of table.querySelectorAll('tbody td')) {
            if (!isVisible(td)) continue;
            const txt = (td.textContent || '').trim();
            if (!txt || !numColRe.test(txt)) continue;
            const cs = getComputedStyle(td);
            if (!(cs.fontVariantNumeric || '').includes('tabular-nums') && !(cs.fontFeatureSettings || '').includes('tnum')) {
              pushTableFinding(
                'TABLE-TABULAR-01',
                'P1',
                getUeId(td) || tblUeId,
                'Numeric table cell "' + txt + '" lacks font-variant-numeric: tabular-nums.',
                'Apply font-variant-numeric: tabular-nums lining-nums on numeric columns and pagination counters.',
              );
              break;
            }
          }
        }

        // TABLE-03 (TABLE-ZEBRA-01): forbid zebra striping + vertical borders on non-grid tables
        if (variant !== 'editable-grid' && tableGuardrails.forbidVerticalCageWithZebra !== false && bodyRows.length >= 2) {
          const bg0 = getComputedStyle(bodyRows[0].children[0] || bodyRows[0]).backgroundColor;
          const bg1 = getComputedStyle(bodyRows[1].children[0] || bodyRows[1]).backgroundColor;
          const hasZebra = bg0 !== bg1;
          let hasVert = false;
          for (const td of bodyRows[0].querySelectorAll('td')) {
            const cs = getComputedStyle(td);
            if (cs.position === 'sticky') continue;
            if ((parseFloat(cs.borderLeftWidth) || 0) > 0 || (parseFloat(cs.borderRightWidth) || 0) > 0) {
              hasVert = true;
              break;
            }
          }
          if (hasZebra && hasVert) {
            pushTableFinding(
              'TABLE-ZEBRA-01',
              'P2',
              tblUeId,
              'Non-spreadsheet table combines zebra row striping with vertical cell borders.',
              'Remove zebra striping and vertical cell borders in favor of 1px horizontal hairlines.',
            );
          }
        }

        // TABLE-04 (TABLE-STICKY-01): sticky opaque alpha===1, borderCollapse==='separate', z(corner) > z(thead) > z(stickyCol)
        const stickyCells = Array.from(table.querySelectorAll('th, td')).filter(
          (c) => isVisible(c) && getComputedStyle(c).position === 'sticky',
        );
        if (stickyCells.length > 0) {
          const stickyIssues = [];
          if (tableGuardrails.requireSeparateBorderCollapse !== false && getComputedStyle(table).borderCollapse !== 'separate') {
            stickyIssues.push('border-collapse is "' + getComputedStyle(table).borderCollapse + '" (must be "separate")');
          }
          let maxCornerZ = -1;
          let minTheadZ = Infinity;
          let maxTheadZ = -1;
          let maxStickyColZ = -1;
          for (const cell of stickyCells) {
            const cs = getComputedStyle(cell);
            const bg = parseRgbSat(cs.backgroundColor);
            if (tableGuardrails.requireOpaqueStickySurfaces !== false && bg.alpha < 0.99) {
              stickyIssues.push('sticky cell background alpha=' + bg.alpha + ' (< 1.0 opaque)');
              break;
            }
            const z = parseInt(cs.zIndex, 10) || 0;
            const inHead = Boolean(cell.closest('thead, tfoot'));
            const isSide = (cs.left !== 'auto' && cs.left !== '') || (cs.right !== 'auto' && cs.right !== '');
            if (inHead && isSide) maxCornerZ = Math.max(maxCornerZ, z);
            else if (inHead) {
              minTheadZ = Math.min(minTheadZ, z);
              maxTheadZ = Math.max(maxTheadZ, z);
            } else if (isSide) {
              maxStickyColZ = Math.max(maxStickyColZ, z);
            }
          }
          if (maxStickyColZ >= 0 && minTheadZ < Infinity && minTheadZ <= maxStickyColZ) {
            stickyIssues.push('thead z-index (' + minTheadZ + ') must exceed sticky column z-index (' + maxStickyColZ + ')');
          }
          if (maxCornerZ >= 0 && maxTheadZ >= 0 && maxCornerZ <= maxTheadZ) {
            stickyIssues.push('corner sticky cell z-index (' + maxCornerZ + ') must exceed thead z-index (' + maxTheadZ + ')');
          }
          if (stickyIssues.length > 0) {
            pushTableFinding(
              'TABLE-STICKY-01',
              'P0',
              tblUeId,
              'Sticky table contract failed: ' + stickyIssues.join('; ') + '.',
              'Use border-collapse: separate, 100% opaque sticky cell backgrounds, and z(corner) > z(thead) > z(stickyCol).',
            );
          }
        }

        // TABLE-05 (TABLE-TOUCH-01): narrow/touch hit targets >= 44px & no opacity:0 row actions
        const isNarrowOrTouch = boardW < 768 || platform === 'ios' || platform === 'android' || platform === 'miniprogram';
        if (isNarrowOrTouch) {
          const minTarget = platform === 'android' ? 48 : (tableGuardrails.minTouchTargetPx ?? 44);
          for (const ctrl of table.querySelectorAll('button, input[type="checkbox"], a[href], .tbl-row-btn')) {
            if (!isVisible(ctrl)) continue;
            const cs = getComputedStyle(ctrl);
            if (tableGuardrails.forbidHoverOnlyCriticalActionsOnTouch !== false && ctrl.classList.contains('tbl-row-btn') && parseFloat(cs.opacity) === 0) {
              pushTableFinding(
                'TABLE-TOUCH-01',
                'P0',
                getUeId(ctrl) || tblUeId,
                'Row action button is hidden at opacity: 0 on touch/narrow viewport.',
                'Add @media (hover: none), (pointer: coarse) { .tbl-row-btn { opacity: 1; min-width: 44px; min-height: 44px; } }.',
              );
              break;
            }
            const r = ctrl.getBoundingClientRect();
            if (r.width < minTarget - 0.5 || r.height < minTarget - 0.5) {
              pushTableFinding(
                'TABLE-TOUCH-01',
                'P0',
                getUeId(ctrl) || tblUeId,
                'Table interactive control ' + Math.round(r.width) + 'x' + Math.round(r.height) + 'px < ' + minTarget + 'px touch minimum.',
                'Ensure table buttons and checkboxes meet >= ' + minTarget + 'px hit area on touch/mobile viewports.',
              );
              break;
            }
          }
        }

        // TABLE-06 (TABLE-SCROLL-01): overflow isolated in scroll wrapper & narrow sticky col <= 45%
        const scrollWrap = table.closest('.tbl-scroll, [data-role="table-scroll"]') || table.parentElement;
        if (scrollWrap) {
          const wrapW = scrollWrap.clientWidth || boardW;
          if (table.scrollWidth > wrapW + 2 && document.documentElement.scrollWidth > boardW + 1) {
            pushTableFinding(
              'TABLE-SCROLL-01',
              'P0',
              tblUeId,
              'Wide table leaks horizontal overflow to documentElement instead of isolating inside .tbl-scroll.',
              'Wrap <table> in a scroll container with overflow-x: auto; min-width: 0; max-width: 100%;.',
            );
          }
          if (boardW < 640) {
            const maxPct = (tableGuardrails.maxMobileStickyColPct ?? 45) / 100;
            for (const sc of stickyCells) {
              const cs = getComputedStyle(sc);
              if (cs.left !== 'auto' && cs.left !== '') {
                const w = sc.getBoundingClientRect().width;
                if (w > wrapW * maxPct + 1) {
                  pushTableFinding(
                    'TABLE-SCROLL-01',
                    'P0',
                    getUeId(sc) || tblUeId,
                    'Mobile sticky-left column occupies ' + Math.round((w / Math.max(1, wrapW)) * 100) + '% (> ' + Math.round(maxPct * 100) + '% cap).',
                    'Constrain mobile sticky column to max-width: 42cqw with text-overflow: ellipsis.',
                  );
                  break;
                }
              }
            }
          }
        }

        // TABLE-07 (TABLE-DENSITY-01): density row height range + no clipped cell text
        const shell = table.closest('[data-density]') || table;
        const density = shell.getAttribute('data-density');
        if (density && densityMap[density] && bodyRows.length > 0) {
          const [minH, maxH] = densityMap[density];
          const rowH = bodyRows[0].getBoundingClientRect().height;
          if (rowH > 0 && (rowH < minH - 1 || rowH > maxH + 1)) {
            pushTableFinding(
              'TABLE-DENSITY-01',
              'P2',
              tblUeId,
              'Table row height ' + Math.round(rowH) + 'px falls outside "' + density + '" tier [' + minH + ', ' + maxH + ']px.',
              'Align --tbl-row-h to compact (36px), default (44px), or comfortable (60px).',
            );
          }
        }

        // TABLE-08 (TABLE-EMPTY-01): empty tbody must render visible [data-role="table-empty"] with recovery <button>
        if (tableGuardrails.requireEmptyOrFilterResetAction !== false && tbody && bodyRows.length === 0) {
          const emptyHost = (table.closest('.tbl-shell') || table.parentElement || document).querySelector('[data-role="table-empty"]');
          const hasBtn = emptyHost && isVisible(emptyHost) && emptyHost.querySelector('button');
          if (!hasBtn) {
            pushTableFinding(
              'TABLE-EMPTY-01',
              'P1',
              tblUeId,
              'Empty table tbody lacks a visible [data-role="table-empty"] state with a recovery/create <button>.',
              'Render a distinct empty or no-filter-results panel with [data-role="table-empty"] and a primary action or Reset filters button.',
            );
          }
        }
      }
    }

    // 10. Top-anchored sticky/fixed header detection (for WEB-FOCUS-02 geometry scoping)
    let hasTopStickyHeader = false;
    if (platform === 'web') {
      for (const el of document.querySelectorAll('*')) {
        if (!isVisible(el)) continue;
        const pos = getComputedStyle(el).position;
        if (pos !== 'fixed' && pos !== 'sticky') continue;
        const r = el.getBoundingClientRect();
        if (r.top < boardH * 0.35 && r.height > 0 && r.height < boardH * 0.5 && r.bottom > 0) {
          hasTopStickyHeader = true;
          break;
        }
      }
    }

    return {
      overflowX,
      scrollWidth,
      viewportWidth: boardW,
      hasTopStickyHeader,
      brokenImages,
      emptySvgs,
      failedFonts,
      clippedNodes,
      overlaps,
      textColorSamples,
      packFindings,
      density,
      hierarchyFindings,
      tableFindings,
      deadFlowTriggers,
    };
  })()`;
}

export function buildDynamicTypeClampCheckScript(boardW        , scale = 1.35, holdFailure = false)         {
  const pct = `${Math.round(scale * 100)}%`;
  return `(() => {
    const html = document.documentElement;
    const previous = html.getAttribute('style');
    let hold = false;
    try {
      html.style.fontSize = ${JSON.stringify(pct)};
      html.style.setProperty('--dt-scale', ${JSON.stringify(String(scale))});
      const sw = (${contentWidth.toString()})();
      const overflowX = sw > ${JSON.stringify(boardW)} + 2;
      let clippedCount = 0;
      let firstClippedUeId = undefined;
      let firstClip;
      for (const el of document.querySelectorAll('*')) {
        if (!el || !(el instanceof Element)) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const isClamped = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
        const isEllipsis = cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap';
        if (isClamped || isEllipsis) continue;
        if ((cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2) {
          clippedCount += 1;
          if (!firstClip) {
            firstClippedUeId = el.getAttribute('data-ue-id') || undefined;
            firstClip = {
              extra: el.scrollHeight - el.clientHeight,
              inactive: !!el.closest('[inert],[aria-hidden="true"]'),
            };
          }
          if (clippedCount >= 5) break;
        }
      }
      hold = ${holdFailure} && (overflowX || clippedCount > 0);
      return { overflowX, scrollWidth: sw, clippedCount, firstClippedUeId, firstClip,
        ...(hold ? {previous} : {}) };
    } finally {
      if (!hold) {
        if (previous === null) html.removeAttribute('style');
        else html.setAttribute('style',previous);
      }
    }
  })()`;
}

// Restore the original root style even if the failed rendering cannot be saved.
export async function inspectTextScale(
  client              ,
  id        ,
  width        ,
  scale        ,
  output        ,
) {
  const data = await client.evaluate  
                       
                        
                         
                              
                                                     
                             
    (buildDynamicTypeClampCheckScript(width, scale, true));
  const { previous, ...result } = data;
  let textScaleCapture                                 ;
  if (previous !== undefined) {
    try {
      const percent = Math.round(scale * 100);
      const file = 'viewports/type-' + id.replace(/[^\w-]/g, '-') + '-' + percent + '.png';
      const bytes = await client.screenshot({ format: 'png' });
      mkdirSync(join(output, 'viewports'), { recursive: true });
      writeFileSync(join(output, file), bytes);
      textScaleCapture = { file, percent, sha256: createHash('sha256').update(bytes).digest('hex') };
    } finally {
      await client.evaluate(`(()=>{const s=${JSON.stringify(previous)};
        if (s===null) document.documentElement.removeAttribute('style');
        else document.documentElement.setAttribute('style',s);
        return true;})()`);
    }
  }
  return { ...result, textScaleCapture };
}

                                         
                                
                                
                                   
                                    
                                     
                                   
                                  
                                      
                                     
                                    
                                   
                                 
 

                                           
                                    
                         
                                 
                                   
                             
                              
                                 
 

                                            
                                 
                               
                                        
                                
 

                                           
                             
                                             
                                             
                                                        
                                            
 

                                             
                                                                              
                                        
                         
                    
                            
                           
                            
 

                                             
                                                            
                                                                
                                                                  
                                                    
                                                           
 

                                              
                                     
                                     
                                            
 

/**
 * Pure deterministic evaluator turning raw CDP flow state-machine telemetry into
 * structured Layer 3 EvalFinding entries (FLOW-CDP-SCROLL-01, FLOW-CDP-ESC-01,
 * FLOW-CDP-STATE-01). Exported for sandbox unit tests without requiring Chromium.
 */
export function evaluateFlowStateMachinePayload(
  board            ,
  payload                            ,
  opts                              ,
)                {
  const maxScrollDriftPx = opts?.maxScrollDriftPx ?? 8;
  const minRecoveryCtaPx = opts?.minRecoveryCtaPx ?? 24;
  const maxFeedbackOverlapRatio = opts?.maxFeedbackOverlapRatio ?? 0.05;
  const out                = [];
  const seen = new Set        ();

  const pushUnique = (finding             )       => {
    const key = `${finding.id}::${finding.ueId ?? ''}::${finding.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(finding);
  };

  // 1. Scroll Preservation & Escape Dismiss
  for (const check of payload.overlayChecks ?? []) {
    const ueId = check.surfaceUeId ?? check.triggerUeId;
    if ((check.openedByTrigger || check.wasInitiallyOpen) && !check.closedOnEscape && !check.escapeHandled) {
      pushUnique({
        id: 'FLOW-CDP-ESC-01',
        severity: 'P1',
        boardId: board.id,
        ...(ueId ? { ueId } : {}),
        layer: 3,
        category: 'flow-state',
        message: `Interactive ${check.surfaceSelector} did not dismiss or handle Escape keydown cleanly.`,
        fixHint:
          'Attach a keydown listener for key === "Escape" that closes active dialogs, drawers, and Side Peek panes cleanly.',
      });
    }
    if (check.scrollDriftPx > maxScrollDriftPx) {
      pushUnique({
        id: 'FLOW-CDP-SCROLL-01',
        severity: 'P1',
        boardId: board.id,
        ...(ueId ? { ueId } : {}),
        layer: 3,
        category: 'flow-state',
        message: `Scroll position drifted by ${Math.round(check.scrollDriftPx)}px (> ${maxScrollDriftPx}px ceiling) across drawer/peek interaction (window ${Math.round(check.windowScrollBefore)}->${Math.round(check.windowScrollAfter)}px, list ${Math.round(check.listScrollBefore)}->${Math.round(check.listScrollAfter)}px).`,
        fixHint:
          'Preserve window.scrollY and primary list container scrollTop when opening or dismissing Side Peek drawers and modals.',
      });
    }
  }

  // 2. Edge-State Reachability (empty/error recovery CTA >= 24x24px)
  for (const edge of payload.edgeStateChecks ?? []) {
    if (edge.exemptReason) continue;
    const meetsBox =
      edge.ctaClickable &&
      edge.hasRecoveryCta &&
      (edge.ctaWidth === undefined || edge.ctaWidth >= minRecoveryCtaPx - 0.5) &&
      (edge.ctaHeight === undefined || edge.ctaHeight >= minRecoveryCtaPx - 0.5);
    if (!meetsBox) {
      const detail = !edge.hasRecoveryCta
        ? 'missing visible recovery CTA (button, a[href], [role="button"])'
        : edge.ctaWidth !== undefined &&
            edge.ctaHeight !== undefined &&
            (edge.ctaWidth < minRecoveryCtaPx - 0.5 || edge.ctaHeight < minRecoveryCtaPx - 0.5)
          ? `recovery CTA box ${Math.round(edge.ctaWidth)}x${Math.round(edge.ctaHeight)}px < ${minRecoveryCtaPx}x${minRecoveryCtaPx}px minimum`
          : 'recovery CTA is disabled or not clickable';
      pushUnique({
        id: 'FLOW-CDP-STATE-01',
        severity: 'P1',
        boardId: board.id,
        ...(edge.ueId ? { ueId: edge.ueId } : {}),
        layer: 3,
        category: 'flow-state',
        message: `Visible ${edge.state} state failed reachability check: ${detail}.`,
        fixHint: `Render a visible, enabled recovery action control (>= ${minRecoveryCtaPx}x${minRecoveryCtaPx}px) inside every actionable [data-state="${edge.state}"] panel.`,
      });
    }
  }

  // 3. Non-Blocking Feedback Overlap ([role="status"], .toast-bar vs primary header/CTA)
  for (const ovl of payload.feedbackOverlaps ?? []) {
    if (ovl.overlapRatio > maxFeedbackOverlapRatio) {
      const ueId = ovl.feedbackUeId ?? ovl.targetUeId;
      pushUnique({
        id: 'FLOW-CDP-STATE-01',
        severity: 'P1',
        boardId: board.id,
        ...(ueId ? { ueId } : {}),
        layer: 3,
        category: 'flow-state',
        message: `Non-blocking feedback region ([role="status"] / .toast-bar) occludes primary ${ovl.targetKind} (overlap ${Math.round(ovl.overlapRatio * 100)}%).`,
        fixHint:
          'Anchor toasts and status bars in a non-occluding viewport edge slot clear of headers and primary CTAs.',
      });
    }
  }

  // 4. 5-State Lifecycle Coverage Audit
  const five = payload.fiveStateAudit;
  if (five?.declared && Array.isArray(five.missingStates) && five.missingStates.length > 0) {
    pushUnique({
      id: 'FLOW-CDP-STATE-01',
      severity: 'P1',
      boardId: board.id,
      layer: 3,
      category: 'flow-state',
      message: `5-state lifecycle contract incomplete at runtime: missing/unreachable state(s) [${five.missingStates.join(', ')}].`,
      fixHint:
        'Render or expose working state-switch controls ([data-target-state] / [data-action]) covering all 5 states: ideal, empty, calibrating, loading, and error.',
    });
  }

  return out;
}

/**
 * Builds a deterministic browser IIFE that probes interactive flow state-machine
 * invariants via CDP Runtime.evaluate (or node:vm mock DOMs in unit tests):
 * - Scroll preservation (<= 8px drift) & Escape key dismissal on drawers / Side Peek / modals
 * - Edge-state reachability (>= 24x24px clickable recovery CTA on empty/error states)
 * - Non-blocking feedback ([role="status"] / .toast-bar) non-occlusion of header/CTA
 * - 5-state lifecycle coverage (ideal, empty, calibrating, loading, error) when
 *   data-flow-contract="5-state" is declared
 */
export function buildFlowStateMachineAuditScript(board            )         {
  const isSpecSheet = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
  return `(() => {
    const boardW = ${JSON.stringify(board.w)};
    const boardH = ${JSON.stringify(board.h)};
    const platform = ${JSON.stringify(board.platform)};
    const isSpecSheet = ${JSON.stringify(isSpecSheet)};
    const MAX_SCROLL_DRIFT_PX = 8;
    const MIN_CTA_PX = 24;
    const MAX_FEEDBACK_OVERLAP = 0.05;
    const REQUIRED_FIVE_STATES = ['ideal', 'empty', 'calibrating', 'loading', 'error'];

    const emptyPayload = {
      overlayChecks: [],
      edgeStateChecks: [],
      feedbackOverlaps: [],
      fiveStateAudit: {
        declared: false,
        requiredStates: REQUIRED_FIVE_STATES,
        renderedStates: [],
        reachableViaControlStates: [],
        missingStates: [],
      },
      findings: [],
    };
    if (isSpecSheet) return emptyPayload;

    const isElem = (el) => Boolean(el && (typeof Element === 'undefined' || el instanceof Element));

    const isVisible = (el) => {
      if (!isElem(el)) return false;
      if (el.isConnected === false) return false;
      if (el.hidden === true || el.getAttribute('hidden') !== null) return false;
      if (el.getAttribute('aria-hidden') === 'true') return false;
      const cs = getComputedStyle(el);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    const isClosedState = (el) => {
      if (!el) return true;
      if (el.isConnected === false) return true;
      if (el.hidden === true || el.getAttribute('hidden') !== null) return true;
      if (el.getAttribute('aria-hidden') === 'true') return true;
      if (el.getAttribute('data-open') === 'false' || el.getAttribute('data-state') === 'closed') return true;
      if (el.tagName === 'DIALOG' && el.open === false && el.getAttribute('open') === null) return true;
      return !isVisible(el);
    };

    const isIgnored = (el, kind) => {
      let cur = el;
      while (cur && isElem(cur)) {
        const ig = cur.getAttribute('data-eval-ignore') || '';
        if (ig === 'all' || ig.split(',').map((s) => s.trim()).includes(kind)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const getUeId = (el) => {
      let cur = el;
      while (cur && isElem(cur)) {
        const id = cur.getAttribute('data-ue-id');
        if (id) return id;
        cur = cur.parentElement;
      }
      return undefined;
    };

    const describeSurface = (el) => {
      if (!el) return 'overlay';
      const role = el.getAttribute('role');
      if (role) return '[role="' + role + '"]';
      const dataRole = el.getAttribute('data-role');
      if (dataRole) return '[data-role="' + dataRole + '"]';
      const cls = typeof el.className === 'string' ? el.className : '';
      if (/(?:^|\\s)peek-pane(?:\\s|$)/.test(cls)) return '.peek-pane';
      return (el.tagName || 'overlay').toLowerCase();
    };

    const isExplicitOverlaySurface = (el) => {
      if (!el) return false;
      const role = (el.getAttribute('role') || '').toLowerCase();
      const dataRole = (el.getAttribute('data-role') || '').toLowerCase();
      if (role === 'dialog' || dataRole === 'drawer' || dataRole === 'modal') return true;
      if (el.tagName === 'DIALOG') return true;
      if (el.getAttribute('aria-modal') === 'true') return true;
      if (el.getAttribute('data-open') === 'true' || el.getAttribute('data-dismissible') === 'true') return true;
      const cs = getComputedStyle(el);
      if (cs && (cs.position === 'fixed' || cs.position === 'absolute')) return true;
      return false;
    };

    const getWindowScrollY = () => {
      if (typeof window !== 'undefined' && typeof window.scrollY === 'number') return window.scrollY;
      if (document.scrollingElement && typeof document.scrollingElement.scrollTop === 'number') return document.scrollingElement.scrollTop;
      if (document.documentElement && typeof document.documentElement.scrollTop === 'number') return document.documentElement.scrollTop;
      return 0;
    };

    const findPrimaryListContainer = () => {
      const candidates = Array.from(
        document.querySelectorAll('.list-pane, [data-role="list"], [data-scroll-container], [role="list"], main, [role="main"]'),
      ).filter((el) => isVisible(el) && !isIgnored(el, 'flow'));
      const alreadyScrolled = candidates.find((el) => typeof el.scrollTop === 'number' && el.scrollTop > 0);
      if (alreadyScrolled) return alreadyScrolled;
      const scrollable = candidates.find(
        (el) => typeof el.scrollHeight === 'number' && typeof el.clientHeight === 'number' && el.scrollHeight > el.clientHeight + 4,
      );
      return scrollable || candidates[0] || null;
    };

    const makeEscapeEvent = () => {
      if (typeof KeyboardEvent === 'function') {
        return new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
      }
      return {
        type: 'keydown',
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
      };
    };

    const dispatchEscape = (surface) => {
      const ev = makeEscapeEvent();
      let reachedDoc = false;
      const markReached = () => { reachedDoc = true; };
      if (document && typeof document.addEventListener === 'function' && typeof document.removeEventListener === 'function') {
        document.addEventListener('keydown', markReached);
      }
      try {
        if (surface && typeof surface.dispatchEvent === 'function') {
          surface.dispatchEvent(ev);
        } else if (document && typeof document.dispatchEvent === 'function') {
          document.dispatchEvent(ev);
        }
        if (!reachedDoc && surface && document && surface !== document && typeof document.dispatchEvent === 'function') {
          document.dispatchEvent(ev);
        }
      } finally {
        if (document && typeof document.removeEventListener === 'function') {
          document.removeEventListener('keydown', markReached);
        }
      }
      return Boolean(ev.defaultPrevented);
    };

    const TRIGGER_SELECTOR = '[data-action*="peek"], [data-action*="drawer"], [data-action*="modal"], [aria-haspopup="dialog"]';
    const SURFACE_SELECTOR = '[role="dialog"], .peek-pane, [data-role="drawer"], [data-role="modal"], dialog, [aria-modal="true"]';

    // 1. Scroll Preservation & Escape Dismiss
    const overlayChecks = [];
    const primaryList = findPrimaryListContainer();
    const origWindowY = getWindowScrollY();
    const origListTop = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;

    try {
      const triggers = Array.from(document.querySelectorAll(TRIGGER_SELECTOR)).filter(
        (el) => isVisible(el) && !isIgnored(el, 'flow') && !el.disabled && el.getAttribute('aria-disabled') !== 'true',
      );
      const checkedSurfaces = new Set();

      for (const trigger of triggers.slice(0, 3)) {
        const surfacesBefore = Array.from(document.querySelectorAll(SURFACE_SELECTOR)).filter((s) => !isIgnored(s, 'flow'));
        const openBefore = new Set(surfacesBefore.filter((s) => !isClosedState(s)));
        const winBefore = getWindowScrollY();
        const listBefore = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;

        if (typeof trigger.click === 'function') {
          trigger.click();
        }

        const surfacesAfter = Array.from(document.querySelectorAll(SURFACE_SELECTOR)).filter((s) => !isIgnored(s, 'flow'));
        let targetSurface = surfacesAfter.find((s) => !openBefore.has(s) && !isClosedState(s)) || null;
        if (!targetSurface) {
          const ctrlId = trigger.getAttribute('aria-controls') || trigger.getAttribute('data-target') || '';
          if (ctrlId) {
            const byId = document.getElementById ? document.getElementById(ctrlId.replace(/^#/, '')) : document.querySelector('#' + ctrlId.replace(/^#/, ''));
            if (byId && !isClosedState(byId)) targetSurface = byId;
          }
        }

        if (targetSurface) {
          checkedSurfaces.add(targetSurface);
          const escapeHandled = dispatchEscape(targetSurface);
          const closedOnEscape = isClosedState(targetSurface);
          const winAfter = getWindowScrollY();
          const listAfter = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;
          const scrollDriftPx = Math.max(Math.abs(winAfter - winBefore), Math.abs(listAfter - listBefore));
          overlayChecks.push({
            triggerUeId: getUeId(trigger),
            surfaceUeId: getUeId(targetSurface),
            surfaceSelector: describeSurface(targetSurface),
            openedByTrigger: true,
            wasInitiallyOpen: false,
            closedOnEscape,
            escapeHandled,
            windowScrollBefore: winBefore,
            windowScrollAfter: winAfter,
            listScrollBefore: listBefore,
            listScrollAfter: listAfter,
            scrollDriftPx,
          });
        } else {
          const winAfter = getWindowScrollY();
          const listAfter = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;
          const scrollDriftPx = Math.max(Math.abs(winAfter - winBefore), Math.abs(listAfter - listBefore));
          if (scrollDriftPx > MAX_SCROLL_DRIFT_PX) {
            overlayChecks.push({
              triggerUeId: getUeId(trigger),
              surfaceSelector: 'trigger',
              openedByTrigger: false,
              wasInitiallyOpen: false,
              closedOnEscape: true,
              escapeHandled: true,
              windowScrollBefore: winBefore,
              windowScrollAfter: winAfter,
              listScrollBefore: listBefore,
              listScrollAfter: listAfter,
              scrollDriftPx,
            });
          }
        }
      }

      const openSurfacesNow = Array.from(document.querySelectorAll(SURFACE_SELECTOR)).filter(
        (s) => !isIgnored(s, 'flow') && !checkedSurfaces.has(s) && !isClosedState(s),
      );
      for (const surface of openSurfacesNow.slice(0, 3)) {
        if (!isExplicitOverlaySurface(surface) && triggers.length === 0) continue;
        checkedSurfaces.add(surface);
        const winBefore = getWindowScrollY();
        const listBefore = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;
        const escapeHandled = dispatchEscape(surface);
        const closedOnEscape = isClosedState(surface);
        const winAfter = getWindowScrollY();
        const listAfter = primaryList && typeof primaryList.scrollTop === 'number' ? primaryList.scrollTop : 0;
        const scrollDriftPx = Math.max(Math.abs(winAfter - winBefore), Math.abs(listAfter - listBefore));
        overlayChecks.push({
          surfaceUeId: getUeId(surface),
          surfaceSelector: describeSurface(surface),
          openedByTrigger: false,
          wasInitiallyOpen: true,
          closedOnEscape,
          escapeHandled,
          windowScrollBefore: winBefore,
          windowScrollAfter: winAfter,
          listScrollBefore: listBefore,
          listScrollAfter: listAfter,
          scrollDriftPx,
        });
      }
    } finally {
      if (primaryList && typeof primaryList.scrollTop === 'number' && primaryList.scrollTop !== origListTop) {
        primaryList.scrollTop = origListTop;
      }
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function' && getWindowScrollY() !== origWindowY) {
        window.scrollTo(0, origWindowY);
      }
    }

    // 2. Edge-State Reachability ([data-state="empty"], [data-state="error"])
    const edgeStateChecks = [];
    const seenEdgeEls = new Set();
    const inspectEdgeState = (el, state) => {
      if (!el || seenEdgeEls.has(el) || !isVisible(el) || isIgnored(el, 'flow')) return;
      seenEdgeEls.add(el);
      const emptyReason = (el.getAttribute('data-empty-reason') || '').toLowerCase();
      if (state === 'empty' && (emptyReason === 'calibrating' || emptyReason === 'locked')) {
        edgeStateChecks.push({
          state,
          ueId: getUeId(el),
          exemptReason: emptyReason,
          hasRecoveryCta: false,
          ctaClickable: true,
        });
        return;
      }
      const ctas = Array.from(el.querySelectorAll('button, a[href], [role="button"]'));
      let hasRecoveryCta = false;
      let ctaClickable = false;
      let bestW = undefined;
      let bestH = undefined;
      let bestArea = -1;
      for (const cta of ctas) {
        if (!isVisible(cta) || isIgnored(cta, 'flow')) continue;
        hasRecoveryCta = true;
        const cs = getComputedStyle(cta);
        const disabled = Boolean(cta.disabled) || cta.getAttribute('aria-disabled') === 'true' || (cs && cs.pointerEvents === 'none');
        const r = cta.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          bestW = r.width;
          bestH = r.height;
        }
        if (!disabled && r.width >= MIN_CTA_PX - 0.5 && r.height >= MIN_CTA_PX - 0.5) {
          ctaClickable = true;
          bestW = r.width;
          bestH = r.height;
          break;
        }
      }
      edgeStateChecks.push({
        state,
        ueId: getUeId(el),
        hasRecoveryCta,
        ctaWidth: bestW,
        ctaHeight: bestH,
        ctaClickable,
      });
    };

    for (const el of document.querySelectorAll('[data-state="empty"], [data-state="error"]')) {
      const st = (el.getAttribute('data-state') || '').toLowerCase();
      if (st === 'empty' || st === 'error') {
        inspectEdgeState(el, st);
      }
    }

    // 3. Non-Blocking Feedback Region Overlap ([role="status"], .toast-bar vs primary header/CTA)
    const feedbackOverlaps = [];
    const feedbackEls = Array.from(document.querySelectorAll('[role="status"], .toast-bar')).filter(
      (el) => isVisible(el) && !isIgnored(el, 'flow'),
    );
    if (feedbackEls.length > 0) {
      const headerEls = Array.from(document.querySelectorAll('header, [role="banner"], .list-hdr, .top-bar, h1')).filter(
        (el) => isVisible(el) && !isIgnored(el, 'flow'),
      );
      const ctaEls = Array.from(
        document.querySelectorAll('[data-role="cta"], .btn-primary, .cta-btn, button[data-primary="true"], main button, header button'),
      ).filter((el) => isVisible(el) && !isIgnored(el, 'flow'));

      const checkTargetList = (fb, fbRect, fbArea, targets, targetKind) => {
        for (const t of targets) {
          if (fb === t || fb.contains(t) || t.contains(fb)) continue;
          const tr = t.getBoundingClientRect();
          const ix = Math.max(0, Math.min(fbRect.right, tr.right) - Math.max(fbRect.left, tr.left));
          const iy = Math.max(0, Math.min(fbRect.bottom, tr.bottom) - Math.max(fbRect.top, tr.top));
          const inter = ix * iy;
          if (inter <= 0) continue;
          const tArea = Math.max(1, tr.width * tr.height);
          const ratio = Math.round((inter / Math.max(1, Math.min(fbArea, tArea))) * 1000) / 1000;
          if (ratio > MAX_FEEDBACK_OVERLAP) {
            feedbackOverlaps.push({
              feedbackUeId: getUeId(fb),
              targetUeId: getUeId(t),
              targetKind,
              overlapRatio: ratio,
            });
            break;
          }
        }
      };

      for (const fb of feedbackEls) {
        const fbRect = fb.getBoundingClientRect();
        const fbArea = Math.max(1, fbRect.width * fbRect.height);
        checkTargetList(fb, fbRect, fbArea, headerEls, 'header');
        checkTargetList(fb, fbRect, fbArea, ctaEls, 'cta');
      }
    }

    // 4. 5-State Lifecycle Coverage Audit ([data-flow-contract="5-state"])
    const hasFiveStateContract = Boolean(
      document.querySelector('[data-flow-contract="5-state"]') ||
        (document.documentElement && document.documentElement.getAttribute('data-flow-contract') === '5-state') ||
        (document.body && document.body.getAttribute('data-flow-contract') === '5-state'),
    );
    const renderedStates = [];
    const reachableViaControlStates = [];
    const missingStates = [];

    if (hasFiveStateContract) {
      const findVisibleStateEl = (state) => {
        for (const el of document.querySelectorAll('[data-state="' + state + '"]')) {
          if (isVisible(el) && !isIgnored(el, 'flow')) return el;
        }
        if (state === 'calibrating') {
          for (const el of document.querySelectorAll('[data-empty-reason="calibrating"]')) {
            if (isVisible(el) && !isIgnored(el, 'flow')) return el;
          }
        }
        return null;
      };

      const findSwitchControl = (state) => {
        const direct = Array.from(document.querySelectorAll('[data-target-state="' + state + '"]')).find(
          (el) => isVisible(el) && !isIgnored(el, 'flow') && !el.disabled && el.getAttribute('aria-disabled') !== 'true',
        );
        if (direct) return direct;
        const actionRe = new RegExp('(?:^|[-_:/])(?:state[-_:/]?|show[-_:/]?|switch[-_:/]?|set[-_:/]?|view[-_:/]?|select[-_:/]?|go[-_:/]?)?' + state + '(?:$|[-_:/]state)', 'i');
        const actionCtrls = Array.from(document.querySelectorAll('[data-action]')).filter(
          (el) => isVisible(el) && !isIgnored(el, 'flow') && !el.disabled && el.getAttribute('aria-disabled') !== 'true',
        );
        return actionCtrls.find((el) => actionRe.test(el.getAttribute('data-action') || '')) || null;
      };

      for (const s of REQUIRED_FIVE_STATES) {
        if (findVisibleStateEl(s)) {
          renderedStates.push(s);
        }
      }

      const initialState = renderedStates[0] || null;
      let didSwitch = false;
      for (const s of REQUIRED_FIVE_STATES) {
        if (renderedStates.includes(s)) continue;
        const ctrl = findSwitchControl(s);
        if (ctrl && typeof ctrl.click === 'function') {
          ctrl.click();
          didSwitch = true;
          const revealed = findVisibleStateEl(s);
          if (revealed) {
            reachableViaControlStates.push(s);
            if (s === 'empty' || s === 'error') {
              inspectEdgeState(revealed, s);
            }
            continue;
          }
        }
        missingStates.push(s);
      }

      if (didSwitch && initialState) {
        const restoreCtrl = findSwitchControl(initialState);
        if (restoreCtrl && typeof restoreCtrl.click === 'function') {
          restoreCtrl.click();
        }
      }
    }

    // 5. Synthesize structured findings directly in payload (matches evaluateFlowStateMachinePayload)
    const findings = [];
    const seenKeys = new Set();
    const pushFinding = (f) => {
      const k = f.id + '::' + (f.ueId || '') + '::' + f.message;
      if (seenKeys.has(k)) return;
      seenKeys.add(k);
      findings.push(f);
    };

    for (const check of overlayChecks) {
      const ueId = check.surfaceUeId || check.triggerUeId;
      if ((check.openedByTrigger || check.wasInitiallyOpen) && !check.closedOnEscape && !check.escapeHandled) {
        pushFinding({
          id: 'FLOW-CDP-ESC-01',
          severity: 'P1',
          ueId,
          layer: 3,
          category: 'flow-state',
          message: 'Interactive ' + check.surfaceSelector + ' did not dismiss or handle Escape keydown cleanly.',
          fixHint: 'Attach a keydown listener for key === "Escape" that closes active dialogs, drawers, and Side Peek panes cleanly.',
        });
      }
      if (check.scrollDriftPx > MAX_SCROLL_DRIFT_PX) {
        pushFinding({
          id: 'FLOW-CDP-SCROLL-01',
          severity: 'P1',
          ueId,
          layer: 3,
          category: 'flow-state',
          message: 'Scroll position drifted by ' + Math.round(check.scrollDriftPx) + 'px (> ' + MAX_SCROLL_DRIFT_PX + 'px ceiling) across drawer/peek interaction.',
          fixHint: 'Preserve window.scrollY and primary list container scrollTop when opening or dismissing Side Peek drawers and modals.',
        });
      }
    }

    for (const edge of edgeStateChecks) {
      if (edge.exemptReason) continue;
      const meetsBox =
        edge.ctaClickable &&
        edge.hasRecoveryCta &&
        (edge.ctaWidth === undefined || edge.ctaWidth >= MIN_CTA_PX - 0.5) &&
        (edge.ctaHeight === undefined || edge.ctaHeight >= MIN_CTA_PX - 0.5);
      if (!meetsBox) {
        const detail = !edge.hasRecoveryCta
          ? 'missing visible recovery CTA (button, a[href], [role="button"])'
          : edge.ctaWidth !== undefined && edge.ctaHeight !== undefined && (edge.ctaWidth < MIN_CTA_PX - 0.5 || edge.ctaHeight < MIN_CTA_PX - 0.5)
            ? 'recovery CTA box ' + Math.round(edge.ctaWidth) + 'x' + Math.round(edge.ctaHeight) + 'px < ' + MIN_CTA_PX + 'x' + MIN_CTA_PX + 'px minimum'
            : 'recovery CTA is disabled or not clickable';
        pushFinding({
          id: 'FLOW-CDP-STATE-01',
          severity: 'P1',
          ueId: edge.ueId,
          layer: 3,
          category: 'flow-state',
          message: 'Visible ' + edge.state + ' state failed reachability check: ' + detail + '.',
          fixHint: 'Render a visible, enabled recovery action control (>= ' + MIN_CTA_PX + 'x' + MIN_CTA_PX + 'px) inside every actionable [data-state="' + edge.state + '"] panel.',
        });
      }
    }

    for (const ovl of feedbackOverlaps) {
      if (ovl.overlapRatio > MAX_FEEDBACK_OVERLAP) {
        pushFinding({
          id: 'FLOW-CDP-STATE-01',
          severity: 'P1',
          ueId: ovl.feedbackUeId || ovl.targetUeId,
          layer: 3,
          category: 'flow-state',
          message: 'Non-blocking feedback region ([role="status"] / .toast-bar) occludes primary ' + ovl.targetKind + ' (overlap ' + Math.round(ovl.overlapRatio * 100) + '%).',
          fixHint: 'Anchor toasts and status bars in a non-occluding viewport edge slot clear of headers and primary CTAs.',
        });
      }
    }

    if (hasFiveStateContract && missingStates.length > 0) {
      pushFinding({
        id: 'FLOW-CDP-STATE-01',
        severity: 'P1',
        layer: 3,
        category: 'flow-state',
        message: '5-state lifecycle contract incomplete at runtime: missing/unreachable state(s) [' + missingStates.join(', ') + '].',
        fixHint: 'Render or expose working state-switch controls ([data-target-state] / [data-action]) covering all 5 states: ideal, empty, calibrating, loading, and error.',
      });
    }

    void boardW;
    void boardH;
    void platform;

    return {
      overlayChecks,
      edgeStateChecks,
      feedbackOverlaps,
      fiveStateAudit: {
        declared: hasFiveStateContract,
        requiredStates: REQUIRED_FIVE_STATES,
        renderedStates,
        reachableViaControlStates,
        missingStates,
      },
      findings,
    };
  })()`;
}

export function computeMergedBoardBadgeCounts(
  staticFindings                        ,
  cdpFindings                        ,
)                                         {
  const dedup = new Map                     ();
  for (const f of [...staticFindings, ...cdpFindings]) {
    const key = `${f.id}::${f.boardId}::${f.ueId ?? ''}`;
    if (!dedup.has(key)) dedup.set(key, f);
  }
  const merged = Array.from(dedup.values());
  return {
    p0: merged.filter((f) => f.severity === 'P0').length,
    p1: merged.filter((f) => f.severity === 'P1').length,
    p2: merged.filter((f) => f.severity === 'P2').length,
  };
}

export function buildContactSheetHtml(
  items            
                    
                  
                        
                                          
               
               
     ,
)         {
  const cols = items.length >= 5 ? 3 : 2;
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const stageH = rows === 1 ? 820 : 390;
  const imgMaxH = stageH - 28;
  const cards = items
    .map(
      (item) => `<div class="cell">
      <div class="hdr">
        <span class="title">${item.boardId} — ${item.label}</span>
        <span class="badge ${item.p0 > 0 ? 'p0' : item.p1 > 0 ? 'p1' : 'ok'}">P0:${item.p0} P1:${item.p1}</span>
      </div>
      <div class="stage">
        <img src="data:${item.mimeType ?? 'image/png'};base64,${item.imageBase64}" alt="${item.boardId}" />
      </div>
    </div>`,
    )
    .join('\n');

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 1280px; height: 960px; overflow: hidden; background: #111113; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; }
  body { padding: 16px; }
  .grid { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: 14px; }
  .cell { display: flex; flex-direction: column; min-width: 0; background: #18181b; border: 1px solid #2b2b30; border-radius: 12px; overflow: hidden; }
  .hdr { flex: 0 0 36px; height: 36px; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 0 12px; font-size: 12px; font-weight: 600; border-bottom: 1px solid #26262b; background: #1c1c20; }
  .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #f4f4f5; }
  .badge { flex-shrink: 0; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-variant-numeric: tabular-nums; }
  .badge.ok { background: #143d2b; color: #86efac; }
  .badge.p1 { background: #52340f; color: #fde68a; }
  .badge.p0 { background: #5f1818; color: #fecaca; }
  .stage { flex: 0 0 ${stageH}px; height: ${stageH}px; max-height: ${stageH}px; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; padding: 14px; background: #0c0c0e; }
  .stage img { display: block; max-width: 100%; max-height: ${imgMaxH}px; width: auto; height: auto; object-fit: contain; border-radius: 6px; box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45); }
</style>
</head>
<body><div class="grid">${cards}</div></body>
</html>`;
}

export async function runCdpProbes(
  opts                 ,
  controllerAssets = new Map                                                                 (),
)                           {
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
  const findings                = [];
  const screenshots                         = {};
  const snapshots                         = {};
  const frames=new Map                      ();
  const surfaces=new Map                       ();
  const observations=new Map                    ();
  const observed=new Map                       ();
  const compositions=new Map                    ();
  const interactions                      = [];
  const playback                   = [];
  const viewports                   = [];
  const requestedConcepts = new Set(opts.boards.flatMap(item => item.playbackChecks ?? [])
    .map(step => step.scene?.conceptBoardId).filter(Boolean));
  const webFocus02ClearedBoardIds           = [];
  const onEntry = new Map                     ();
  const contactItems                                                                                         = [];

  const shotsDir = join(opts.outputDir, 'shots');
  mkdirSync(shotsDir, { recursive: true });
  if (opts.snapshotsDir) {
    mkdirSync(opts.snapshotsDir, { recursive: true });
  }

  const tweaksCss = buildTweaksLayerCss(opts.tweaks);
  const stableRaster = opts.boards.some(item => item.checks?.some(check => check.preserveVisual));
  const client = new RawCdpClient({ chromePath, width: 1280, height: 720, timeoutMs: 18000, stableRaster });
  const stop = () => { void client.close().catch(() => {}); };
  opts.signal?.throwIfAborted();
  opts.signal?.addEventListener('abort', stop, { once: true });

  try {
    await client.launch();
    if (runLayer3) {
      await client.send('Accessibility.enable').catch(() => {});
    }

    for (const [index,item] of opts.boards.entries()) {
      opts.signal?.throwIfAborted();
      // Replacing frame content does not clear the previous document's scroll
      // position, global callbacks or pending animation work.
      if(index>0)await client.navigate('about:blank');
      const { board, html } = item;
      const boardFindings                = [];
      const jsErrors           = [];
      const errorKinds=new Set        ();
      let mounted                                                     ;

      const offExc = client.on('Runtime.exceptionThrown', (params) => {
        const details = params['exceptionDetails']                                                                     ;
        errorKinds.add('exception');
        jsErrors.push(details?.exception?.description?.split('\n')[0] ?? details?.text ?? 'Uncaught runtime exception');
      });
      const offConsole = client.on('Runtime.consoleAPICalled', (params) => {
        if (params['type'] === 'error' || (params['type'] === 'warning' &&
          (params['args']                           )?.[0]?.value === '[AGY Preview logic]')) {
          const args = params['args']                                                                ;
          const msg = args?.map((a) => String(a.value ?? a.description ?? '')).join(' ') ?? 'console.error';
          errorKinds.add('console');
          jsErrors.push(msg);
        }
      });

      try {
        const isMobile = board.platform === 'ios' || board.platform === 'android' || board.platform === 'miniprogram';
        await client.setViewport(board.w, board.h, 2, isMobile);
        // CDP keeps the pointer position across document replacements. The last
        // click on one board must not paint the next board in its hover state.
        await client.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:-1,y:-1,buttons:0});
        const boardPackCss = item.mergedPackCss ?? opts.mergedPackCss ?? '';
        const boardRules = (item.activeRules ?? opts.activeRules).filter(
          (r) =>
            isPackRuleApplicableToPlatform(r, board.platform) &&
            (r.id !== 'WEB-FOCUS-02' || isWebFocus02Applicable(board.platform)),
        );
        const docHtml = wrapBoardHtmlForProbe(
          board,
          html,
          item.pinned?.tokensCss ?? opts.tokensCss ?? '',
          boardPackCss,
          item.pinned ? buildTweaksLayerCss(item.pinned.tweaks) : tweaksCss,
        );
        const images = controllerAssets.get(board.id);
        if (images?.size) mounted = await mountImages(client, images);
        const page = mounted ? docHtml.replace(/<head\b[^>]*>/i, tag => tag + mounted .base) : docHtml;
        await client.setContent(page);
        if (requestedConcepts.has(board.id)) {
          const visibleConcept = await client.evaluate         (`Array.from(document.images).some(img=>{
            const box=img.getBoundingClientRect();
            const w=Math.min(box.right,innerWidth)-Math.max(0,box.left);
            const h=Math.min(box.bottom,innerHeight)-Math.max(0,box.top);
            return img.dataset.bananaConcept?.trim() && img.complete && img.naturalWidth>=32 && img.naturalHeight>=32 &&
              img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
              w>=32 && h>=32 && w*h>=innerWidth*innerHeight*.2 &&
              document.elementFromPoint(Math.max(0,box.left)+w/2,Math.max(0,box.top)+h/2)===img;
          })`);
          if (!visibleConcept) boardFindings.push({id:'CG-CONCEPT-MISSING',severity:'P0',boardId:board.id,
            category:'assets',layer:3,message:'The selected concept needs a decoded, visible image with data-banana-concept.'});
        }
        // Capture authored colors before temporary font and theme checks can change the DOM.
        // Capture 2x Retina lossless PNG screenshot to disk
        const shotBuf = await client.screenshot({ format: 'png' });
        const shotPath = join(shotsDir, `${board.id}.png`);
        writeFileSync(shotPath, shotBuf);
        screenshots[board.id] = shotPath;
        // Keep optional visual observations out of the scoring and action paths.
        if (runLayer1) {
          try {
            const facts = await client.evaluate                                (
              '(' + observePage.toString() + ')(' + visibleBounds.toString() + ',' + unionArea.toString() + ')',
            );
            observations.set(board.id, { ...facts, errors: { count: jsErrors.length, kinds: [...errorKinds] } });
          } catch {
            // A missing observation blocks inspection without invalidating unrelated checks.
          }
        }

        // Auto-persist crisp lossless PNG thumbnail + contentHash sidecar into .design/snapshots/
        if (opts.snapshotsDir) {
          try {
            const safeId = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
            const targetW = 480;
            const baseScale = Math.min(1, targetW / Math.max(1, board.w));
            const thumbBuf =
              board.w <= 480
                ? shotBuf
                : await client.screenshot({
                    format: 'png',
                    clip: { x: 0, y: 0, width: board.w, height: board.h, scale: baseScale },
                  });
            const snapPath = join(opts.snapshotsDir, `${safeId}.png`);
            writeFileSync(snapPath, thumbBuf);
            if (board.contentHash) {
              writeFileSync(join(opts.snapshotsDir, `${safeId}.hash`), `${board.contentHash}\n`, 'utf8');
            }
            snapshots[board.id] = snapPath;
          } catch {
            // Non-fatal thumbnail persistence error; probe still succeeds
          }
        }

        if(runLayer1 && (['web','ios','android','doc'].includes(board.platform)||html.includes('data-composition')||html.includes('data-preview-crop')))
        {
          const includeRows = ['web','ios','android'].includes(board.platform) &&
            /data-design-role|<article\b|<li\b|listitem/i.test(item.html);
          const readers = [unionArea.toString(), visibleBounds.toString()];
          if (includeRows) readers.push(measureRows.toString());
          if (['web','ios','android'].includes(board.platform) && /<svg\b|<img\b/i.test(item.html)) {
            if (!includeRows) readers.push('undefined');
            readers.push(actionSpacing.toString());
          }
          compositions.set(board.id, await client.evaluate             (
            '(' + readComposition.toString() + ')(' + readers.join(',') + ')'));
        }
        const layout=compositions.get(board.id);
        const hasShortLines = () => client.evaluate         (
          'Boolean(('+trialWrap.toString()+')(false)?.length)',
        ).catch(()=>false);
        const tryLines = runLayer3 && layout && ['web','ios','android'].includes(board.platform) && await hasShortLines();
        if(layout?.crop){
          const [cw,ch]=layout.crop.split(':').map(Number);
          const ratio=cw /ch ;
          const width=Math.max(1,Math.round(Math.min(board.w,board.h*ratio)));
          const height=Math.max(1,Math.round(Math.min(board.h,board.w/ratio)));
          const clip={width,height,x:Math.floor((board.w-width)/2),y:Math.floor((board.h-height)/2)};
          const file='crops/'+board.id.replace(/[^a-zA-Z0-9_-]/g,'-')+'.png';
          mkdirSync(join(opts.outputDir,'crops'),{recursive:true});
          writeFileSync(join(opts.outputDir,file),await client.screenshot({format:'png',clip}));
          layout.cropImage=file;
        }
        if(runLayer1 && (board.platform==='ios'||board.platform==='android'||board.platform==='web')){
          observed.set(board.id,await client.evaluate                ('('+renderedStyles.toString()+')()'));
          const gaps=await client.evaluate                                       ('('+inspectLabelInsets.toString()+')()');
          boardFindings.push(...labelFindings(board.id,gaps));
        }
        if(runLayer3 && (board.platform==='ios'||board.platform==='android'||board.platform==='web')){
          const exposed=await client.evaluate             ('('+exposedHiddenAction.toString()+')()');
          if(exposed)boardFindings.push({
            id:'ACTION-HIDDEN',ueId:exposed,severity:'P0',boardId:board.id,layer:3,category:'interaction',
            message:'A control marked hidden is still clickable: '+exposed,
            fixHint:'Inspect CSS display rules on the control and its hidden ancestors.',
          });
        }
        if(opts.inspectThemes?.has(board.id))surfaces.set(board.id,await client.evaluate                ('('+readControlSurface.toString()+')()'));
        if(opts.collectRoles) {
          const colors = item.pinned ? [] : [...new Set(
            Array.from((opts.tokensCss??'').matchAll(/(--ag-inherited-[a-z0-9-]{1,64})\s*:\s*([^;{}]{1,96});/g))
              .filter(m=>isRoleColor(m[2] .trim())).map(m=>m[1] ),
          )].slice(0,96);
          const frame = await client.evaluate               ('('+readRelationships.toString()+')('+JSON.stringify(colors)+','+factIdentity.toString()+','+isRoleColor.toString()+','+describeRole.toString()+')');
          frames.set(board.id,frame);
          const stats=observed.get(board.id);
          if(stats) stats.rolePaint=frame.items.filter(i=>i.role&&i.response).map(i=>({
            role:i.role.slice(0,80),id:i.ueId?.slice(0,80),text:i.response [0] ,fill:i.response [1] ,
          })).slice(0,64);
        }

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

        let clearWebFocus02ForBoard = !isWebFocus02Applicable(board.platform);

        if (runLayer1) {
          const audit = await client.evaluate                    (
            buildDomAuditScript(board, boardRules, opts.edges, item.pinned ? item.pinned.spec : opts.ueSpec),
          );
          const measured = compositions.get(board.id);
          if (measured && audit.density) measured.density = audit.density;
          if (audit.hasTopStickyHeader === false) {
            clearWebFocus02ForBoard = true;
          }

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

          for (const tf of audit.tableFindings ?? []) {
            boardFindings.push({
              id: tf.id,
              severity: tf.severity,
              boardId: board.id,
              ueId: tf.ueId,
              layer: tf.layer,
              category: tf.category,
              message: tf.message,
              fixHint: tf.fixHint,
            });
          }

          for (const dead of audit.deadFlowTriggers) {
            const failure              = {
              id: 'L3-FLOW-MISSING',
              severity: 'P1',
              boardId: board.id,
              ueId: dead.ueId,
              layer: 3,
              category: 'flows',
              message: `FlowEdge '${dead.edgeId}' source trigger '${dead.ueId}': ${dead.reason}.`,
              fixHint: 'Check the trigger ID. For a conditional action, replay its opening step, tap and visible destination in one journey.',
            };
            boardFindings.push(failure);
            if (dead.reason==='trigger unavailable on entry') onEntry.set(failure,dead.edgeId);
          }
        }

        // Layer 3: AXTree accessible names + 1.35x Dynamic Type / Dark Mode reflow
        const isSpecBoard = board.id === '00-ue-spec-sheet' || board.file.endsWith('00-ue-spec-sheet.html');
        if (runLayer3) {
          try {
            const ax = await client.send  
                             
                                          
                                          
                                  
                 
              ('Accessibility.getFullAXTree');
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
          const dtScale = (item.pinned ? item.pinned.spec : opts.ueSpec)?.layoutAndTypographyGuardrails?.dynamicTypeScaleResilience ?? 1.35;
          if (!isSpecBoard && (board.platform === 'ios' || board.platform === 'android' || board.platform === 'web')) {
            const dtRes = await inspectTextScale(client, board.id, board.w, dtScale, opts.outputDir);
            if (dtRes.overflowX || dtRes.clippedCount > 0) {
              boardFindings.push({
                id: 'TYPE-CLAMP-01',
                severity: dtRes.clippedCount > 0 ? 'P0' : 'P1',
                boardId: board.id,
                ueId: dtRes.firstClippedUeId,
                textScaleCapture: dtRes.textScaleCapture,
                layer: 3,
                category: 'typography',
                message: `At ${Math.round(dtScale * 100)}% font scale, detected ${dtRes.overflowX ? `horizontal overflow (${dtRes.scrollWidth}px > ${board.w}px)` : ''}${dtRes.overflowX && dtRes.clippedCount > 0 ? ' and ' : ''}${dtRes.clippedCount > 0 ? `${dtRes.clippedCount} ${dtRes.clippedCount === 1 ? 'container' : 'containers'} with clipped overflow` : ''}.`+
                  (dtRes.firstClip ? ' First container exceeds its height by '+dtRes.firstClip.extra+'px.'+
                    (dtRes.firstClip.inactive ? ' It is currently inert or hidden from accessibility. Inspect it again when active.' : '') : ''),
                fixHint: 'Use rem font sizes, unitless line-height, min-height instead of rigid height, and flex-wrap: wrap.',
              });
            }
          }

          // Restore a missing attribute as missing, including on full HTML imports.
          const original = await client.evaluate                 (
            "[document.documentElement,document.body].map(el=>el?.getAttribute('data-surface-mode')??null)",
          );
          try {
            await client.send('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-color-scheme', value: 'dark' }],
            }).catch(() => {});
            await client.evaluate(`(() => {
              for(const el of [document.documentElement,document.body])el?.setAttribute('data-surface-mode','dark');
              return true;
            })()`);
          } finally {
            await client.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
            await client.evaluate(`(() => {
              const original=${JSON.stringify(original)};
              [document.documentElement,document.body].forEach((el,i)=>original[i]===null
                ? el?.removeAttribute('data-surface-mode')
                : el?.setAttribute('data-surface-mode',original[i]));
              return true;
            })()`);
          }
        }

        // Layer 3 Interactive Flow State-Machine Probe (runs after pristine screenshot capture)
        if (
          runLayer3 &&
          !isSpecBoard &&
          (board.platform === 'web' || board.platform === 'ios' || board.platform === 'android')
        ) {
          try {
            const flowPayload = await client.evaluate                            (
              buildFlowStateMachineAuditScript(board),
            );
            if (flowPayload) {
              boardFindings.push(...evaluateFlowStateMachinePayload(board, flowPayload));
            }
          } catch {
            // Non-fatal flow state-machine probe error; preserve remaining board results
          }
        }

        if (runLayer3 && item.preview) {
          const flowIds = new Set(opts.edges
            .filter(e => e.sourceBoardId === board.id && e.sourceUeId)
            .map(e => e.sourceUeId ));
          let phase = 'viewport';
          try {
            await client.send('Network.enable');
            await client.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'file://*'] });
            const preview = item.preview();
            if (layout && !isSpecBoard && ['web', 'ios', 'android'].includes(board.platform)) {
              // Run the optional comparison in isolation. Never replace source
              // shots, shadow existing failures or count a trial as a state.
              const study = await listStudy(client, board.id, isolatePreview(preview), opts.outputDir)
                .catch(() => undefined);
              if (study && 'labels' in study) layout.labelStudy = study;
              else if (study) layout.listStudy = study;
              if (tryLines) {
                const alternative = await lineStudy(client, board.id, isolatePreview(preview), opts.outputDir)
                  .catch(()=>undefined);
                if (alternative) layout.lineStudy=alternative;
              }
            }
            if (!isSpecBoard && /\bdata-keyboard-check(?:\s|=|>)/i.test(html)) {
              phase = 'keyboard';
              const path = await keyboardPath(client, preview);
              if (layout) layout.keyboard = path;
              if (path.missing.length || path.hiddenStops || path.escapedDialog)
                boardFindings.push({
                  id:'KEYBOARD-PATH', boardId:board.id, severity:'P1', category:'accessibility',layer:3,
                  message:'Keyboard path: '+path.reached.length+'/'+path.required.length+' marked controls reached, '+
                    path.hiddenStops+' hidden stops, dialog escape '+path.escapedDialog+'.'+(path.capped?' Reached the 24-step cap.':''),
                  fixHint:'Check native semantics, hidden controls and modal focus. Verify the visible ring, keyboard activation and return manually.',
                });
            }
            phase = 'viewport';
            const liveRoles = opts.liveRoles?.get(board.id);
            const first = item.checks?.[0];
            const firstControl = first?.filter?.ueId ?? first?.edit?.ueId ?? first?.click;
            let wrapSize                                      ;
            const considerWidth = layout && !isSpecBoard &&
              ['web','ios','android'].includes(board.platform) ? async (width       ,height       ,scale       ) => {
                if (width === 320 && item.mobileReflow && /<svg\b|<img\b/i.test(item.html)) {
                  const tails = await client.evaluate                                           (
                    '(' + actionSpacing.toString() + ')(' + visibleBounds.toString() + ').tails',
                  );
                  if (tails.length) (layout.narrowTails ??= []).push({width,scale,tails});
                }
                if (!layout.lineStudy && !wrapSize && (width !== board.w || scale>1) && await hasShortLines())
                  wrapSize=[width,height,scale];
              } : undefined;
            await auditViewports(client, board, preview, geometryChecks(true), boardFindings, viewports, opts.outputDir, item.mobileReflow, firstControl, item.longForm, considerWidth);
            if (layout && wrapSize) {
              try {
                const [width,height,scale]=wrapSize;
                await client.setViewport(width,height);
                const alternative = await lineStudy(client, board.id, isolatePreview(preview), opts.outputDir,scale);
                if (alternative) layout.lineStudy = alternative;
              } catch {
                // Never replace or invalidate actual viewport evidence with a trial.
              }
            }
            if (item.checks) {
              phase = 'click';
              await client.setViewport(board.w, board.h, 2, isMobile);
              await auditActions(
                client, board.id, preview, item.checks, flowIds, jsErrors,
                boardFindings, interactions, opts.outputDir, item.priorAutomatic, undefined, undefined, liveRoles, undefined, isMobile,
              );
              if (item.mobileReflow && item.checks[0]?.narrowReplay) {
                try {
                  await client.setViewport(320, 740);
                  const normalOrder = new Map                                                                ();
                  const normal                         =opts.reflowStudy && layout ? [] : undefined;
                  for (const scale of [1, 2]         ) {
                    const start=interactions.length;
                    const samples=scale===1 ? normal : normal && [];
                    await auditActions(
                      client, board.id, preview, item.checks, flowIds, jsErrors,
                      boardFindings, interactions, opts.outputDir, undefined, scale, normalOrder, liveRoles, samples, isMobile,
                    );
                    if (scale===2 && samples && layout && !opts.signal?.aborted) {
                      const candidate=await reflowStudy(client,board.id,preview,item.checks,samples,
                        interactions.slice(start),opts.outputDir,jsErrors,normal,liveRoles).catch(()=>undefined);
                      if(candidate)layout.reflowStudy=candidate;
                    }
                  }
                } finally {
                  await client.setViewport(board.w, board.h, 2, isMobile);
                }
              }
            }
            if (item.playbackChecks?.length) {
              phase = 'playback';
              await auditPlayback(client, isolatePreview(preview), item.playbackChecks, jsErrors,
                boardFindings, playback, opts.outputDir, liveRoles);
            }
            if (layout && item.mobileReflow && !isSpecBoard && board.w > 320 &&
                /data-design-role[\s\S]+data-design-role/.test(html)) {
              // A temporary responsive comparison cannot substitute for a replay.
              const trial = await widthStudy(client, board.id, isolatePreview(preview), opts.outputDir, board.w,opts.reflowStudy)
                .catch(() => undefined);
              if (trial) layout.widthStudy = trial;
              if (trial?.entry) {
                const [low, high] = trial.entry.frames;
                boardFindings.push({
                  id: 'ROW-ENTRY-CONTEXT', boardId: board.id, ueId: trial.entry.action,
                  layer: 3, category: 'interaction', severity: 'P1',
                  message: 'At ' + low .width + 'px a repeated action is exposed but the first line of its leading control is above the scrollport. At ' +
                    high .width + 'px both are in view on entry. Compare ' + low .file + ' and ' + high .file + '.',
                  fixHint: 'Inspect the initial scroll position and let individual rows wrap when needed. Keep labels, text size and hit areas. Reload both widths before accepting the change.',
                });
              }
              await client.setViewport(board.w, board.h, 2, isMobile);
            }
          } catch (err) {
            boardFindings.push({
              id: phase === 'keyboard' ? 'KEYBOARD-UNVERIFIED' : phase === 'playback' ? 'PLAYBACK-UNVERIFIED' : phase === 'click' ? 'ACTION-UNVERIFIED' : 'VIEWPORT-UNVERIFIED',
              severity: 'P0', boardId: board.id, layer: 3, category: phase === 'viewport' ? 'layout' : 'interaction',
              message: 'Could not finish preview ' + phase + ' checks: ' + String(err).slice(0, 240),
            });
          } finally {
            if (item.playbackChecks?.length) await client.navigate('about:blank').catch(() => {});
            await client.send('Network.disable');
          }
        }

        if (clearWebFocus02ForBoard) {
          webFocus02ClearedBoardIds.push(board.id);
        }
        const staticForBoard = (opts.staticFindingsByBoard?.[board.id] ?? []).filter(
          (f) => !(clearWebFocus02ForBoard && f.id === 'WEB-FOCUS-02'),
        );
        const badgeCounts = computeMergedBoardBadgeCounts(staticForBoard, boardFindings);
        contactItems.push({
          boardId: board.id,
          label: board.label,
          imageBase64: shotBuf.toString('base64'),
          p0: badgeCounts.p0,
          p1: badgeCounts.p1,
        });

        findings.push(...boardFindings);
      } finally {
        offExc();
        offConsole();
        await mounted?.dispose();
      }
    }

    let routes             =[];
    if(opts.journeys?.length){
      await client.send('Network.enable');
      await client.send('Network.setBlockedURLs',{urls:['http://*','https://*','file://*']});
      routes=await runJourneys(client,opts.boards,opts.journeys,opts.outputDir);
      await client.send('Network.disable');
    }
    // A control hidden at rest is only confirmed by a successful journey
    // through the opening state and the exact, unambiguous destination.
    if (routes.length && onEntry.size) {
      const paired = themeDestinations(opts.boards.map(b=>b.board), opts.edges);
      for (const [issue,edgeId] of onEntry) {
        const candidates=opts.edges.filter(e=>e.sourceBoardId===issue.boardId && e.sourceUeId===issue.ueId);
        const edge=candidates[0];
        if (candidates.length!==1 || !edge?.inferred || edge.id!==edgeId || edge.trigger!=='tap' ||
            edge.branches.length!==1 || edge.branches[0]?.condition) continue;
        const dest=paired.get(edgeId)??edge.branches[0]?.targetBoardId;
        if (!routes.some(s=>s.passed && s.screenshot && s.afterLocalAction && s.from===issue.boardId &&
            s.click===issue.ueId && s.to===dest)) continue;
        const index=findings.indexOf(issue);
        if(index===-1) continue;
        findings.splice(index,1);
        const item=contactItems.find(t=>t.boardId===issue.boardId);
        if(item) item.p1=Math.max(0,item.p1-1);
      }
    }
    // Generate 2x Retina (2560x1920) lossless PNG contact sheet when >= 2 boards captured
    let contactSheetPath                    ;
    if (contactItems.length >= 2) {
      const sheetHtml = buildContactSheetHtml(contactItems.slice(0, 6));
      const sheetHtmlPath = join(opts.outputDir, 'contact-sheet.html');
      writeFileSync(sheetHtmlPath, sheetHtml, 'utf8');
      await client.setViewport(1280, 960, 2, false);
      await client.setContent(sheetHtml);
      const sheetBuf = await client.screenshot({ format: 'png' });
      contactSheetPath = join(opts.outputDir, 'contact-sheet.png');
      writeFileSync(contactSheetPath, sheetBuf);
    }

    return {
      chromiumAvailable: true,
      frames,routes,surfaces,observed,observations,compositions,
      findings,
      screenshots,
      snapshots,
      contactSheetPath,
      interactions,
      playback,
      viewports,
      webFocus02ClearedBoardIds,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      chromiumAvailable: false,
      degradedReason: err instanceof Error ? err.message : String(err),
      findings,
      screenshots,
      snapshots,
      durationMs: Date.now() - start,
    };
  } finally {
    opts.signal?.removeEventListener('abort', stop);
    await client.close();
  }
}
