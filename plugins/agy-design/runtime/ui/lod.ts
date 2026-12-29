/**
 * 4-Tier Level of Detail (LOD) State Machine with ±12% Hysteresis Deadbands,
 * Velocity-Biased Two-Zone Frustum Culling, Strict Shadow DOM LRU HydrationPool,
 * and Decoded LOD1 ImageBitmap LRU Cache.
 */

import type { AABB } from './rtree.ts';
import type { CameraState, Point2D, ViewportSize } from './camera.ts';
import { clampNumber } from './camera.ts';

export type LodTier = 'culled' | 'lod0' | 'lod1' | 'lod2';

export interface BoardSpatialEntry extends AABB {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  platform: string;
  dominantBg: string;
  contentHash: string;
  hasWebGL?: boolean;
  hidden?: boolean;
  locked?: boolean;
}

export interface HydrationBudget {
  maxLiveBoards: number;
  maxTotalDomNodes: number;
  maxBitmapBytes: number;
  hydrateFrameBudgetMs: number;
}

export const DEFAULT_HYDRATION_BUDGET: HydrationBudget = {
  maxLiveBoards: 16,
  maxTotalDomNodes: 12000,
  maxBitmapBytes: 128 * 1024 * 1024,
  hydrateFrameBudgetMs: 4.0,
};

/**
 * Tight mobile memory budget designed to stay comfortably below iOS WKWebView
 * Jetsam ceilings while keeping the active board + 1 warm neighbor hydrated.
 */
export const MOBILE_HYDRATION_BUDGET: HydrationBudget = {
  maxLiveBoards: 2,
  maxTotalDomNodes: 1500,
  maxBitmapBytes: 32 * 1024 * 1024,
  hydrateFrameBudgetMs: 4.0,
};

export function resolveHydrationBudget(isMobile: boolean): HydrationBudget {
  return isMobile ? { ...MOBILE_HYDRATION_BUDGET } : { ...DEFAULT_HYDRATION_BUDGET };
}

// ±12% hysteresis thresholds (screen-space board width in CSS px)
export const LOD0_TO_LOD1_UP_PX = 68;
export const LOD1_TO_LOD0_DOWN_PX = 56;
export const LOD1_TO_LOD2_UP_PX = 256;
export const LOD2_TO_LOD1_DOWN_PX = 210;

// Desktop smart-hydration thresholds (prevents blank boards in 550–650px side panes)
export const DESKTOP_LOD1_TO_LOD2_UP_PX = 64;
export const DESKTOP_LOD2_TO_LOD1_DOWN_PX = 52;
export const DESKTOP_SMALL_WORKSPACE_LOD2_CAP = 8;

export interface EvaluateBoardLodOptions {
  isMobile?: boolean;
  visibleBoardCount?: number;
  maxLiveBoards?: number;
}

export interface CullingFrustums {
  visible: AABB;
  prefetch: AABB;
  viewportCenterWorld: Point2D;
}

/**
 * Compute exact visible frustum and velocity-biased prefetch ring.
 * Off-screen boards outside `prefetch` hold 0 DOM nodes and 0 GPU layers.
 */
export function computeCullingFrustums(
  camera: CameraState,
  viewport: ViewportSize,
  velocityScreenPxPerSec: { vx: number; vy: number } = { vx: 0, vy: 0 },
): CullingFrustums {
  const minX = -camera.tx / camera.z;
  const minY = -camera.ty / camera.z;
  const maxX = (viewport.w - camera.tx) / camera.z;
  const maxY = (viewport.h - camera.ty) / camera.z;

  const vw = Math.max(1, maxX - minX);
  const vh = Math.max(1, maxY - minY);

  // 150ms lookahead along pan direction (camera.tx increases when panning world right,
  // so viewport moves in opposite world direction: -vx)
  const leadX = clampNumber((-velocityScreenPxPerSec.vx * 0.15) / camera.z, -vw, vw);
  const leadY = clampNumber((-velocityScreenPxPerSec.vy * 0.15) / camera.z, -vh, vh);

  const visible: AABB = { minX, minY, maxX, maxY };
  const prefetch: AABB = {
    minX: minX - vw * 0.3 + Math.min(0, leadX),
    minY: minY - vh * 0.3 + Math.min(0, leadY),
    maxX: maxX + vw * 0.3 + Math.max(0, leadX),
    maxY: maxY + vh * 0.3 + Math.max(0, leadY),
  };

  return {
    visible,
    prefetch,
    viewportCenterWorld: {
      x: (minX + maxX) * 0.5,
      y: (minY + maxY) * 0.5,
    },
  };
}

