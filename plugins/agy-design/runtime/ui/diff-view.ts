/**
 * Zero-Dependency CSP-Safe Visual & Structural Diff Overlay.
 * Supports 4 visual comparison modes (Synced Side-by-Side, CSS `clip-path` Split Curtain,
 * Onion-Skin / `mix-blend-mode: difference`, and Pure-TS YIQ Perceptual Pixel-Diff Heatmap)
 * plus `data-ue-id`-keyed Structural Diff Rail with capability-gated `updateModelContext()`.
 */

import type { Rect2D } from './camera.ts';
import type { ModelContextBlock } from './rpc-client.ts';
import { escapeHtml } from './ue/dom-utils.ts';

export type VisualDiffMode = 'side-by-side' | 'curtain' | 'onion' | 'heatmap';

export interface ImageRgbaLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface YiqDiffRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  changedPixels: number;
}

export interface YiqDiffResult {
  width: number;
  height: number;
  mismatchPixels: number;
  totalPixels: number;
  mismatchRatio: number;
  diffRgba: Uint8ClampedArray;
  regions: YiqDiffRegion[];
}

export interface StructuralNodeSnapshot {
  ueId: string;
  tag: string;
  label?: string;
  text?: string;
  rect?: Rect2D;
  styles?: Record<string, string>;
}

export interface StructuralDiffItem {
  ueId: string;
  kind: 'added' | 'removed' | 'text' | 'style' | 'geometry';
  label: string;
  before?: string;
  after?: string;
  deltaPx?: { dx: number; dy: number; dw: number; dh: number };
}

export interface StructuralDiffSummary {
  added: number;
  removed: number;
  textChanged: number;
  styleChanged: number;
  geometryChanged: number;
  items: StructuralDiffItem[];
}

interface SurfaceInfo { boardId:string; mode:'light'|'dark' }

export interface DiffPairPayload {
  leftSurface?:SurfaceInfo;
  rightSurface?:SurfaceInfo;
  mode: 'git' | 'boards' | 'live';
  leftLabel: string;
  rightLabel: string;
  leftHtml?: string;
  rightHtml?: string;
  leftCss?: string;
  rightCss?: string;
  leftImageDataUri?: string;
  rightImageDataUri?: string;
  boardWidth?: number;
  boardHeight?: number;
  structuralItems?: StructuralDiffItem[];
}

/**
 * Pure-TS YIQ perceptual color-distance pixel diff (zero external deps).
 * Identical images return mismatchPixels === 0 and mismatchRatio === 0.
 */
