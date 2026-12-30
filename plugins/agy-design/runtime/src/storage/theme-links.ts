import type { BoardEntry, CanvasManifest, FlowEdge } from '../types.ts';

// Resolve a copied link at presentation time so either page can be copied
// first. Keep authored markup and the stored graph available to the editor.
export function themeDestinations(boards: readonly BoardEntry[], edges: readonly FlowEdge[]) {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const visible = (b: BoardEntry) =>
    !b.hidden && b.status !== 'archived' && b.zone !== 'archive' && b.zone !== 'exploration';
  const peers = new Map<string, BoardEntry | null>();
  for (const b of boards) {
    const pair = b.themePair;
    if (!pair || !visible(b)) continue;
    const source = byId.get(pair.sourceId);
    if (
      !source ||
      !visible(source) ||
      source.themePair ||
      !pair.sourceUid ||
      pair.sourceUid !== source.uid ||
      source.w !== b.w ||
      source.h !== b.h ||
      source.platform !== b.platform
    )
      continue;
    peers.set(source.id, peers.has(source.id) ? null : b);
  }
  const unique = new Map<string, FlowEdge | null>();
  const key = (board: string, click: string) => JSON.stringify([board, click]);
  for (const edge of edges) {
    if (!edge.sourceUeId || edge.trigger !== 'tap') continue;
    const id = key(edge.sourceBoardId, edge.sourceUeId);
    unique.set(id, unique.has(id) ? null : edge);
  }
  const direct = (e: FlowEdge | undefined | null) =>
    e?.inferred &&
    e.trigger === 'tap' &&
    Array.isArray(e.branches) &&
    e.branches.length === 1 &&
    !e.branches[0]?.condition
      ? e.branches[0]?.targetBoardId
      : undefined;
  const remapped = new Map<string, string>();
  for (const edge of edges) {
    const from = byId.get(edge.sourceBoardId),
      click = edge.sourceUeId,
      target = direct(edge);
    if (from?.themePair && (from.status === 'approved' || from.status === 'implemented')) {
      const fixed = from.themePair.approvedTargets?.[edge.id];
      if (target && fixed?.uid && byId.get(fixed.id)?.uid === fixed.uid) remapped.set(edge.id, fixed.id);
      continue;
    }
    if (
      !from?.themePair ||
      (from.status !== 'draft' && from.status !== 'in-review') ||
      from.locked ||
      peers.get(from.themePair.sourceId) !== from ||
      !target ||
      !click ||
      unique.get(key(from.id, click)) !== edge
    )
      continue;
    const peer = peers.get(target);
    if (!peer || peer.themePair?.mode !== from.themePair.mode || peer.platform !== from.platform) continue;
    const original = unique.get(key(from.themePair.sourceId, click));
    if (direct(original) === target) remapped.set(edge.id, peer.id);
  }
  return remapped;
}

export function themedManifest(m: CanvasManifest): CanvasManifest {
  const redirects = themeDestinations(Object.values(m.boards), Object.values(m.edges));
  if (!redirects.size) return m;
  const edges = { ...m.edges };
  for (const [id, e] of Object.entries(m.edges)) {
    const to = redirects.get(e.id);
    if (to) edges[id] = { ...e, branches: [{ ...e.branches[0]!, targetBoardId: to }] };
  }
  return { ...m, edges };
}
