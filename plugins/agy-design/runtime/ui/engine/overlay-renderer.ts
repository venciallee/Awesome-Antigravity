/**
 * Plane 3 Screen-Space Overlay Renderer (Fixes P0-2):
 * - Pooled reusable DOM nodes for selection box, label pill, 8 board resize handles,
 *   4 element resize handles (44x44px touch hit target), Alt spacing redline badge, and comment pins.
 * - Positions strictly via `transform: translate3d(x, y, 0)` (compositor-only, zero layout thrash).
 * - ZERO per-frame `innerHTML` / `replaceChildren()`, ZERO `getComputedStyle()` inside `render()`.
 * - Single delegated `click` listener on `#overlay-layer` with `AbortController` teardown.
 */

import type { CameraState, Rect2D, ViewportSize } from '../camera.ts';
import { projectWorldRectToScreen, worldToScreen } from '../camera.ts';
import { isFrozenBoardStatus, normalizeBoardStatus } from '../library-view.ts';
import type { BoardManifestItem, CommentThreadRecord } from './types.ts';

export interface OverlayRenderInput {
  camera: CameraState;
  viewport: ViewportSize;
  isGesturing: boolean;
  selectedBoard: BoardManifestItem | null;
  selectedUeId: string | null;
  selectedUeLocalRect: Rect2D | null;
  isSelectedElementLocked: boolean;
  isInlineEditing?: boolean;
  altKeyHeld: boolean;
  hoveredUeRectWorld: Rect2D | null;
  comments: Iterable<CommentThreadRecord>;
  boardsById: Readonly<Record<string, BoardManifestItem>>;
}

export interface OverlayRenderResult {
  selectionScreenRect: Rect2D | null;
  visiblePinCount: number;
  domCreationsThisFrame: number;
}

export interface OverlayRendererOptions {
  onPinClick?: (thread: CommentThreadRecord) => void;
  documentRef?: Document;
}

const BOARD_HANDLE_SPECS: ReadonlyArray<{ id: string; lx: number; ly: number; cursor: string }> = [
  { id: 'nw', lx: 0, ly: 0, cursor: 'nwse-resize' },
  { id: 'n', lx: 0.5, ly: 0, cursor: 'ns-resize' },
  { id: 'ne', lx: 1, ly: 0, cursor: 'nesw-resize' },
  { id: 'e', lx: 1, ly: 0.5, cursor: 'ew-resize' },
  { id: 'se', lx: 1, ly: 1, cursor: 'nwse-resize' },
  { id: 's', lx: 0.5, ly: 1, cursor: 'ns-resize' },
  { id: 'sw', lx: 0, ly: 1, cursor: 'nesw-resize' },
  { id: 'w', lx: 0, ly: 0.5, cursor: 'ew-resize' },
];

const ELEMENT_HANDLE_SPECS: ReadonlyArray<{ id: string; lx: number; ly: number; cursor: string }> = [
  { id: 'nw', lx: 0, ly: 0, cursor: 'nwse-resize' },
  { id: 'ne', lx: 1, ly: 0, cursor: 'nesw-resize' },
  { id: 'se', lx: 1, ly: 1, cursor: 'nwse-resize' },
  { id: 'sw', lx: 0, ly: 1, cursor: 'nesw-resize' },
];

export class OverlayRenderer {
  private readonly overlayEl: HTMLElement;
  private readonly doc: Document;
  private readonly onPinClick?: (thread: CommentThreadRecord) => void;
  private readonly abortController = new AbortController();

  // Pooled persistent DOM nodes (allocated ONCE in constructor, never torn down per frame)
  private readonly selBoxEl: HTMLDivElement;
  private readonly hoverBoxEl: HTMLDivElement;
  private readonly selLabelEl: HTMLDivElement;
  private readonly selLabelTextEl: HTMLSpanElement;
  private readonly selFocusBtnEl: HTMLButtonElement;
  private readonly boardHandleEls: HTMLDivElement[] = [];
  private readonly elHandleEls: HTMLDivElement[] = [];
  private readonly redlineBadgeEl: HTMLDivElement;

  // Pooled comment pins keyed by thread ID
  private readonly pinPool = new Map<string, HTMLDivElement>();
  private readonly threadsById = new Map<string, CommentThreadRecord>();

