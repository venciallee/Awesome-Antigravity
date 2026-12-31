import type { RawCdpClient } from '../export/cdp.ts';
import { visibleBounds } from './geometry.ts';
import type { EvalFinding } from './static-probes.ts';

// Shared with the cross-board comparison. Values with distinct scopes need
// not agree. A revision can change between frames without causing a warning.
export function factIdentity(el: HTMLElement) {
  const scope = (key: string) => el.closest('[data-' + key + ']')?.getAttribute('data-' + key) || '';
  const entity = scope('entity');
  if (!el.dataset.fact || !entity) return '';
  return JSON.stringify([
    entity,
    el.dataset.fact,
    scope('revision'),
    scope('filter'),
    scope('unit'),
    scope('locale'),
  ]);
}

// Runs in the preview. A disabled count on an inert background can still be
// legible. Compare rendered copies only within this frame, never persist values.
function compareCopies(identity: typeof factIdentity, bounds: typeof visibleBounds) {
  const seen = new Map<string, { value: string; id: string }>();
  const root = document.getElementById('ag-preview-root');
  if (!root) return;
  const nodes = root.querySelectorAll<HTMLElement>('[data-fact]');
  if (nodes.length < 2) return;
  const clip = bounds(innerWidth, innerHeight);
  for (const el of Array.from(nodes).slice(0, 512)) {
    const key = identity(el);
    if (!key || !clip(el, el.getBoundingClientRect(), true)) continue;
    const value = el.innerText?.trim().replace(/\s+/g, ' ');
    if (!value || value.length > 256) continue;
    const id = el.closest<HTMLElement>('[data-ue-id]')?.dataset.ueId?.slice(0, 128) || '';
    const prior = seen.get(key);
    if (prior && prior.value !== value) return { first: prior.id, second: id };
    seen.set(key, { value, id });
  }
}

export async function frameFinding(
  client: RawCdpClient,
  boardId: string,
  image: string,
): Promise<EvalFinding | undefined> {
  const conflict = await client.evaluate<ReturnType<typeof compareCopies>>(
    '(' + compareCopies.toString() + ')(' + factIdentity.toString() + ',' + visibleBounds.toString() + ')',
  );
  if (!conflict) return;
  const locations = [conflict.first, conflict.second].map((id) => id || 'unmarked element');
  return {
    boardId,
    ueId: conflict.second || conflict.first || undefined,
    id: 'STATE-FACT-DRIFT',
    severity: 'P2',
    category: 'interaction',
    layer: 3,
    message: 'Two copies of one declared fact differ in ' + image + ' at ' + JSON.stringify(locations) + '.',
    fixHint:
      'Check the frame for a stale count or label, including the background. Update copies together. Distinguish different revisions, filters, units or locales.',
  };
}
