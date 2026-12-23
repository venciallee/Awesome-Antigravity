import { createHash } from 'node:crypto';
import type { Platform, PrunedUiNode, RawUiNode } from '../drivers/types.ts';
import { omitSoftKeyboardKeys, pruneUiTree } from '../drivers/ui-tree.ts';

export const AX_DIFF_DEFAULT_MAX_NODES = 40;
export const AX_DIFF_CHANGE_RATIO_RESET = 0.35;
export const AX_DIFF_MAX_CONSECUTIVE_DIFFS = 6;
export const AX_SNAP_MAX_DISTANCE = 0.045;

const CENTER_CHANGE_EPSILON = 0.005;
const AX_HEADER_RESERVED_CHARS = 40;

export interface AxDiffTrackerOptions {
  maxNodes?: number;
  changeRatioReset?: number;
  maxConsecutiveDiffs?: number;
  /** Leave iOS system keyboard keys out of the update so they do not use up `maxNodes` */
  omitSoftKeyboard?: boolean;
  /**
   * Upper bound for `text`. Controls that do not fit are treated as never sent, so a later update
   * still adds them. A single control is always sent, even if its line alone is longer.
   */
  maxChars?: number;
}

export interface AxDiffUpdateOptions {
  platform: Platform;
  deviceId: string;
  maxNodes?: number;
  forceKeyframe?: boolean;
}

export interface AxDiffUpdateResult {
  kind: 'keyframe' | 'diff';
  version: number;
  nodeCount: number;
  changedCount: number;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
  changeRatio: number;
  consecutiveDiffs: number;
  text: string;
  lines: string[];
  nodes: PrunedUiNode[];
}

export interface AxSnapResult {
  x: number;
  y: number;
  snapped: boolean;
  distance?: number;
  matchedNode?: RawUiNode;
}

/**
 * Computes a deterministic short stable ref (`@<4-hex>`) for a pruned UI node.
 * Uses `role + testId/resourceId` when available; otherwise falls back to
 * `role + label/text + coarse spatial bucket` so inserting/removing banners or toasts
 * does not shift IDs of unchanged controls.
 */