export function computeYiqDiff(
  imgA: ImageRgbaLike,
  imgB: ImageRgbaLike,
  threshold = 0.12,
): YiqDiffResult {
  const width = Math.min(imgA.width, imgB.width);
  const height = Math.min(imgA.height, imgB.height);
  const totalPixels = Math.max(1, width * height);
  const diffRgba = new Uint8ClampedArray(width * height * 4);
  const maxDelta = 35215 * threshold * threshold;

  const tileSize = 16;
  const tilesX = Math.ceil(width / tileSize);
  const tilesY = Math.ceil(height / tileSize);
  const tileCounts = new Uint32Array(tilesX * tilesY);

  let mismatchPixels = 0;

  for (let y = 0; y < height; y++) {
    const rowA = y * imgA.width;
    const rowB = y * imgB.width;
    const rowOut = y * width;
    const ty = (y / tileSize) | 0;

    for (let x = 0; x < width; x++) {
      const ia = (rowA + x) * 4;
      const ib = (rowB + x) * 4;
      const io = (rowOut + x) * 4;

      const r1 = imgA.data[ia] ?? 0;
      const g1 = imgA.data[ia + 1] ?? 0;
      const b1 = imgA.data[ia + 2] ?? 0;
      const a1 = imgA.data[ia + 3] ?? 255;

      const r2 = imgB.data[ib] ?? 0;
      const g2 = imgB.data[ib + 1] ?? 0;
      const b2 = imgB.data[ib + 2] ?? 0;
      const a2 = imgB.data[ib + 3] ?? 255;

      const dr = r1 - r2;
      const dg = g1 - g2;
      const db = b1 - b2;
      const da = a1 - a2;

      if (dr === 0 && dg === 0 && db === 0 && da === 0) {
        const gray = Math.round((r1 * 0.299 + g1 * 0.587 + b1 * 0.114) * 0.28 + 180);
        diffRgba[io] = gray;
        diffRgba[io + 1] = gray;
        diffRgba[io + 2] = gray;
        diffRgba[io + 3] = 255;
        continue;
      }

      const yDelta = dr * 0.29889531 + dg * 0.58662247 + db * 0.11448223;
      const iDelta = dr * 0.59597799 - dg * 0.2741761 - db * 0.32180189;
      const qDelta = dr * 0.21147017 - dg * 0.52261711 + db * 0.31114694;
      const perceptual =
        0.5053 * yDelta * yDelta + 0.299 * iDelta * iDelta + 0.1957 * qDelta * qDelta + da * da * 0.35;

      if (perceptual > maxDelta) {
        mismatchPixels++;
        const tileIdx = ty * tilesX + ((x / tileSize) | 0);
        tileCounts[tileIdx] = (tileCounts[tileIdx] ?? 0) + 1;
        diffRgba[io] = 225;
        diffRgba[io + 1] = 29;
        diffRgba[io + 2] = 72;
        diffRgba[io + 3] = 255;
      } else {
        const gray = Math.round((r1 * 0.299 + g1 * 0.587 + b1 * 0.114) * 0.28 + 180);
        diffRgba[io] = gray;
        diffRgba[io + 1] = gray;
        diffRgba[io + 2] = gray;
        diffRgba[io + 3] = 255;
      }
    }
  }

  const regions: YiqDiffRegion[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const cnt = tileCounts[ty * tilesX + tx] ?? 0;
      if (cnt > 0) {
        regions.push({
          x: tx * tileSize,
          y: ty * tileSize,
          w: Math.min(tileSize, width - tx * tileSize),
          h: Math.min(tileSize, height - ty * tileSize),
          changedPixels: cnt,
        });
      }
    }
  }

  return {
    width,
    height,
    mismatchPixels,
    totalPixels,
    mismatchRatio: mismatchPixels / totalPixels,
    diffRgba,
    regions,
  };
}

/**
 * Deterministic `data-ue-id`-keyed structural diff between Base and Head element snapshots.
 */
export function computeStructuralUeDiff(
  leftNodes: readonly StructuralNodeSnapshot[],
  rightNodes: readonly StructuralNodeSnapshot[],
): StructuralDiffSummary {
  const leftById = new Map<string, StructuralNodeSnapshot>();
  const rightById = new Map<string, StructuralNodeSnapshot>();
  for (const n of leftNodes) leftById.set(n.ueId, n);
  for (const n of rightNodes) rightById.set(n.ueId, n);

  const items: StructuralDiffItem[] = [];
  let added = 0;
  let removed = 0;
  let textChanged = 0;
  let styleChanged = 0;
  let geometryChanged = 0;

  for (const [ueId, left] of leftById.entries()) {
    const right = rightById.get(ueId);
    const label = left.label || `${left.tag}#${ueId}`;
    if (!right) {
      removed++;
      items.push({ ueId, kind: 'removed', label, before: left.text || left.tag });
      continue;
    }

    if ((left.text ?? '').trim() !== (right.text ?? '').trim()) {
      textChanged++;
      items.push({
        ueId,
        kind: 'text',
        label,
        before: left.text ?? '',
        after: right.text ?? '',
      });
    }

    if (left.styles || right.styles) {
      const lStyles = left.styles ?? {};
      const rStyles = right.styles ?? {};
      const allKeys = new Set([...Object.keys(lStyles), ...Object.keys(rStyles)]);
      const changedPairs: string[] = [];
      const beforePairs: string[] = [];
      for (const k of allKeys) {
        const lv = lStyles[k] ?? '';
        const rv = rStyles[k] ?? '';
        if (lv !== rv) {
          beforePairs.push(`${k}: ${lv || 'unset'}`);
          changedPairs.push(`${k}: ${rv || 'unset'}`);
        }
      }
      if (changedPairs.length > 0) {
        styleChanged++;
        items.push({
          ueId,
          kind: 'style',
          label,
          before: beforePairs.join('; '),
          after: changedPairs.join('; '),
        });
      }
    }

    if (left.rect && right.rect) {
      const dx = Math.round(right.rect.x - left.rect.x);
      const dy = Math.round(right.rect.y - left.rect.y);
      const dw = Math.round(right.rect.w - left.rect.w);
      const dh = Math.round(right.rect.h - left.rect.h);
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1 || Math.abs(dw) >= 1 || Math.abs(dh) >= 1) {
        geometryChanged++;
        items.push({
          ueId,
          kind: 'geometry',
          label,
          before: `${Math.round(left.rect.x)},${Math.round(left.rect.y)} ${Math.round(left.rect.w)}×${Math.round(left.rect.h)}`,
          after: `${Math.round(right.rect.x)},${Math.round(right.rect.y)} ${Math.round(right.rect.w)}×${Math.round(right.rect.h)}`,
          deltaPx: { dx, dy, dw, dh },
        });
      }
    }
  }

  for (const [ueId, right] of rightById.entries()) {
    if (!leftById.has(ueId)) {
      added++;
      items.push({
        ueId,
        kind: 'added',
        label: right.label || `${right.tag}#${ueId}`,
        after: right.text || right.tag,
      });
    }
  }

  return { added, removed, textChanged, styleChanged, geometryChanged, items };
}

