import { existsSync, readFileSync } from 'node:fs';
import { atomicWriteJson, readManifest, resolveDesignPath, sha256Hex, withBoardLock } from './topology.js';
import { readSystem, systemConflicts, tokenOrigin } from './design-system.js';
                                                  

                               
               
                    
                   
                                        
                             
                          
 

function validateEmphasis(input         , roles          )                 {
  if (!Array.isArray(input) || input.length > 12) throw Error('Use up to twelve emphasis entries.');
  const seen                 = [];
  for (const rule of input) {
    if (!rule || !roles.includes(rule.role) || !/^[A-Za-z0-9_.:-]{1,64}$/.test(rule.role) ||
        Object.keys(rule).some(key => !['role','platform','variant','fill','width','tone'].includes(key)) ||
        (rule.fill === undefined && rule.width === undefined) ||
        (rule.fill !== undefined && !['neutral','accent','clear'].includes(rule.fill)) ||
        (rule.tone !== undefined && (rule.fill !== 'neutral' || !['light','dark'].includes(rule.tone))) ||
        (rule.width !== undefined && !['compact','wide'].includes(rule.width)) ||
        (rule.platform !== undefined && !['web','android','ios'].includes(rule.platform)) ||
        (rule.variant !== undefined && (typeof rule.variant !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(rule.variant))))
      throw Error('Use a declared role with a fill or width and an optional platform or variant.');
    if (seen.some(r => r.role === rule.role && r.variant === rule.variant &&
        (!r.platform || !rule.platform || r.platform === rule.platform)))
      throw Error('Overlapping emphasis rules. Use one per role, variant and platform.');
    seen.push(rule);
  }
  return seen;
}

                            
                            
             
                                   
              
                     
                       
                     
                       
                           
                  
                     
                
                  
                  
                   
                                         
                                   
                          
             
                                                                                                         
      
    
 
                                                          
export function readDirections(root        )            {
  const p = resolveDesignPath(root, 'directions.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : { revision: 0, items: [] };
}

function strings(list         , max        , field        )           {
  if (list === undefined) return [];
  if (
    !Array.isArray(list) ||
    list.length > max ||
    list.some((s) => typeof s !== 'string' || !s.trim() || s.length > 200)
  )
    throw new Error(field + ' accepts at most ' + max + ' nonempty strings, each up to 200 characters.');
  return Array.from(new Set(list));
}

export function saveDirection(
  root        ,
  args                         ,
  comparison                          ,
) {
  return withBoardLock(root, 'directions', () => {
    const d = readDirections(root),
      m = readManifest(root);
    if (args.expectedRevision !== d.revision)
      throw new Error('Direction changed. Re-read design_get_manifest before editing.');
    const id = String(args.id ?? '');
    if (
      !/^[\w-]{1,80}$/.test(id) ||
      typeof args.cue !== 'string' ||
      !args.cue.trim() ||
      args.cue.length > 400
    )
      throw new Error('Provide a stable direction id and a short cue');
    const previous = d.items.find((row) => row.id === id);
    const status = args.status === 'chosen' ? 'chosen' : 'provisional';
    if ((status === 'chosen' || previous?.status === 'chosen') && args.userSelected !== true)
      throw new Error('A user selection is required to lock or change a chosen direction');
    const references = strings(args.references ?? previous?.references, 12, 'references');
    const capture =
      comparison ??
      (JSON.stringify(references) === JSON.stringify(previous?.references)
        ? previous?.comparison
        : undefined);
    const roles = strings(args.roles ?? previous?.roles, 32, 'roles');
    const emphasis = validateEmphasis(args.emphasis ?? previous?.emphasis ?? [], roles);
    const item            = {
      id,
      status,
      ...(capture ? { comparison: capture } : {}),
      cue: args.cue,
      preserve: strings(args.preserve ?? previous?.preserve, 12, 'preserve'),
      variations: strings(args.variations ?? previous?.variations, 12, 'variations'),
      boardIds: strings(args.boardIds ?? previous?.boardIds, 128, 'boardIds'),
      references,
      roles,
      ...(emphasis.length ? { emphasis } : {}),
      profiles: strings(args.profiles ?? previous?.profiles, 12, 'profiles'),
      ...(args.theme === 'light' || args.theme === 'dark'
        ? { theme: args.theme }
        : args.theme === undefined && previous?.theme
          ? { theme: previous.theme }
          : {}),
    };
    for (const ref of item.references)
      if (!Object.hasOwn(m.boards, ref)) throw new Error('Unknown board ' + ref + ' in references. Use the existing selected candidate.');
    for (const id of item.boardIds)
      if (!Object.hasOwn(m.boards, id)) throw new Error('Unknown board ' + id + ' in boardIds. Create the delivery drafts before scoping comparisons to their IDs. Keep the existing candidate in references.');
    const next = { revision: d.revision + 1, items: [...d.items.filter((row) => row.id !== id), item] };
    if (next.items.length > 128) throw new Error('Too many active directions');
    if (!args.previewOnly) atomicWriteJson(resolveDesignPath(root, 'directions.json'), next);
    return { revision: next.revision, item, previewOnly: Boolean(args.previewOnly) };
  });
}

export function designContext(root        , m                , boardId         , kind          ) {
  const d = readDirections(root),
    system = readSystem(root);
  const relevant = d.items.filter((t) => !boardId || !t.boardIds.length || t.boardIds.includes(boardId));
  const scope = boardId ? m.boards[boardId] : undefined;
  const hasProduct = Object.values(m.boards).some(
    (b) => b.status !== 'archived' && b.zone !== 'exploration' && !b.hidden,
  );
  const task =
    kind === 'import' || kind === 'extend' || kind === 'create' || kind === 'edit' || kind === 'recompose'
      ? kind
      : boardId
        ? 'edit'
        : hasProduct
          ? 'extend'
          : 'create';
  const goal = {
    create:
      'Identify the open decision. Compare at the fidelity it needs. Establish a recognizable cue before extending a direction.',
    recompose: 'Keep the reference system and task. Render two reading paths on copies, inspect the same content at use size and replay the original checks before adopting a change.',
    edit: 'Change only the requested instance. Inspect shared consumers and keep existing choices.',
    extend:
      'Inherit established roles, object identity and language. Let composition adapt to the new action.',
    import: 'Resolve internal targets and state unsupported behaviors before claiming parity.',
  }[task];
  const colors = [
    ...(system.project?.css ?? system.code?.css ?? '').matchAll(/(--[\w-]+):\s*(#[\da-fA-F]{6})\s*;/g),
  ]
    .slice(0, 14)
    .map((x) => [x[1], x[2]]);
  return {
    task,
    goal,
    revision: d.revision,
    decisions: relevant.slice(-8),
    omitted: Math.max(0, relevant.length - 8),
    system: {
      tokenOrigin: tokenOrigin(root, system),
      sources: Object.keys(system),
      conflicts: systemConflicts(system).slice(0, 12),
      sample: colors,
    },
    activePacks: m.activePacks,
    scope: scope
      ? {
          id: boardId,
          uid: scope.uid,
          page: scope.pageId,
          status: scope.status,
          approval: scope.approvedBuild ?? (scope.status === 'approved' ? 'legacy-unverified' : undefined),
          neighbors: [
            ...new Set(
              Object.values(m.edges).flatMap((e) =>
                e.sourceBoardId === boardId
                  ? e.branches.map((b) => b.targetBoardId)
                  : e.branches.some((b) => b.targetBoardId === boardId)
                    ? [e.sourceBoardId]
                    : [],
              ),
            ),
          ],
        }
      : undefined,
  };
}

export function decisionHash(root        , boardIds          ) {
  return sha256Hex(
    JSON.stringify(
      readDirections(root).items.filter(
        (d) => !d.boardIds.length || d.boardIds.some((id) => boardIds.includes(id)),
      ),
    ),
  );
}
