                                                     
import { visibleBounds } from './geometry.js';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

                              
               
                   
                  
                 
                         
                        
 
                            
                        
                       
                                             
 

                             
                   
                 
                              
 

// Serialized for a disposable browser document. Never return the text, selectors,
// fields or item identities. Do not use class names or language to infer a summary.
export function measureList(bounds                      , compact = false, trialLabels = false) {
  const body = document.body;
  const rendered = (el         ) =>
    !el.closest('[hidden],[aria-hidden="true"],[inert]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0;
  const controls =
    'button,a,input,select,textarea,video,audio,summary,label,[tabindex],[data-action],[data-flow-to],[onclick],[contenteditable],[role],[aria-live],[aria-controls],[aria-expanded]';
  const candidates = body.querySelectorAll('li,tr,[role=listitem],[role=row],[role=option],[data-action]');
  if (candidates.length < 3 || candidates.length > 512) return null;
  const groups = new Map                                 ();
  for (const el of candidates) {
    if (
      !rendered(el) ||
      el.matches('[role=tab],[role=radio],[role=switch],tr:has(th:only-child)') ||
      el.closest('nav,header,footer,[role=tablist],[role=toolbar],[role=radiogroup],[role=menu],thead')
    )
      continue;
    const scope = el.closest('dialog,[role=dialog],main,[role=main],[data-mobile-layout]') ?? body;
    const action = el.getAttribute('data-action');
    const owner = action ? scope : el.parentElement;
    if (!owner) continue;
    const rows = groups.get(owner) ?? new Map                   (),
      key = action ? 'action:' + action : 'list';
    const r = el.getBoundingClientRect(),
      container = scope.getBoundingClientRect();
    if (r.width < Math.min(160, container.width * 0.45) || r.height < 24 || r.height > innerHeight * 0.45)
      continue;
    const items = rows.get(key) ?? [];
    items.push(el);
    rows.set(key, items);
    groups.set(owner, rows);
  }
  let clip = bounds(innerWidth, innerHeight);
  const hits = (el         ) => {
    const rect = el.getBoundingClientRect(),
      box = clip(el, rect);
    if (!box) return 0;
    const y = (box.top + box.bottom) / 2,
      x = (box.left + box.right) / 2;
    if (!el.contains(document.elementFromPoint(x, y))) return 0;
    if (
      box.bottom - box.top < rect.height - 1 ||
      box.right - box.left < rect.width - 1 ||
      ![box.top + 2, box.bottom - 2].every((v) => el.contains(document.elementFromPoint(x, v)))
    )
      return 1;
    return 2;
  };
  const sets = Array.from(groups.values())
    .flatMap((m) => Array.from(m.values()))
    .filter((rows) => rows.length >= 3 && rows.length <= 128);
  sets.sort((a, b) => b.length - a.length);
  for (const rows of sets.slice(0, 12)) {
    const first = rows[0] ;
    if (
      !hits(first) ||
      rows.some(
        (r, i) => i > 0 && r.getBoundingClientRect().top < rows[i - 1] .getBoundingClientRect().bottom - 1,
      )
    )
      continue;
    if (trialLabels) {
      // Try removing just the fill of repeated text chips, leaving icons,
      // controls, copy, padding, border geometry and the original board intact.
      const complete = rows.filter((row) => hits(row) === 2);
      if (complete.length < 3) continue;
      const tags                = [];
      for (const row of complete) {
        const leaves = row.querySelectorAll             ('span,small,b,strong,em,mark');
        if (leaves.length > 64) continue;
        const r = row.getBoundingClientRect();
        const tag = Array.from(leaves).find((el) => {
          const value = el.textContent?.trim();
          const owner = el.closest(controls);
          if (
            !value ||
            value.length > 32 ||
            el.childElementCount ||
            (owner && owner !== row && row.contains(owner)) ||
            !rendered(el) ||
            hits(el) !== 2
          )
            return false;
          const css = getComputedStyle(el),
            b = el.getBoundingClientRect();
          return (
            b.width < r.width * 0.52 &&
            b.height < r.height * 0.8 &&
            b.top >= r.top - 1 &&
            b.bottom <= r.bottom + 1 &&
            css.backgroundImage === 'none' &&
            css.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            parseFloat(css.borderTopLeftRadius) > 0 &&
            parseFloat(css.paddingLeft) > 0 &&
            getComputedStyle(el, '::before').content === 'none' &&
            getComputedStyle(el, '::after').content === 'none'
          );
        });
        if (tag) tags.push(tag);
      }
      if (tags.length < 3 || tags.length * 2 < complete.length) continue;
      if (compact) {
        const rects = tags.map((tag) => tag.getBoundingClientRect());
        const copy = body.innerText;
        for (const tag of tags) {
          tag.style.setProperty('transition', 'none', 'important');
          tag.style.setProperty('background-color', 'transparent', 'important');
        }
        if (
          body.innerText !== copy ||
          tags.some((tag, i) => {
            const a = rects[i] ,
              b = tag.getBoundingClientRect();
            return (
              a.x !== b.x ||
              a.y !== b.y ||
              a.width !== b.width ||
              a.height !== b.height ||
              getComputedStyle(tag).backgroundColor !== 'rgba(0, 0, 0, 0)'
            );
          })
        )
          return null;
      }
      return { labels: tags.length, complete: complete.length };
    }
    const scope = first.closest('dialog,[role=dialog],main,[role=main],[data-mobile-layout]') ?? body;
    const normalize = (s        ) => s.replace(/\s+/g, ' ').trim();
    const labels = new Map                     ();
    for (const [i, row] of rows.entries()) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(), j = 0; n && j++ < 48; n = walker.nextNode()) {
        const s = normalize(n.nodeValue ?? '');
        if (!s || s.length > 64 || s.length < 2 || !rendered(n.parentElement )) continue;
        const ids = labels.get(s) ?? new Set        ();
        ids.add(i);
        labels.set(s, ids);
      }
    }
    if (labels.size < 3) continue;
    let summary                         ,
      summaryMatches = 0,
      summaryHeight = 0;
    const firstTop = first.getBoundingClientRect().top;
    const blocks = scope.querySelectorAll             ('div,section,aside,p,ul,ol,dl');
    if (blocks.length > 1200) continue;
    for (const block of blocks) {
      if (
        block.childElementCount < 3 ||
        block.childElementCount > 12 ||
        block.contains(first) ||
        (block.closest(controls) && block.closest(controls) !== scope) ||
        block.matches(controls) ||
        block.querySelector(controls + ',img,svg,canvas,picture,iframe,h1,h2,h3,h4,h5,h6,form,table') ||
        !rendered(block) ||
        hits(block) !== 2
      )
        continue;
      const rect = block.getBoundingClientRect();
      if (rect.bottom > firstTop + 1 || firstTop - rect.bottom > 150 || rect.height > innerHeight * 0.2)
        continue;
      const parts = Array.from(block.children);
      if (
        parts.some((p) => p.childElementCount || !rendered(p) || hits(p) !== 2) ||
        Array.from(block.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim())
      )
        continue;
      if (
        [block, ...parts].some((p) =>
          ['::before', '::after'].some((pseudo) => {
            const content = getComputedStyle(p, pseudo).content;
            return content && !['none', 'normal', '""', "''"].includes(content);
          }),
        )
      )
        continue;
      const words = parts.map((p) => normalize(p.textContent ?? ''));
      if (new Set(words).size !== parts.length || !words.every((s) => labels.get(s)?.size === 1)) continue;
      const indices = new Set(words.map((s) => [...labels.get(s) ][0]));
      if (indices.size !== words.length) continue;
      summary = block;
      summaryMatches = words.length;
      summaryHeight = Math.round(rect.height);
      break;
    }
    if (!summary) continue;
    if (compact) {
      summary.style.setProperty('display', 'none', 'important');
      clip = bounds(innerWidth, innerHeight);
    }
    const levels = rows.map(hits);
    return {
      rows: rows.length,
      complete: levels.filter((v) => v === 2).length,
      partial: levels.filter((v) => v === 1).length,
      firstY: Math.round(first.getBoundingClientRect().top),
      summaryMatches,
      summaryHeight,
    };
  }
  return null;
}