  // Dirty caches to skip redundant DOM property writes
  private lastSelVisible = false;
  private lastSelLabelVisible = true;
  private lastSelTransform = '';
  private lastSelW = '';
  private lastSelH = '';
  private lastSelLabelText = '';
  private lastSelLabelTransform = '';
  private lastFocusVisible = false;
  private lastBoardHandlesVisible = false;
  private lastElHandlesVisible = false;
  private lastRedlineVisible = false;
  private lastRedlineTransform = '';
  private lastRedlineText = '';
  private lastHoverVisible = false;
  private lastHoverTransform = '';
  private lastHoverW = '';
  private lastHoverH = '';
  private lastSelectionScreenRect: Rect2D | null = null;
  private totalDomNodesCreated = 0;

  constructor(overlayEl: HTMLElement, opts: OverlayRendererOptions = {}) {
    this.overlayEl = overlayEl;
    this.doc = opts.documentRef ?? (overlayEl.ownerDocument || document);
    this.onPinClick = opts.onPinClick;

    // 1. Pooled Selection Box + Live Hover Outline + Label + Focus Button
    this.hoverBoxEl = this.createEl('div', 'hover-box');
    this.hoverBoxEl.style.left = '0px';
    this.hoverBoxEl.style.top = '0px';
    this.hoverBoxEl.style.display = 'none';

    this.selBoxEl = this.createEl('div', 'sel-box');
    this.selBoxEl.style.left = '0px';
    this.selBoxEl.style.top = '0px';
    this.selBoxEl.style.display = 'none';

    this.selLabelEl = this.createEl('div', 'sel-label');
    this.selLabelTextEl = this.createEl('span', 'sel-label-text');
    this.selFocusBtnEl = this.createEl('button', 'sel-focus-btn');
    this.selFocusBtnEl.type = 'button';
    this.selFocusBtnEl.textContent = '↗';
    this.selFocusBtnEl.title = 'Open 1/N Focus Pager';
    this.selLabelEl.append(this.selLabelTextEl, this.selFocusBtnEl);
    this.selBoxEl.appendChild(this.selLabelEl);

    // 2. Pooled 8 Board Resize Handles
    for (let i = 0; i < BOARD_HANDLE_SPECS.length; i++) {
      const spec = BOARD_HANDLE_SPECS[i];
      if (!spec) continue;
      const el = this.createEl('div', 'resize-handle');
      el.style.left = `${spec.lx * 100}%`;
      el.style.top = `${spec.ly * 100}%`;
      el.style.cursor = spec.cursor;
      el.style.display = 'none';
      el.dataset.resizeHandle = spec.id;
      this.selBoxEl.appendChild(el);
      this.boardHandleEls.push(el);
    }

    // 3. Pooled 4 Element Resize Handles (8px visual, 44x44px touch hit target)
    for (let i = 0; i < ELEMENT_HANDLE_SPECS.length; i++) {
      const spec = ELEMENT_HANDLE_SPECS[i];
      if (!spec) continue;
      const el = this.createEl('div', 'resize-handle el-resize-handle');
      el.style.left = `${spec.lx * 100}%`;
      el.style.top = `${spec.ly * 100}%`;
      el.style.cursor = spec.cursor;
      el.style.display = 'none';
      el.dataset.elResizeHandle = spec.id;
      this.selBoxEl.appendChild(el);
      this.elHandleEls.push(el);
    }

    // 4. Pooled Alt-Hover Spacing Redline Badge
    this.redlineBadgeEl = this.createEl('div', 'redline-badge');
    this.redlineBadgeEl.style.cssText =
      'position:absolute;left:0px;top:0px;display:none;background:#C2413B;color:#FFF;' +
      'font-size:10px;padding:1px 5px;border-radius:4px;font-family:var(--ag-mono);pointer-events:none;';

    this.overlayEl.append(this.hoverBoxEl, this.selBoxEl, this.redlineBadgeEl);

    // 5. Single delegated click listener for all pooled comment pins (zero per-frame closures)
    if (typeof this.overlayEl.addEventListener === 'function') {
      this.overlayEl.addEventListener(
        'click',
        (ev: Event) => {
          const target = ev.target as HTMLElement | null;
          const pin = target?.closest?.('.comment-pin') as HTMLElement | null;
          if (!pin) return;
          const threadId = pin.dataset.threadId;
          if (!threadId) return;
          const thread = this.threadsById.get(threadId);
          if (thread) {
            ev.stopPropagation();
            this.onPinClick?.(thread);
          }
        },
        { signal: this.abortController.signal },
      );
    }
  }

