import { tryRowFlow } from './row-flow.js';
import { visibleBounds } from './geometry.js';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
                                                     

// Measure repeated, full-span siblings in one document. Keep the actual
// strings and node identities inside the browser. Ignore grids and carousels.
export function sampleRows() {
  const root = document.getElementById('ag-preview-root') ;
  if (root.parentElement?.dataset.previewMode !== 'reflow') return [];
  const groups = new Map                                     ();
  for (const el of Array.from(root.querySelectorAll             ('[data-design-role]')).slice(0, 256)) {
    const role = el.dataset.designRole ,
      parent = el.parentElement;
    if (
      !parent ||
      !/^[\w.:-]{1,64}$/.test(role) ||
      el.closest('[hidden],[inert],[aria-hidden=true]') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      continue;
    const b = el.getBoundingClientRect();
    if (b.width < innerWidth * 0.55 || b.left < -1 || b.right > innerWidth + 1 || b.height < 16) continue;
    const group = groups.get(parent) ?? new Map                       ();
    const list = group.get(role) ?? [];
    list.push(el);
    group.set(role, list);
    groups.set(parent, group);
  }
  const rows = [];
  for (const [parent, group] of groups)
    for (const [role, items] of group) {
      if (items.length < 2 || items.length > 32) continue;
      const boxes = items.map((e) => e.getBoundingClientRect());
      if (
        boxes.some(
          (b, i) =>
            Math.abs(b.left - boxes[0] .left) > 2 ||
            Math.abs(b.width - boxes[0] .width) > 2 ||
            (i > 0 && b.top < boxes[i - 1] .bottom - 1),
        )
      )
        continue;
      const labels = items.map((e) => e.innerText.trim());
      if (labels.some((s) => !s || s.length > 2048)) continue;
      const measurements = items.map((e, i) => {
        const b = boxes[i] ;
        const truncated = Array.from(e.querySelectorAll             ('*'))
          .slice(0, 96)
          .filter((child) => {
            if (
              !(child instanceof HTMLElement) ||
              !child.clientWidth ||
              child.scrollWidth <= child.clientWidth + 1
            )
              return false;
            const css = getComputedStyle(child);
            return css.textOverflow === 'ellipsis' && ['hidden', 'clip'].includes(css.overflowX);
          }).length;
        return { height: Math.round(b.height), truncated };
      });
      rows.push({ role, items, labels, measurements });
      if (rows.length === 8) return rows;
    }
  return rows;
}

                                                 
                                                  
function jump(a         , b         ) {
  if (a.role !== b.role || a.measurements.length !== b.measurements.length) return;
  const tall = a.measurements.map((row, i) => row.height - b.measurements[i] .height);
  const changed = tall.filter((d) => d >= 16);
  if (changed.length < 2) return;
  return { role: a.role, changed: changed.length, extra: changed.reduce((a, b) => a + b, 0) };
}

// Run in Chromium. A row growing is normal. Check whether an ambiguous
// action survives at the top of a scroller without the lead it belongs to.
function openingRow(scan                   , bounds                      , role        , index        ) {
  const group = scan()[index];
  if (!group || group.role !== role) return;
  const { items } = group;
  const row = items[0] ;
  const selector = 'button,a[href],[role=button]';
  const controls = (item         ) => Array.from(item.querySelectorAll             (selector))
    .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  const pair = controls(row);
  if (pair.length !== 2) return;
  const [lead, action] = pair                              ;
  if (!action.dataset.ueId || !lead.innerText.trim() || !action.innerText.trim() ||
      action.matches(':disabled,[aria-disabled=true]') || action.closest('[inert]')) return;
  const repeated = items.slice(1).some(item => {
    const peers = controls(item);
    return peers.length === 2 && peers[1] .innerText.trim() === action.innerText.trim() &&
      peers[0] .innerText.trim() !== lead.innerText.trim();
  });
  if (!repeated) return;
  const clip = bounds(innerWidth, innerHeight);
  const box = row.getBoundingClientRect(), shown = clip(row, box);
  const b = action.getBoundingClientRect(), button = clip(action, b);
  if (!shown || !button || button.bottom - button.top < b.height - 1 ||
      button.right - button.left < b.width - 1 ||
      !action.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))) return;
  const walker = document.createTreeWalker(lead, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const owner = node.parentElement ;
    if (!node.textContent?.trim() || owner.closest('[aria-hidden=true],svg') ||
        getComputedStyle(owner).visibility !== 'visible') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const first = Array.from(range.getClientRects()).find(r => r.width > 1 && r.height > 1);
    if (!first) continue;
    const visible = clip(owner, first, true);
    const lost = first.bottom <= shown.top && first.top >= box.top - 1 && shown.top > box.top + 1;
    const readable = visible && visible.bottom - visible.top >= first.height - 1 &&
      lead.contains(document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2));
    if (!lost && !readable) return;
    return {
      action: action.dataset.ueId, lost, labels: group.labels,
      heights: group.measurements.map(m => m.height),
      firstRowClippedPx: Math.round(shown.top - box.top),
      completeRows: items.filter(item => {
        const rect = item.getBoundingClientRect(), part = clip(item, rect);
        return part && part.bottom - part.top >= rect.height - 1 && part.right - part.left >= rect.width - 1;
      }).length,
    };
  }
}