export function computeStableRefBase(
  node: Pick<PrunedUiNode, 'role' | 'label' | 'text' | 'testId' | 'center'>,
): string {
  const role = (node.role || 'element').trim().toLowerCase();
  const id = node.testId?.trim();
  let seed: string;
  if (id) {
    seed = `id:${role}|${id}`;
  } else {
    const textKey = (node.label || node.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const bx = Math.min(3, Math.max(0, Math.floor((node.center[0] || 0) * 4)));
    const by = Math.min(3, Math.max(0, Math.floor((node.center[1] || 0) * 4)));
    seed = `lbl:${role}|${textKey}|${bx},${by}`;
  }
  const hex = createHash('sha1').update(seed).digest('hex').slice(0, 4);
  return `@${hex}`;
}

/**
 * Assigns deterministic stable refs (`@<4-hex>`, appending `_1`, `_2`, ... only on collision)
 * to a list of pruned UI nodes.
 */
export function assignStableRefs(nodes: readonly PrunedUiNode[]): PrunedUiNode[] {
  const seen = new Map<string, number>();
  return nodes.map((node) => {
    const base = computeStableRefBase(node);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const ref = count === 0 ? base : `${base}_${count}`;
    return { ...node, ref };
  });
}

const WIDE_SWITCH_MIN_WIDTH = 0.55;
const WIDE_SWITCH_RIGHT_OFFSET = 0.88;
const SWITCH_ROLE_RE = /switch|checkbox/i;

/**
 * Resolves the optimal tap point for a UI node.
 * On iOS Settings/list views, `AXCheckBox` / `Switch` rows span almost the full screen width
 * (`bounds.width >= 0.55`) with the text label on the left/center and the interactive toggle
 * knob on the right edge. Tapping the geometric center hits the inert label text; biasing
 * toward the right knob reliably flips the switch.
 */
export function resolveNodeTapPoint(
  node: Pick<RawUiNode, 'role' | 'bounds'> & { center?: [number, number] },
): { x: number; y: number } {
  const cx = node.center
    ? node.center[0]
    : Math.max(0, Math.min(1, node.bounds.x + node.bounds.width / 2));
  const cy = node.center
    ? node.center[1]
    : Math.max(0, Math.min(1, node.bounds.y + node.bounds.height / 2));

  if (
    SWITCH_ROLE_RE.test(node.role) &&
    node.bounds &&
    Number.isFinite(node.bounds.x) &&
    Number.isFinite(node.bounds.width) &&
    node.bounds.width >= WIDE_SWITCH_MIN_WIDTH
  ) {
    const rightKnobX = Math.max(
      node.bounds.x + node.bounds.width * WIDE_SWITCH_RIGHT_OFFSET,
      node.bounds.x + node.bounds.width - 0.12,
    );
    const maxInsideX = node.bounds.x + node.bounds.width - 0.03;
    const clampedX = Math.max(0.01, Math.min(0.99, Math.min(maxInsideX, rightKnobX)));
    return {
      x: Math.round(clampedX * 1000) / 1000,
      y: Math.round(cy * 1000) / 1000,
    };
  }
  return { x: cx, y: cy };
}

export function formatAxNodeLine(node: PrunedUiNode): string {
  const parts: string[] = [node.ref, `[${node.role}]`];
  const display = node.label || node.text;
  if (display) {
    const clean = display.replace(/\s+/g, ' ').trim().slice(0, 60);
    parts.push(`"${clean}"`);
  }
  if (node.label && node.text) {
    const cleanVal = node.text.replace(/\s+/g, ' ').trim();
    if (cleanVal && cleanVal !== node.label.replace(/\s+/g, ' ').trim()) {
      if (SWITCH_ROLE_RE.test(node.role) && (cleanVal === '1' || cleanVal === '0')) {
        parts.push(`val=${cleanVal === '1' ? 'on' : 'off'}`);
      } else {
        parts.push(`val="${cleanVal.slice(0, 40)}"`);
      }
    }
  }
  if (node.testId) {
    parts.push(`id=${node.testId}`);
  }
  parts.push(`center=[${node.center[0]},${node.center[1]}]`);
  return parts.join(' ');
}

function nodesDiffer(prev: PrunedUiNode, next: PrunedUiNode): boolean {
  if (prev.role !== next.role) return true;
  if ((prev.label ?? '') !== (next.label ?? '')) return true;
  if ((prev.text ?? '') !== (next.text ?? '')) return true;
  if ((prev.testId ?? '') !== (next.testId ?? '')) return true;
  if (
    Math.abs(prev.center[0] - next.center[0]) >= CENTER_CHANGE_EPSILON ||
    Math.abs(prev.center[1] - next.center[1]) >= CENTER_CHANGE_EPSILON
  ) {
    return true;
  }
  return false;
}

/**
 * Maintains the latest authoritative stable-ref AX tree map across turns and emits
 * compact `[AX_KEYFRAME]` / `[AX_DIFF]` updates with automatic I-frame resets.
 */
export class AxDiffTracker {
  private readonly defaultMaxNodes: number;
  private readonly changeRatioReset: number;
  private readonly maxConsecutiveDiffs: number;
  private readonly omitSoftKeyboard: boolean;
  private readonly maxChars: number;
  private version = 0;
  private consecutiveDiffs = 0;
  private keyframes = 0;
  private diffs = 0;
  private latestMap = new Map<string, PrunedUiNode>();

  constructor(options: AxDiffTrackerOptions = {}) {
    this.defaultMaxNodes = Math.max(1, options.maxNodes ?? AX_DIFF_DEFAULT_MAX_NODES);
    this.changeRatioReset = options.changeRatioReset ?? AX_DIFF_CHANGE_RATIO_RESET;
    this.maxConsecutiveDiffs = Math.max(1, options.maxConsecutiveDiffs ?? AX_DIFF_MAX_CONSECUTIVE_DIFFS);
    this.omitSoftKeyboard = Boolean(options.omitSoftKeyboard);
    this.maxChars = options.maxChars ?? Infinity;
  }

  update(rawNodes: RawUiNode[], options: AxDiffUpdateOptions): AxDiffUpdateResult {
    const nextVersion = this.version + 1;
    const pruned = pruneUiTree(this.omitSoftKeyboard ? omitSoftKeyboardKeys(rawNodes) : rawNodes, {
      platform: options.platform,
      deviceId: options.deviceId,
      treeVersion: nextVersion,
      maxNodes: options.maxNodes ?? this.defaultMaxNodes,
    });
    const stableNodes = this.fitToBudget(assignStableRefs(pruned.nodes));
    const nextMap = new Map<string, PrunedUiNode>();
    for (const node of stableNodes) {
      nextMap.set(node.ref, node);
    }

    const added: PrunedUiNode[] = [];
    const modified: PrunedUiNode[] = [];
    const removed: string[] = [];

    for (const node of stableNodes) {
      const prev = this.latestMap.get(node.ref);
      if (!prev) {
        added.push(node);
      } else if (nodesDiffer(prev, node)) {
        modified.push(node);
      }
    }
    for (const prevRef of this.latestMap.keys()) {
      if (!nextMap.has(prevRef)) {
        removed.push(prevRef);
      }
    }

    const changedCount = added.length + modified.length + removed.length;
    const unionSize = this.latestMap.size + added.length;
    const changeRatio = unionSize === 0 ? 0 : changedCount / unionSize;

    const diffLines = [
      ...added.map((n) => `+ ${formatAxNodeLine(n)}`),
      ...modified.map((n) => `~ ${formatAxNodeLine(n)}`),
      ...removed.map((ref) => `- ${ref}`),
    ];
    const diffHeader = `[AX_DIFF v=${nextVersion} changed=${changedCount}/${stableNodes.length}]`;

    const shouldEmitKeyframe =
      this.version === 0 ||
      [diffHeader, ...diffLines].join('\n').length > this.maxChars ||
      Boolean(options.forceKeyframe) ||
      this.consecutiveDiffs >= this.maxConsecutiveDiffs ||
      changeRatio >= this.changeRatioReset;

    let lines: string[];
    let header: string;
    let kind: 'keyframe' | 'diff';

    if (shouldEmitKeyframe) {
      kind = 'keyframe';
      header = `[AX_KEYFRAME v=${nextVersion} nodes=${stableNodes.length}]`;
      lines = stableNodes.map(formatAxNodeLine);
      this.consecutiveDiffs = 0;
      this.keyframes += 1;
    } else {
      kind = 'diff';
      header = diffHeader;
      lines = diffLines;
      this.consecutiveDiffs += 1;
      this.diffs += 1;
    }

    this.version = nextVersion;
    this.latestMap = nextMap;

    const text = lines.length > 0 ? `${header}\n${lines.join('\n')}` : header;
    return {
      kind,
      version: nextVersion,
      nodeCount: stableNodes.length,
      changedCount,
      addedCount: added.length,
      modifiedCount: modified.length,
      removedCount: removed.length,
      changeRatio,
      consecutiveDiffs: this.consecutiveDiffs,
      text,
      lines,
      nodes: stableNodes,
    };
  }

  private fitToBudget(nodes: PrunedUiNode[]): PrunedUiNode[] {
    if (!Number.isFinite(this.maxChars)) return nodes;
    let remaining = this.maxChars - AX_HEADER_RESERVED_CHARS;
    const overflowAt = nodes.findIndex((node, i) => {
      remaining -= formatAxNodeLine(node).length + 1;
      return remaining < 0 && i > 0;
    });
    return overflowAt === -1 ? nodes : nodes.slice(0, overflowAt);
  }

  /**
   * Resolves a stable ref (`@<4-hex>` or `@<4-hex>_N`) against the latest authoritative map.
   */
  resolveRef(rawRef: string): PrunedUiNode | null {
    const trimmed = rawRef.trim();
    if (!trimmed) return null;
    const normalized = (trimmed.startsWith('@') ? trimmed : `@${trimmed}`).toLowerCase();
    return this.latestMap.get(normalized) ?? null;
  }

  getLatestMap(): ReadonlyMap<string, PrunedUiNode> {
    return this.latestMap;
  }

  getLatestNodes(): PrunedUiNode[] {
    return [...this.latestMap.values()];
  }

  getStats(): { version: number; keyframes: number; diffs: number; consecutiveDiffs: number } {
    return {
      version: this.version,
      keyframes: this.keyframes,
      diffs: this.diffs,
      consecutiveDiffs: this.consecutiveDiffs,
    };
  }

  reset(): void {
    this.version = 0;
    this.consecutiveDiffs = 0;
    this.keyframes = 0;
    this.diffs = 0;
    this.latestMap.clear();
  }
}

const HUGE_CONTAINER_AREA = 0.25;

/**
 * Returns a priority tier for AX coordinate snapping (lower is better):
 * 0 = explicitly interactive control (`interactive === true`)
 * 1 = unspecified interactivity, compact leaf element (`area <= 0.25`)
 * 2 = unspecified interactivity, large container (`area > 0.25`)
 * 3 = explicitly non-interactive compact element (`interactive === false && area <= 0.25`)
 * 4 = explicitly non-interactive large container (`interactive === false && area > 0.25`)
 */
function snapCandidateTier(node: RawUiNode, area: number): number {
  if (node.interactive === true) return 0;
  if (node.interactive === false) return area <= HUGE_CONTAINER_AREA ? 3 : 4;
  return area <= HUGE_CONTAINER_AREA ? 1 : 2;
}

/**
 * Snaps a normalized `(x, y)` tap coordinate to the nearest visible, enabled control's
 * center if within normalized Euclidean distance `< maxDistance` (default 0.045).
 * Prefers interactive controls (or smaller leaf elements when interactivity is unspecified)
 * over huge non-interactive containers within `maxDistance`. Leaves distant coordinates untouched.
 */
export function snapTapCoordinateToAxTree(
  nodes: readonly RawUiNode[],
  point: { x: number; y: number },
  maxDistance = AX_SNAP_MAX_DISTANCE,
): AxSnapResult {
  let bestNode: RawUiNode | undefined;
  let bestX = point.x;
  let bestY = point.y;
  let bestTier = Infinity;
  let bestDist = Infinity;
  let bestArea = Infinity;

  for (const node of nodes) {
    if (
      node.visible === false ||
      node.enabled === false ||
      !node.bounds ||
      !Number.isFinite(node.bounds.x) ||
      !Number.isFinite(node.bounds.y) ||
      node.bounds.width <= 0 ||
      node.bounds.height <= 0
    ) {
      continue;
    }
    const cx = Math.max(0, Math.min(1, node.bounds.x + node.bounds.width / 2));
    const cy = Math.max(0, Math.min(1, node.bounds.y + node.bounds.height / 2));
    const dist = Math.hypot(cx - point.x, cy - point.y);
    if (dist >= maxDistance) continue;

    const area = node.bounds.width * node.bounds.height;
    const tier = snapCandidateTier(node, area);
    const isBetter =
      tier < bestTier ||
      (tier === bestTier && dist < bestDist - 1e-6) ||
      (tier === bestTier && Math.abs(dist - bestDist) <= 1e-6 && area < bestArea);

    if (isBetter) {
      bestTier = tier;
      bestDist = dist;
      bestArea = area;
      bestX = cx;
      bestY = cy;
      bestNode = node;
    }
  }

  if (bestNode) {
    return { x: bestX, y: bestY, snapped: true, distance: bestDist, matchedNode: bestNode };
  }
  return { x: point.x, y: point.y, snapped: false };
}