// The trial runs in a fresh, network-isolated page before interaction tests.
// These files are explicitly separate from the delivery shots and approval evidence.
export async function listStudy(
  client              ,
  id        ,
  html        ,
  output        ,
)                                              {
  const run = (compact         , labels = false) =>
    client.evaluate                                (
      '(' + measureList.toString() + ')(' + visibleBounds.toString() + ',' + compact + ',' + labels + ')',
    );
  // Avoid replaying unrelated controllers. The live audit document can
  // contain dynamically populated rows, but its font and scroll position
  // may have changed. Measure only a fresh interactive document.
  const possible = await client.evaluate         (`(()=>{
    const rows=document.querySelectorAll('li,tr,[role=listitem],[role=row],[role=option],[data-action]');
    if (rows.length<3 || rows.length>512) return false;
    const seen=new Map();
    for (const row of rows) {
      const key=row.getAttribute('data-action') || row.parentElement;
      const count=(seen.get(key)||0)+1;
      if(count>=3) return true;
      seen.set(key,count);
    }
    return false;
  })()`);
  if (!possible) return;
  await client.navigate('about:blank');
  try {
    await client.setContent(html);
    const original = (await run(false)) ?? (await run(false, true));
    if (!original) return;
    const before = await client.screenshot({ format: 'png' });
    const compact = await run(true, original.labels !== undefined);
    if (!compact) return;
    if (original.labels !== undefined) {
      if (compact.labels !== original.labels || compact.complete !== original.complete) return;
    } else if (
      compact.labels !== undefined ||
      compact.rows !== original.rows ||
      compact.summaryMatches !== original.summaryMatches ||
      compact.firstY >= original.firstY - 2 ||
      compact.complete < original.complete
    )
      return;
    const after = await client.screenshot({ format: 'png' });
    if (before.equals(after)) return;
    mkdirSync(join(output, 'studies'), { recursive: true });
    const images = [before, after].map((bytes, i) => {
      const file =
        'studies/' +
        id.replace(/[^a-zA-Z0-9_-]/g, '-') +
        (i ? (original.labels !== undefined ? '-plain.png' : '-compact.png') : '-original.png');
      writeFileSync(join(output, file), bytes);
      return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    if (original.labels !== undefined)
      return { labels: original.labels, complete: original.complete, images };
    if (compact.labels === undefined) return { original, compact, images };
  } finally {
    await client.navigate('about:blank');
  }
}