/** Extract lightweight `data-ue-id` snapshots from raw HTML string (for fast client structural diff). */
export function extractSimpleUeNodesFromHtml(html: string): StructuralNodeSnapshot[] {
  const nodes: StructuralNodeSnapshot[] = [];
  const regex = /<([a-zA-Z0-9-]+)\b([^>]*\bdata-ue-id=["']([^"']+)["'][^>]*)>([^<]*)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const tag = (match[1] ?? 'div').toLowerCase();
    const attrs = match[2] ?? '';
    const ueId = match[3] ?? '';
    const text = (match[4] ?? '').trim();
    const styleMatch = attrs.match(/\bstyle=["']([^"']+)["']/);
    const styles: Record<string, string> = {};
    if (styleMatch?.[1]) {
      for (const decl of styleMatch[1].split(';')) {
        const idx = decl.indexOf(':');
        if (idx > 0) {
          styles[decl.slice(0, idx).trim()] = decl.slice(idx + 1).trim();
        }
      }
    }
    nodes.push({ ueId, tag, text, styles: Object.keys(styles).length > 0 ? styles : undefined });
  }
  return nodes;
}

/** Format selected diff discrepancies for Antigravity `app.updateModelContext()`. */
export function buildDiffDiscrepancyContextBlock(
  title: string,
  items: readonly StructuralDiffItem[],
  mismatchRatio?: number,
): ModelContextBlock {
  const lines = ['<diff-discrepancies>', `comparison: ${title}`];
  if (typeof mismatchRatio === 'number') {
    lines.push(`pixel_mismatch: ${(mismatchRatio * 100).toFixed(2)}%`);
  }
  for (const item of items.slice(0, 20)) {
    lines.push(
      `- [${item.kind}] ue_id=${item.ueId} (${item.label}): ${item.before ?? '∅'} -> ${item.after ?? '∅'}`,
    );
  }
  lines.push('</diff-discrepancies>');

  return {
    type: 'text',
    text: lines.join('\n'),
    _meta: {
      'com.google.antigravity/ui': {
        label: `Diff: ${title} (${items.length} changes)`,
        description: `${items.length} structural discrepancies attached`,
        group: { label: 'Design Diff' },
      },
    },
  };
}

export interface DiffViewCallbacks {
  canAttachToChat: () => boolean;
  onAttachDiscrepancies: (block: ModelContextBlock) => Promise<void>;
  onClose: () => void;
}

export class DiffViewController {
  private readonly rootEl: HTMLElement;
  private readonly cb: DiffViewCallbacks;
  private readonly ac = new AbortController();
  private payload: DiffPairPayload | null = null;
  private visualMode: VisualDiffMode = 'curtain';
  private splitPct = 50;
  private onionOpacity = 0.5;
  private differenceBlend = false;
  private zoom = 0.72;
  private structural: StructuralDiffSummary = {
    added: 0,
    removed: 0,
    textChanged: 0,
    styleChanged: 0,
    geometryChanged: 0,
    items: [],
  };
  private lastMismatchRatio: number | undefined = undefined;

  constructor(rootEl: HTMLElement, callbacks: DiffViewCallbacks) {
    this.rootEl = rootEl;
    this.cb = callbacks;
    this.mountSkeleton();
  }

  public dispose(): void {
    this.ac.abort();
    this.payload = null;
    this.rootEl.dataset.open = 'false';
  }

