import {localElement} from '../shared/lookup.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import type { BoardEntry } from '../types.ts';
import { isolatePreview } from './action-probes.ts';
import type { EvalFinding } from './static-probes.ts';
import { findCutLine } from './reading-surface.ts';
import { sceneViewport } from './game-cg.ts';
import { measureMobileText, reachMobileControl } from './mobile-text.ts';

const sizes = [
  [390, 844],
  [498, 800],
  [768, 1024],
  [1440, 900],
] as const;

export function viewportPlan(responsive: boolean, longForm = false) {
  const common = sizes.map(([width, height]) => ({ width, height, textScale: 1 }));
  if (longForm && !responsive) return [...common, { width: 320, height: 740, textScale: 1 }];
  return responsive
    ? [...common, { width: 320, height: 740, textScale: 1 }, { width: 320, height: 740, textScale: 2 }]
    : common;
}

export interface ViewportResult {
  scene?: ReturnType<typeof sceneViewport>;
  boardId: string;
  width: number;
  height: number;
  mode: 'fit' | 'reflow';
  fitScale?: number;
  passed: boolean;
  issues: string[];
  screenshot?: string;
  overflow?: ReturnType<typeof overflowEvidence>;
  clip?: ClipEvidence;
  cutLine?: NonNullable<ReturnType<typeof findCutLine>> & { screenshot: string };
  pageEnd?: { height: number; reached: boolean; screenshot: string };
  textScale?: number;
  entry?: ReturnType<typeof entryVisibility>;
  control?: { id: string; reachable: boolean; screenshot: string };
  textSample?: Awaited<ReturnType<typeof measureMobileText>>;
  gamePlans?: Record<string, { tried: number; won: number }>;
}

type ClipEvidence = {
  ueId?: string; tag: string; overX: boolean; overY: boolean;
  scrollW: number; clientW: number; scrollH: number; clientH: number;
  parentLayout: string; nowrap: boolean; columnShrink: boolean; scrollParent: boolean;
  control?: string;
};

interface Defect {
  shrink?: boolean; zeroBasis?: boolean;
  clip?: ClipEvidence;
  constraints?: ReturnType<typeof overflowEvidence>;
  kind: 'TEXT-EDGE' | 'OVERFLOW' | 'FIT' | 'SQUEEZE' | 'CLIP' | 'OVERLAP' | 'TEXT-SCALE' | 'REFLOW' | 'REACH' | 'SCENE-TARGET';
  detail: string;
  ueId?: string;
}

const hints = {
  'SCENE-TARGET': 'Keep touch controls outside a scaled stage. Aim for 44 CSS px or provide an equivalent full-size input.',
  'TEXT-EDGE':
    'A text line crosses a clipping ancestor. Let flex items shrink, wrap long identifiers at meaningful breaks and stack adjacent actions when the space runs out.',
  REACH:
    'Check that the first task control remains enabled and reachable after scrolling. Inspect fixed overlays and clipped parents.',
  'TEXT-SCALE': 'Use rem or --dt-scale for real text, once. Check labels in the large-text capture.',
  REFLOW: 'Use the full available phone width without zoom. Wrap content and keep scrolling vertical.',
  OVERFLOW:
    'Find the first overflowing container. Use fluid outer widths and wrap fixed tracks by available space. Keep examples readable, confine wide tables to local scrolling and preserve the original wide composition. Do not hide overflow or scale an entire reading surface.',
  FIT: 'Check the logical board dimensions, frame and preview scale.',
  SQUEEZE: 'Stack the heading and metadata, or relax fixed columns at this width.',
  CLIP: 'Allow text to wrap and grow, or use an accessible scroll container.',
  OVERLAP: 'Check positioned text and line heights at the failing widths.',
};

