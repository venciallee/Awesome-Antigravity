/**
 * Plane 0 Canvas2D Renderer:
 * - Single-draw-call `CanvasPattern` zoom-adaptive dot grid (replaces 2,448–26,015 fillRect/frame)
 * - Cached DPR backing-store dimensions (zero redundant canvas wipes)
 * - LOD0/LOD1 real thumbnail painting backed by `BitmapLruCache` + bounded LRU `HTMLImageElement` cache
 * - Fast Canvas2D fallback flow drawing during active pan/zoom or >120 edges
 */

import type { CameraState, ViewportSize } from '../camera.ts';
import { projectWorldRectToScreen } from '../camera.ts';
import type { VisibleFlowEdge } from '../flow-layer.ts';
import { drawFlowsOnCanvas2D } from '../flow-layer.ts';
import { normalizeBoardStatus } from '../library-view.ts';
import type { BitmapLruCache, BoardSpatialEntry, DisposableBitmapLike } from '../lod.ts';
import { LOD_LABEL_MIN_SCREEN_WIDTH_PX } from './constants.ts';
import type { BoardManifestItem } from './types.ts';

export interface ThumbnailImageLike {
  complete: boolean;
  naturalWidth: number;
  src: string;
}

export interface ThumbnailImageRecord<TImg extends ThumbnailImageLike = HTMLImageElement> {
  hash: string;
  img: TImg;
  dataUri: string;
}

export interface Plane0RenderParams {
  viewport: ViewportSize;
  dpr: number;
  camera: CameraState;
  surfaceMode: 'light' | 'dark';
  totalBoardCount: number;
  visibleBoards: readonly BoardSpatialEntry[];
  mountedBoardIds: ReadonlySet<string>;
  boardsById: Readonly<Record<string, BoardManifestItem>>;
  fastFlows: readonly VisibleFlowEdge[];
  shimmerPhase?: number;
}

export interface Plane0RendererOptions {
  maxThumbnailImages?: number;
  createPatternTile?: (stepPx: number, dpr: number, dotColor: string) => CanvasImageSource | null;
}

interface CachedDotPattern {
  stepPx: number;
  dpr: number;
  surfaceMode: 'light' | 'dark';
  pattern: CanvasPattern | null;
}

/**
 * Binary-search ellipsis truncation for Canvas2D text so board titles never get
 * horizontally squashed by `ctx.fillText(str, x, y, maxWidth)` in narrow side panes.
 */