  public open(payload: DiffPairPayload): void {
    this.payload = payload;
    this.lastMismatchRatio = undefined;
    if (payload.structuralItems) {
      this.structural = {
        added: payload.structuralItems.filter((x) => x.kind === 'added').length,
        removed: payload.structuralItems.filter((x) => x.kind === 'removed').length,
        textChanged: payload.structuralItems.filter((x) => x.kind === 'text').length,
        styleChanged: payload.structuralItems.filter((x) => x.kind === 'style').length,
        geometryChanged: payload.structuralItems.filter((x) => x.kind === 'geometry').length,
        items: payload.structuralItems,
      };
    } else if (payload.leftHtml && payload.rightHtml) {
      this.structural = computeStructuralUeDiff(
        extractSimpleUeNodesFromHtml(payload.leftHtml),
        extractSimpleUeNodesFromHtml(payload.rightHtml),
      );
    } else {
      this.structural = { added: 0, removed: 0, textChanged: 0, styleChanged: 0, geometryChanged: 0, items: [] };
    }

    this.rootEl.dataset.open = 'true';
    this.render();
  }

  public close(): void {
    this.rootEl.dataset.open = 'false';
    this.payload = null;
    this.cb.onClose();
  }

  private mountSkeleton(): void {
    this.rootEl.innerHTML = `
      <div class="diff-shell">
        <div class="diff-topbar diff-header">
          <div class="tb-group diff-header-title">
            <strong id="diff-title">Visual & Structural Diff</strong>
            <span id="diff-metric-pill" class="layer-kind">Ready</span>
          </div>
          <div class="tb-group diff-header-actions">
            <button class="tb-btn" data-dmode="side-by-side">Side-by-Side</button>
            <button class="tb-btn" data-dmode="curtain" data-active="true">Split Curtain</button>
            <button class="tb-btn" data-dmode="onion">Onion-Skin</button>
            <button class="tb-btn" data-dmode="heatmap">YIQ Heatmap</button>
            <button class="tb-btn" id="diff-btn-close">Close ×</button>
          </div>
        </div>
        <div class="diff-body">
          <div class="diff-stage-wrap">
            <div class="diff-controls" id="diff-mode-controls"></div>
            <div class="diff-stage" id="diff-stage"></div>
          </div>
          <aside class="diff-rail">
            <div class="panel-header">
              <span>Structural Diff (data-ue-id)</span>
              <button class="tb-btn" id="diff-btn-attach" style="height:22px;font-size:10px;">Attach to Chat</button>
            </div>
            <div class="panel-body" id="diff-structural-list"></div>
          </aside>
        </div>
      </div>
    `;

    const sig = { signal: this.ac.signal };
    const modeBtns = this.rootEl.querySelectorAll('[data-dmode]');
    for (let i = 0; i < modeBtns.length; i++) {
      const btn = modeBtns[i] as HTMLElement;
      btn.addEventListener(
        'click',
        () => {
          this.visualMode = (btn.dataset.dmode as VisualDiffMode) ?? 'curtain';
          this.render();
        },
        sig,
      );
    }

    this.rootEl.querySelector('#diff-btn-close')?.addEventListener('click', () => this.close(), sig);
    this.rootEl.querySelector('#diff-btn-attach')?.addEventListener(
      'click',
      () => {
        if (!this.payload) return;
        const block = buildDiffDiscrepancyContextBlock(
          `${this.payload.leftLabel} vs ${this.payload.rightLabel}`,
          this.structural.items,
          this.lastMismatchRatio,
        );
        void this.cb.onAttachDiscrepancies(block);
      },
      sig,
    );
  }

  private render(): void {
    if (!this.payload) return;
    const titleEl = this.rootEl.querySelector('#diff-title');
    if (titleEl) {
      titleEl.textContent = `${this.payload.leftLabel}  vs  ${this.payload.rightLabel}`;
    }

    const attachBtn = this.rootEl.querySelector('#diff-btn-attach') as HTMLButtonElement | null;
    if (attachBtn) {
      attachBtn.style.display = this.cb.canAttachToChat() ? 'inline-flex' : 'none';
    }

    const modeBtns = this.rootEl.querySelectorAll('[data-dmode]');
    for (let i = 0; i < modeBtns.length; i++) {
      const btn = modeBtns[i] as HTMLElement;
      btn.dataset.active = String(btn.dataset.dmode === this.visualMode);
    }

    this.renderModeControls();
    this.renderStage();
    this.renderStructuralList();
  }