// Describe layout boundaries from the actual failing viewport. Do not copy text
// or selectors into the report. A scrollable specimen can be intentionally wide.
export function overflowEvidence(root: HTMLElement) {
  const result: {
    id?: string;
    tag: string;
    width: number;
    available: number;
    layout: string;
    columns?: number;
  }[] = [];
  const viewport = document.documentElement.clientWidth;
  const patterns = new Set<string>();
  for (const node of root.querySelectorAll<HTMLElement>('*')) {
    if (
      !(node instanceof HTMLElement) ||
      !node.parentElement ||
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = getComputedStyle(node);
    if (style.overflowX === 'auto' || style.overflowX === 'scroll') continue;
    const grid = style.display.includes('grid');
    const multi = grid || (style.display.includes('flex') && style.flexDirection.startsWith('row'));
    const width = Math.max(node.scrollWidth, Math.round(rect.width));
    const available = Math.min(viewport, node.parentElement.clientWidth);
    if (width <= available + 2 || (!multi && rect.width <= available + 2)) continue;
    let local = false;
    for (let p: HTMLElement | null = node.parentElement; p && p !== root; p = p.parentElement) {
      if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX) && p.clientWidth <= viewport) {
        local = true;
        break;
      }
    }
    if (local) continue;
    const key = style.display + '-' + width;
    if (patterns.has(key)) continue;
    patterns.add(key);
    const columns =
      grid && style.gridTemplateColumns !== 'none'
        ? style.gridTemplateColumns.trim().split(/\s+/).length
        : undefined;
    result.push({
      id: node.dataset.ueId?.slice(0, 100),
      tag: node.localName,
      width,
      available,
      layout: style.display,
      columns,
    });
    if (result.length === 4) break;
  }
  return result;
}

// Observe before any reachability scroll. A below-fold control can still be
// correct for a reading flow. Keep this separate from blocking defects.
export function entryVisibility(root: HTMLElement, lookup: typeof localElement, declared?: string) {
  const selector = 'button,a[href],input,select,textarea,[role=button],[role=tab],[role=radio],[data-action]';
  const available = (item: HTMLElement) =>
    item.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !item.closest(':disabled,[inert],[aria-disabled=true]');
  const el = declared
    ? lookup(root, declared)
    : Array.from(root.querySelectorAll<HTMLElement>(
        `[data-composition="action"]:is(${selector}), [data-composition="action"] :is(${selector})`,
      )).find(available);
  if (!el && !declared) return undefined;
  const source = declared ? 'journey' : 'landmark';
  const id = declared || el?.dataset.ueId?.slice(0, 96) || 'action';
  if (!el || !available(el))
    return { id, source, state: 'unavailable' };
  const r = el.getBoundingClientRect();
  const top = Math.round(r.top);
  if (r.width <= 0 || r.height <= 0) return { id, source, state: 'unavailable' };
  if (r.top >= innerHeight) return { id, source, state: 'below', top };
  if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1)
    return { id, source, state: 'clipped', top };
  const hit = (x: number, y: number) =>
    el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y));
  const clear = hit(.5, .5) && hit(.15, .5) && hit(.85, .5) && hit(.5, .15) && hit(.5, .85);
  return { id, source, state: clear ? 'visible' : 'obstructed', top };
}

