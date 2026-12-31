                                                     
import { visibleBounds } from './geometry.js';
                                                      

// Shared with the cross-board comparison. Values with distinct scopes need
// not agree. A revision can change between frames without causing a warning.
export function factIdentity(el             ) {
  const scope = (key        ) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
  const entity = scope('entity');
  if (!el.dataset.fact || !entity) return '';
  return JSON.stringify([
    entity,
    el.dataset.fact,
    scope('revision'),
    scope('filter'),
    scope('unit'),
    scope('locale'),
  ]);
}

// Runs in the preview. A disabled count on an inert background can still be
// legible. Compare rendered copies only within this frame, never persist values.
function compareCopies(identity                     , bounds                      ) {
  const seen = new Map                                       ();
  const root = document.getElementById('ag-preview-root');
  if (!root) return;
  const nodes = root.querySelectorAll             ('[data-fact]');
  if (nodes.length < 2) return;
  const clip = bounds(innerWidth, innerHeight);
  for (const el of Array.from(nodes).slice(0, 512)) {
    const key = identity(el);
    if (!key || !clip(el, el.getBoundingClientRect(), true)) continue;
    const value = el.innerText?.trim().replace(/\s+/g, ' ');
    if (!value || value.length > 256) continue;
    const id = el.closest             ('[data-ue-id]')?.dataset.ueId?.slice(0, 128) || '';
    const prior = seen.get(key);
    if (prior && prior.value !== value) return { first: prior.id, second: id };
    seen.set(key, { value, id });
  }
}

// Check text separately from clickable controls. A CSS display declaration
// can expose a sibling panel even when its hidden flag and click state agree.
function paintedHiddenText(bounds                      ) {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const hidden = root.querySelectorAll             ('[hidden]:not([hidden="until-found" i])');
  if (!hidden.length) return;
  const clip = bounds(innerWidth, innerHeight);
  let visits = 0;
  for (const panel of Array.from(hidden).slice(0,128)) {
    if (!panel.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n=walker.nextNode(); n; n=walker.nextNode()) {
      if (++visits>512) return;
      const el=n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest('script,style,template,svg')) continue;
      const range=document.createRange();
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects()).slice(0,16)) {
        const rect=clip(el,r,true);
        if (!rect || rect.right-rect.left<3 || rect.bottom-rect.top<3) continue;
        if (el.contains(document.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2)))
          return (panel.dataset.ueId || el.dataset.ueId || panel.localName).slice(0,96);
      }
    }
  }
}

// The opening viewport audit cannot see a label that only exists in a
// dialog. Check actual line breaks in short, horizontal control labels.
// Keep the measurement anonymous and do not penalize deliberate vertical type.
export function singleGlyphLines(bounds                      ) {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const clip = bounds(innerWidth, innerHeight);
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const range = document.createRange();
  for (const control of Array.from(root.querySelectorAll             ('button,a[href],[role=button]')).slice(0,128)) {
    if (!control.getClientRects().length || control.closest('[hidden],[inert],[aria-hidden=true]') ||
        control.querySelector('br') || getComputedStyle(control).writingMode !== 'horizontal-tb') continue;
    const nodes = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
    let visited = 0;
    for (let node = nodes.nextNode(); node && ++visited <= 20; node = nodes.nextNode()) {
      const el = node.parentElement;
      const text = node.textContent;
      if (!el || !text || text.length > 96 || text.trim().length < 3 ||
          el.closest('svg,[aria-hidden=true]') || getComputedStyle(el).writingMode !== 'horizontal-tb') continue;
      const glyphs = Array.from(segmenter.segment(text)).filter(g => g.segment.trim());
      if (glyphs.length < 3 || glyphs.length > 24) continue;
      const lines = new Set        ();
      for (const glyph of glyphs) {
        range.setStart(node,glyph.index);
        range.setEnd(node,glyph.index+glyph.segment.length);
        const rect = range.getBoundingClientRect();
        const mid = Math.round((rect.top + rect.bottom) / 2);
        const box = clip(el,rect,true);
        if (!box || lines.has(mid) || !control.contains(document.elementFromPoint(
            (box.left+box.right)/2, (box.top+box.bottom)/2))) break;
        lines.add(mid);
      }
      if (lines.size === glyphs.length) return {
        id: control.dataset.ueId?.slice(0,96), lines: lines.size, width: Math.round(control.getBoundingClientRect().width)
      };
    }
  }
}

