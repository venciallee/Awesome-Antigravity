/**
 * Mobile UE Flow Layer: Screen-to-screen Cubic Bezier connectors, back-edge S-detours,
 * conditional `FlowEdge.branches[]` decision diamonds, R-tree edge culling, and
 * Focus / All / Journey Trace decluttering modes.
 */

import type { AABB } from './rtree.ts';
import { STRTree } from './rtree.ts';
import type { CameraState, Point2D, Rect2D } from './camera.ts';
import { clampNumber, worldToScreen } from './camera.ts';

export type FlowTriggerType =
  | 'tap'
  | 'longPress'
  | 'swipeLeft'
  | 'swipeRight'
  | 'back'
  | 'submit'
  | 'autoDelay';

export type FlowTransitionType =
  | 'push'
  | 'presentSheet'
  | 'modalFade'
  | 'tabSwitch'
  | 'instant';

export interface FlowBranch {
  id: string;
  label: string;
  condition?: string;
  targetBoardId: string;
  transition: FlowTransitionType;
  durationMs?: number;
  style?: 'primary' | 'secondary' | 'error';
}

export interface FlowEdge {
  id: string;
  sourceBoardId: string;
  sourceUeId?: string;
  trigger: FlowTriggerType;
  delayMs?: number;
  branches: FlowBranch[];
  bendOffset?: { dx: number; dy: number };
  flowGroupId?: string;
}

export type FlowDisplayMode = 'off' | 'focus' | 'all' | 'journey';

export interface RoutedBranchSegment {
  edgeId: string;
  branchId: string;
  sourceBoardId: string;
  targetBoardId: string;
  label: string;
  condition?: string;
  style: 'primary' | 'secondary' | 'error';
  isBackEdge: boolean;
  /** Cubic Bezier control points in world coordinates: either 1 cubic (4 pts) or 2 cubics (7 pts) */
  points: Point2D[];
  labelAnchorWorld: Point2D;
  bbox: AABB;
}

export interface RoutedFlowEdge extends AABB {
  id: string;
  edgeId: string;
  sourceBoardId: string;
  sourcePtWorld: Point2D;
  decisionNodeWorld?: Point2D;
  segments: RoutedBranchSegment[];
}

export interface VisibleFlowEdge {
  routed: RoutedFlowEdge;
  opacity: number;
  showLabels: boolean;
  highlighted: boolean;
}

function pointsBBox(pts: readonly Point2D[], pad = 16): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

function cubicMidpoint(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): Point2D {
  return {
    x: 0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x,
    y: 0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y,
  };
}

/**
 * Route a single branch between startPt and endPt in world coordinates.
 * Forward edges use a smooth horizontal-tangent Cubic Bezier;
 * Back-edges (dx < 40) route a 2-segment Cubic S-detour clearing above or below the boards.
 */
