                                                                      
                                              
                                                      

// Runs in the measured document. Keep geometry and roles, never extract the copy.
export function readComposition(
  area                  ,
  bounds                      ,
  measureRows                                               ,
  actionSpacing                                                     ,
) {
  const w = innerWidth,
    h = innerHeight;
  const visible = (el         ) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const anchors                                                                          = [];
  const cropped           = [];
  const splitLabels = new Set        ();
  const clippedTitles                                      = [];
  const stranded                                      = [];
  const cropTargets = new Set        ();
  const crop = document.querySelector             ('[data-preview-crop]')?.dataset.previewCrop;
  const ratio = crop?.match(/^(\d{1,4}):(\d{1,4})$/);
  const r = ratio && Number(ratio[1]) && Number(ratio[2]) ? Number(ratio[1]) / Number(ratio[2]) : 0;
  const dx = r ? Math.max(0, (w - h * r) / 2) : 0,
    dy = r ? Math.max(0, (h - w / r) / 2) : 0;
  const nodes = document.querySelectorAll             ('[data-composition],[data-crop-safe]');
  for (const el of Array.from(nodes).slice(0, 128)) {
    if (!visible(el)) continue;
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const role = el.dataset.composition || '';
    if (el.hasAttribute('data-crop-safe'))
      cropTargets.add((el.dataset.ueId || role || el.localName).slice(0, 80));
    if (/^[a-z][a-z0-9-]{0,39}$/.test(role))
      anchors.push({ role, x: b.x / w, y: b.y / h, width: b.width / w, height: b.height / h });
    if (
      el.hasAttribute('data-crop-safe') &&
      r &&
      (b.left < dx - 1 || b.right > w - dx + 1 || b.top < dy - 1 || b.bottom > h - dy + 1)
    )
      cropped.push((el.dataset.ueId || role || el.localName).slice(0, 80));
  }
  // Estimate the fraction covered by text lines and controls, independently of
  // art and section backgrounds. Adjacent equal rows must not be counted twice.
  const clip = bounds(w, h);
  const occupied           = [];
  const mark = (el         , b         , text = false) => {
    const visibleBox = clip(el, b, text);
    if (visibleBox) occupied.push(visibleBox);
  };
  const all = document.body.querySelectorAll('*');
  for (const el of Array.from(all).slice(0, 2200)) {
    if (!(el instanceof HTMLElement) || !visible(el) || el.matches('style,script,noscript')) continue;
    const b = el.getBoundingClientRect();
    if (b.width === 0 || b.height === 0 || b.bottom <= 0 || b.top >= h || b.right <= 0 || b.left >= w)
      continue;
    // Native text fields can scroll while editing. When the value itself
    // acts as the heading, check what is legible before focus. Record only
    // geometry, never a value, placeholder, or accessible name.
    if (
      clippedTitles.length < 6 &&
      el instanceof HTMLInputElement &&
      el.type === 'text' &&
      el !== document.activeElement &&
      el.defaultValue &&
      el.value === el.defaultValue &&
      !el.closest('[aria-hidden=true],[inert]') &&
      el.scrollWidth > el.clientWidth + 2
    ) {
      const css = getComputedStyle(el);
      if (
        css.textOverflow !== 'ellipsis' &&
        (el.matches('[data-composition=title],[data-design-role=title]') ||
          (parseFloat(css.fontSize) >= 18 && parseInt(css.fontWeight, 10) >= 600))
      ) {
        clippedTitles.push({
          field: (el.dataset.ueId || 'input').slice(0, 96),
          excess: el.scrollWidth - el.clientWidth,
        });
      }
    }
    // A short final option stranded on a separate line makes the same
    // decision look like two groups. Check rendered rows, not label length.
    if (
      stranded.length < 6 &&
      el.matches('[role=radiogroup],[role=tablist],[role=group]') &&
      el.childElementCount >= 4 &&
      el.childElementCount <= 16
    ) {
      const choices = Array.from(el.children).filter(
        (c) => c.matches('[role=radio],[role=tab],button[aria-pressed]') && visible(c),
      );
      const boxes = choices
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .sort((a, b) => a.top - b.top);
      if (
        boxes.length >= 4 &&
        boxes.every((q) => q.top >= 0 && q.bottom <= h && q.left >= 0 && q.right <= w)
      ) {
        const lines              = [];
        for (const box of boxes) {
          const last = lines.at(-1);
          if (last && box.top < last[0] .bottom - 1) last.push(box);
          else lines.push([box]);
        }
        const tail = lines.at(-1) ;
        if (tail.length === 1 && tail[0] .width < b.width / 2 && (lines.at(-2)?.length ?? 0) >= 3) {
          stranded.push({
            group: (el.dataset.ueId || el.getAttribute('role') ).slice(0, 96),
            rows: lines.map((l) => l.length),
          });
        }
      }
    }
    if (el.matches('button,input,select,textarea,[role=button]')) mark(el, b);
    else
      for (const n of el.childNodes) {
        if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
        const line = document.createRange();
        line.selectNodeContents(n);
        for (const rect of line.getClientRects()) mark(el, rect, true);
        // Look at the painted characters around a short metadata separator.
        // A literal in the markup alone says nothing about where it wrapped.
        const value = n.textContent;
        if (value.length > 160 || el.closest('pre,code,textarea,[aria-hidden=true]') || !/[·•|]/.test(value))
          continue;
        for (const m of value.matchAll(/\s([·•|])\s+(?=\S)/g)) {
          const start = m.index + 1,
            next = m.index + m[0].length;
          if (!value.slice(0, start).trim() && !n.previousSibling?.textContent?.trim()) continue;
          line.setStart(n, start);
          line.setEnd(n, start + 1);
          const separator = line.getBoundingClientRect();
          line.setStart(n, next);
          line.setEnd(n, next + 1);
          const after = line.getBoundingClientRect();
          if (separator.width && after.width && after.top >= separator.bottom - 1 && after.top < h) {
            splitLabels.add(
              (el.closest             ('[data-ue-id]')?.dataset.ueId || el.localName).slice(0, 96),
            );
          }
        }
      }
  }
  const rowGroups = measureRows?.(bounds);
  const spacing = actionSpacing?.(bounds);
  return {
    ...(spacing && (spacing.groups.length || spacing.tails.length) ? { actionSpacing: spacing } : {}),
    ...(rowGroups?.length ? { rowGroups } : {}),
    anchors,
    crop: r ? crop : undefined,
    invalidCrop: crop !== undefined && !r,
    cropped,
    cropTargets: [...cropTargets],
    clippedTitles,
    splitLabels: [...splitLabels].slice(0, 8),
    stranded,
    textAndControlsPct: Math.round((100 * area(occupied)) / (w * h)),
    truncated: nodes.length > 128 || all.length > 2200,
  };
}
                                                                
                                                                                                                                 
                                               
                                                  
                                                                              
                                                                                    
                                                                                 
                                                    
                     
                                                                                                 
  