// Resizing a loaded document preserves a previous scroll position. Load the
// unmodified preview twice on the narrow side before escalating a finding.
async function verifyOpening(
  client              , html        , output        , prefix        ,
  index        , low        , high        , a         , b         ,
) {
  const observe = '(' + openingRow.toString() + ')(' + sampleRows.toString() + ',' +
    visibleBounds.toString() + ',' + JSON.stringify(a.role) + ',' + index + ')';
  const load = async (width        , expected         ) => {
    await client.navigate('about:blank');
    await client.setViewport(width, 740);
    await client.setContent(html);
    const row = await client.evaluate                               (`(async()=>{
      await document.fonts.ready;
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      return innerWidth===${width} ? ${observe} : null;
    })()`);
    if (row && row.heights.length === expected.measurements.length &&
        row.heights.every((n,i) => n === expected.measurements[i] .height)) return row;
  };
  const narrow = await load(low, a);
  if (!narrow?.lost) return;
  const left = await client.screenshot({ format: 'png' });
  const wide = await load(high, b);
  if (!wide || wide.lost || wide.firstRowClippedPx > 1 || wide.action !== narrow.action ||
      JSON.stringify(narrow.labels) !== JSON.stringify(wide.labels)) return;
  const right = await client.screenshot({ format: 'png' });
  if (JSON.stringify(await load(low, a)) !== JSON.stringify(narrow)) return;
  const frames = [narrow, wide].map(({ completeRows, firstRowClippedPx }, i) => {
    const width = i ? high : low, bytes = i ? right : left;
    const file = 'studies/' + prefix + '-opening-' + width + '.png';
    writeFileSync(join(output, file), bytes);
    return { width, completeRows, firstRowClippedPx, file, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  return { action: narrow.action, frames };
}

// The bounded search may miss nonmonotone changes. Only a separately
// confirmed loss of opening context is actionable. Trials are diagnostics.
export async function widthStudy(
  client              ,
  board        ,
  html        ,
  output        ,
  width        ,
  trial=false,
) {
  const max = Math.min(480, Math.floor(width));
  if (max <= 320) return;
  const key = 'ag.width-study';
  await client.navigate('about:blank');
  try {
    await client.setViewport(320, 740);
    await client.setContent(html);
    await client.evaluate(`(async()=>{
  const style=document.createElement('style');style.textContent='*,*::before,*::after{transition:none!important;animation-play-state:paused!important}';document.head.append(style)
  await document.fonts.ready
  const scan=${sampleRows.toString()}
  const first=scan()
  window[Symbol.for('${key}')]=()=>{
   const groups=scan()
   return first.map(({items,labels,role})=>{
   const live=groups.find(s=>s.role===role&&s.items[0]===items[0])
   if(!live||live.items.length!==items.length||items.some((e,i)=>e!==live.items[i]||labels[i]!==live.labels[i]))return null
   return {role,measurements:live.measurements}
   })
  }
  return true
 })()`);
    const read = async (w        ) => {
      await client.setViewport(w, 740);
      return client.evaluate                    (
        `(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return innerWidth===${w}?window[Symbol.for('${key}')]():[]})()`,
      );
    };
    const first = await read(320);
    if (!first.length) return;
    const last = await read(max);
    const i = first.findIndex((a, j) => a && last[j] && jump(a, last[j] ));
    if (i < 0) return;
    let lo = 320,
      hi = max;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const current = (await read(mid))[i];
      if (!current) return;
      if (jump(current, last[i] )) lo = mid;
      else hi = mid;
    }
    const a = (await read(lo))[i];
    if (!a) return;
    const before = await client.screenshot({ format: 'png' });
    const b = (await read(hi))[i];
    if (!b) return;
    const change = jump(a, b);
    if (!change) return;
    const after = await client.screenshot({ format: 'png' });
    if (before.equals(after)) return;
    const repeat = (await read(lo))[i];
    if (JSON.stringify(a) !== JSON.stringify(repeat)) return;
    const prefix = board.replace(/[^a-zA-Z0-9_-]/g, '-');
    mkdirSync(join(output, 'studies'), { recursive: true });
    const frames = [a, b].map(({ measurements }, i) => {
      const w = i ? hi : lo,
        bytes = i ? after : before;
      const file = 'studies/' + prefix + '-width-' + w + '.png';
      writeFileSync(join(output, file), bytes);
      return {
        width: w,
        heights: measurements.map((r) => r.height),
        truncated: measurements.reduce((n, r) => n + r.truncated, 0),
        file,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    });
    const entry = await verifyOpening(client, html, output, prefix, i, lo, hi, a, b).catch(() => undefined);
    const fit=trial ? await tryRowFlow(client,html,output,prefix,change.role,lo,hi,max).catch(()=>undefined) : undefined;
    return { ...change, frames, ...(entry ? { entry } : {}), ...(fit ? { fit } : {}) };
  } finally {
    await client.navigate('about:blank');
  }
}