  public getTotalDomNodesCreated(): number {
    return this.totalDomNodesCreated;
  }

  public getPooledPinCount(): number {
    return this.pinPool.size;
  }

  public getSelectionScreenRect(): Rect2D | null {
    return this.lastSelectionScreenRect;
  }

  /**
   * Update Plane 3 overlay geometry with ZERO `innerHTML`, ZERO `replaceChildren()`,
   * and ZERO `getComputedStyle()` calls. Steady-state pan/zoom frames create 0 DOM nodes.
   */
  public render(input: OverlayRenderInput): OverlayRenderResult {
    const startCreated = this.totalDomNodesCreated;
    const {
      camera: cam,
      viewport,
      selectedBoard,
      selectedUeId,
      selectedUeLocalRect,
      isSelectedElementLocked,
      isInlineEditing,
      altKeyHeld,
      hoveredUeRectWorld,
      comments,
      boardsById,
    } = input;

    let selectionScreenRect: Rect2D | null = null;

    if (selectedBoard) {
      let targetWorld: Rect2D = {
        x: selectedBoard.x,
        y: selectedBoard.y,
        w: selectedBoard.w,
        h: selectedBoard.h,
      };
      let isElementSelection = false;

      if (selectedUeId && selectedUeLocalRect) {
        targetWorld = {
          x: selectedBoard.x + selectedUeLocalRect.x,
          y: selectedBoard.y + selectedUeLocalRect.y,
          w: selectedUeLocalRect.w,
          h: selectedUeLocalRect.h,
        };
        isElementSelection = true;
      }

      const s = projectWorldRectToScreen(targetWorld, cam);
      selectionScreenRect = s;

      if (!this.lastSelVisible) {
        this.selBoxEl.style.display = 'block';
        this.lastSelVisible = true;
      }

      const nextTransform = `translate3d(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px, 0)`;
      if (this.lastSelTransform !== nextTransform) {
        this.selBoxEl.style.transform = nextTransform;
        this.lastSelTransform = nextTransform;
      }
      const nextW = `${s.w.toFixed(2)}px`;
      if (this.lastSelW !== nextW) {
        this.selBoxEl.style.width = nextW;
        this.lastSelW = nextW;
      }
      const nextH = `${s.h.toFixed(2)}px`;
      if (this.lastSelH !== nextH) {
        this.selBoxEl.style.height = nextH;
        this.lastSelH = nextH;
      }

      const status = normalizeBoardStatus(selectedBoard.status);
      const isFrozen = isFrozenBoardStatus(status);
      const statusTag =
        status === 'approved' ? ' · Approved 🔒' : status !== 'draft' ? ` · ${status}` : '';
      // Show floating title pill ONLY for full-board selections; element selections use a pure highlight + corner handles (never raw internal IDs like rect-yuqr_3)
      const showSelLabel = !isElementSelection;
      if (this.lastSelLabelVisible !== showSelLabel) {
        this.selLabelEl.style.display = showSelLabel ? '' : 'none';
        this.lastSelLabelVisible = showSelLabel;
      }
      if (showSelLabel) {
        const labelText = `${selectedBoard.label}${statusTag} (${Math.round(selectedBoard.w)}×${Math.round(selectedBoard.h)})`;
        if (this.lastSelLabelText !== labelText) {
          this.selLabelTextEl.textContent = labelText;
          this.lastSelLabelText = labelText;
        }
        const clampedLabelScreenX = Math.max(8, Math.min(s.x, Math.max(8, viewport.w - 268)));
        const labelOffsetX = clampedLabelScreenX - s.x;
        const nextLabelTransform = `translate3d(${labelOffsetX.toFixed(1)}px, 0, 0)`;
        if (this.lastSelLabelTransform !== nextLabelTransform) {
          this.selLabelEl.style.transform = nextLabelTransform;
          this.lastSelLabelTransform = nextLabelTransform;
        }
        if (this.selLabelEl.dataset.dragBoardId !== selectedBoard.id) {
          this.selLabelEl.dataset.dragBoardId = selectedBoard.id;
        }
      }

      const showFocus = !isElementSelection;
      if (this.lastFocusVisible !== showFocus) {
        this.selFocusBtnEl.style.display = showFocus ? '' : 'none';
        this.lastFocusVisible = showFocus;
      }
      if (showFocus && this.selFocusBtnEl.dataset.focusBoardId !== selectedBoard.id) {
        this.selFocusBtnEl.dataset.focusBoardId = selectedBoard.id;
      }

      const showBoardHandles = !isElementSelection && !selectedBoard.locked && !isFrozen;
      const showElHandles =
        isElementSelection &&
        Boolean(selectedUeId) &&
        !selectedBoard.locked &&
        !isFrozen &&
        !isSelectedElementLocked &&
        !isInlineEditing;

      if (this.lastBoardHandlesVisible !== showBoardHandles) {
        for (let i = 0; i < this.boardHandleEls.length; i++) {
          const h = this.boardHandleEls[i];
          if (h) h.style.display = showBoardHandles ? 'block' : 'none';
        }
        this.lastBoardHandlesVisible = showBoardHandles;
      }
      if (showBoardHandles) {
        for (let i = 0; i < this.boardHandleEls.length; i++) {
          const h = this.boardHandleEls[i];
          if (h && h.dataset.resizeBoardId !== selectedBoard.id) {
            h.dataset.resizeBoardId = selectedBoard.id;
          }
        }
      }

      if (this.lastElHandlesVisible !== showElHandles) {
        for (let i = 0; i < this.elHandleEls.length; i++) {
          const h = this.elHandleEls[i];
          if (h) h.style.display = showElHandles ? 'block' : 'none';
        }
        this.lastElHandlesVisible = showElHandles;
      }
      if (showElHandles && selectedUeId) {
        for (let i = 0; i < this.elHandleEls.length; i++) {
          const h = this.elHandleEls[i];
          if (!h) continue;
          if (h.dataset.resizeBoardId !== selectedBoard.id) h.dataset.resizeBoardId = selectedBoard.id;
          if (h.dataset.resizeUeId !== selectedUeId) h.dataset.resizeUeId = selectedUeId;
        }
      }

      // Alt-hover spacing redlines
      if (altKeyHeld && hoveredUeRectWorld) {
        const hs = projectWorldRectToScreen(hoveredUeRectWorld, cam);
        const dx = Math.round(
          Math.max(
            0,
            Math.max(
              hoveredUeRectWorld.x - (targetWorld.x + targetWorld.w),
              targetWorld.x - (hoveredUeRectWorld.x + hoveredUeRectWorld.w),
            ),
          ),
        );
        const dy = Math.round(
          Math.max(
            0,
            Math.max(
              hoveredUeRectWorld.y - (targetWorld.y + targetWorld.h),
              targetWorld.y - (hoveredUeRectWorld.y + hoveredUeRectWorld.h),
            ),
          ),
        );
        const rx = ((s.x + hs.x) * 0.5).toFixed(1);
        const ry = ((s.y + hs.y) * 0.5).toFixed(1);
        const redTransform = `translate3d(${rx}px, ${ry}px, 0)`;
        const redText = `${dx}px × ${dy}px`;

        if (!this.lastRedlineVisible) {
          this.redlineBadgeEl.style.display = 'block';
          this.lastRedlineVisible = true;
        }
        if (this.lastRedlineTransform !== redTransform) {
          this.redlineBadgeEl.style.transform = redTransform;
          this.lastRedlineTransform = redTransform;
        }
        if (this.lastRedlineText !== redText) {
          this.redlineBadgeEl.textContent = redText;
          this.lastRedlineText = redText;
        }
      } else if (this.lastRedlineVisible) {
        this.redlineBadgeEl.style.display = 'none';
        this.lastRedlineVisible = false;
      }
    } else {
      if (this.lastSelVisible) {
        this.selBoxEl.style.display = 'none';
        this.lastSelVisible = false;
      }
      if (this.lastRedlineVisible) {
        this.redlineBadgeEl.style.display = 'none';
        this.lastRedlineVisible = false;
      }
    }

    // Live Hover Outline (zero-allocation pooled box in Select/Comment modes)
    const showHover =
      Boolean(hoveredUeRectWorld) &&
      !(
        selectedBoard &&
        selectedUeId &&
        selectedUeLocalRect &&
        hoveredUeRectWorld &&
        Math.abs(hoveredUeRectWorld.x - (selectedBoard.x + selectedUeLocalRect.x)) < 0.5 &&
        Math.abs(hoveredUeRectWorld.y - (selectedBoard.y + selectedUeLocalRect.y)) < 0.5 &&
        Math.abs(hoveredUeRectWorld.w - selectedUeLocalRect.w) < 0.5 &&
        Math.abs(hoveredUeRectWorld.h - selectedUeLocalRect.h) < 0.5
      );
    if (showHover && hoveredUeRectWorld) {
      const hs = projectWorldRectToScreen(hoveredUeRectWorld, cam);
      if (!this.lastHoverVisible) {
        this.hoverBoxEl.style.display = 'block';
        this.lastHoverVisible = true;
      }
      const nextTransform = `translate3d(${hs.x.toFixed(2)}px, ${hs.y.toFixed(2)}px, 0)`;
      if (this.lastHoverTransform !== nextTransform) {
        this.hoverBoxEl.style.transform = nextTransform;
        this.lastHoverTransform = nextTransform;
      }
      const nextW = `${hs.w.toFixed(2)}px`;
      if (this.lastHoverW !== nextW) {
        this.hoverBoxEl.style.width = nextW;
        this.lastHoverW = nextW;
      }
      const nextH = `${hs.h.toFixed(2)}px`;
      if (this.lastHoverH !== nextH) {
        this.hoverBoxEl.style.height = nextH;
        this.lastHoverH = nextH;
      }
    } else if (this.lastHoverVisible) {
      this.hoverBoxEl.style.display = 'none';
      this.lastHoverVisible = false;
    }

    // Reconcile pooled comment pins via translate3d
    const activeIds = new Set<string>();
    let pinIdx = 1;
    let visiblePinCount = 0;

    for (const thread of comments) {
      if (thread.resolved) continue;
      const board = boardsById[thread.anchor.boardId];
      if (!board) continue;
      activeIds.add(thread.id);
      this.threadsById.set(thread.id, thread);

      const currentNumber = String(pinIdx++);
      const screenPt = worldToScreen(
        board.x + thread.relX * board.w,
        board.y + thread.relY * board.h,
        cam,
      );
      const inBounds =
        screenPt.x >= -24 &&
        screenPt.y >= -24 &&
        screenPt.x <= viewport.w + 24 &&
        screenPt.y <= viewport.h + 24;

      let pin = this.pinPool.get(thread.id);
      if (!pin) {
        if (!inBounds) continue;
        pin = this.createEl('div', 'comment-pin');
        pin.style.left = '0px';
        pin.style.top = '0px';
        pin.dataset.threadId = thread.id;
        this.overlayEl.appendChild(pin);
        this.pinPool.set(thread.id, pin);
      }

      if (!inBounds) {
        if (pin.style.display !== 'none') pin.style.display = 'none';
        continue;
      }

      visiblePinCount++;
      if (pin.style.display === 'none') pin.style.display = '';
      const pinTransform = `translate3d(${screenPt.x.toFixed(1)}px, ${screenPt.y.toFixed(1)}px, 0)`;
      if (pin.style.transform !== pinTransform) {
        pin.style.transform = pinTransform;
      }
      const nextTitle = `${thread.anchor.screenLabel}: ${thread.text}`;
      if (pin.title !== nextTitle) pin.title = nextTitle;
      if (pin.textContent !== currentNumber) pin.textContent = currentNumber;
    }

    // Remove pins for resolved or deleted threads
    for (const [id, pin] of Array.from(this.pinPool.entries())) {
      if (!activeIds.has(id)) {
        pin.remove();
        this.pinPool.delete(id);
        this.threadsById.delete(id);
      }
    }

    this.lastSelectionScreenRect = selectionScreenRect;
    return {
      selectionScreenRect,
      visiblePinCount,
      domCreationsThisFrame: this.totalDomNodesCreated - startCreated,
    };
  }

  public dispose(): void {
    this.abortController.abort();
    this.selBoxEl.remove();
    this.redlineBadgeEl.remove();
    for (const pin of this.pinPool.values()) {
      pin.remove();
    }
    this.pinPool.clear();
    this.threadsById.clear();
  }

  private createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
  ): HTMLElementTagNameMap[K] {
    const el = this.doc.createElement(tag);
    el.className = className;
    this.totalDomNodesCreated++;
    return el;
  }
}
