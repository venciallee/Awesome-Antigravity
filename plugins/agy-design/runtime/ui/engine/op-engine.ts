/**
 * OpEngine (`runtime/ui/engine/op-engine.ts`)
 *
 * Encapsulates local design-op execution, undo/redo coordination, unified
 * `MIN_ARTBOARD_PX` geometry clamping, and P1-4 incremental spatial indexing:
 * - On `board.move` / `board.resize`, updates ONLY the affected board in `boardTree`
 *   in O(log N) (`STRTree.update`) and re-routes ONLY incident `FlowEdge`s in
 *   `edgeTree` instead of rebuilding the entire scene's R-trees every drag frame!
 */

import type { Point2D, Rect2D } from '../camera.ts';
import type { RoutedFlowEdge } from '../flow-layer.ts';
import { routeFlowEdge } from '../flow-layer.ts';
import type { BoardSpatialEntry } from '../lod.ts';
import type { STRTree } from '../rtree.ts';
import type { DesignOp, EagerPersistenceQueue, UndoRedoManager } from '../rpc-client.ts';
import { createOpId } from '../rpc-client.ts';
import { MIN_ARTBOARD_PX } from './constants.ts';
import { formatOverrideCssBlock } from './protocol-adapters.ts';
import type {
  BoardManifestItem,
  CanvasManifestPayload,
  CommentThreadRecord,
  MountedBoardState,
  TweakControlSpec,
} from './types.ts';

export interface OpEngineHost {
  getManifest: () => CanvasManifestPayload;
  getBoardTree: () => STRTree<BoardSpatialEntry>;
  getEdgeTree: () => STRTree<RoutedFlowEdge>;
  getMountedBoard: (boardId: string) => MountedBoardState | undefined;
  getLocalOverrides: () => Map<string, Map<string, Record<string, string>>>;
  getTweaksControls: () => TweakControlSpec[];
  getComments: () => Map<string, CommentThreadRecord>;
  getSelectedUeId: () => string | null;
  clearSelectedUeId: () => void;
  onSelectBoard: (boardId: string, ueId: string | null) => void;
  resolveHotspotWorldPort: (boardId: string, ueId: string) => Point2D | null;
  onReextractBoardLayers: (boardId: string) => void;
  onRenderInspectorAndLayers: () => void;
  onSyncUndoRedoButtons: () => void;
  onShowToast: (msg: string) => void;
  onRequestRender: () => void;
  undoRedo: UndoRedoManager;
  persistence: EagerPersistenceQueue;
}

/**
 * Pure P1-4 helper: updates a single moved/resized board in `boardTree` in O(log N)
 * and re-routes ONLY flow edges incident to `boardId` in `edgeTree`.
 */
export function updateBoardSpatialIncremental(params: {
  board: BoardManifestItem;
  manifest: CanvasManifestPayload;
  boardTree: STRTree<BoardSpatialEntry>;
  edgeTree: STRTree<RoutedFlowEdge>;
  resolveHotspotWorldPort?: (boardId: string, ueId: string) => Point2D | null;
}): { updatedEdgeCount: number } {
  const { board, manifest, boardTree, edgeTree, resolveHotspotWorldPort } = params;

  if (!board.hidden) {
    const entry: BoardSpatialEntry = {
      id: board.id,
      label: board.label,
      x: board.x,
      y: board.y,
      w: board.w,
      h: board.h,
      minX: board.x,
      minY: board.y,
      maxX: board.x + board.w,
      maxY: board.y + board.h,
      platform: board.platform,
      dominantBg: board.dominantBg || '#FFFFFF',
      contentHash: board.contentHash,
      hasWebGL: board.renderMode === 'webgl-3d' || board.platform === '3d',
      hidden: board.hidden,
      locked: board.locked,
    };
    boardTree.update(entry);
  }

  // Re-route ONLY edges whose source or any branch target is `board.id`
  const edges = Object.values(manifest.edges);
  const incident = edges.filter(
    (e) =>
      e.sourceBoardId === board.id ||
      e.branches.some((br) => br.targetBoardId === board.id),
  );
  if (incident.length === 0) return { updatedEdgeCount: 0 };

  const rectMap = new Map<string, Rect2D>();
  for (const b of Object.values(manifest.boards)) {
    if (!b.hidden) {
      rectMap.set(b.id, { x: b.x, y: b.y, w: b.w, h: b.h });
    }
  }

  let updatedEdgeCount = 0;
  for (let i = 0; i < incident.length; i++) {
    const edge = incident[i]!;
    const routed = routeFlowEdge(edge, rectMap, resolveHotspotWorldPort);
    if (routed) {
      edgeTree.update(routed);
      updatedEdgeCount += 1;
    } else {
      edgeTree.remove(edge.id);
    }
  }
  return { updatedEdgeCount };
}