export function truncateCanvasText(
  ctx: Pick<CanvasRenderingContext2D, 'measureText'> | { measureText?: (t: string) => { width: number } },
  text: string,
  maxWidth: number,
): string {
  if (!text || !Number.isFinite(maxWidth) || maxWidth <= 0) return '';
  const measure =
    typeof ctx.measureText === 'function'
      ? (s: string) => ctx.measureText!(s).width
      : (s: string) => s.length * 6.5;

  if (measure(text) <= maxWidth) return text;
  const ellipsis = '…';
  if (measure(ellipsis) > maxWidth) return '';

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}${ellipsis}`;
    if (measure(candidate) <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const trimmed = text.slice(0, lo).trimEnd();
  return trimmed ? `${trimmed}${ellipsis}` : ellipsis;
}

function isNearWhiteColor(raw: string | undefined): boolean {
  if (!raw) return true;
  const clean = raw.trim().toLowerCase();
  if (clean === '#fff' || clean === '#ffffff' || clean === '#fafafa' || clean === '#f5f5f7' || clean === 'white') {
    return true;
  }
  const m = clean.match(/^#([0-9a-f]{6})$/);
  if (!m?.[1]) return false;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return r >= 235 && g >= 235 && b >= 235;
}

function defaultCreatePatternTile(
  stepPx: number,
  dpr: number,
  dotColor: string,
): CanvasImageSource | null {
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  const pxW = Math.max(1, Math.round(stepPx * dpr));
  tile.width = pxW;
  tile.height = pxW;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;
  tctx.fillStyle = dotColor;
  const dotSize = Math.max(1, Math.round(dpr));
  tctx.fillRect(0, 0, dotSize, dotSize);
  return tile;
}

export class Plane0Renderer<
  TBitmap extends DisposableBitmapLike = ImageBitmap,
  TImg extends ThumbnailImageLike = HTMLImageElement,
> {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly bitmapCache: BitmapLruCache<TBitmap>;
  private readonly createPatternTile: (
    stepPx: number,
    dpr: number,
    dotColor: string,
  ) => CanvasImageSource | null;

  private readonly thumbnailImages = new Map<string, ThumbnailImageRecord<TImg>>();
  private maxThumbnailImages: number;
  private cachedBackingW = 0;
  private cachedBackingH = 0;
  private cachedCssW = 0;
  private cachedCssH = 0;
  private cachedDpr = 0;
  private cachedDotPattern: CachedDotPattern | null = null;
  private readonly labelTruncCache = new Map<string, string>();
  private patternRebuildCount = 0;
  private lastGridDrawCalls = 0;

  constructor(
    canvas: HTMLCanvasElement,
    bitmapCache: BitmapLruCache<TBitmap>,
    opts: Plane0RendererOptions = {},
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bitmapCache = bitmapCache;
    this.maxThumbnailImages = Math.max(1, opts.maxThumbnailImages ?? 64);
    this.createPatternTile = opts.createPatternTile ?? defaultCreatePatternTile;
  }

  public getPatternRebuildCount(): number {
    return this.patternRebuildCount;
  }

  public getLastGridDrawCalls(): number {
    return this.lastGridDrawCalls;
  }

  public getThumbnailImageCount(): number {
    return this.thumbnailImages.size;
  }

  /**
   * Resize Canvas2D backing store ONLY when `(w, h, dpr)` actually changed,
   * avoiding unnecessary GPU backing-store reallocation and clears.
   */
  public syncCanvasSize(viewport: ViewportSize, dpr: number): boolean {
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const targetBackingW = Math.max(1, Math.round(viewport.w * safeDpr));
    const targetBackingH = Math.max(1, Math.round(viewport.h * safeDpr));

    if (
      targetBackingW === this.cachedBackingW &&
      targetBackingH === this.cachedBackingH &&
      viewport.w === this.cachedCssW &&
      viewport.h === this.cachedCssH &&
      safeDpr === this.cachedDpr
    ) {
      return false;
    }

    this.cachedBackingW = targetBackingW;
    this.cachedBackingH = targetBackingH;
    this.cachedCssW = viewport.w;
    this.cachedCssH = viewport.h;
    this.cachedDpr = safeDpr;

    this.canvas.width = targetBackingW;
    this.canvas.height = targetBackingH;
    if (this.canvas.style) {
      this.canvas.style.width = `${viewport.w}px`;
      this.canvas.style.height = `${viewport.h}px`;
    }
    return true;
  }

  /** Adjust bounded LRU cap for decoded HTMLImageElement thumbnails (e.g., 24 on mobile). */
  public setMaxThumbnailImages(max: number): number {
    this.maxThumbnailImages = Math.max(1, Math.floor(max));
    let evicted = 0;
    while (this.thumbnailImages.size > this.maxThumbnailImages) {
      const oldestKey = this.thumbnailImages.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.thumbnailImages.get(oldestKey);
      if (oldest) {
        oldest.img.src = '';
        evicted++;
      }
      this.thumbnailImages.delete(oldestKey);
    }
    return evicted;
  }

  public setThumbnailImage(boardId: string, hash: string, img: TImg, dataUri: string): void {
    const prev = this.thumbnailImages.get(boardId);
    if (prev) {
      if (prev.img !== img) prev.img.src = '';
      this.thumbnailImages.delete(boardId);
    }
    this.thumbnailImages.set(boardId, { hash, img, dataUri });
    while (this.thumbnailImages.size > this.maxThumbnailImages) {
      const oldestKey = this.thumbnailImages.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.thumbnailImages.get(oldestKey);
      if (oldest) oldest.img.src = '';
      this.thumbnailImages.delete(oldestKey);
    }
  }

  public getThumbnailImage(
    boardId: string,
    expectedHash?: string,
  ): ThumbnailImageRecord<TImg> | undefined {
    const rec = this.thumbnailImages.get(boardId);
    if (!rec) return undefined;
    if (expectedHash && rec.hash !== expectedHash) return undefined;
    // Refresh LRU recency
    this.thumbnailImages.delete(boardId);
    this.thumbnailImages.set(boardId, rec);
    return rec;
  }

  public hasThumbnailForHash(boardId: string, hash: string): boolean {
    if (this.bitmapCache.get(boardId, hash)) return true;
    const rec = this.thumbnailImages.get(boardId);
    return Boolean(rec && rec.hash === hash);
  }

  public deleteThumbnail(boardId: string): void {
    const rec = this.thumbnailImages.get(boardId);
    if (rec) {
      rec.img.src = '';
      this.thumbnailImages.delete(boardId);
    }
    this.bitmapCache.delete(boardId);
  }

  public clearThumbnails(): void {
    for (const rec of this.thumbnailImages.values()) {
      rec.img.src = '';
    }
    this.thumbnailImages.clear();
    this.bitmapCache.clear();
  }

  public render(params: Plane0RenderParams): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const { viewport, dpr, camera: cam, surfaceMode, totalBoardCount, visibleBoards, mountedBoardIds, boardsById, fastFlows, shimmerPhase } = params;
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    this.syncCanvasSize(viewport, safeDpr);

    const w = viewport.w;
    const h = viewport.h;
    this.lastGridDrawCalls = 0;

    ctx.save();
    ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Zoom-adaptive dot grid rendered in 1 single CanvasPattern fillRect call (P1-1)
    if (totalBoardCount > 0) {
      const rawStep = 24 * cam.z;
      const step = rawStep < 12 ? rawStep * 4 : rawStep < 24 ? rawStep * 2 : rawStep;
      const quantStep = Math.round(step * 4) / 4;
      if (quantStep >= 10) {
        const startX = ((cam.tx % quantStep) + quantStep) % quantStep;
        const startY = ((cam.ty % quantStep) + quantStep) % quantStep;
        this.drawDotGridPattern(ctx, w, h, quantStep, startX, startY, safeDpr, surfaceMode);
      }
    }

    // Draw real LOD0/LOD1 cached bitmap or SVG thumbnails for non-hydrated boards
    const borderStroke = surfaceMode === 'dark' ? 'rgba(255,255,255,0.16)' : 'rgba(20,20,19,0.16)';
    const labelColor = surfaceMode === 'dark' ? '#A1A1AA' : '#52525B';
    const focusColor = surfaceMode === 'dark' ? 'rgba(255,255,255,0.65)' : 'rgba(24,24,27,0.55)';

    for (let i = 0; i < visibleBoards.length; i++) {
      const b = visibleBoards[i];
      if (!b || mountedBoardIds.has(b.id)) continue;

      const s = projectWorldRectToScreen({ x: b.x, y: b.y, w: b.w, h: b.h }, cam);
      const bmp = this.bitmapCache.get(b.id, b.contentHash);
      const thumbEntry = this.getThumbnailImage(b.id, b.contentHash) ?? this.thumbnailImages.get(b.id);
      const thumbImg =
        thumbEntry && thumbEntry.img.complete && thumbEntry.img.naturalWidth > 0 ? thumbEntry.img : null;

      if ((bmp || thumbImg) && s.w >= 14) {
        ctx.drawImage((bmp ?? thumbImg) as unknown as CanvasImageSource, s.x, s.y, s.w, s.h);
      } else {
        // Dark-theme aware placeholder shown briefly while Shadow DOM or JPEG snapshot loads
        const isDark = surfaceMode === 'dark';
        const placeholderBg = isDark
          ? isNearWhiteColor(b.dominantBg)
            ? '#1A1A1F'
            : b.dominantBg
          : b.dominantBg || '#FFFFFF';
        const shimmerPrimary = isDark ? 'rgba(255,255,255,0.095)' : 'rgba(24,24,27,0.095)';
        const shimmerSecondary = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(24,24,27,0.055)';

        ctx.fillStyle = placeholderBg;
        ctx.fillRect(s.x, s.y, s.w, s.h);
        if (s.w >= 24) {
          ctx.fillStyle = shimmerPrimary;
          ctx.fillRect(s.x + s.w * 0.08, s.y + s.h * 0.06, s.w * 0.56, Math.max(3, s.h * 0.045));
          ctx.fillStyle = shimmerSecondary;
          ctx.fillRect(s.x + s.w * 0.08, s.y + s.h * 0.15, s.w * 0.84, Math.max(3, s.h * 0.16));
          ctx.fillRect(s.x + s.w * 0.08, s.y + s.h * 0.36, s.w * 0.4, Math.max(3, s.h * 0.14));
          ctx.fillRect(s.x + s.w * 0.52, s.y + s.h * 0.36, s.w * 0.4, Math.max(3, s.h * 0.14));
          if (
            typeof shimmerPhase === 'number' &&
            Number.isFinite(shimmerPhase) &&
            typeof ctx.createLinearGradient === 'function'
          ) {
            const sweepStart = s.x - s.w * 0.6 + shimmerPhase * s.w * 2.2;
            const grad = ctx.createLinearGradient(sweepStart, s.y, sweepStart + s.w * 0.6, s.y + s.h * 0.15);
            const sheen = isDark ? 'rgba(255,255,255,0.085)' : 'rgba(24,24,27,0.065)';
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(0.5, sheen);
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(s.x, s.y, s.w, s.h);
          }
        }
      }

      ctx.strokeStyle = borderStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5, Math.round(s.w), Math.round(s.h));

      if (s.w >= LOD_LABEL_MIN_SCREEN_WIDTH_PX) {
        const boardMeta = boardsById[b.id];
        const status = normalizeBoardStatus(boardMeta?.status);
        const dotColor =
          status === 'approved'
            ? '#34D399'
            : status === 'in-review'
              ? '#FBBF24'
              : status === 'implemented'
                ? '#3B82F6'
                : '#71717A';
        ctx.fillStyle = dotColor;
        ctx.beginPath();
        ctx.arc(s.x + 4, s.y - 10, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = labelColor;
        ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
        const labelMaxW = Math.max(20, s.w - (s.w >= 64 ? 30 : 16));
        const labelStr = status === 'approved' ? `${b.label} 🔒` : b.label;
        const truncKey = `${labelStr}\0${Math.floor(labelMaxW / 6)}`;
        let displayLabel = this.labelTruncCache.get(truncKey);
        if (displayLabel === undefined) {
          displayLabel = truncateCanvasText(ctx, labelStr, labelMaxW);
          if (this.labelTruncCache.size >= 512) this.labelTruncCache.clear();
          this.labelTruncCache.set(truncKey, displayLabel);
        }
        if (displayLabel) {
          ctx.fillText(displayLabel, s.x + 11, s.y - 6);
        }

        if (s.w >= 64) {
          ctx.fillStyle = focusColor;
          ctx.font = '600 11px -apple-system, system-ui, sans-serif';
          ctx.fillText('↗', s.x + s.w - 13, s.y - 6);
        }
      }
    }

    if (fastFlows.length > 0) {
      drawFlowsOnCanvas2D(ctx, fastFlows, cam);
    }

    ctx.restore();
  }

  public dispose(): void {
    this.clearThumbnails();
    this.cachedDotPattern = null;
    this.labelTruncCache.clear();
  }

  private drawDotGridPattern(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    stepPx: number,
    startX: number,
    startY: number,
    dpr: number,
    surfaceMode: 'light' | 'dark',
  ): void {
    const dotColor = surfaceMode === 'dark' ? 'rgba(255,255,255,0.065)' : 'rgba(0,0,0,0.06)';

    if (
      !this.cachedDotPattern ||
      this.cachedDotPattern.stepPx !== stepPx ||
      this.cachedDotPattern.dpr !== dpr ||
      this.cachedDotPattern.surfaceMode !== surfaceMode
    ) {
      const tile = this.createPatternTile(stepPx, dpr, dotColor);
      const pattern = tile && typeof ctx.createPattern === 'function' ? ctx.createPattern(tile, 'repeat') : null;
      this.cachedDotPattern = { stepPx, dpr, surfaceMode, pattern };
      this.patternRebuildCount++;
    }

    const pattern = this.cachedDotPattern.pattern;
    if (pattern) {
      if (typeof pattern.setTransform === 'function' && typeof DOMMatrix === 'function') {
        const m = new DOMMatrix().translate(startX, startY).scale(1 / dpr);
        pattern.setTransform(m);
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.save();
        ctx.translate(startX, startY);
        ctx.scale(1 / dpr, 1 / dpr);
        ctx.fillStyle = pattern;
        ctx.fillRect(-startX * dpr, -startY * dpr, (w + stepPx) * dpr, (h + stepPx) * dpr);
        ctx.restore();
      }
      this.lastGridDrawCalls = 1;
      return;
    }

    // Minimal safe fallback only when CanvasPattern is unavailable in host runtime
    ctx.fillStyle = dotColor;
    for (let gx = startX; gx < w; gx += stepPx) {
      for (let gy = startY; gy < h; gy += stepPx) {
        ctx.fillRect(Math.round(gx), Math.round(gy), 1, 1);
        this.lastGridDrawCalls++;
      }
    }
  }
}