function buildViewportAudit(geometry: string, firstControl?: string): string {
  return `(() => {
    const boardW = document.documentElement.clientWidth;
    ${geometry}
    const root = document.getElementById('ag-preview-root');
    const mode = root.parentElement.dataset.previewMode;
    if (mode !== 'fit' && mode !== 'reflow') throw new Error('Missing preview layout mode');
    const rect = root.getBoundingClientRect();
    const defects = [];
    if (overflowX || rect.left < -1 || rect.right > boardW + 1) {
      const constraints=(${overflowEvidence.toString()})(root);
      const first=constraints[0];
      const widths=constraints.map(c=>c.layout+(c.columns?' × '+c.columns:'')+' '+c.width+'px in '+c.available+'px').join(', ');
      defects.push({kind:'OVERFLOW',ueId:first?.id,detail:'page width ' + scrollWidth + 'px'+(widths?' ('+widths+')':''),constraints});
    }
    if (!isVisible(root) || (mode === 'fit' && (rect.top < -1 || rect.bottom > innerHeight + 1))) {
      defects.push({kind:'FIT', detail:'board outside the visible window'});
    }
    // A one-character column can fit inside the page with no overflow at all.
    for (const el of root.querySelectorAll('h1,h2,h3,p,li,button,[role=heading],dt,dd')) {
      if (!isVisible(el) || isIgnored(el, 'clip')) continue;
      const cs = getComputedStyle(el);
      if (cs.writingMode !== 'horizontal-tb' || (el.innerText ?? '').trim().length < 6) continue;
      const em = parseFloat(cs.fontSize);
      const width = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (width > 0 && width < 2.5 * em && el.clientHeight >= 4 * em) {
        defects.push({kind:'SQUEEZE', ueId:getUeId(el), detail:el.localName + ' squeezed to ' + Math.round(width) + 'px'});
        break;
      }
    }
    if (mode === 'reflow' && ['ios','android'].includes(root.dataset.platform) && boardW === 320) {
      const child = root.firstElementChild;
      if (Math.abs(rect.width - boardW) > 1 || root.scrollWidth > root.clientWidth + 1 ||
          Math.abs(root.offsetWidth - rect.width) > 1 ||
          (child && (child.getBoundingClientRect().width > boardW + 1 || child.offsetWidth > boardW + 1))) {
        defects.push({kind:'REFLOW', detail:'phone surface does not use the available layout width'});
      }
    }
    const clip = clippedNodes[0];
    if (clip) {
      const extent = [
        clip.overX && ('width '+clip.scrollW+'px in '+clip.clientW+'px'),
        clip.overY && ('height '+clip.scrollH+'px in '+clip.clientH+'px')
      ].filter(Boolean).join(', ');
      const control = clip.control ? ', includes '+clip.control : '';
      defects.push({kind:'CLIP', ueId:clip.ueId, clip, detail:'clipped ' + clip.tag + ' (' + extent + control + ')'});
    }
    const overlap = overlaps.find(o => o.ratio >= 0.15);
    if (overlap) {
      // A shrinking row may paint beyond its box with overflow:visible.
      // Inspect both sides of the collision without mutating the preview.
      let extent = '', zeroBasis = false;
      for (const id of [overlap.aUeId, overlap.bUeId]) {
        if (!id || extent) continue;
        const items = primitives.filter(p => p.ueId === id);
        if (!items.length || items.some(p => p.el !== items[0].el)) continue;
        for (let el=items[0].el; el && el !== root && el.parentElement; el=el.parentElement) {
          const style = getComputedStyle(el);
          if (['fixed','absolute'].includes(style.position)) break;
          const parent = getComputedStyle(el.parentElement);
          if (!parent.display.includes('flex') || !parent.flexDirection.startsWith('column')) continue;
          const box = el.getBoundingClientRect();
          const top = Math.min(...items.map(p=>p.top)), bottom = Math.max(...items.map(p=>p.bottom));
          if (parseFloat(style.flexBasis) === 0 && style.overflowY === 'visible' &&
              el.scrollHeight > el.clientHeight+2 && (top < box.top-1 || bottom > box.bottom+1)) {
            zeroBasis = true;
            extent = ' (' + (getUeId(el)||el.localName) + ': zero flex basis, ' + el.scrollHeight +
              'px of content in a ' + el.clientHeight + 'px column item)';
            break;
          }
          if (!['auto','scroll'].includes(parent.overflowY) || parseFloat(style.flexShrink) <= 0) continue;
          if (bottom-top > box.height+2 && (top < box.top-1 || bottom > box.bottom+1))
            extent = ' ('+id+' spans '+Math.round(bottom-top)+'px in a '+Math.round(box.height)+'px shrinkable row)';
          break;
        }
      }
      defects.push({kind:'OVERLAP', ueId:overlap.aUeId, shrink:!!extent, zeroBasis,
        detail:'text overlaps ' + (overlap.bUeId || 'another label') + extent});
    }
    const fitScale = mode === 'fit' && root.offsetWidth > 0 ? rect.width / root.offsetWidth : undefined;
    const entry = (${entryVisibility.toString()})(root, ${localElement.toString()}, ${JSON.stringify(firstControl)});
    return {mode, fitScale, defects, entry, pageHeight:document.scrollingElement?.scrollHeight ?? 0};
  })()`;
}

