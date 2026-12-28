import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     
                                              
import { isolatePreview } from './action-probes.js';
                                                      

const sizes = [[390, 844], [498, 800], [768, 1024], [1440, 900]]         ;

                                 
                  
                
                 
                         
                  
                   
                      
 

                  
                                                            
                 
                
 

const hints = {
  OVERFLOW: 'Let the shell shrink. Confine wide content to a local scrolling region.',
  FIT: 'Check the logical board dimensions, frame and preview scale.',
  SQUEEZE: 'Stack the heading and metadata, or relax fixed columns at this width.',
  CLIP: 'Allow text to wrap and grow, or use an accessible scroll container.',
  OVERLAP: 'Check positioned text and line heights at the failing widths.',
};

function buildViewportAudit(geometry        )         {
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
    const clip = clippedNodes[0];
    if (clip) defects.push({kind:'CLIP', ueId:clip.ueId, detail:'clipped ' + clip.tag});
    const overlap = overlaps.find(o => o.ratio >= 0.15);
    if (overlap) defects.push({kind:'OVERLAP', ueId:overlap.aUeId, detail:'text overlaps ' + (overlap.bUeId || 'another label')});
    return {mode, defects};
  })()`;
}

export async function auditViewports(
  client              , board            , html        , geometry        ,
  findings               , results                  , outputDir        ,
)                {
  const audit = buildViewportAudit(geometry);
  const grouped = new Map                                             ();
  await client.navigate('about:blank');
  for (const [index, [width, height]] of sizes.entries()) {
    await client.setViewport(width, height);
    // Resize the same preview, as when dragging the editor split.
    if (index === 0) await client.setContent(isolatePreview(html));
    else await client.waitReady();
    const { mode, defects } = await client.evaluate                                                     (audit);
    const result                 = {
      boardId: board.id, width, height, mode, passed: !defects.length,
      issues: defects.map(d => 'VIEWPORT-' + d.kind),
    };
    if (defects.length) {
      const id = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
      mkdirSync(join(outputDir, 'viewports'), { recursive: true });
      result.screenshot = `viewports/${id}-${width}x${height}.png`;
      writeFileSync(join(outputDir, result.screenshot), await client.screenshot({ format: 'png' }));
    }
    results.push(result);
    for (const defect of defects) {
      const key = defect.kind + ':' + (defect.ueId ?? '');
      const group = grouped.get(key) ?? { defect, sizes: [] };
      group.sizes.push(width + '×' + height);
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