/**
 * Evaluate next LOD tier for a board inside the prefetch/visible frustum,
 * applying ±12% hysteresis deadbands to prevent rapid mount/unmount thrashing.
 *
 * When `opts` is provided on Desktop (`!opts.isMobile`), lowers the LOD1 -> LOD2 threshold
 * to 64px (52px down) and immediately hydrates small visible workspaces (`<= min(8, maxLiveBoards)`)
 * so boards in narrow 550–650px side panes render live Shadow DOM instead of blank placeholders.
 * Mobile (`opts.isMobile === true`) keeps the strict 256px / K <= 2 protection intact.
 */
export function evaluateBoardLodTier(
  screenWidthPx: number,
  previousTier: LodTier,
  inVisibleFrustum: boolean,
  isSelected: boolean,
  isGesturing: boolean,
  opts?: EvaluateBoardLodOptions,
): LodTier {
  if (isSelected) {
    return 'lod2';
  }

  const isDesktopSmart = opts !== undefined && !opts.isMobile;
  const lod2UpPx = isDesktopSmart ? DESKTOP_LOD1_TO_LOD2_UP_PX : LOD1_TO_LOD2_UP_PX;
  const lod2DownPx = isDesktopSmart ? DESKTOP_LOD2_TO_LOD1_DOWN_PX : LOD2_TO_LOD1_DOWN_PX;
  const lod0DownPx = isDesktopSmart
    ? Math.min(LOD1_TO_LOD0_DOWN_PX, lod2DownPx)
    : LOD1_TO_LOD0_DOWN_PX;

  if (!inVisibleFrustum) {
    // Keep hydrated board alive in prefetch ring as LOD1/LOD2 until LRU evicts it;
    // never promote a non-visible board from culled/lod0 straight to lod2.
    if (previousTier === 'lod2') return screenWidthPx >= lod2DownPx ? 'lod2' : 'lod1';
    if (screenWidthPx >= LOD0_TO_LOD1_UP_PX) return 'lod1';
    return 'lod0';
  }

  if (isDesktopSmart && !isGesturing) {
    const maxLive = Math.max(1, opts.maxLiveBoards ?? DEFAULT_HYDRATION_BUDGET.maxLiveBoards);
    const smallCap = Math.min(DESKTOP_SMALL_WORKSPACE_LOD2_CAP, maxLive);
    if (
      typeof opts.visibleBoardCount === 'number' &&
      opts.visibleBoardCount > 0 &&
      opts.visibleBoardCount <= smallCap
    ) {
      return 'lod2';
    }
  }

  switch (previousTier) {
    case 'culled':
    case 'lod0': {
      if (screenWidthPx >= lod2UpPx && !isGesturing) return 'lod2';
      if (screenWidthPx >= LOD0_TO_LOD1_UP_PX) return 'lod1';
      return 'lod0';
    }
    case 'lod1': {
      if (screenWidthPx < lod0DownPx) return 'lod0';
      if (screenWidthPx >= lod2UpPx && !isGesturing) return 'lod2';
      return 'lod1';
    }
    case 'lod2': {
      if (screenWidthPx < lod2DownPx) {
        return screenWidthPx < lod0DownPx ? 'lod0' : 'lod1';
      }
      return 'lod2';
    }
  }
}

export interface HydratedEntry {
  boardId: string;
  domNodeCount: number;
  lastAccessedAt: number;
  contentHash: string;
}