export async function auditViewports(
  client: RawCdpClient,
  board: BoardEntry,
  html: string,
  geometry: string,
  findings: EvalFinding[],
  results: ViewportResult[],
  outputDir: string,
  responsive = false,
  firstControl?: string,
  longForm = false,
  considerWidth?: (width:number,height:number,scale:number)=>Promise<void>,
): Promise<void> {
  const audit = buildViewportAudit(geometry, firstControl);
  const grouped = new Map<string, { defect: Defect; sizes: string[] }>();
  await client.navigate('about:blank');
  for (const [index, { width, height, textScale }] of viewportPlan(responsive, longForm).entries()) {
    await client.setViewport(width, height);
    // Resize the same preview, as when dragging the editor split.
    // Start the text stress test fresh after a reachability scroll.
    if (index === 0 || textScale === 2) {
      if (textScale === 2) await client.navigate('about:blank');
      const isolated = isolatePreview(html);
      await client.setContent(
        isolated.replace(
          '</head>',
          () => `<script>
        window.__agyPlans = { solve: { tried: 0, won: 0 }, replay: { tried: 0, won: 0 }, jumpWindow: { tried: 0, won: 0 } };
        window.__agyRecordPlan = (kind, won) => {
          const entry = window.__agyPlans[kind];
          entry.tried++;
          if (won) entry.won++;
        };
      </script></head>`,
        ),
      );
    } else await client.waitReady();
    const textSample =
      textScale === 2
        ? await client.evaluate<Awaited<ReturnType<typeof measureMobileText>>>(
            '(' + measureMobileText.toString() + ')()',
          )
        : undefined;
    const frame = await client.evaluate<Pick<ViewportResult, 'mode' | 'fitScale' | 'entry'> & { defects: Defect[]; pageHeight: number }>(audit);
    const { mode, fitScale, defects, pageHeight, entry } = frame;
    const scene = /<canvas\b/i.test(html) && ['web','game','motion'].includes(board.platform)
      ? await client.evaluate<ReturnType<typeof sceneViewport>>('('+sceneViewport.toString()+')()') : null;
    const smallest = scene?.targets[0];
    if (width <= 390 && smallest && Math.min(smallest.w,smallest.h) < 24) {
      defects.push({kind:'SCENE-TARGET',ueId:smallest.id,
        detail:'Rendered control is '+smallest.w+'×'+smallest.h+' CSS px after fitting the scene'});
    }
    const cutLine =
      longForm && mode === 'reflow'
        ? await client.evaluate<ReturnType<typeof findCutLine>>(
            '(' + findCutLine.toString() + ')(document.getElementById("ag-preview-root"))',
          )
        : null;
    if (cutLine)
      defects.push({
        kind: 'TEXT-EDGE',
        ueId: cutLine.ueId,
        detail:
          'text extends ' + cutLine.pixels + 'px beyond ' + cutLine.container + ' near y=' + cutLine.top,
      });
    if (responsive && mode !== 'reflow')
      defects.push({ kind: 'REFLOW', detail: 'unexpected scaled preview' });
    if (textSample && (!textSample.sampled || textSample.scaled !== textSample.sampled)) {
      defects.push({
        kind: 'TEXT-SCALE',
        ueId: textSample.first,
        detail: textSample.scaled + '/' + textSample.sampled + ' visible text nodes reached 200%',
      });
    }
    if (considerWidth && !defects.length && mode === 'reflow' && width <= 390)
      await considerWidth(width,height,textScale);
    const result: ViewportResult = {
      ...(scene ? {scene} : {}),
      ...(entry ? { entry } : {}),
      ...(textSample ? { textScale, textSample } : {}),
      overflow: defects.find((d) => d.kind === 'OVERFLOW')?.constraints,
      clip: defects.find((d) => d.kind === 'CLIP')?.clip,
      boardId: board.id,
      width,
      height,
      mode,
      ...(fitScale !== undefined ? { fitScale } : {}),
      passed: !defects.length,
      issues: defects.map((d) => 'VIEWPORT-' + d.kind),
    };
    // A generated controller can silently ignore the result of its own startup check.
    // Keep these diagnostics separate from observed victories through public controls.
    if (index === 0 && html.includes('globalThis.__agyRecordPlan')) {
      const plans = await client.evaluate<NonNullable<ViewportResult['gamePlans']>>('window.__agyPlans');
      for (const kind of ['solve', 'replay', 'jumpWindow']) {
        const plan = plans[kind];
        if (!plan?.tried) continue;
        result.gamePlans ??= {};
        result.gamePlans[kind] = { tried: plan.tried, won: plan.won };
        if (kind === 'jumpWindow') {
          if (plan.won < plan.tried)
            findings.push({
              id: 'GAME-JUMP-WINDOW',
              boardId: board.id,
              severity: 'P1',
              category: 'interaction',
              layer: 3,
              message:
                plan.won +
                '/' +
                plan.tried +
                ' jump timing windows cleared. Adjust clearance and replay neighboring inputs.',
            });
        } else if (!plan.won)
          findings.push({
            id: 'GAME-PLAN-UNVERIFIED',
            boardId: board.id,
            severity: 'P1',
            category: 'interaction',
            layer: 3,
            message:
              'No winning ' +
              kind +
              ' result in ' +
              plan.tried +
              ' startup checks. Verify the level through visible controls.',
          });
      }
    }
    // Long reading surfaces need evidence beyond their first screen, including after a successful repair.
    const longPage =
      mode === 'reflow' && (board.platform === 'web' || board.platform === 'doc') && pageHeight > height + 2;
    if ((scene && width <= 390) || defects.length || longPage || (entry && entry.state !== 'visible') || (longForm && width === 320) || (responsive && width === 320)) {
      const id = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
      mkdirSync(join(outputDir, 'viewports'), { recursive: true });
      result.screenshot = `viewports/${id}-${width}x${height}${textSample ? '-text200' : ''}.png`;
      writeFileSync(join(outputDir, result.screenshot), await client.screenshot({ format: 'png' }));
    }
    if (cutLine && result.screenshot) {
      const screenshot = result.screenshot.replace(/\.png$/, '-cut.png');
      await client.evaluate(
        'window.scrollTo({top:' +
          Math.max(0, cutLine.top - Math.round(height / 3)) +
          ",left:0,behavior:'instant'});true",
      );
      await client.waitReady();
      writeFileSync(join(outputDir, screenshot), await client.screenshot({ format: 'png' }));
      result.cutLine = { ...cutLine, screenshot };
      await client.evaluate("window.scrollTo({top:0,left:0,behavior:'instant'});true");
    }
    if (longPage && result.screenshot) {
      const screenshot = result.screenshot.replace(/\.png$/, '-end.png');
      const end = await client.evaluate<{ height: number; reached: boolean }>(`(async()=>{
        window.scrollTo({top:document.scrollingElement.scrollHeight,left:0,behavior:'instant'});
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        const page=document.scrollingElement;
        return {height:page.scrollHeight,reached:page.scrollTop+page.clientHeight>=page.scrollHeight-2};
      })()`);
      result.pageEnd = { ...end, screenshot };
      writeFileSync(join(outputDir, screenshot), await client.screenshot({ format: 'png' }));
      await client.evaluate("window.scrollTo({top:0,left:0,behavior:'instant'});true");
    }
    if (responsive && width === 320 && firstControl && result.screenshot) {
      const reachable = await client.evaluate<boolean>(
        '(' + reachMobileControl.toString() + ')(' + JSON.stringify(firstControl) + ',' + localElement.toString() + ')',
      );
      const screenshot = result.screenshot.replace(/\.png$/, '-control.png');
      writeFileSync(join(outputDir, screenshot), await client.screenshot({ format: 'png' }));
      result.control = { id: firstControl, reachable, screenshot };
      if (!reachable) {
        result.passed = false;
        result.issues.push('VIEWPORT-REACH');
        defects.push({
          kind: 'REACH',
          ueId: firstControl,
          detail: 'first task control is unavailable after scrolling',
        });
      }
    }
    results.push(result);
    for (const defect of defects) {
      const key = defect.kind + ':' + (defect.ueId ?? '');
      const group = grouped.get(key) ?? { defect, sizes: [] };
      group.sizes.push(width + '×' + height + (textSample ? ' at 200%' : ''));
      grouped.set(key, group);
    }
  }
  for (const { defect, sizes } of grouped.values()) {
    findings.push({
      id: 'VIEWPORT-' + defect.kind,
      boardId: board.id,
      ueId: defect.ueId,
      severity: 'P1',
      category: 'layout',
      layer: 3,
      message: sizes.join(', ') + ' — ' + defect.detail + ' at the first failing size.',
      fixHint: defect.zeroBasis
        ? 'The main flex axis is vertical. Check whether a horizontal flex shorthand now limits height. Try flex-basis:auto on the overflowing item and verify both widths without shrinking text.'
        : defect.shrink
        ? 'Text extends beyond a flex item inside a scrolling column. Let the row grow to its content (try flex-shrink:0 on the row), keep the scrolling column bounded and recheck large text without shrinking the type.'
        : defect.clip?.overY && defect.clip.columnShrink && defect.clip.scrollParent
        ? 'This group can shrink inside a vertically scrolling flex column. Check flex-shrink on the group, keep the scroll region bounded and test access to the clipped control after scrolling.'
        : defect.clip?.overX && defect.clip.nowrap
          ? 'This line cannot wrap. Give the title a full row or allow wrapping and vertical growth. Keep adjacent actions reachable at double text size.'
          : hints[defect.kind],
    });
  }
}