  private renderModeControls(): void {
    const controlsEl = this.rootEl.querySelector('#diff-mode-controls') as HTMLElement | null;
    if (!controlsEl) return;
    controlsEl.replaceChildren();

    const zoomLabel = document.createElement('label');
    zoomLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;';
    zoomLabel.textContent = `Zoom ${Math.round(this.zoom * 100)}%`;
    const zoomRange = document.createElement('input');
    zoomRange.type = 'range';
    zoomRange.min = '0.25';
    zoomRange.max = '2';
    zoomRange.step = '0.05';
    zoomRange.value = String(this.zoom);
    zoomRange.addEventListener('input', () => {
      this.zoom = Number(zoomRange.value);
      zoomLabel.firstChild!.textContent = `Zoom ${Math.round(this.zoom * 100)}%`;
      this.renderStage();
    });
    zoomLabel.appendChild(zoomRange);
    controlsEl.appendChild(zoomLabel);

    if (this.visualMode === 'curtain') {
      const splitLabel = document.createElement('label');
      splitLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;';
      splitLabel.textContent = `Split ${this.splitPct}%`;
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.value = String(this.splitPct);
      range.addEventListener('input', () => {
        this.splitPct = Number(range.value);
        splitLabel.firstChild!.textContent = `Split ${this.splitPct}%`;
        this.updateCurtainClip();
      });
      splitLabel.appendChild(range);
      controlsEl.appendChild(splitLabel);
    } else if (this.visualMode === 'onion') {
      const opLabel = document.createElement('label');
      opLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;';
      opLabel.textContent = `Opacity ${Math.round(this.onionOpacity * 100)}%`;
      const range = document.createElement('input');
      range.type = 'range';
      range.min = '0';
      range.max = '1';
      range.step = '0.02';
      range.value = String(this.onionOpacity);
      range.addEventListener('input', () => {
        this.onionOpacity = Number(range.value);
        opLabel.firstChild!.textContent = `Opacity ${Math.round(this.onionOpacity * 100)}%`;
        this.updateOnionOverlay();
      });
      opLabel.appendChild(range);

      const diffChk = document.createElement('button');
      diffChk.className = 'tb-btn';
      diffChk.textContent = 'Difference Blend';
      diffChk.dataset.active = String(this.differenceBlend);
      diffChk.addEventListener('click', () => {
        this.differenceBlend = !this.differenceBlend;
        diffChk.dataset.active = String(this.differenceBlend);
        this.updateOnionOverlay();
      });
      controlsEl.append(opLabel, diffChk);
    }
  }

  private renderStage(): void {
    const stageEl = this.rootEl.querySelector('#diff-stage') as HTMLElement | null;
    if (!stageEl || !this.payload) return;
    stageEl.replaceChildren();

    const w = this.payload.boardWidth ?? 393;
    const h = this.payload.boardHeight ?? 852;

    if (this.visualMode === 'side-by-side') {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;gap:24px;align-items:flex-start;padding:16px;';
      wrap.append(
        this.buildFramedLayer(this.payload.leftLabel, this.payload.leftHtml, this.payload.leftCss, this.payload.leftImageDataUri, w, h, this.payload.leftSurface),
        this.buildFramedLayer(this.payload.rightLabel, this.payload.rightHtml, this.payload.rightCss, this.payload.rightImageDataUri, w, h, this.payload.rightSurface),
      );
      stageEl.appendChild(wrap);
      return;
    }

    if (this.visualMode === 'heatmap') {
      this.renderHeatmapCanvas(stageEl, w, h);
      return;
    }

    // Stacked composite for Split Curtain or Onion-Skin
    const stack = document.createElement('div');
    stack.style.cssText = `position:relative;width:${Math.round(w * this.zoom)}px;height:${Math.round(h * this.zoom)}px;box-shadow:0 8px 28px rgba(0,0,0,0.16);border-radius:6px;overflow:hidden;`;

    const baseLayer = this.buildContentSurface(this.payload.leftHtml, this.payload.leftCss, this.payload.leftImageDataUri, w, h, undefined, this.payload.leftSurface);
    baseLayer.style.position = 'absolute';
    baseLayer.style.inset = '0';

    const topLayer = this.buildContentSurface(this.payload.rightHtml, this.payload.rightCss, this.payload.rightImageDataUri, w, h, undefined, this.payload.rightSurface);
    topLayer.id = 'diff-top-layer';
    topLayer.style.position = 'absolute';
    topLayer.style.inset = '0';

    stack.append(baseLayer, topLayer);

    if (this.visualMode === 'curtain') {
      const divider = document.createElement('div');
      divider.id = 'diff-curtain-line';
      divider.style.cssText = `position:absolute;top:0;bottom:0;left:${this.splitPct}%;width:2px;background:var(--ag-accent, #3B82F6);box-shadow:0 0 0 1px rgba(59,130,246,0.35);pointer-events:none;`;
      stack.appendChild(divider);
    }

    stageEl.appendChild(stack);
    if (this.visualMode === 'curtain') this.updateCurtainClip();
    if (this.visualMode === 'onion') this.updateOnionOverlay();
  }

