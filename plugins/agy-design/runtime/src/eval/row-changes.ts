import { measureRows } from './row-layout.ts';
import { visibleBounds } from './geometry.ts';

// An observation belongs to a single browser document and viewport. Never
// use coordinates or labels as identity when a list is filtered or reordered.
export async function sampleRows(client: import('../export/cdp.ts').RawCdpClient) {
  return client.evaluate<ReturnType<typeof measureRows>>(
    '(' + measureRows.toString() + ')(' + visibleBounds.toString() + ')',
  );
}

export function rowChanges(
  before: ReturnType<typeof measureRows>,
  after: ReturnType<typeof measureRows>,
  boardId: string,
  image: string,
  scale?: number,
) {
  const index = (groups: typeof before) => {
    const rows = new Map<string, (typeof groups)[number]['rows'][number] | null>();
    for (const group of groups) {
      for (const row of group.rows) {
        if (!row.id) continue;
        const key = JSON.stringify([group.role, group.group, row.id]);
        rows.set(key, rows.has(key) ? null : row);
      }
    }
    return rows;
  };
  const old = index(before);
  const findings: import('./static-probes.ts').EvalFinding[] = [];
  for (const [key, current] of index(after)) {
    const prior = old.get(key);
    if (!prior || !current) continue;
    const changes: string[] = [];
    if (current.height > prior.height + 2 && current.lines > prior.lines)
      changes.push(prior.lines + ' to ' + current.lines + ' text lines, ' + prior.height + ' to ' + current.height + 'px high');
    if (prior.treatment !== current.treatment)
      changes.push(prior.treatment + ' to ' + current.treatment);
    if (!prior.shortTail && current.shortTail) changes.push('new short final fragment');
    if (!changes.length) continue;
    findings.push({
      id: 'ROW-STATE-CHANGE', boardId, ueId: current.id,
      severity: 'P2', layer: 3, category: 'layout',
      message: 'Repeated row changed in ' + image + (scale ? ' at 320px / ' + scale * 100 + '%' : '') +
        ' (' + changes.join(', ') + ').',
      fixHint: 'Check the new state against its siblings. Retain essential status and user copy. Move redundant metadata to accessible detail, keep equivalent actions recognizable and allow necessary wrapping.',
    });
    if (findings.length === 4) break;
  }
  return findings;
}