// A capped scrolling column may shrink its rows after it opens. Look
// for an actual intersection between text fragments from adjacent rows,
// not a large scrollHeight or the mere presence of a max-height.
export function adjacentTextCollision(bounds                      ) {
  const root = document.getElementById('ag-preview-root') ?? document.body;
  const clip = bounds(innerWidth, innerHeight);
  const range = document.createRange();
  let remaining = 800;
  function fragments(row         ) {
    const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const lines = [];
    for (let n=nodes.nextNode(); n && remaining>0; n=nodes.nextNode()) {
      remaining--;
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest('script,style,svg,[aria-hidden=true],[hidden],[inert]')) continue;
      let layer=false;
      for(let p             =el; p && p!==row;p=p.parentElement) {
        if (['sticky','absolute','fixed'].includes(getComputedStyle(p).position)) {layer=true;break;}
      }
      if (layer) continue;
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects()).slice(0,32)) {
        const b = clip(el,r,true);
        if (b && b.right-b.left>=5 && b.bottom-b.top>=6) lines.push(b);
        if (lines.length===48) return lines;
      }
    }
    return lines;
  }
  for (const parent of Array.from(root.querySelectorAll             ('div,section,main,article,ul,ol,[role=list]')).slice(0,400)) {
    if (remaining<=0) return;
    if (parent.childElementCount<2 || !parent.clientHeight || parent.scrollHeight<=parent.clientHeight+1) continue;
    const css = getComputedStyle(parent);
    if (!['auto','scroll'].includes(css.overflowY) || !css.display.includes('flex') ||
        css.flexDirection!=='column' || !clip(parent,parent.getBoundingClientRect())) continue;
    let previous;
    for (const row of Array.from(parent.children).slice(0,128)) {
      if (!(row instanceof HTMLElement) || !row.getClientRects().length) continue;
      const box=row.getBoundingClientRect();
      const style=getComputedStyle(row);
      if (!clip(row,box) || ['sticky','absolute','fixed'].includes(style.position)) {
        previous=undefined;
        continue;
      }
      const spill=style.overflowY==='visible' && row.scrollHeight>row.clientHeight+1;
      const lines=fragments(row);
      if (previous && (spill||previous.spill) && previous.bottom<=box.top+1) {
        for(const a of previous.lines) for(const b of lines) {
          const left=Math.max(a.left,b.left),right=Math.min(a.right,b.right);
          const top=Math.max(a.top,b.top),bottom=Math.min(a.bottom,b.bottom);
          if (right-left<5 || bottom-top<.35*Math.min(a.bottom-a.top,b.bottom-b.top)) continue;
          const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
          if (!row.contains(hit) && !previous.row.contains(hit)) continue;
          return {id:parent.dataset.ueId?.slice(0,96),overlap:Math.round(bottom-top)};
        }
      }
      previous={row,lines,spill,bottom:box.bottom};
    }
  }
}

export async function frameFindings(
  client              ,
  boardId        ,
  image        ,
)                         {
  const {conflict, exposed, squeezed, collision} = await client.evaluate                                                                                                                                                                      (
    '({conflict:(' + compareCopies.toString() + ')(' + factIdentity.toString() + ',' + visibleBounds.toString() +
    '),exposed:(' + paintedHiddenText.toString() + ')(' + visibleBounds.toString() +
    '),squeezed:(' + singleGlyphLines.toString() + ')(' + visibleBounds.toString() +
    '),collision:(' + adjacentTextCollision.toString() + ')(' + visibleBounds.toString() + ')})',
  );
  const findings                = [];
  if (collision) findings.push({
    boardId,ueId:collision.id,id:'STATE-ROW-OVERLAP',severity:'P1',category:'layout',layer:3,
    message:'Adjacent rows overlap by '+collision.overlap+'px of text in a scrollable column in '+image+'.',
    fixHint:'Keep the scroll area bounded but let each row take its content height. Check flex-shrink and wrap the trailing values.',
  });
  if (squeezed) findings.push({
    boardId, ueId:squeezed.id, id:'STATE-LABEL-WRAP', severity:'P2', category:'layout', layer:3,
    message:'A horizontal control label occupies '+squeezed.lines+' lines with one grapheme each in '+image+
      ' (control width '+squeezed.width+'px).',
    fixHint:'Check the rendered action. Give the label a full row or reduce nested insets. Preserve readable type and touch area.',
  });
  if (exposed) findings.push({
    boardId, ueId:exposed, id:'STATE-HIDDEN-TEXT', severity:'P1', category:'interaction', layer:3,
    message:'A hidden region still displays text in ' + image + '.',
    fixHint:'Inspect the visible siblings. Scope the layout display rule to the active region or give the hidden panel display:none. Replay the other states.',
  });
  if (!conflict) return findings;
  const locations = [conflict.first, conflict.second].map((id) => id || 'unmarked element');
  findings.push({
    boardId,
    ueId: conflict.second || conflict.first || undefined,
    id: 'STATE-FACT-DRIFT',
    severity: 'P2',
    category: 'interaction',
    layer: 3,
    message: 'Two copies of one declared fact differ in ' + image + ' at ' + JSON.stringify(locations) + '.',
    fixHint:
      'Check the frame for a stale count or label, including the background. Update copies together. Distinguish different revisions, filters, units or locales.',
  });
  return findings;
}