export function routeSingleFlowSegment(
  edgeId: string,
  branch: FlowBranch,
  sourceBoardId: string,
  startPt: Point2D,
  endPt: Point2D,
  srcBoard: Rect2D,
  dstBoard: Rect2D,
  bendOffset?: { dx: number; dy: number },
): RoutedBranchSegment {
  const dx = endPt.x - startPt.x;
  const bendX = bendOffset?.dx ?? 0;
  const bendY = bendOffset?.dy ?? 0;

  if (dx >= 40) {
    const ctrl = clampNumber(Math.abs(dx) * 0.45, 48, 220);
    const p0 = startPt;
    const p1: Point2D = { x: startPt.x + ctrl + bendX * 0.5, y: startPt.y + bendY };
    const p2: Point2D = { x: endPt.x - ctrl + bendX * 0.5, y: endPt.y + bendY };
    const p3 = endPt;
    const pts = [p0, p1, p2, p3];
    return {
      edgeId,
      branchId: branch.id,
      sourceBoardId,
      targetBoardId: branch.targetBoardId,
      label: branch.label,
      condition: branch.condition,
      style: branch.style ?? 'primary',
      isBackEdge: false,
      points: pts,
      labelAnchorWorld: cubicMidpoint(p0, p1, p2, p3),
      bbox: pointsBBox(pts),
    };
  }

  // Back-edge S-detour: route above or below whichever corridor has shorter clearance
  const topClearanceY = Math.min(srcBoard.y, dstBoard.y) - 48 + bendY;
  const bottomClearanceY = Math.max(srcBoard.y + srcBoard.h, dstBoard.y + dstBoard.h) + 48 + bendY;
  const avgY = (startPt.y + endPt.y) * 0.5;
  const detourY =
    Math.abs(avgY - topClearanceY) <= Math.abs(avgY - bottomClearanceY)
      ? topClearanceY
      : bottomClearanceY;

  const outX = startPt.x + 56;
  const inX = endPt.x - 56;
  const midPt: Point2D = { x: (startPt.x + endPt.x) * 0.5 + bendX, y: detourY };

  const p0 = startPt;
  const p1: Point2D = { x: outX, y: startPt.y };
  const p2: Point2D = { x: outX, y: detourY };
  const p3 = midPt;
  const p4: Point2D = { x: inX, y: detourY };
  const p5: Point2D = { x: inX, y: endPt.y };
  const p6 = endPt;

  const pts = [p0, p1, p2, p3, p4, p5, p6];
  return {
    edgeId,
    branchId: branch.id,
    sourceBoardId,
    targetBoardId: branch.targetBoardId,
    label: branch.label,
    condition: branch.condition,
    style: branch.style ?? 'secondary',
    isBackEdge: true,
    points: pts,
    labelAnchorWorld: midPt,
    bbox: pointsBBox(pts),
  };
}

/**
 * Route an entire FlowEdge (1:1 or conditional fork with decision diamond).
 */
export function routeFlowEdge(
  edge: FlowEdge,
  boardsById: ReadonlyMap<string, Rect2D>,
  hotspotPortResolver?: (boardId: string, ueId: string) => Point2D | null,
): RoutedFlowEdge | null {
  const srcBoard = boardsById.get(edge.sourceBoardId);
  if (!srcBoard || edge.branches.length === 0) return null;

  let sourcePt: Point2D = { x: srcBoard.x + srcBoard.w, y: srcBoard.y + srcBoard.h * 0.5 };
  if (edge.sourceUeId && hotspotPortResolver) {
    const resolved = hotspotPortResolver(edge.sourceBoardId, edge.sourceUeId);
    if (resolved) sourcePt = resolved;
  }

  const isFork = edge.branches.length > 1;
  const decisionNodeWorld: Point2D | undefined = isFork
    ? { x: sourcePt.x + 72, y: sourcePt.y }
    : undefined;
  const branchOrigin = decisionNodeWorld ?? sourcePt;

  const segments: RoutedBranchSegment[] = [];
  let minX = sourcePt.x;
  let minY = sourcePt.y;
  let maxX = sourcePt.x;
  let maxY = sourcePt.y;

  for (let i = 0; i < edge.branches.length; i++) {
    const branch = edge.branches[i];
    if (!branch) continue;
    const dstBoard = boardsById.get(branch.targetBoardId);
    if (!dstBoard) continue;

    // Distribute entry Y slightly for multi-branch targets
    const targetPt: Point2D = {
      x: dstBoard.x,
      y: dstBoard.y + dstBoard.h * 0.5,
    };

    const seg = routeSingleFlowSegment(
      edge.id,
      branch,
      edge.sourceBoardId,
      branchOrigin,
      targetPt,
      srcBoard,
      dstBoard,
      edge.bendOffset,
    );
    segments.push(seg);
    if (seg.bbox.minX < minX) minX = seg.bbox.minX;
    if (seg.bbox.minY < minY) minY = seg.bbox.minY;
    if (seg.bbox.maxX > maxX) maxX = seg.bbox.maxX;
    if (seg.bbox.maxY > maxY) maxY = seg.bbox.maxY;
  }

  if (segments.length === 0) return null;

  return {
    id: edge.id,
    edgeId: edge.id,
    sourceBoardId: edge.sourceBoardId,
    sourcePtWorld: sourcePt,
    decisionNodeWorld,
    segments,
    minX: minX - 16,
    minY: minY - 16,
    maxX: maxX + 16,
    maxY: maxY + 16,
  };
}