export interface PoolReconcilePlan {
  toHydrate: string[];
  toDemoteToLod1: string[];
  toUnmount: string[];
}

/**
 * Strict Shadow DOM LRU HydrationPool capping live hydrated artboards (K <= 16)
 * and total live DOM nodes (<= 6000) across any workspace size (50–500+ boards).
 */
export class HydrationPool {
  private budget: HydrationBudget;
  private readonly liveEntries: Map<string, HydratedEntry>;
  private readonly knownNodeCounts: Map<string, number>;
  private totalDomNodes = 0;

  constructor(budget: Partial<HydrationBudget> = {}) {
    this.budget = { ...DEFAULT_HYDRATION_BUDGET, ...budget };
    this.liveEntries = new Map<string, HydratedEntry>();
    this.knownNodeCounts = new Map<string, number>();
  }

  public getBudget(): HydrationBudget {
    return { ...this.budget };
  }

  public setBudget(budget: Partial<HydrationBudget>): void {
    this.budget = { ...this.budget, ...budget };
  }

  public getLiveCount(): number {
    return this.liveEntries.size;
  }

  public getTotalDomNodes(): number {
    return this.totalDomNodes;
  }

  public isHydrated(boardId: string): boolean {
    return this.liveEntries.has(boardId);
  }

  public getHydratedIds(): string[] {
    return Array.from(this.liveEntries.keys());
  }

  public recordMounted(boardId: string, domNodeCount: number, contentHash: string, nowMs: number): void {
    const safeNodes = Math.max(1, Math.floor(domNodeCount));
    const existing = this.liveEntries.get(boardId);
    if (existing) {
      this.totalDomNodes -= existing.domNodeCount;
    }
    this.liveEntries.set(boardId, {
      boardId,
      domNodeCount: safeNodes,
      lastAccessedAt: nowMs,
      contentHash,
    });
    this.knownNodeCounts.set(boardId, safeNodes);
    this.totalDomNodes += safeNodes;
  }

  public touch(boardId: string, nowMs: number): void {
    const existing = this.liveEntries.get(boardId);
    if (existing) {
      existing.lastAccessedAt = nowMs;
    }
  }

  public recordUnmounted(boardId: string): void {
    const existing = this.liveEntries.get(boardId);
    if (!existing) return;
    this.totalDomNodes = Math.max(0, this.totalDomNodes - existing.domNodeCount);
    this.liveEntries.delete(boardId);
  }