// Geometry describes an arrangement. The author still has to judge the images.
export function compareStudies(
  boards              , frames                         , shots                       ,
) {
  const rendered=boards.filter(b=>Object.hasOwn(shots,b.id));
  const studies=rendered.filter(b=>b.zone==='exploration');
  // A first working draft may be compared with a single alternative later.
  // Avoid treating unrelated delivery boards as alternate concepts.
  const candidates=boards.length===2 && studies.length===1 &&
    rendered.some(b=>b.zone==='canonical' && b.status==='draft') ? rendered : studies.slice(0,6);
  const comparisons=[];
                                               
  const unique=(id       )=>{
    const frame=frames.get(id), roles=new Map               ();
    if (!frame || frame.truncated || frame.anchors.length>24) return roles;
    for (const a of frame.anchors) {
      if (frame.anchors.filter(b=>b.role===a.role).length!==1 ||
          a.width<=0 || a.height<=0 || a.x>=1 || a.y>=1 || a.x+a.width<=0 || a.y+a.height<=0) continue;
      roles.set(a.role,a);
    }
    return roles;
  };
  const relation=(a       ,b       )=>{
    const dx=b.x+b.width/2-a.x-a.width/2,dy=b.y+b.height/2-a.y-a.height/2;
    if (Math.max(Math.abs(dx),Math.abs(dy))<.08) return 'centered';
    if (Math.abs(dx)>Math.abs(dy)*1.35) return dx>0?'right':'left';
    if (Math.abs(dy)>Math.abs(dx)*1.35) return dy>0?'below':'above';
    return (dy>0?'below-':'above-')+(dx>0?'right':'left');
  };
  for (const [i,a] of candidates.entries()) for (const b of candidates.slice(i+1)) {
    if (a.platform!==b.platform || a.w!==b.w || a.h!==b.h) continue;
    const left=unique(a.id),right=unique(b.id);
    const shared=[...left.keys()].filter(k=>right.has(k)).sort();
    const changes=[];
    for (const [n,key] of shared.entries()) for (const other of shared.slice(n+1)) {
      const from=relation(left.get(key) ,left.get(other) );
      const to=relation(right.get(key) ,right.get(other) );
      if (from===to) continue;
      // Crossing a sector boundary by a pixel is insufficient evidence.
      const vector=(roles            )=>{
        const p=roles.get(key) ,q=roles.get(other) ;
        return [q.x+q.width/2-p.x-p.width/2,q.y+q.height/2-p.y-p.height/2]         ;
      };
      const [ax,ay]=vector(left),[bx,by]=vector(right);
      if (Math.max(Math.abs(ax-bx),Math.abs(ay-by))>=.08)
        changes.push({relativeTo:key,role:other,from,to});
    }
    const rescaled=shared.filter(key=>{
      const p=left.get(key) ,q=right.get(key) ;
      return Math.abs(Math.log2(p.width*p.height/(q.width*q.height)))>=1;
    });
    comparisons.push({boards:[a.id,b.id],shared,changes:changes.slice(0,6),rescaled,
      status:shared.length<3?'insufficient':changes.length?'rearranged':rescaled.length?'rescaled':'similar'});
  }
  return comparisons;
}