/** Build an STR R-Tree index over routed flow edges for O(log E + k) viewport culling. */
export function buildFlowEdgeIndex(
  edges: readonly FlowEdge[],
  boardsById: ReadonlyMap<string, Rect2D>,
  hotspotPortResolver?: (boardId: string, ueId: string) => Point2D | null,
): STRTree<RoutedFlowEdge> {
  const routed: RoutedFlowEdge[] = [];
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (!edge) continue;
    const r = routeFlowEdge(edge, boardsById, hotspotPortResolver);
    if (r) routed.push(r);
  }
  const tree = new STRTree<RoutedFlowEdge>(9);
  tree.bulkLoad(routed);
  return tree;
}

/** BFS Journey Trace from a selected entry board. */
export function computeJourneySubgraph(
  startBoardId: string,
  edges: readonly FlowEdge[],
): { boardIds: Set<string>; edgeIds: Set<string> } {
  const boardIds = new Set<string>([startBoardId]);
  const edgeIds = new Set<string>();
  const adj = new Map<string, FlowEdge[]>();

  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (!edge) continue;
    const list = adj.get(edge.sourceBoardId);
    if (list) list.push(edge);
    else adj.set(edge.sourceBoardId, [edge]);
  }

  const queue: string[] = [startBoardId];
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr) continue;
    const outgoing = adj.get(curr);
    if (!outgoing) continue;
    for (let i = 0; i < outgoing.length; i++) {
      const edge = outgoing[i];
      if (!edge) continue;
      edgeIds.add(edge.id);
      for (let j = 0; j < edge.branches.length; j++) {
        const branch = edge.branches[j];
        if (!branch) continue;
        if (!boardIds.has(branch.targetBoardId)) {
          boardIds.add(branch.targetBoardId);
          queue.push(branch.targetBoardId);
        }
      }
    }
  }

  return { boardIds, edgeIds };
}

/** Query visible edges and compute decluttering opacity/label visibility. */
export function selectVisibleFlowEdges(params: {
  edgeTree: STRTree<RoutedFlowEdge>;
  visibleWorldAABB: AABB;
  mode: FlowDisplayMode;
  boardCount: number;
  zoom: number;
  selectedBoardId: string | null;
  journeyEdgeIds: ReadonlySet<string> | null;
}): VisibleFlowEdge[] {
  const { edgeTree, visibleWorldAABB, mode, boardCount, zoom, selectedBoardId, journeyEdgeIds } = params;
  if (mode === 'off') return [];

  const inView = edgeTree.queryViewport(visibleWorldAABB);
  const results: VisibleFlowEdge[] = [];

  for (let i = 0; i < inView.length; i++) {
    const routed = inView[i];
    if (!routed) continue;

    const touchesSelected =
      selectedBoardId !== null &&
      (routed.sourceBoardId === selectedBoardId ||
        routed.segments.some((s) => s.targetBoardId === selectedBoardId));

    if (mode === 'focus') {
      if (touchesSelected) {
        results.push({ routed, opacity: 1.0, showLabels: zoom >= 0.25, highlighted: true });
      } else if (boardCount <= 80) {
        results.push({ routed, opacity: 0.12, showLabels: false, highlighted: false });
      }
      continue;
    }

    if (mode === 'journey') {
      const inJourney = journeyEdgeIds ? journeyEdgeIds.has(routed.edgeId) : touchesSelected;
      if (inJourney) {
        results.push({ routed, opacity: 1.0, showLabels: zoom >= 0.25, highlighted: true });
      } else {
        results.push({ routed, opacity: 0.08, showLabels: false, highlighted: false });
      }
      continue;
    }

    // mode === 'all'
    results.push({
      routed,
      opacity: touchesSelected ? 1.0 : 0.34,
      showLabels: touchesSelected ? zoom >= 0.25 : zoom >= 0.4,
      highlighted: touchesSelected,
    });
  }

  return results;
}