  /**
   * Reconcile desired LOD2 boards against strict LRU & DOM-node caps.
   * Phase 1 evicts off-screen non-pinned boards in LRU order.
   * Phase 2 evicts visible non-pinned boards furthest from viewport center -> LOD1.
   */
  public reconcile(params: {
    desiredLod2Ids: ReadonlySet<string>;
    prefetchIds: ReadonlySet<string>;
    pinnedIds: ReadonlySet<string>;
    boardCenters: ReadonlyMap<string, Point2D>;
    viewportCenter: Point2D;
    nowMs: number;
    estimatedNodesPerNewBoard?: number;
    deferCandidateEvictions?: boolean;
  }): PoolReconcilePlan {
    const {
      desiredLod2Ids,
      prefetchIds,
      pinnedIds,
      boardCenters,
      viewportCenter,
      nowMs,
      estimatedNodesPerNewBoard = 250,
      deferCandidateEvictions = false,
    } = params;

    const toUnmount: string[] = [];
    const toDemoteToLod1: string[] = [];

    // Touch active desired/pinned entries
    for (const id of desiredLod2Ids) {
      this.touch(id, nowMs);
    }
    for (const id of pinnedIds) {
      this.touch(id, nowMs);
    }

    // Step 1: Unmount anything outside prefetch ring unless pinned
    for (const id of Array.from(this.liveEntries.keys())) {
      if (!prefetchIds.has(id) && !pinnedIds.has(id)) {
        toUnmount.push(id);
        this.recordUnmounted(id);
      }
    }

    // Step 2: Sort new hydration candidates (pinned first, then closest to viewport center)
    const distSq = (id: string): number => {
      const center = boardCenters.get(id);
      if (!center) return Number.MAX_SAFE_INTEGER;
      const dx = center.x - viewportCenter.x;
      const dy = center.y - viewportCenter.y;
      return dx * dx + dy * dy;
    };

    const candidates: string[] = [];
    for (const id of desiredLod2Ids) {
      if (!this.liveEntries.has(id)) {
        candidates.push(id);
      }
    }
    candidates.sort((a, b) => {
      const aPinned = pinnedIds.has(a) ? 0 : 1;
      const bPinned = pinnedIds.has(b) ? 0 : 1;
      if (aPinned !== bPinned) return aPinned - bPinned;
      return distSq(a) - distSq(b);
    });

    // Step 3: Evict live entries to make room or enforce existing cap
    const targetNeededCount = Math.min(this.budget.maxLiveBoards, this.liveEntries.size + candidates.length);
    const evictable = Array.from(this.liveEntries.values()).filter((e) => !pinnedIds.has(e.boardId));

    // Sort evictable: off-desired first (LRU), then visible furthest from viewport center
    evictable.sort((a, b) => {
      const aDesired = desiredLod2Ids.has(a.boardId) ? 1 : 0;
      const bDesired = desiredLod2Ids.has(b.boardId) ? 1 : 0;
      if (aDesired !== bDesired) return aDesired - bDesired;
      if (aDesired === 0) return a.lastAccessedAt - b.lastAccessedAt;
      return distSq(b.boardId) - distSq(a.boardId);
    });

    const toHydrate: string[] = [];
    let projectedBoards = this.liveEntries.size;
    let projectedNodes = this.totalDomNodes;

    // First enforce caps on currently live boards (never evict the sole remaining desired board
    // just because a single heavy artboard exceeds maxTotalDomNodes — prevents infinite strobe flicker)
    while (
      evictable.length > 0 &&
      (projectedBoards > this.budget.maxLiveBoards || projectedNodes > this.budget.maxTotalDomNodes)
    ) {
      const victim = evictable[0];
      if (!victim) break;
      if (
        projectedBoards <= this.budget.maxLiveBoards &&
        projectedBoards <= 1 &&
        desiredLod2Ids.has(victim.boardId)
      ) {
        break;
      }
      evictable.shift();
      toDemoteToLod1.push(victim.boardId);
      projectedBoards--;
      projectedNodes -= victim.domNodeCount;
      this.recordUnmounted(victim.boardId);
    }

    // Then admit sorted candidates, evicting lower-priority non-pinned boards if needed
    for (let i = 0; i < candidates.length; i++) {
      const candidateId = candidates[i];
      if (!candidateId) continue;
      const candidatePinned = pinnedIds.has(candidateId);
      if (deferCandidateEvictions && !candidatePinned) continue;
      const candidateNodes = this.knownNodeCounts.get(candidateId) ?? estimatedNodesPerNewBoard;

      while (
        evictable.length > 0 &&
        (projectedBoards + 1 > this.budget.maxLiveBoards ||
          projectedNodes + candidateNodes > this.budget.maxTotalDomNodes)
      ) {
        const victim = evictable[0];
        if (!victim) break;
        // Require a 1.35x center-distance margin before evicting an already-live desired board
        // for a non-pinned candidate so scrolling doesn't ping-pong adjacent boards.
        if (
          !candidatePinned &&
          desiredLod2Ids.has(victim.boardId) &&
          distSq(victim.boardId) <= distSq(candidateId) * 1.35
        ) {
          break;
        }
        // Avoid evicting the last live desired board for a non-pinned oversized candidate
        if (
          !candidatePinned &&
          candidateNodes > this.budget.maxTotalDomNodes &&
          projectedBoards <= 1 &&
          desiredLod2Ids.has(victim.boardId)
        ) {
          break;
        }
        evictable.shift();
        toDemoteToLod1.push(victim.boardId);
        projectedBoards--;
        projectedNodes -= victim.domNodeCount;
        this.recordUnmounted(victim.boardId);
      }

      const fitsBoardCap = projectedBoards + 1 <= this.budget.maxLiveBoards || candidatePinned;
      const fitsNodeCap =
        projectedNodes + candidateNodes <= this.budget.maxTotalDomNodes ||
        projectedBoards === 0 ||
        candidatePinned;

      if (fitsBoardCap && fitsNodeCap && projectedBoards < targetNeededCount + (candidatePinned ? 1 : 0)) {
        toHydrate.push(candidateId);
        projectedBoards++;
        projectedNodes += candidateNodes;
      }
    }

    return { toHydrate, toDemoteToLod1, toUnmount };
  }
}

