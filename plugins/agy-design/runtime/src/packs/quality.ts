import { readFileSync } from 'node:fs';

let handbook: Record<string, { name: string; rows: Record<string, { title: string; goal: string; proof: string }> }> | undefined;

// Only the bundled handbook supplies prose. Scene packs may select fixed IDs.
// Catalog and routine editing calls never have to load the handbook.
function book(): NonNullable<typeof handbook> {
  return handbook ??= JSON.parse(readFileSync(new URL('./quality.json', import.meta.url), 'utf8'));
}

function select(ids: unknown) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length)
    throw Error('Choose one to three distinct design criteria.');
  return ids.map((id: unknown) => {
    if (typeof id !== 'string' || !/^[0-9]{2}\.[0-9]{2}$/.test(id))
      throw Error('Expected a criterion ID such as 04.01.');
    const entry = book()[id.slice(0, 2)]?.rows[id];
    if (!entry) throw Error('Unknown design criterion. Look up its chapter first.');
    return { id, ...entry };
  });
}

export function sceneFocus(focus: unknown, task: string) {
  if (focus === undefined || task === 'edit') return undefined;
  const key = task === 'recompose' ? 'create' : task;
  if (!focus || typeof focus !== 'object' || Array.isArray(focus)) throw Error('Invalid scene focus.');
  if (!Object.hasOwn(focus, key)) return undefined;
  return select((focus as Record<string, unknown>)[key]).map(r => r.id);
}

export function qualityNotes(request: unknown, focus?: string[]) {
  if (request === 'index')
    return Object.entries(book()).sort().map(([id, g]) => ({ id, name: g.name }));
  if (typeof request === 'string' && /^[0-9]{2}$/.test(request)) {
    const chapter = book()[request];
    if (!chapter) throw Error('Unknown design chapter.');
    return Object.entries(chapter.rows).map(([id, row]) => ({ id, title: row.title }));
  }
  if (request === 'scene' && !focus?.length)
    throw Error('No focus for this scene and task. Omit quality or choose specific criteria.');
  return select(request === 'scene' ? focus : request);
}