/** Convert a routed segment's world points to an SVG path `d` attribute in screen coordinates. */
export function segmentToScreenSvgPath(seg: RoutedBranchSegment, cam: CameraState): string {
  const pts = seg.points.map((p) => worldToScreen(p.x, p.y, cam));
  const p0 = pts[0];
  const p1 = pts[1];
  const p2 = pts[2];
  const p3 = pts[3];
  if (!p0 || !p1 || !p2 || !p3) return '';

  if (pts.length === 4) {
    return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;
  }

  const p4 = pts[4];
  const p5 = pts[5];
  const p6 = pts[6];
  if (!p4 || !p5 || !p6) return '';
  return (
    `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} ` +
    `C ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)} ` +
    `C ${p4.x.toFixed(1)} ${p4.y.toFixed(1)}, ${p5.x.toFixed(1)} ${p5.y.toFixed(1)}, ${p6.x.toFixed(1)} ${p6.y.toFixed(1)}`
  );
}

/** Fast Canvas2D fallback renderer for >120 visible edges or during active high-speed pan/zoom. */
export function drawFlowsOnCanvas2D(
  ctx: CanvasRenderingContext2D,
  visibleEdges: readonly VisibleFlowEdge[],
  cam: CameraState,
): void {
  ctx.save();
  ctx.lineWidth = 1.5;
  for (let i = 0; i < visibleEdges.length; i++) {
    const item = visibleEdges[i];
    if (!item) continue;
    ctx.globalAlpha = item.opacity;

    const srcScreen = worldToScreen(item.routed.sourcePtWorld.x, item.routed.sourcePtWorld.y, cam);
    if (item.routed.decisionNodeWorld) {
      const decScreen = worldToScreen(item.routed.decisionNodeWorld.x, item.routed.decisionNodeWorld.y, cam);
      ctx.strokeStyle = '#3B82F6';
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(srcScreen.x, srcScreen.y);
      ctx.lineTo(decScreen.x, decScreen.y);
      ctx.stroke();
    }

    for (let j = 0; j < item.routed.segments.length; j++) {
      const seg = item.routed.segments[j];
      if (!seg) continue;
      ctx.strokeStyle =
        seg.style === 'error' ? '#C2413B' : seg.style === 'secondary' ? '#6B7280' : '#3B82F6';
      ctx.setLineDash(seg.style === 'secondary' ? [5, 4] : []);

      const pts = seg.points.map((p) => worldToScreen(p.x, p.y, cam));
      const p0 = pts[0];
      const p1 = pts[1];
      const p2 = pts[2];
      const p3 = pts[3];
      if (!p0 || !p1 || !p2 || !p3) continue;

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
      if (pts.length === 7) {
        const p4 = pts[4];
        const p5 = pts[5];
        const p6 = pts[6];
        if (p4 && p5 && p6) {
          ctx.bezierCurveTo(p4.x, p4.y, p5.x, p5.y, p6.x, p6.y);
        }
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

interface FlowSvgRenderState {
  defsEl: SVGDefsElement;
  edgesGroupEl: SVGGElement;
  lastKey: string;
  visible: boolean;
}

const flowSvgStateMap = new WeakMap<SVGSVGElement, FlowSvgRenderState>();

function ensureFlowSvgContainers(svgEl: SVGSVGElement): FlowSvgRenderState {
  const existing = flowSvgStateMap.get(svgEl);
  if (existing && existing.defsEl.parentNode === svgEl && existing.edgesGroupEl.parentNode === svgEl) {
    return existing;
  }

  const ns = 'http://www.w3.org/2000/svg';
  const defs = document.createElementNS(ns, 'defs');
  defs.setAttribute('id', 'flow-defs');

  const markerSpecs: Array<{ id: string; fill: string }> = [
    { id: 'ag-arrow-primary', fill: '#3B82F6' },
    { id: 'ag-arrow-secondary', fill: '#6B7280' },
    { id: 'ag-arrow-error', fill: '#C2413B' },
  ];
  for (let i = 0; i < markerSpecs.length; i++) {
    const spec = markerSpecs[i];
    if (!spec) continue;
    const marker = document.createElementNS(ns, 'marker');
    marker.setAttribute('id', spec.id);
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '8');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto-start-reverse');
    const poly = document.createElementNS(ns, 'path');
    poly.setAttribute('d', 'M 0 1.5 L 9 5 L 0 8.5 z');
    poly.setAttribute('fill', spec.fill);
    marker.appendChild(poly);
    defs.appendChild(marker);
  }

  const edgesGroup = document.createElementNS(ns, 'g');
  edgesGroup.setAttribute('id', 'flow-edges-group');
  svgEl.replaceChildren(defs, edgesGroup);

  const state: FlowSvgRenderState = {
    defsEl: defs,
    edgesGroupEl: edgesGroup,
    lastKey: '',
    visible: true,
  };
  flowSvgStateMap.set(svgEl, state);
  return state;
}

function buildFlowSvgMemoKey(
  visibleEdges: readonly VisibleFlowEdge[],
  cam: CameraState,
  extraKey?: string,
): string {
  const parts: string[] = [
    cam.tx.toFixed(2),
    cam.ty.toFixed(2),
    cam.z.toFixed(4),
    extraKey ?? '',
    String(visibleEdges.length),
  ];
  for (let i = 0; i < visibleEdges.length; i++) {
    const item = visibleEdges[i];
    if (!item) continue;
    parts.push(
      `${item.routed.edgeId}:${item.opacity.toFixed(2)}:${item.highlighted ? 1 : 0}:${item.showLabels ? 1 : 0}:${item.routed.sourcePtWorld.x.toFixed(1)},${item.routed.sourcePtWorld.y.toFixed(1)}:${item.routed.segments.length}`,
    );
  }
  return parts.join('|');
}

/** Toggle flow SVG visibility without destroying DOM nodes during active pan/zoom gestures. */
export function setFlowSvgVisible(svgEl: SVGSVGElement, visible: boolean): void {
  const state = flowSvgStateMap.get(svgEl);
  if (state) {
    if (state.visible === visible) return;
    state.visible = visible;
  }
  svgEl.style.visibility = visible ? 'visible' : 'hidden';
}

/** Invalidate memoization cache for a flow SVG element (e.g., on workspace reset). */
export function clearFlowSvgCache(svgEl: SVGSVGElement): void {
  const state = flowSvgStateMap.get(svgEl);
  if (!state) return;
  state.lastKey = '';
  state.edgesGroupEl.replaceChildren();
}

/**
 * Render crisp screen-space SVG flow layer (<= 120 edges, interactive labels + arrowheads).
 * Mounts `<defs>` ONCE and memoizes edge output so unchanged frames incur 0 DOM writes.
 * Returns `true` when SVG edge DOM was updated, `false` on memoization hit.
 */
export function renderFlowSvg(
  svgEl: SVGSVGElement,
  visibleEdges: readonly VisibleFlowEdge[],
  cam: CameraState,
  memoKey?: string,
): boolean {
  const state = ensureFlowSvgContainers(svgEl);
  if (!state.visible) {
    state.visible = true;
    svgEl.style.visibility = 'visible';
  }

  const nextKey = buildFlowSvgMemoKey(visibleEdges, cam, memoKey);
  if (state.lastKey === nextKey) {
    return false;
  }
  state.lastKey = nextKey;

  const ns = 'http://www.w3.org/2000/svg';
  const frag = document.createDocumentFragment();

  for (let i = 0; i < visibleEdges.length; i++) {
    const item = visibleEdges[i];
    if (!item) continue;

    const g = document.createElementNS(ns, 'g');
    g.setAttribute('opacity', item.opacity.toFixed(2));
    g.setAttribute('data-flow-edge-id', item.routed.edgeId);

    const srcS = worldToScreen(item.routed.sourcePtWorld.x, item.routed.sourcePtWorld.y, cam);

    // Source hotspot port dot
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', srcS.x.toFixed(1));
    dot.setAttribute('cy', srcS.y.toFixed(1));
    dot.setAttribute('r', '3.5');
    dot.setAttribute('fill', '#FFFFFF');
    dot.setAttribute('stroke', '#3B82F6');
    dot.setAttribute('stroke-width', '1.8');
    g.appendChild(dot);

    // Conditional branch decision diamond
    if (item.routed.decisionNodeWorld) {
      const decS = worldToScreen(item.routed.decisionNodeWorld.x, item.routed.decisionNodeWorld.y, cam);
      const trunk = document.createElementNS(ns, 'line');
      trunk.setAttribute('x1', srcS.x.toFixed(1));
      trunk.setAttribute('y1', srcS.y.toFixed(1));
      trunk.setAttribute('x2', decS.x.toFixed(1));
      trunk.setAttribute('y2', decS.y.toFixed(1));
      trunk.setAttribute('stroke', '#3B82F6');
      trunk.setAttribute('stroke-width', '1.6');
      g.appendChild(trunk);

      const diamond = document.createElementNS(ns, 'polygon');
      const r = 6;
      diamond.setAttribute(
        'points',
        `${decS.x},${decS.y - r} ${decS.x + r},${decS.y} ${decS.x},${decS.y + r} ${decS.x - r},${decS.y}`,
      );
      diamond.setAttribute('fill', '#FFFFFF');
      diamond.setAttribute('stroke', '#3B82F6');
      diamond.setAttribute('stroke-width', '1.6');
      g.appendChild(diamond);
    }

    for (let j = 0; j < item.routed.segments.length; j++) {
      const seg = item.routed.segments[j];
      if (!seg) continue;

      const d = segmentToScreenSvgPath(seg, cam);
      if (!d) continue;

      const color = seg.style === 'error' ? '#C2413B' : seg.style === 'secondary' ? '#6B7280' : '#3B82F6';
      const markerId =
        seg.style === 'error'
          ? 'ag-arrow-error'
          : seg.style === 'secondary'
            ? 'ag-arrow-secondary'
            : 'ag-arrow-primary';

      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', color);
      path.setAttribute('stroke-width', item.highlighted ? '2' : '1.5');
      if (seg.style === 'secondary') {
        path.setAttribute('stroke-dasharray', '5 4');
      }
      path.setAttribute('marker-end', `url(#${markerId})`);
      g.appendChild(path);

      if (item.showLabels && seg.label) {
        const lblS = worldToScreen(seg.labelAnchorWorld.x, seg.labelAnchorWorld.y, cam);
        const pillText = seg.condition ? `${seg.label} (${seg.condition})` : seg.label;
        const approxW = Math.min(200, Math.max(40, pillText.length * 6.5 + 14));

        const rect = document.createElementNS(ns, 'rect');
        rect.setAttribute('x', (lblS.x - approxW / 2).toFixed(1));
        rect.setAttribute('y', (lblS.y - 10).toFixed(1));
        rect.setAttribute('width', approxW.toFixed(1));
        rect.setAttribute('height', '20');
        rect.setAttribute('rx', '10');
        rect.setAttribute('fill', '#FFFFFF');
        rect.setAttribute('stroke', color);
        rect.setAttribute('stroke-width', '1');
        g.appendChild(rect);

        const text = document.createElementNS(ns, 'text');
        text.setAttribute('x', lblS.x.toFixed(1));
        text.setAttribute('y', (lblS.y + 3.5).toFixed(1));
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('font-size', '10.5');
        text.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
        text.setAttribute('fill', '#18181B');
        text.textContent = pillText.length > 28 ? `${pillText.slice(0, 27)}…` : pillText;
        g.appendChild(text);
      }
    }

    frag.appendChild(g);
  }

  state.edgesGroupEl.replaceChildren(frag);
  return true;
}