export function compositionFindings(
  boards              ,
  current                          ,
  prior                              ,
) {
  const findings                = [];
  const add = (
    boardId        ,
    id        ,
    message        ,
    fixHint        ,
    severity              = 'P2',
    ueId         ,
  ) =>
    findings.push({
      boardId,
      id,
      ...(ueId ? { ueId } : {}),
      message,
      fixHint,
      category: 'layout',
      severity,
      layer: 1,
    });
  const unique = (s             ) =>
    new Map(
      s.anchors
        .filter((a) => s.anchors.filter((b) => a.role === b.role).length === 1)
        .map((a) => [a.role, a]),
    );
  const candidates = boards.filter((b) => b.zone === 'exploration');
  for (const board of boards) {
    const s = current.get(board.id);
    if (!s) continue;
    for (const group of s.stranded ?? []) {
      add(
        board.id,
        'COMPOSITION-CHOICES',
        'A short final choice wraps alone in ' + group.group + ' (rows ' + group.rows.join(' + ') + ').',
        'Compare balanced tracks or a compact selector at the same text size. Keep every choice reachable.',
        'P2',
        group.group,
      );
    }
    for (const item of s.clippedTitles ?? []) {
      add(
        board.id,
        'TYPE-EDITABLE-TITLE',
        'Prominent single-line text extends ' + item.excess + 'px beyond the field before editing.',
        'Check the visible ending at use size. Reclaim width, move metadata, or show the full title in reading mode. Preserve the value and editing behavior.',
        'P2',
        item.field,
      );
    }
    if (s.splitLabels?.length)
      add(
        board.id,
        'TYPE-SPLIT-LABEL',
        'A separator was left at the line end in ' + s.splitLabels.join(', ') + '.',
        'Inspect the narrowest line. Put related values together, shorten redundant labels or give each value its own line without a separator.',
      );
    if (s.crop && !s.cropTargets?.length)
      add(
        board.id,
        'CROP-UNVERIFIED',
        'No visible crop-safe detail was marked.',
        'Mark the identifying text or detail and visually inspect the crop.',
      );
    if (s.invalidCrop || s.cropped.length)
      add(
        board.id,
        'CROP-BOUNDARY',
        s.invalidCrop
          ? 'Invalid preview crop.'
          : 'Outside ' + s.crop + ' center crop: ' + s.cropped.slice(0, 8).join(', '),
        'Recompose at the target aspect ratio. Protect marked text and identifying features.',
        'P1',
      );
    const before = prior?.[board.id];
    if (
      before?.crop &&
      (before.crop !== s.crop || before.cropTargets?.some((id) => !s.cropTargets?.includes(id)))
    )
      add(
        board.id,
        'CROP-REMOVED',
        'The requested crop changed during revision.',
        'Review both formats with the original crop.',
        'P1',
      );
    const a = unique(s);
    if (before && !before.truncated && !s.truncated) {
      const lost = [...unique(before).keys()].filter((k) => !a.has(k));
      if (lost.length)
        add(
          board.id,
          'COMPOSITION-CHANGED',
          'Previously distinct landmarks need review: ' + lost.join(', '),
          'Compare the original cue and current task. Retain any intentional changes explicitly.',
        );
    }
    if (board.zone !== 'exploration' || a.size < 2 || s.truncated) continue;
    for (const other of candidates.slice(0, candidates.indexOf(board))) {
      if (other.w !== board.w || other.h !== board.h || other.platform !== board.platform) continue;
      const t = current.get(other.id);
      if (!t || t.truncated) continue;
      const b = unique(t);
      if (a.size !== b.size) continue;
      if (
        [...a].every(([key, p]) => {
          const q = b.get(key);
          return (
            q &&
            Math.max(
              Math.abs(p.x - q.x),
              Math.abs(p.y - q.y),
              Math.abs(p.width - q.width),
              Math.abs(p.height - q.height),
            ) <= 0.035
          );
        })
      ) {
        add(
          board.id,
          'COMPOSITION-SIMILAR',
          'Landmark geometry closely matches ' + other.id + '.',
          'Check the two renders for different reading paths. Color or texture alone does not demonstrate a second arrangement.',
        );
        break;
      }
    }
  }
  return findings;
}

