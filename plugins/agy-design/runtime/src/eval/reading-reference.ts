import { approvedRoot, readDependency } from '../storage/build-inputs.ts';
import { inlineReference } from '../storage/html-patcher.ts';

// Source declarations are suggestions. Only compare unambiguous, comparable
// paragraph samples. Never extrapolate a root size or average across platforms.
export function readingReferences(
  root: string,
  boards: readonly import('../types.ts').BoardEntry[],
  groups: readonly import('../storage/direction.ts').Direction[],
  observed?: ReadonlyMap<string, import('./rendered-styles.ts').ObservedStyles>,
) {
  if (!observed || !groups.length) return [];
  const byId = new Map(boards.map(b => [b.id,b]));
  const cache = new Map<string, string[]>();
  function samples(id: string) {
    const board = byId.get(id);
    if (!board || board.hidden || board.status === 'archived' || board.zone === 'archive') return [];
    const current = observed!.get(id);
    if (current) return current.paragraphs ?? [];
    if (!board.file.endsWith('.html')) return [];
    try {
      const html = readDependency(approvedRoot(root,board),board.file);
      return html ? inlineReference(html.toString())?.reading?.filter(s=>s.kind==='paragraph') ?? [] : [];
    } catch {
      // An unavailable optional reference cannot provide a reading sample.
      return [];
    }
  }
  function pairs(id: string) {
    if (!cache.has(id)) {
      const keys = new Set<string>();
      for (const {size,lineHeight} of samples(id)) {
        if (!size.endsWith('px') || lineHeight.endsWith('rem')) { keys.add('relative'); continue; }
        const font = parseFloat(size);
        const scale = lineHeight.endsWith('px') ? 1 : lineHeight.endsWith('%') ? font/100 : font;
        keys.add(font+'/'+Number((parseFloat(lineHeight)*scale).toFixed(1)));
      }
      cache.set(id,[...keys]);
    }
    return cache.get(id)!;
  }
  const result = [];
  for (const [id, styles] of observed) {
    const b = byId.get(id);
    if (!b || !styles.paragraphs?.length || b.zone === 'exploration' || b.hidden || b.status === 'archived') continue;
    const current = pairs(id);
    if (current.length !== 1 || current[0] === 'relative') continue;
    const refs = new Set<string>();
    for (const group of groups) {
      if (!group.boardIds.includes(id) || group.references.includes(id)) continue;
      for (const ref of group.references)
        if (byId.get(ref)?.platform === b.platform && pairs(ref).length) refs.add(ref);
    }
    const prior = new Set([...refs].flatMap(pairs));
    const expected = [...prior][0];
    if (prior.size !== 1 || !expected || expected === 'relative' || expected === current[0]) continue;
    result.push({ boardId:id, platform:b.platform, current:current[0]!, reference:expected, from:[...refs].slice(0,3) });
  }
  return result;
}