export interface DisposableBitmapLike {
  width: number;
  height: number;
  close?: () => void;
}

interface BitmapCacheRecord<T extends DisposableBitmapLike> {
  key: string;
  hash: string;
  bitmap: T;
  bytes: number;
}

/**
 * Byte-budgeted LRU cache for decoded LOD1 snapshot bitmaps (`<= 128 MiB`),
 * explicitly calling `.close()` on eviction to release GPU/RAM immediately.
 */
export class BitmapLruCache<T extends DisposableBitmapLike> {
  private maxBytes: number;
  private readonly entries: Map<string, BitmapCacheRecord<T>>;
  private currentBytes = 0;

  constructor(maxBytes = DEFAULT_HYDRATION_BUDGET.maxBitmapBytes) {
    this.maxBytes = Math.max(1024, maxBytes);
    this.entries = new Map<string, BitmapCacheRecord<T>>();
  }

  public getMaxBytes(): number {
    return this.maxBytes;
  }

  /**
   * Dynamically adjust the byte budget (e.g., shrinking from 128 MiB desktop to
   * 32 MiB mobile) and immediately evict + `.close()` oldest bitmaps until within cap.
   */
  public setMaxBytes(maxBytes: number): number {
    this.maxBytes = Math.max(1024, maxBytes);
    let evicted = 0;
    while (this.currentBytes > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.currentBytes = Math.max(0, this.currentBytes - oldest.bytes);
        oldest.bitmap.close?.();
        evicted++;
      }
      this.entries.delete(oldestKey);
    }
    return evicted;
  }

  public delete(boardId: string): boolean {
    const prev = this.entries.get(boardId);
    if (!prev) return false;
    this.currentBytes = Math.max(0, this.currentBytes - prev.bytes);
    prev.bitmap.close?.();
    this.entries.delete(boardId);
    return true;
  }

  public getBytes(): number {
    return this.currentBytes;
  }

  public size(): number {
    return this.entries.size;
  }

  public get(boardId: string, expectedHash?: string): T | undefined {
    const rec = this.entries.get(boardId);
    if (!rec) return undefined;
    if (expectedHash && rec.hash !== expectedHash) {
      return undefined;
    }
    // Refresh LRU recency
    this.entries.delete(boardId);
    this.entries.set(boardId, rec);
    return rec.bitmap;
  }

  public set(boardId: string, hash: string, bitmap: T): void {
    const bytes = Math.max(4, Math.floor(bitmap.width * bitmap.height * 4));
    const prev = this.entries.get(boardId);
    if (prev) {
      this.currentBytes = Math.max(0, this.currentBytes - prev.bytes);
      prev.bitmap.close?.();
      this.entries.delete(boardId);
    }

    this.entries.set(boardId, { key: boardId, hash, bitmap, bytes });
    this.currentBytes += bytes;

    while (this.currentBytes > this.maxBytes && this.entries.size > 1) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.currentBytes = Math.max(0, this.currentBytes - oldest.bytes);
        oldest.bitmap.close?.();
      }
      this.entries.delete(oldestKey);
    }
  }

  public clear(): void {
    for (const rec of this.entries.values()) {
      rec.bitmap.close?.();
    }
    this.entries.clear();
    this.currentBytes = 0;
  }
}