function escapeAttrVal(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export class OpEngine {
  private readonly host: OpEngineHost;

  constructor(host: OpEngineHost) {
    this.host = host;
  }

  public executeLocalOp(op: DesignOp): void {
    const manifest = this.host.getManifest();
    switch (op.type) {
      case 'board.move': {
        const b = op.boardId ? manifest.boards[op.boardId] : undefined;
        if (!b) return;
        b.x = Math.round(Number(op.payload.x));
        b.y = Math.round(Number(op.payload.y));
        const mounted = this.host.getMountedBoard(b.id);
        if (mounted) {
          mounted.hostEl.style.transform = `translate3d(${b.x}px, ${b.y}px, 0)`;
        }
        updateBoardSpatialIncremental({
          board: b,
          manifest,
          boardTree: this.host.getBoardTree(),
          edgeTree: this.host.getEdgeTree(),
          resolveHotspotWorldPort: (bid, uid) => this.host.resolveHotspotWorldPort(bid, uid),
        });
        this.host.onRequestRender();
        break;
      }
      case 'board.resize': {
        const b = op.boardId ? manifest.boards[op.boardId] : undefined;
        if (!b) return;
        b.w = Math.max(MIN_ARTBOARD_PX, Math.round(Number(op.payload.w)));
        b.h = Math.max(MIN_ARTBOARD_PX, Math.round(Number(op.payload.h)));
        const mounted = this.host.getMountedBoard(b.id);
        if (mounted) {
          mounted.hostEl.style.width = `${b.w}px`;
          mounted.hostEl.style.height = `${b.h}px`;
        }
        updateBoardSpatialIncremental({
          board: b,
          manifest,
          boardTree: this.host.getBoardTree(),
          edgeTree: this.host.getEdgeTree(),
          resolveHotspotWorldPort: (bid, uid) => this.host.resolveHotspotWorldPort(bid, uid),
        });
        this.host.onRequestRender();
        break;
      }
      case 'el.setStyle': {
        if (!op.boardId || !op.ueId) return;
        const overrides = this.host.getLocalOverrides();
        let boardMap = overrides.get(op.boardId);
        if (!boardMap) {
          boardMap = new Map<string, Record<string, string>>();
          overrides.set(op.boardId, boardMap);
        }
        const curr = { ...(boardMap.get(op.ueId) ?? {}) };
        const incoming = (op.payload.styles ?? {}) as Record<string, string | null>;
        for (const [k, v] of Object.entries(incoming)) {
          if (v === null || v === '') delete curr[k];
          else curr[k] = v;
        }
        boardMap.set(op.ueId, curr);
        const mounted = this.host.getMountedBoard(op.boardId) as
          | (MountedBoardState & { overrideSheet?: CSSStyleSheet })
          | undefined;
        if (mounted) {
          const cssBlock = formatOverrideCssBlock(boardMap);
          if (mounted.overrideSheet && typeof mounted.overrideSheet.replaceSync === 'function') {
            mounted.overrideSheet.replaceSync(cssBlock);
          } else {
            mounted.overridesStyleEl.textContent = cssBlock;
          }
          // Mirror style overrides directly onto the mounted element so edits beat pre-existing inline `style="..."` at 0ms
          const target = mounted.shadow.querySelector(
            `[data-ue-id="${escapeAttrVal(op.ueId)}"]`,
          ) as HTMLElement | null;
          if (target && target.style && typeof target.style.setProperty === 'function') {
            for (const [prop, val] of Object.entries(incoming)) {
              if (val === null || val === '') {
                target.style.removeProperty(prop);
              } else {
                target.style.setProperty(prop, val);
              }
            }
          }
        }
        this.host.onRenderInspectorAndLayers();
        this.host.onRequestRender();
        break;
      }
      case 'el.setText': {
        if (!op.boardId || !op.ueId) return;
        const mounted = this.host.getMountedBoard(op.boardId);
        const el = mounted?.shadow.querySelector(`[data-ue-id="${escapeAttrVal(op.ueId)}"]`) as HTMLElement | null;
        if (el) {
          el.textContent = String(op.payload.text ?? '');
        }
        break;
      }
      case 'el.insert': {
        if (!op.boardId) return;
        const mounted = this.host.getMountedBoard(op.boardId);
        const board = manifest.boards[op.boardId];
        if (!mounted || !board) return;
        const ueId = String(op.ueId ?? op.payload.ueId ?? createOpId('el'));
        const kind = String(op.payload.elementKind ?? 'text');
        const text = String(
          op.payload.text ??
            (kind === 'text' ? 'New text' : kind === 'sticky' ? 'Note' : kind === 'frame' ? 'Frame' : ''),
        );
        const parentUeId = typeof op.payload.parentUeId === 'string' ? op.payload.parentUeId : undefined;
        const rootContainer =
          (parentUeId
            ? (mounted.shadow.querySelector(`[data-ue-id="${escapeAttrVal(parentUeId)}"]`) as HTMLElement | null)
            : null) ??
          (mounted.shadow.querySelector('div') as HTMLElement | null);
        if (!rootContainer) return;
        const styles = (op.payload.styles ?? {}) as Record<string, string>;
        if (styles.position === 'absolute' || styles.left !== undefined || styles.top !== undefined) {
          const rootPos =
            typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
              ? window.getComputedStyle(rootContainer).position
              : rootContainer.style.position;
          if (!rootPos || rootPos === 'static') {
            rootContainer.style.position = 'relative';
          }
        }
        const tag = kind === 'text' ? 'p' : kind === 'frame' ? 'section' : kind === 'sticky' ? 'aside' : 'div';
        const el = document.createElement(tag);
        el.setAttribute('data-ue-id', ueId);
        el.setAttribute('data-ue-kind', kind);
        if (text) el.textContent = text;
        for (const [k, v] of Object.entries(styles)) {
          el.style.setProperty(k, v);
        }
        rootContainer.appendChild(el);
        this.host.onReextractBoardLayers(board.id);
        this.host.onSelectBoard(board.id, ueId);
        break;
      }
      case 'el.delete': {
        if (!op.boardId || !op.ueId) return;
        const mounted = this.host.getMountedBoard(op.boardId);
        const board = manifest.boards[op.boardId];
        if (!mounted || !board) return;
        const el = mounted.shadow.querySelector(`[data-ue-id="${escapeAttrVal(op.ueId)}"]`);
        if (el) el.remove();
        this.host.getLocalOverrides().get(op.boardId)?.delete(op.ueId);
        if (this.host.getSelectedUeId() === op.ueId) {
          this.host.clearSelectedUeId();
        }
        this.host.onReextractBoardLayers(board.id);
        this.host.onRenderInspectorAndLayers();
        this.host.onRequestRender();
        break;
      }
      case 'el.toggleLock': {
        if (!op.boardId || !op.ueId) return;
        const mounted = this.host.getMountedBoard(op.boardId);
        const el = mounted?.shadow.querySelector(`[data-ue-id="${escapeAttrVal(op.ueId)}"]`) as HTMLElement | null;
        if (el) {
          if (op.payload.locked) el.setAttribute('data-ue-locked', 'true');
          else el.removeAttribute('data-ue-locked');
        }
        this.host.onRequestRender();
        break;
      }
      case 'tweak.set': {
        const key = String(op.payload.key ?? '');
        const ctrl = this.host.getTweaksControls().find((c) => c.key === key);
        if (ctrl) {
          ctrl.value = op.payload.value as string | number | boolean;
          if (ctrl.cssVar) {
            const cssVal =
              typeof ctrl.value === 'number' && ctrl.unit ? `${ctrl.value}${ctrl.unit}` : String(ctrl.value);
            document.documentElement.style.setProperty(ctrl.cssVar, cssVal);
          }
        }
        break;
      }
      case 'comment.upsert': {
        const thread = op.payload.thread as CommentThreadRecord | undefined;
        if (thread?.id) {
          this.host.getComments().set(thread.id, thread);
          this.host.onRequestRender();
        }
        break;
      }
      default:
        break;
    }
  }

  public applyBoardMoveOp(
    boardId: string,
    x: number,
    y: number,
    flush: 'debounced' | 'immediate' = 'immediate',
  ): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board) return;
    const nextX = Math.round(x);
    const nextY = Math.round(y);
    const op: DesignOp = {
      opId: createOpId('mv'),
      type: 'board.move',
      boardId,
      payload: { x: nextX, y: nextY },
      inverse: { x: board.x, y: board.y },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Move ${board.label}`, [op], { [boardId]: board.contentHash });
    this.host.persistence.enqueue([op], flush);
    this.host.onSyncUndoRedoButtons();
  }

  public applyBoardResizeOp(
    boardId: string,
    w: number,
    h: number,
    flush: 'debounced' | 'immediate' = 'immediate',
  ): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board) return;
    const nextW = Math.max(MIN_ARTBOARD_PX, Math.round(w));
    const nextH = Math.max(MIN_ARTBOARD_PX, Math.round(h));
    const op: DesignOp = {
      opId: createOpId('rs'),
      type: 'board.resize',
      boardId,
      payload: { w: nextW, h: nextH },
      inverse: { w: board.w, h: board.h },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Resize ${board.label}`, [op], { [boardId]: board.contentHash });
    this.host.persistence.enqueue([op], flush);
    this.host.onSyncUndoRedoButtons();
  }

  public applyElementStyleOp(
    boardId: string,
    ueId: string,
    styles: Record<string, string | null>,
    flush: 'debounced' | 'immediate' = 'debounced',
  ): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board || !ueId) return;
    const existing = this.host.getLocalOverrides().get(boardId)?.get(ueId) ?? {};
    const mounted = this.host.getMountedBoard(boardId);
    const target = mounted?.shadow.querySelector(
      `[data-ue-id="${escapeAttrVal(ueId)}"]`,
    ) as HTMLElement | null;
    const prevStyles: Record<string, string | null> = {};
    for (const key of Object.keys(styles)) {
      if (key in existing) {
        prevStyles[key] = existing[key] ?? null;
      } else if (target && target.style && typeof target.style.getPropertyValue === 'function') {
        const inlineVal = target.style.getPropertyValue(key).trim();
        prevStyles[key] = inlineVal || null;
      } else {
        prevStyles[key] = null;
      }
    }
    const op: DesignOp = {
      opId: createOpId('st'),
      type: 'el.setStyle',
      boardId,
      ueId,
      payload: { styles: { ...styles }, expectedContentHash: board.contentHash },
      inverse: { styles: prevStyles, expectedContentHash: board.contentHash },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Style ${ueId}`, [op], { [boardId]: board.contentHash });
    this.host.persistence.enqueue([op], flush);
    this.host.onRenderInspectorAndLayers();
    this.host.onSyncUndoRedoButtons();
  }

  public applyElementTextOp(
    boardId: string,
    ueId: string,
    text: string,
    flush: 'debounced' | 'immediate' = 'immediate',
  ): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board || !ueId) return;
    const mounted = this.host.getMountedBoard(boardId);
    const el = mounted?.shadow.querySelector(`[data-ue-id="${escapeAttrVal(ueId)}"]`) as HTMLElement | null;
    const prevText = el?.textContent ?? '';
    const op: DesignOp = {
      opId: createOpId('txt'),
      type: 'el.setText',
      boardId,
      ueId,
      payload: { text, expectedContentHash: board.contentHash },
      inverse: { text: prevText, expectedContentHash: board.contentHash },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Edit text ${ueId}`, [op], { [boardId]: board.contentHash });
    this.host.persistence.enqueue([op], flush);
    this.host.onSyncUndoRedoButtons();
  }

  public applyTweakOp(
    key: string,
    value: string | number | boolean,
    flush: 'debounced' | 'immediate' = 'debounced',
  ): void {
    if (!key) return;
    const ctrl = this.host.getTweaksControls().find((c) => c.key === key);
    const prevValue = ctrl ? ctrl.value : value;
    const op: DesignOp = {
      opId: createOpId('twk'),
      type: 'tweak.set',
      payload: { key, value },
      inverse: { key, value: prevValue },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Tweak ${key}`, [op], {});
    this.host.persistence.enqueue([op], flush);
    this.host.onSyncUndoRedoButtons();
    this.host.onRequestRender();
  }

  public toggleElementLock(boardId: string, ueId: string, locked: boolean): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board || !ueId) return;
    const op: DesignOp = {
      opId: createOpId('lk'),
      type: 'el.toggleLock',
      boardId,
      ueId,
      payload: { locked, expectedContentHash: board.contentHash },
      inverse: { locked: !locked, expectedContentHash: board.contentHash },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`${locked ? 'Lock' : 'Unlock'} ${ueId}`, [op], {
      [boardId]: board.contentHash,
    });
    this.host.persistence.enqueue([op], 'immediate');
    this.host.onSyncUndoRedoButtons();
  }

  public deleteElementOnBoard(boardId: string, ueId: string): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board || !ueId) return;
    const op: DesignOp = {
      opId: createOpId('del'),
      type: 'el.delete',
      boardId,
      ueId,
      payload: { expectedContentHash: board.contentHash },
      inverse: { expectedContentHash: board.contentHash },
    };
    this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Delete ${ueId}`, [op], { [boardId]: board.contentHash });
    this.host.persistence.enqueue([op], 'immediate');
    this.host.onSyncUndoRedoButtons();
  }

  public applyBoardGeometryOp(
    boardId: string,
    patch: { x?: number; y?: number; w?: number; h?: number },
  ): void {
    const board = this.host.getManifest().boards[boardId];
    if (!board) return;
    const ops: DesignOp[] = [];
    if (patch.x !== undefined || patch.y !== undefined) {
      ops.push({
        opId: createOpId('mv'),
        type: 'board.move',
        boardId,
        payload: { x: Math.round(patch.x ?? board.x), y: Math.round(patch.y ?? board.y) },
        inverse: { x: board.x, y: board.y },
      });
    }
    if (patch.w !== undefined || patch.h !== undefined) {
      ops.push({
        opId: createOpId('rs'),
        type: 'board.resize',
        boardId,
        payload: {
          w: Math.max(MIN_ARTBOARD_PX, Math.round(patch.w ?? board.w)),
          h: Math.max(MIN_ARTBOARD_PX, Math.round(patch.h ?? board.h)),
        },
        inverse: { w: board.w, h: board.h },
      });
    }
    if (ops.length === 0) return;
    for (const op of ops) this.executeLocalOp(op);
    this.host.undoRedo.pushTransaction(`Transform ${board.label}`, ops, { [boardId]: board.contentHash });
    this.host.persistence.enqueue(ops, 'immediate');
    this.host.onSyncUndoRedoButtons();
  }

  public performUndo(): void {
    const res = this.host.undoRedo.undo();
    if (res.skippedStaleLabels.length > 0) {
      this.host.onShowToast(`Skipped stale undo (updated by Agent): ${res.skippedStaleLabels[0]}`);
    }
    if (!res.applied) return;
    for (const op of res.ops) this.executeLocalOp(op);
    this.host.persistence.enqueue(res.ops, 'immediate');
    this.host.onSyncUndoRedoButtons();
  }

  public performRedo(): void {
    const res = this.host.undoRedo.redo();
    if (!res.applied) return;
    for (const op of res.ops) this.executeLocalOp(op);
    this.host.persistence.enqueue(res.ops, 'immediate');
    this.host.onSyncUndoRedoButtons();
  }
}
