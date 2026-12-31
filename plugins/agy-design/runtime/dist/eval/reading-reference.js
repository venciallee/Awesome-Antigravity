import { approvedRoot, readDependency } from '../storage/build-inputs.js';
import { inlineReference } from '../storage/html-patcher.js';

                                              
                                                             
                                                          

// Share the same bounded, approved reference snapshot across the two reviews.
export function sourceStyles(root        ) {
  const seen = new Map                                            ();
  return (board       ) => {
    if (board.hidden || board.status === 'archived' || board.zone === 'archive' || !board.file.endsWith('.html')) return;
    if (!seen.has(board.id)) {
      seen.set(board.id, undefined);
      try {
        const html = readDependency(approvedRoot(root, board), board.file);
        if (html) seen.set(board.id, inlineReference(html.toString()));
      } catch {
        // A missing optional reference cannot provide a sample.
      }
    }
    return seen.get(board.id);
  };
}

// Source declarations are suggestions. Only compare unambiguous, comparable
// paragraph samples. Never extrapolate a root size or average across platforms.
export function readingReferences(
  root        ,
  boards                  ,
  groups                      ,
  observed                                                                     ,
  source = sourceStyles(root),
) {
  if (!observed || !groups.length) return [];
  const byId = new Map(boards.map(b => [b.id,b]));
  const cache = new Map                  ();
  function samples(id        ) {
    const board = byId.get(id);
    if (!board || board.hidden || board.status === 'archived' || board.zone === 'archive') return [];
    const current = observed .get(id);
    if (current) return current.paragraphs ?? [];
    return source(board)?.reading?.filter(s=>s.kind==='paragraph') ?? [];
  }
  function pairs(id        ) {
    if (!cache.has(id)) {
      const keys = new Set        ();
      for (const {size,lineHeight} of samples(id)) {
        if (!size.endsWith('px') || lineHeight.endsWith('rem')) { keys.add('relative'); continue; }
        const font = parseFloat(size);
        const scale = lineHeight.endsWith('px') ? 1 : lineHeight.endsWith('%') ? font/100 : font;
        keys.add(font+'/'+Number((parseFloat(lineHeight)*scale).toFixed(1)));
      }
      cache.set(id,[...keys]);
    }
    return cache.get(id) ;
  }
  const result = [];
  for (const [id, styles] of observed) {
    const b = byId.get(id);
    if (!b || !styles.paragraphs?.length || b.zone === 'exploration' || b.hidden || b.status === 'archived') continue;
    const current = pairs(id);
    if (current.length !== 1 || current[0] === 'relative') continue;
    const refs = new Set        ();
    for (const group of groups) {
      if (!group.boardIds.includes(id) || group.references.includes(id)) continue;
      for (const ref of group.references)
        if (byId.get(ref)?.platform === b.platform && pairs(ref).length) refs.add(ref);
    }
    const prior = new Set([...refs].flatMap(pairs));
    const expected = [...prior][0];
    if (prior.size !== 1 || !expected || expected === 'relative' || expected === current[0]) continue;
    result.push({ boardId:id, platform:b.platform, current:current[0] , reference:expected, from:[...refs].slice(0,3) });
  }
  return result;
}

// Only surface a review question for repeated row actions. A reference's
// inline height is a design cue. It cannot establish the actual hit box.
export function rowActionReferences(
  boards                  ,
  directions                      ,
  source                                 ,
  layouts                                   ,
) {
  if (!layouts || !directions.length) return [];
  const byId = new Map(boards.map(b => [b.id,b]));
  const result = [];
  for (const [id, layout] of layouts) {
    const board = byId.get(id);
    if (!board || board.hidden || board.status==='archived' || board.zone==='archive' ||
        board.zone==='exploration' || !layout.rowGroups?.length) continue;
    const references = new Set(directions
      .filter(d=>d.boardIds.includes(id) && !d.references.includes(id))
      .flatMap(d=>d.references));
    for (const g of layout.rowGroups) {
      const actions = g.rows.filter(r=>r.treatment==='control' && r.actionHeight && r.fillHeight);
      if (actions.length<2) continue;
      const measured = new Map                 (), inline = new Map                 ();
      for (const ref of references) {
        const b = byId.get(ref);
        if (!b || b.platform!==board.platform || b.hidden || b.status==='archived' ||
            b.zone==='archive' || b.zone==='exploration') continue;
        const groups = layouts.get(ref)?.rowGroups;
        if (groups?.length) {
          const values = groups.filter(row=>row.role===g.role).flatMap(row=>row.rows)
            .flatMap(r=>r.treatment==='control' && r.fillHeight ? [r.fillHeight] : []);
          if (values.length) measured.set(ref,values);
        } else {
          const values = source(b)?.trailingButtons?.map(button=>parseFloat(button.height));
          if (values?.length) inline.set(ref,values);
        }
      }
      // A current same-role render is stronger evidence than an unscoped
      // source declaration. Never average conflicting samples.
      const samples = measured.size ? measured : inline;
      const heights = new Set([...samples.values()].flat());
      const [reference] = heights;
      if (heights.size!==1 || !reference) continue;
      const drift = actions.filter(r=>Math.abs(r.fillHeight -reference)>1);
      if (drift.length<2) continue;
      result.push({boardId:id,platform:board.platform,role:g.role,group:g.group,reference,
        basis:measured.size?'rendered':'inline',
        from:[...samples.keys()].slice(0,3), rows:drift.map(r=>({id:r.id,fill:r.fillHeight,box:r.actionHeight}))});
      if (result.length===16) return result;
    }
  }
  return result;
}
