/**
 * GestureController (`runtime/ui/engine/gesture-controller.ts`)
 *
 * Encapsulates all viewport pointer, multi-touch pinch/pan, wheel, drag/resize
 * (board & 4-corner element), 3D orbit, Alt-hover redline, and inline dblclick
 * text-editing arbitration with:
 * - Cached `viewportRect` updated only on resize/layout (P0-4: ZERO
 *   `getBoundingClientRect()` calls inside `wheel` or `pointermove`)
 * - Single `AbortController` ownership (`dispose()` tears down every listener)
 */

import type { CameraController, Point2D, Rect2D } from '../camera.ts';
import {
  normalizeWheelGesture,
  projectWorldRectToScreen,
  screenToWorld,
  TouchGestureTracker,
} from '../camera.ts';
import type { BoardSpatialEntry } from '../lod.ts';
import { isFrozenBoardStatus, normalizeBoardStatus } from '../library-view.ts';
import type { DesignOp } from '../rpc-client.ts';
import { createOpId } from '../rpc-client.ts';
import {
  MIN_ARTBOARD_PX,
  MIN_ELEMENT_HEIGHT_PX,
  MIN_ELEMENT_WIDTH_PX,
} from './constants.ts';
import type { BoardManifestItem, MountedBoardState, ToolMode } from './types.ts';

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GestureControllerHost {
  viewportEl: HTMLElement;
  camera: CameraController;
  getViewportHeight: () => number;
  isMobileLayout: () => boolean;
  getTool: () => ToolMode;
  getPendingInsertKind: () => 'text' | 'frame' | 'rect' | 'sticky' | null;
  clearPendingInsertKind: () => void;
  getBoard: (boardId: string) => BoardManifestItem | undefined;
  getAllBoards: () => BoardManifestItem[];
  getMountedBoard: (boardId: string) => MountedBoardState | undefined;
  getSelectedBoardId: () => string | null;
  queryBoardsAtPoint: (wx: number, wy: number) => BoardSpatialEntry[];
  hitTestShadowElement: (
    boardId: string,
    clientX: number,
    clientY: number,
    deepSelect: boolean,
    isHover?: boolean,
  ) => string | null;
  onSelectBoard: (boardId: string | null, ueId: string | null) => void;
  onFocusPager: (boardId: string) => void;
  onInsertElement: (boardId: string, kind: 'text' | 'frame' | 'rect' | 'sticky') => void;
  onOpenCommentPopover: (boardId: string, ueId: string | null, worldPt: Point2D, screenPt: Point2D) => void;
  onClosePopovers: () => void;
  onBeginGestureTx: (key: string, label: string, hashes: Record<string, string>) => void;
  onRecordGestureOp: (op: DesignOp) => void;
  onCommitGestureTx: () => void;
  onPushCommittedOp: (label: string, op: DesignOp, hashes: Record<string, string>) => void;
  onExecuteLocalOp: (op: DesignOp) => void;
  onReextractBoardLayers: (boardId: string) => void;
  onOrbit3dFocus: (boardId: string) => void;
  onOrbit3dDelta: (boardId: string, dYaw: number, dPitch: number) => void;
  onSetHoveredUeRectWorld: (rect: Rect2D | null) => void;
  onPanToBoard: (boardId: string) => void;
  onFitAllBoards: () => void;
  onShowZoomBadge: (z: number) => void;
  onShowToast: (msg: string) => void;
  onRequestSyncAndRender: () => void;
  onRequestRender: () => void;
}

type DragSession =
  | { kind: 'pan'; lastX: number; lastY: number; lastTime: number }
  | { kind: 'board-move'; boardId: string; startWorld: Point2D; origX: number; origY: number }
  | { kind: 'board-resize'; boardId: string; handle: string; startWorld: Point2D; origRect: Rect2D }
  | {
      kind: 'el-resize';
      boardId: string;
      ueId: string;
      handle: string;
      startWorld: Point2D;
      origRect: Rect2D;
    }
  | { kind: 'orbit-3d'; boardId: string; lastX: number; lastY: number }
  | null;

