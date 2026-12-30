import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RawCdpClient } from '../export/cdp.ts';
import type { BoardEntry } from '../types.ts';
import { isolatePreview } from './action-probes.ts';
import type { EvalFinding } from './static-probes.ts';
import { measureMobileText, reachMobileControl } from './mobile-text.ts';

const sizes = [[390, 844], [498, 800], [768, 1024], [1440, 900]] as const;

export function viewportPlan(responsive: boolean) {
  const common = sizes.map(([width,height])=>({width,height,textScale:1}));
  return responsive ? [...common, {width:320,height:740,textScale:1}, {width:320,height:740,textScale:2}] : common;
}

export interface ViewportResult {
  boardId: string;
  width: number;
  height: number;
  mode: 'fit' | 'reflow';
  passed: boolean;
  issues: string[];
  screenshot?: string;
  textScale?: number;
  control?: { id: string; reachable: boolean; screenshot: string };
  textSample?: Awaited<ReturnType<typeof measureMobileText>>;
  gamePlans?: Record<string, { tried: number; won: number }>;
}

interface Defect {
  kind: 'OVERFLOW' | 'FIT' | 'SQUEEZE' | 'CLIP' | 'OVERLAP' | 'TEXT-SCALE' | 'REFLOW' | 'REACH';
  detail: string;
  ueId?: string;
}

const hints = {
  REACH: 'Check that the first task control remains enabled and reachable after scrolling. Inspect fixed overlays and clipped parents.',
  'TEXT-SCALE': 'Use rem or --dt-scale for real text, once. Check labels in the large-text capture.',
  REFLOW: 'Use the full available phone width without zoom. Wrap content and keep scrolling vertical.',
  OVERFLOW: 'Let the shell shrink. Confine wide content to a local scrolling region.',
  FIT: 'Check the logical board dimensions, frame and preview scale.',
  SQUEEZE: 'Stack the heading and metadata, or relax fixed columns at this width.',
  CLIP: 'Allow text to wrap and grow, or use an accessible scroll container.',
  OVERLAP: 'Check positioned text and line heights at the failing widths.',
};

function buildViewportAudit(geometry: string): string {
  return `(() => {
    const boardW = document.documentElement.clientWidth;
    ${geometry}
    const root = document.getElementById('ag-preview-root');
    const mode = root.parentElement.dataset.previewMode;
    if (mode !== 'fit' && mode !== 'reflow') throw new Error('Missing preview layout mode');
    const rect = root.getBoundingClientRect();
    const defects = [];
    if (overflowX || rect.left < -1 || rect.right > boardW + 1) {
      defects.push({kind:'OVERFLOW', detail:'page width ' + scrollWidth + 'px'});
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
    if (clip) defects.push({kind:'CLIP', ueId:clip.ueId, detail:'clipped ' + clip.tag});
    const overlap = overlaps.find(o => o.ratio >= 0.15);
    if (overlap) defects.push({kind:'OVERLAP', ueId:overlap.aUeId, detail:'text overlaps ' + (overlap.bUeId || 'another label')});
    return {mode, defects};
  })()`;
}

export async function auditViewports(
  client: RawCdpClient, board: BoardEntry, html: string, geometry: string,
  findings: EvalFinding[], results: ViewportResult[], outputDir: string, responsive = false, firstControl?: string,
): Promise<void> {
  const audit = buildViewportAudit(geometry);
  const grouped = new Map<string, { defect: Defect; sizes: string[] }>();
  await client.navigate('about:blank');
  for (const [index, {width,height,textScale}] of viewportPlan(responsive).entries()) {
    await client.setViewport(width, height);
    // Resize the same preview, as when dragging the editor split.
    // Start the text stress test fresh after a reachability scroll.
    if (index === 0 || textScale === 2) {
      if(textScale===2) await client.navigate('about:blank');
      const isolated = isolatePreview(html);
      await client.setContent(isolated.replace('</head>', () => `<script>
        window.__agyPlans = { solve: { tried: 0, won: 0 }, replay: { tried: 0, won: 0 }, jumpWindow: { tried: 0, won: 0 } };
        window.__agyRecordPlan = (kind, won) => {
          const entry = window.__agyPlans[kind];
          entry.tried++;
          if (won) entry.won++;
        };
      </script></head>`));
    } else await client.waitReady();
    const textSample = textScale === 2
      ? await client.evaluate<Awaited<ReturnType<typeof measureMobileText>>>('('+measureMobileText.toString()+')()')
      : undefined;
    const { mode, defects } = await client.evaluate<{ mode: ViewportResult['mode']; defects: Defect[] }>(audit);
    if(responsive && mode!=='reflow') defects.push({kind:'REFLOW',detail:'unexpected scaled preview'});
    if(textSample && (!textSample.sampled || textSample.scaled!==textSample.sampled)) {
      defects.push({kind:'TEXT-SCALE',ueId:textSample.first,detail:textSample.scaled+'/'+textSample.sampled+' visible text nodes reached 200%'});
    }
    const result: ViewportResult = {
      ...(textSample ? {textScale,textSample} : {}),
      boardId: board.id, width, height, mode, passed: !defects.length,
      issues: defects.map(d => 'VIEWPORT-' + d.kind),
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
          if (plan.won < plan.tried) findings.push({
            id: 'GAME-JUMP-WINDOW', boardId: board.id, severity: 'P1', category: 'interaction', layer: 3,
            message: plan.won + '/' + plan.tried + ' jump timing windows cleared. Adjust clearance and replay neighboring inputs.',
          });
        } else if (!plan.won) findings.push({
          id: 'GAME-PLAN-UNVERIFIED', boardId: board.id, severity: 'P1', category: 'interaction', layer: 3,
          message: 'No winning ' + kind + ' result in ' + plan.tried + ' startup checks. Verify the level through visible controls.',
        });
      }
    }
    if (defects.length || responsive && width===320) {
      const id = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
      mkdirSync(join(outputDir, 'viewports'), { recursive: true });
      result.screenshot = `viewports/${id}-${width}x${height}${textSample?'-text200':''}.png`;
      writeFileSync(join(outputDir, result.screenshot), await client.screenshot({ format: 'png' }));
    }
    if (responsive && width===320 && firstControl && result.screenshot) {
      const reachable=await client.evaluate<boolean>('('+reachMobileControl.toString()+')('+JSON.stringify(firstControl)+')');
      const screenshot=result.screenshot.replace(/\.png$/, '-control.png');
      writeFileSync(join(outputDir,screenshot),await client.screenshot({format:'png'}));
      result.control={id:firstControl,reachable,screenshot};
      if (!reachable) {
        result.passed=false;
        result.issues.push('VIEWPORT-REACH');
        defects.push({kind:'REACH',ueId:firstControl,detail:'first task control is unavailable after scrolling'});
      }
    }
    results.push(result);
    for (const defect of defects) {
      const key = defect.kind + ':' + (defect.ueId ?? '');
      const group = grouped.get(key) ?? { defect, sizes: [] };
      group.sizes.push(width + '×' + height + (textSample?' at 200%':''));
      grouped.set(key, group);
    }
  }
  for (const { defect, sizes } of grouped.values()) {
    findings.push({
      id: 'VIEWPORT-' + defect.kind, boardId: board.id, ueId: defect.ueId,
      severity: 'P1', category: 'layout', layer: 3,
      message: sizes.join(', ') + ' — ' + defect.detail + ' at the first failing size.',
      fixHint: hints[defect.kind],
    });
  }
}