  private updateCurtainClip(): void {
    const top = this.rootEl.querySelector('#diff-top-layer') as HTMLElement | null;
    const line = this.rootEl.querySelector('#diff-curtain-line') as HTMLElement | null;
    if (top) top.style.clipPath = `inset(0 ${100 - this.splitPct}% 0 0)`;
    if (line) line.style.left = `${this.splitPct}%`;
  }

  private updateOnionOverlay(): void {
    const top = this.rootEl.querySelector('#diff-top-layer') as HTMLElement | null;
    if (!top) return;
    top.style.opacity = String(this.onionOpacity);
    top.style.mixBlendMode = this.differenceBlend ? 'difference' : 'normal';
  }

  private renderHeatmapCanvas(stageEl: HTMLElement, w: number, h: number): void {
    const metricEl = this.rootEl.querySelector('#diff-metric-pill');
    if (!this.payload?.leftImageDataUri || !this.payload?.rightImageDataUri) {
      const note = document.createElement('div');
      note.style.cssText = 'padding:28px;max-width:420px;color:var(--ag-ink-muted);text-align:center;';
      note.textContent =
        'YIQ Pixel-Diff Heatmap activates automatically when raster snapshots or live app captures are present. Use Split Curtain or Onion-Skin for live Shadow DOM comparison.';
      stageEl.appendChild(note);
      if (metricEl) metricEl.textContent = `${this.structural.items.length} structural diffs`;
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.style.cssText = `width:${Math.round(w * this.zoom)}px;height:${Math.round(h * this.zoom)}px;border-radius:6px;box-shadow:0 8px 28px rgba(0,0,0,0.16);`;
    stageEl.appendChild(canvas);

    const loadImg = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
      });