// A direction can outlive its candidate probe. Keep the original relationships
// through promotion, while allowing deliberate reflow at other aspect ratios.
export function compareDirectionLayouts(
  groups                                                        ,
  boards                       ,
  current                          ,
) {
  const findings                = [];
  const comparisons   
                    
                      
                      
                      
                      
                    
                    
      = [];
  const unique = (anchors                        ) =>
    new Map(
      anchors.filter((a) => anchors.filter((b) => b.role === a.role).length === 1).map((a) => [a.role, a]),
    );
  for (const g of groups) {
    const sources = Object.entries(g.comparison?.compositions ?? {});
    if (!sources.length) continue;
    for (const board of boards) {
      if (board.zone === 'exploration' || (g.boardIds.length && !g.boardIds.includes(board.id))) continue;
      const actual = current.get(board.id);
      if (!actual || actual.truncated) continue;
      for (const [reference, base] of sources) {
        if (g.references.includes(board.id) && reference !== board.id) continue;
        const prev = unique(base.anchors),
          now = unique(actual.anchors);
        if (prev.size < 2) continue;
        const reflow = Math.abs(board.w / board.h / (base.width / base.height) - 1) > 0.1;
        const matched           = [],
          missing           = [],
          moved           = [];
        for (const [role, p] of prev) {
          const q = now.get(role);
          if (!q) {
            missing.push(role);
            continue;
          }
          matched.push(role);
          const shift = Math.max(
            Math.abs(p.x + p.width / 2 - q.x - q.width / 2),
            Math.abs(p.y + p.height / 2 - q.y - q.height / 2),
          );
          const size = (p.width * p.height) / (q.width * q.height);
          if (!reflow && (shift > 0.18 || size > 2 || size < 0.5)) moved.push(role);
        }
        if (!g.boardIds.length && !g.references.includes(board.id) && matched.length < 2) continue;
        comparisons.push({ boardId: board.id, reference, direction: g.id, matched, missing, moved, reflow });
        if (missing.length || moved.length)
          findings.push({
            id: 'COMPOSITION-REFERENCE',
            boardId: board.id,
            layer: 1,
            category: 'continuity',
            severity: 'P2',
            message:
              'Review against ' +
              reference +
              ' in ' +
              g.id +
              '. Missing or ambiguous landmarks: ' +
              (missing.join(', ') || 'none') +
              '. Large shifts in position or area: ' +
              (moved.join(', ') || 'none') +
              '.',
            fixHint:
              'Compare the chosen and current renders. Restore the identifying relationship or explain the task constraint behind a deliberate change.',
          });
      }
    }
  }
  return { findings, comparisons };
}
