import { isDeepStrictEqual } from 'node:util';
                                                                              

                                                                        

                                  
                
                              
                                     
                                      
                                 
 

                                 
                                                  
                                      
                             
 

const clean = (v         )              =>
  typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(v) && !Object.hasOwn(Object.prototype, v);

// Compare the ordered task on each board. Do not treat a reused board name,
// a different path through the product or a separate batch as a revision.
export function compareActionScope(before                 , now                ) {
  const { boardIds, boardUids } = before;
  if (boardIds.length !== now.boards.size || new Set(boardIds).size !== boardIds.length ||
      !boardIds.every(id => now.boards.has(id) &&
        (!boardUids || (Object.hasOwn(boardUids, id) && boardUids[id] === now.boards.get(id))))) return;
  if (!before.checks.length || before.checks.length !== now.checks.length ||
      !before.checks.every(s => clean(s.click) && now.boards.has(s.boardId))) return;
  const changed                                                                               = [];
  for (const boardId of boardIds) {
    const prev = before.checks.filter(s => s.boardId === boardId);
    const next = now.checks.filter(s => s.boardId === boardId);
    if (prev.length !== next.length) return;
    for (const [index, step] of prev.entries()) {
      const current = next[index] ;
      if (step.click !== current.click ||
          !isDeepStrictEqual(step.filter, current.filter) || !isDeepStrictEqual(step.edit, current.edit) ||
          !isDeepStrictEqual(step.resize, current.resize)) return;
      if (!isDeepStrictEqual(step, current)) {
        const nowAllowsScroll = current.expect.filter(e => e.reveal && step.expect.some(previous =>
          previous.ueId === e.ueId && !previous.reveal)).length;
        changed.push({boardId, click:step.click, step:index+1, ...(nowAllowsScroll ? {nowAllowsScroll} : {})});
      }
    }
  }
  const unseen = before.automatic.slice(0, 512).filter(item =>
    item && clean(item.click) && now.boards.has(item.boardId) && typeof item.passed === 'boolean' &&
    !now.steps.some(s => s.boardId === item.boardId && s.click === item.click));
  if (!changed.length && !unseen.length) return;
  // No old text, synthetic input or markup crosses the tool boundary.
  return {
    runId: before.runId,
    changed,
    missing: unseen.map(({boardId, click, passed}) => ({boardId, click, previouslyPassed: passed})),
  };
}

                                                                                 

// Carry unfinished targets, never the old inputs. The observed results and
// per-plan counts stay separate from the inventory used by a future replay.
export function carryTargets(observed            , differences                   ) {
  const pending = new Map                  ();
  for (const { missing } of differences) {
    for (const { boardId, click, previouslyPassed } of missing) {
      const key = JSON.stringify([boardId,click]);
      if (observed.some(t => t.boardId === boardId && t.click === click)) continue;
      if (!pending.has(key)) pending.set(key, { boardId, click, passed: previouslyPassed });
    }
  }
  return [...observed, ...pending.values()];
}