const INTERACTIVE_CHROME_SELECTOR =
  '#comment-popover, #bottom-hud, #canvas-dock, #mobile-tool-dock, #context-prop-bar, #context-prop-popover, #ask-popover, #empty-canvas-stage, #canvas-error-banner';

export class GestureController {
  private readonly host: GestureControllerHost;
  private readonly touchTracker: TouchGestureTracker;
  private readonly ac: AbortController;
  private viewportRect: ViewportRect = { left: 0, top: 0, width: 1200, height: 800 };
  private dragSession: DragSession = null;
  private altKeyHeld = false;
  private spaceKeyHeld = false;
  private lastHoverKey = '';

  constructor(host: GestureControllerHost, touchTracker?: TouchGestureTracker) {
    this.host = host;
    this.touchTracker = touchTracker ?? new TouchGestureTracker();
    this.ac = new AbortController();
    this.refreshViewportRect();
    this.bindEvents();
  }

  /** Called from ResizeObserver / window resize so hot-path handlers never reflow. */
  public updateViewportRect(rect: ViewportRect): void {
    this.viewportRect = {
      left: rect.left,
      top: rect.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
  }

  public refreshViewportRect(): void {
    if (typeof this.host.viewportEl.getBoundingClientRect === 'function') {
      const r = this.host.viewportEl.getBoundingClientRect();
      this.updateViewportRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    }
  }

  public getCachedViewportRect(): ViewportRect {
    return { ...this.viewportRect };
  }

  public isAltKeyHeld(): boolean {
    return this.altKeyHeld;
  }

  public setAltKeyHeld(held: boolean): void {
    this.altKeyHeld = held;
    if (!held) {
      this.host.onSetHoveredUeRectWorld(null);
      this.host.onRequestRender();
    }
  }

  public setSpaceKeyHeld(held: boolean): void {
    this.spaceKeyHeld = held;
    this.host.viewportEl.dataset.tool = held ? 'hand' : this.host.getTool();
  }

  public dispose(): void {
    this.ac.abort();
    this.touchTracker.reset();
    this.dragSession = null;
  }

  private bindEvents(): void {
    const vp = this.host.viewportEl;
    const { signal } = this.ac;

    vp.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.preventDefault();
        const cx = e.clientX - this.viewportRect.left;
        const cy = e.clientY - this.viewportRect.top;
        const now = performance.now();

        const action = normalizeWheelGesture(
          {
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaMode: e.deltaMode,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
          },
          this.host.getViewportHeight(),
        );

        this.host.camera.stopInertia();
        if (action.kind === 'zoom') {
          this.host.camera.applyZoomAt(cx, cy, action.factor, now);
          this.host.onShowZoomBadge(this.host.camera.state.z);
        } else {
          this.host.camera.applyPan(action.dx, action.dy, now);
        }
        this.host.onRequestSyncAndRender();
      },
      { passive: false, signal },
    );

    vp.addEventListener(
      'pointerdown',
      (e: PointerEvent) => this.handlePointerDown(e),
      { signal },
    );

    vp.addEventListener(
      'pointermove',
      (e: PointerEvent) => this.handlePointerMove(e),
      { signal },
    );

    vp.addEventListener(
      'pointerup',
      (e: PointerEvent) => this.handlePointerUp(e),
      { signal },
    );

    vp.addEventListener(
      'pointercancel',
      (e: PointerEvent) => {
        if (e.pointerType === 'touch') {
          this.touchTracker.pointerCancel(e.pointerId);
        }
        this.dragSession = null;
        vp.dataset.panning = 'false';
      },
      { signal },
    );

    vp.addEventListener(
      'pointerleave',
      () => {
        if (this.lastHoverKey) {
          this.lastHoverKey = '';
          this.host.onSetHoveredUeRectWorld(null);
          this.host.onRequestRender();
        }
      },
      { signal },
    );