    void Promise.all([loadImg(this.payload.leftImageDataUri), loadImg(this.payload.rightImageDataUri)])
      .then(([imgA, imgB]) => {
        const cw = Math.min(w, imgA.width || w, imgB.width || w);
        const ch = Math.min(h, imgA.height || h, imgB.height || h);
        canvas.width = cw;
        canvas.height = ch;

        const cA = document.createElement('canvas');
        cA.width = cw;
        cA.height = ch;
        const ctxA = cA.getContext('2d')!;
        ctxA.drawImage(imgA, 0, 0, cw, ch);

        const cB = document.createElement('canvas');
        cB.width = cw;
        cB.height = ch;
        const ctxB = cB.getContext('2d')!;
        ctxB.drawImage(imgB, 0, 0, cw, ch);

        const res = computeYiqDiff(
          ctxA.getImageData(0, 0, cw, ch),
          ctxB.getImageData(0, 0, cw, ch),
          0.14,
        );
        this.lastMismatchRatio = res.mismatchRatio;
        const outCtx = canvas.getContext('2d')!;
        const outImg = outCtx.createImageData(res.width, res.height);
        outImg.data.set(res.diffRgba);
        outCtx.putImageData(outImg, 0, 0);

        if (metricEl) {
          metricEl.textContent = `${(res.mismatchRatio * 100).toFixed(2)}% pixel diff · ${res.regions.length} regions`;
        }
      })
      .catch(() => {
        if (metricEl) metricEl.textContent = 'Snapshot decode error';
      });
  }

  private buildFramedLayer(
    label: string,
    html: string | undefined,
    css: string | undefined,
    imgUri: string | undefined,
    w: number,
    h: number,
    surface?:SurfaceInfo,
  ): HTMLElement {
    const col = document.createElement('div');
    col.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    const cap = document.createElement('div');
    cap.style.cssText = 'font-size:11px;font-weight:600;color:var(--ag-ink-secondary);';
    cap.textContent = label;
    const hasContent = Boolean((html && html.trim().length > 0) || imgUri);
    const frame = document.createElement('div');
    frame.style.cssText = `position:relative;width:${Math.round(w * this.zoom)}px;height:${Math.round(h * this.zoom)}px;box-shadow:0 6px 20px rgba(0,0,0,0.16);border-radius:8px;overflow:hidden;background:${hasContent ? '#FFF' : 'var(--ag-surface-2)'};`;
    frame.appendChild(this.buildContentSurface(html, css, imgUri, w, h, label, surface));
    col.append(cap, frame);
    return col;
  }

  private buildContentSurface(
    html: string | undefined,
    css: string | undefined,
    imgUri: string | undefined,
    w: number,
    h: number,
    emptyContextLabel?: string,
    surface?:SurfaceInfo,
  ): HTMLElement {
    const hasHtml = Boolean(html && html.trim().length > 0);
    if (!hasHtml && !imgUri) {
      const emptyWrap = document.createElement('div');
      emptyWrap.className = 'diff-empty-baseline';
      emptyWrap.style.cssText =
        'width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;' +
        'gap:8px;padding:24px;text-align:center;background:var(--ag-surface-2);color:var(--ag-ink-secondary);' +
        'border:1px dashed var(--ag-border-strong);border-radius:8px;box-sizing:border-box;';
      const title = document.createElement('div');
      title.style.cssText = 'font-size:13px;font-weight:600;color:var(--ag-ink);';
      title.textContent = 'No prior snapshot in git HEAD';
      const sub = document.createElement('div');
      sub.style.cssText = 'font-size:11.5px;color:var(--ag-ink-secondary);max-width:240px;line-height:1.45;';
      sub.textContent =
        emptyContextLabel || 'Commit this board once or compare against another board to view visual diffs.';
      emptyWrap.append(title, sub);
      return emptyWrap;
    }

    const wrap = document.createElement('div');
    wrap.style.cssText = `width:${w}px;height:${h}px;transform:scale(${this.zoom});transform-origin:0 0;background:#FFF;`;
    if (imgUri && !hasHtml) {
      const img = document.createElement('img');
      img.src = imgUri;
      img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;';
      wrap.appendChild(img);
      return wrap;
    }
    if(surface){
      wrap.dataset.surfaceMode=surface.mode;
      wrap.dataset.boardId=surface.boardId;
      wrap.style.background=surface.mode==='dark'?'#101113':'#fff';
    }
    const shadow = wrap.attachShadow({ mode: 'open' });
    if (css) {
      const st = document.createElement('style');
      st.textContent = css;
      shadow.appendChild(st);
    }
    const body = document.createElement('div');
    body.style.cssText = 'width:100%;height:100%;';
    body.innerHTML = html ?? '';
    shadow.appendChild(body);
    return wrap;
  }

  private renderStructuralList(): void {
    const listEl = this.rootEl.querySelector('#diff-structural-list') as HTMLElement | null;
    const metricEl = this.rootEl.querySelector('#diff-metric-pill');
    if (!listEl) return;

    if (metricEl && this.lastMismatchRatio === undefined) {
      metricEl.textContent = `${this.structural.items.length} structural diffs`;
    }

    if (this.structural.items.length === 0) {
      listEl.innerHTML = '<div style="color:var(--ag-ink-muted);padding:8px;">No structural data-ue-id differences detected.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of this.structural.items) {
      const row = document.createElement('div');
      row.className = 'diff-item';
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;gap:6px;">
          <span class="layer-kind">${item.kind}</span>
          <span style="font-family:var(--ag-mono);font-size:10px;color:var(--ag-ink-muted);">${escapeHtml(item.ueId)}</span>
        </div>
        <div style="font-weight:600;margin-top:3px;">${escapeHtml(item.label)}</div>
        ${item.before ? `<div class="diff-before">- ${escapeHtml(item.before)}</div>` : ''}
        ${item.after ? `<div class="diff-after">+ ${escapeHtml(item.after)}</div>` : ''}
      `;
      frag.appendChild(row);
    }
    listEl.replaceChildren(frag);
  }
}
