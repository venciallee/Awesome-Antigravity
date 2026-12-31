import {tryRowFlow} from './row-flow.js';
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

// A descriptive diagnostic only. The bounded search can miss nonmonotone
// changes. Do not change the saved layout, score, or screenshot inventory.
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
    const fit=trial ? await tryRowFlow(client,html,output,prefix,change.role,lo,hi,max).catch(()=>undefined) : undefined;
    return { ...change, frames,...(fit?{fit}:{}) };
  } finally {
    await client.navigate('about:blank');
  }
}