    vp.addEventListener(
      'dblclick',
      (e: MouseEvent) => this.handleDoubleClick(e),
      { signal },
    );
  }

  private handlePointerDown(e: PointerEvent): void {
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest(INTERACTIVE_CHROME_SELECTOR)) return;

    const vp = this.host.viewportEl;
    const sx = e.clientX - this.viewportRect.left;
    const sy = e.clientY - this.viewportRect.top;

    if (e.pointerType === 'touch') {
      const now = performance.now();
      this.touchTracker.pointerDown(e.pointerId, sx, sy, now);
      try {
        vp.setPointerCapture(e.pointerId);
      } catch {
        // Non-fatal capture fallback
      }
      if (this.touchTracker.getActivePointerCount() >= 2) {
        this.dragSession = null;
        vp.dataset.panning = 'true';
        return;
      }
    }

    const worldPt = screenToWorld(sx, sy, this.host.camera.state);

    // 1. Focus ↗ button inside selected board label -> 1/N Focus Pager
    const focusBoardId = targetEl?.closest<HTMLElement>('[data-focus-board-id]')?.dataset.focusBoardId;
    if (focusBoardId) {
      this.host.onFocusPager(focusBoardId);
      return;
    }

    // 2. Element-level 4-corner resize handle
    const elResizeHandle = targetEl?.dataset.elResizeHandle;
    const elResizeBoardId = targetEl?.dataset.resizeBoardId;
    const elResizeUeId = targetEl?.dataset.resizeUeId;
    if (elResizeHandle && elResizeBoardId && elResizeUeId) {
      const b = this.host.getBoard(elResizeBoardId);
      const mounted = this.host.getMountedBoard(elResizeBoardId);
      const origLocal = mounted?.localRectsByUeId.get(elResizeUeId);
      if (b && mounted && origLocal) {
        this.host.onBeginGestureTx(`el-resize:${b.id}:${elResizeUeId}`, `Resize ${elResizeUeId}`, {
          [b.id]: b.contentHash,
        });
        this.dragSession = {
          kind: 'el-resize',
          boardId: b.id,
          ueId: elResizeUeId,
          handle: elResizeHandle,
          startWorld: worldPt,
          origRect: { ...origLocal },
        };
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        return;
      }
    }

    // 3. Pan via middle button, Space+drag, or Hand tool
    if (e.button === 1 || this.spaceKeyHeld || this.host.getTool() === 'hand') {
      this.host.camera.stopInertia();
      this.dragSession = { kind: 'pan', lastX: e.clientX, lastY: e.clientY, lastTime: performance.now() };
      vp.dataset.panning = 'true';
      try {
        vp.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    // 4. Artboard resize handle
    const handle = targetEl?.dataset.resizeHandle;
    const resizeBoardId = targetEl?.dataset.resizeBoardId;
    if (handle && resizeBoardId) {
      const b = this.host.getBoard(resizeBoardId);
      if (b) {
        this.host.onBeginGestureTx(`resize:${b.id}`, `Resize ${b.label}`, { [b.id]: b.contentHash });
        this.dragSession = {
          kind: 'board-resize',
          boardId: b.id,
          handle,
          startWorld: worldPt,
          origRect: { x: b.x, y: b.y, w: b.w, h: b.h },
        };
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        return;
      }
    }

    // 5. Title pill drag -> move artboard
    const dragBoardId = targetEl?.dataset.dragBoardId;
    if (dragBoardId) {
      const b = this.host.getBoard(dragBoardId);
      if (b && !b.locked) {
        this.host.onBeginGestureTx(`move:${b.id}`, `Move ${b.label}`, { [b.id]: b.contentHash });
        this.dragSession = { kind: 'board-move', boardId: b.id, startWorld: worldPt, origX: b.x, origY: b.y };
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        return;
      }
    }

    // 6. Hit-test artboards via R-Tree
    const hits = this.host.queryBoardsAtPoint(worldPt.x, worldPt.y);
    const topBoard = hits[hits.length - 1];
    if (!topBoard) {
      const headerHit = this.host.getAllBoards().find((b) => {
        if (b.hidden) return false;
        const s = projectWorldRectToScreen({ x: b.x, y: b.y, w: b.w, h: b.h }, this.host.camera.state);
        return sx >= s.x + s.w - 28 && sx <= s.x + s.w + 4 && sy >= s.y - 24 && sy <= s.y + 4;
      });
      if (headerHit) {
        this.host.onFocusPager(headerHit.id);
        return;
      }
      this.host.onSelectBoard(null, null);
      this.host.onClosePopovers();
      if (this.host.isMobileLayout() || e.pointerType === 'touch') {
        this.host.camera.stopInertia();
        this.dragSession = { kind: 'pan', lastX: e.clientX, lastY: e.clientY, lastTime: performance.now() };
        vp.dataset.panning = 'true';
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      return;
    }

    // 7. Pending mobile insert tool
    const pendingInsert = this.host.getPendingInsertKind();
    if (pendingInsert) {
      this.host.clearPendingInsertKind();
      this.host.onInsertElement(topBoard.id, pendingInsert);
      return;
    }

    // 8. 3D WebGL board orbit
    if (topBoard.hasWebGL && this.host.getTool() === 'select' && topBoard.id === this.host.getSelectedBoardId()) {
      this.host.onOrbit3dFocus(topBoard.id);
      this.dragSession = { kind: 'orbit-3d', boardId: topBoard.id, lastX: e.clientX, lastY: e.clientY };
      try {
        vp.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    const hitUeId = this.host.hitTestShadowElement(topBoard.id, e.clientX, e.clientY, e.metaKey || e.ctrlKey);
    if (this.host.getTool() === 'comment') {
      this.host.onOpenCommentPopover(topBoard.id, hitUeId, worldPt, { x: sx, y: sy });
      return;
    }

    this.host.onSelectBoard(topBoard.id, hitUeId);
    if (!hitUeId && !topBoard.locked) {
      const b = this.host.getBoard(topBoard.id);
      if (b) {
        this.host.onBeginGestureTx(`move:${b.id}`, `Move ${b.label}`, { [b.id]: b.contentHash });
        this.dragSession = { kind: 'board-move', boardId: b.id, startWorld: worldPt, origX: b.x, origY: b.y };
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    const sx = e.clientX - this.viewportRect.left;
    const sy = e.clientY - this.viewportRect.top;

    // 2-finger pinch/pan
    if (e.pointerType === 'touch' && this.touchTracker.getActivePointerCount() >= 2) {
      const now = performance.now();
      const gesture = this.touchTracker.pointerMove(e.pointerId, sx, sy, now);
      if (this.touchTracker.applyToCamera(this.host.camera, gesture, now)) {
        if (gesture.kind === 'pinch') {
          this.host.onShowZoomBadge(this.host.camera.state.z);
        }
        this.host.onRequestSyncAndRender();
      }
      return;
    }

    if (!this.dragSession) {
      if (this.host.camera.isGesturing) {
        if (this.lastHoverKey) {
          this.lastHoverKey = '';
          this.host.onSetHoveredUeRectWorld(null);
        }
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const tool = this.host.getTool();
      if (
        e.pointerType !== 'touch' &&
        !this.spaceKeyHeld &&
        (tool === 'select' || tool === 'comment') &&
        !targetEl?.closest(INTERACTIVE_CHROME_SELECTOR)
      ) {
        const wpHover = screenToWorld(sx, sy, this.host.camera.state);
        const hits = this.host.queryBoardsAtPoint(wpHover.x, wpHover.y);
        const topBoard = hits[hits.length - 1];
        if (topBoard) {
          const mounted = this.host.getMountedBoard(topBoard.id);
          const hId = mounted
            ? this.host.hitTestShadowElement(
                topBoard.id,
                e.clientX,
                e.clientY,
                this.altKeyHeld || e.metaKey || e.ctrlKey,
                true,
              )
            : null;
          const local = hId && mounted ? mounted.localRectsByUeId.get(hId) : undefined;
          const nextKey = local ? `${topBoard.id}:${hId}` : '';
          if (nextKey !== this.lastHoverKey) {
            this.lastHoverKey = nextKey;
            this.host.onSetHoveredUeRectWorld(
              local ? { x: topBoard.x + local.x, y: topBoard.y + local.y, w: local.w, h: local.h } : null,
            );
            this.host.onRequestRender();
          }
          return;
        }
      }
      if (this.lastHoverKey) {
        this.lastHoverKey = '';
        this.host.onSetHoveredUeRectWorld(null);
        this.host.onRequestRender();
      }
      return;
    }

    const now = performance.now();
    if (this.dragSession.kind === 'pan') {
      const dx = e.clientX - this.dragSession.lastX;
      const dy = e.clientY - this.dragSession.lastY;
      const dt = now - this.dragSession.lastTime;
      this.dragSession.lastX = e.clientX;
      this.dragSession.lastY = e.clientY;
      this.dragSession.lastTime = now;
      this.host.camera.applyPan(dx, dy, now);
      this.host.camera.recordDragVelocity(dx, dy, dt);
      this.host.onRequestSyncAndRender();
      return;
    }

    if (this.dragSession.kind === 'orbit-3d') {
      const dx = e.clientX - this.dragSession.lastX;
      const dy = e.clientY - this.dragSession.lastY;
      this.dragSession.lastX = e.clientX;
      this.dragSession.lastY = e.clientY;
      this.host.onOrbit3dDelta(this.dragSession.boardId, dx * 0.01, dy * 0.01);
      this.host.onRequestRender();
      return;
    }

    const wp = screenToWorld(sx, sy, this.host.camera.state);
    if (this.dragSession.kind === 'board-move') {
      const nx = Math.round(this.dragSession.origX + (wp.x - this.dragSession.startWorld.x));
      const ny = Math.round(this.dragSession.origY + (wp.y - this.dragSession.startWorld.y));
      const op: DesignOp = {
        opId: createOpId('mv'),
        type: 'board.move',
        boardId: this.dragSession.boardId,
        payload: { x: nx, y: ny },
        inverse: { x: this.dragSession.origX, y: this.dragSession.origY },
      };
      this.host.onExecuteLocalOp(op);
      this.host.onRecordGestureOp(op);
      return;
    }

    if (this.dragSession.kind === 'board-resize') {
      const dx = wp.x - this.dragSession.startWorld.x;
      const dy = wp.y - this.dragSession.startWorld.y;
      const o = this.dragSession.origRect;
      const h = this.dragSession.handle;
      let nw = o.w;
      let nh = o.h;
      if (h.includes('e')) nw = Math.max(MIN_ARTBOARD_PX, Math.round(o.w + dx));
      if (h.includes('s')) nh = Math.max(MIN_ARTBOARD_PX, Math.round(o.h + dy));
      if (h.includes('w')) nw = Math.max(MIN_ARTBOARD_PX, Math.round(o.w - dx));
      if (h.includes('n')) nh = Math.max(MIN_ARTBOARD_PX, Math.round(o.h - dy));
      const op: DesignOp = {
        opId: createOpId('rs'),
        type: 'board.resize',
        boardId: this.dragSession.boardId,
        payload: { w: nw, h: nh },
        inverse: { w: o.w, h: o.h },
      };
      this.host.onExecuteLocalOp(op);
      this.host.onRecordGestureOp(op);
      return;
    }

    if (this.dragSession.kind === 'el-resize') {
      const dx = wp.x - this.dragSession.startWorld.x;
      const dy = wp.y - this.dragSession.startWorld.y;
      const o = this.dragSession.origRect;
      const h = this.dragSession.handle;
      let nw = o.w;
      let nh = o.h;
      if (h.includes('e')) nw = Math.max(MIN_ELEMENT_WIDTH_PX, Math.round(o.w + dx));
      if (h.includes('w')) nw = Math.max(MIN_ELEMENT_WIDTH_PX, Math.round(o.w - dx));
      if (h.includes('s')) nh = Math.max(MIN_ELEMENT_HEIGHT_PX, Math.round(o.h + dy));
      if (h.includes('n')) nh = Math.max(MIN_ELEMENT_HEIGHT_PX, Math.round(o.h - dy));

      const board = this.host.getBoard(this.dragSession.boardId);
      const op: DesignOp = {
        opId: createOpId('ers'),
        type: 'el.setStyle',
        boardId: this.dragSession.boardId,
        ueId: this.dragSession.ueId,
        payload: {
          styles: { width: `${nw}px`, height: `${nh}px` },
          expectedContentHash: board?.contentHash,
        },
        inverse: { styles: { width: `${Math.round(o.w)}px`, height: `${Math.round(o.h)}px` } },
      };
      this.host.onExecuteLocalOp(op);
      this.host.onRecordGestureOp(op);
      const mounted = this.host.getMountedBoard(this.dragSession.boardId);
      if (mounted) {
        mounted.localRectsByUeId.set(this.dragSession.ueId, { x: o.x, y: o.y, w: nw, h: nh });
      }
      this.host.onRequestRender();
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') {
      const now = performance.now();
      const ev = this.touchTracker.pointerUp(
        e.pointerId,
        e.clientX - this.viewportRect.left,
        e.clientY - this.viewportRect.top,
        now,
      );
      if (ev.kind === 'double-tap') {
        const wp = screenToWorld(ev.point.x, ev.point.y, this.host.camera.state);
        const hits = this.host.queryBoardsAtPoint(wp.x, wp.y);
        const hitBoard = hits[hits.length - 1];
        if (hitBoard) this.host.onPanToBoard(hitBoard.id);
        else this.host.onFitAllBoards();
      } else if (ev.kind === 'gesture-end') {
        this.touchTracker.applyToCamera(this.host.camera, ev, now);
      }
    }

    if (!this.dragSession) return;
    const finished = this.dragSession;
    this.dragSession = null;
    this.host.viewportEl.dataset.panning = 'false';

    if (finished.kind === 'board-move' || finished.kind === 'board-resize' || finished.kind === 'el-resize') {
      this.host.onCommitGestureTx();
      if (finished.kind === 'el-resize') {
        this.host.onReextractBoardLayers(finished.boardId);
        this.host.onRequestRender();
      }
    }
  }

  private handleDoubleClick(e: MouseEvent): void {
    const selBoardId = this.host.getSelectedBoardId();
    if (!selBoardId) return;
    const board = this.host.getBoard(selBoardId);
    const mounted = this.host.getMountedBoard(selBoardId);
    if (!board || !mounted) return;
    if (isFrozenBoardStatus(normalizeBoardStatus(board.status))) {
      this.host.onShowToast(`Board "${board.label}" is ${board.status} — click Branch Copy to edit`);
      return;
    }

    const deepUeId = this.host.hitTestShadowElement(board.id, e.clientX, e.clientY, true);
    if (!deepUeId) return;
    const el = mounted.shadow.querySelector(`[data-ue-id="${CSS.escape(deepUeId)}"]`) as HTMLElement | null;
    if (!el || el.children.length > 0) return;

    const prevText = el.textContent ?? '';
    const prevInlineStyles = {
      outline: el.style.outline,
      boxShadow: el.style.boxShadow,
      borderRadius: el.style.borderRadius,
      background: el.style.background,
    };
    el.contentEditable = 'plaintext-only';
    el.style.outline = 'none';
    el.style.boxShadow = '0 0 0 1.5px #3B82F6';
    if (!prevInlineStyles.borderRadius) el.style.borderRadius = '4px';
    el.style.background = 'rgba(59, 130, 246, 0.08)';
    el.focus();

    const commitText = () => {
      el.contentEditable = 'inherit';
      el.style.outline = prevInlineStyles.outline;
      el.style.boxShadow = prevInlineStyles.boxShadow;
      el.style.borderRadius = prevInlineStyles.borderRadius;
      el.style.background = prevInlineStyles.background;
      el.removeEventListener('blur', commitText);
      el.removeEventListener('keydown', onKey);
      const nextText = el.textContent ?? '';
      if (nextText !== prevText) {
        const op: DesignOp = {
          opId: createOpId('txt'),
          type: 'el.setText',
          boardId: board.id,
          ueId: deepUeId,
          payload: { text: nextText, expectedContentHash: board.contentHash },
          inverse: { text: prevText },
        };
        this.host.onPushCommittedOp(`Edit text (${deepUeId})`, op, { [board.id]: board.contentHash });
      }
    };

    const onKey = (ke: KeyboardEvent) => {
      if (ke.key === 'Enter' && !ke.shiftKey) {
        ke.preventDefault();
        el.blur();
      } else if (ke.key === 'Escape') {
        el.textContent = prevText;
        el.blur();
      }
    };

    el.addEventListener('blur', commitText);
    el.addEventListener('keydown', onKey);
  }
}
