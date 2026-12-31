/**
 * AGY Design Studio — Thin Composition Root (`runtime/ui/canvas.ts`).
 *
 * Orchestrates the 4-plane rendering engine (`Plane0Renderer`, `BoardMounter`,
 * `SharedThreePlane`, `OverlayRenderer`), controllers (`GestureController`,
 * `OpEngine`, `SessionSyncController`), and UE views (`ChromeController`,
 * `InspectorPanelController`, `MobileUiController`, `LibraryViewController`,
 * `DiffViewController`).
 *
 * Performance & lifecycle invariants:
 * - [P0-1] Demand-driven idle-gated `rAF`: 0 ticks/sec when idle or tab hidden.
 * - [P0-2] Zero-reflow frame loop: pooled `translate3d` overlay + `positionContextPropertyBar()`.
 * - [P1-6] Dynamic mobile memory caps (`K <= 2`, `32 MiB` bitmap LRU, `48` thumb cap).
 * - [P1-8] Full `dispose()` teardown on `pagehide` (all timers, listeners, WebGL, RO).
 *
 * Zero external CDN, zero browser storage, zero dynamic code execution.
 */

import type { CameraState, Point2D, Rect2D, ViewportSize } from './camera.ts';
import { CameraController, clampNumber, formatWorldLayerTransform, screenToWorld } from './camera.ts';
import type { DiffViewController } from './diff-view.ts';
import { DiffViewController as DiffViewCtrl } from './diff-view.ts';
import {
  FLOW_CANVAS_FALLBACK_THRESHOLD,
} from './engine/constants.ts';
import { BoardMounter } from './engine/board-mounter.ts';
import { GestureController } from './engine/gesture-controller.ts';
import { OpEngine } from './engine/op-engine.ts';
import { OverlayRenderer } from './engine/overlay-renderer.ts';
import { Plane0Renderer } from './engine/plane0-renderer.ts';
import {
  buildMentionedElementContextBlock,
  fnv1aHash32,
  formatTweaksCssBlock,
  normalizeServerDiffPair,
  normalizeServerProjectSummary,
  toServerApplyOp,
} from './engine/protocol-adapters.ts';
import { SessionSyncController } from './engine/session-sync.ts';
import type {
  BoardManifestItem,
  CanvasManifestPayload,
  CommentThreadRecord,
  ToolMode,
  TweakControlSpec,
} from './engine/types.ts';
import type { FlowDisplayMode, FlowEdge, RoutedFlowEdge, VisibleFlowEdge } from './flow-layer.ts';
import {
  buildFlowEdgeIndex,
  computeJourneySubgraph,
  renderFlowSvg,
  routeFlowEdge,
  selectVisibleFlowEdges,
  setFlowSvgVisible,
} from './flow-layer.ts';
import type { BoardLifecycleStatus, LibraryBoardCard, ProjectSummaryItem } from './library-view.ts';
import {
  isFrozenBoardStatus,
  LibraryViewController,
  normalizeBoardStatus,
} from './library-view.ts';
import type { BoardSpatialEntry, LodTier } from './lod.ts';
import {
  BitmapLruCache,
  computeCullingFrustums,
  evaluateBoardLodTier,
  HydrationPool,
  resolveHydrationBudget,
} from './lod.ts';
import type { MobileInsertKind } from './mobile-ui.ts';
import { MobileUiController } from './mobile-ui.ts';
import type { ApplyOpsResponse, DesignOp, ModelContextBlock, ToolCallResult } from './rpc-client.ts';
import {
  BoundedRpcScheduler,
  createOpId,
  EagerPersistenceQueue,
  McpAppBridge,
  UndoRedoManager,
} from './rpc-client.ts';
import type { AABB } from './rtree.ts';
import { STRTree } from './rtree.ts';
import { SharedThreePlane } from './three-plane.ts';
import { ChromeController } from './ue/chrome-controller.ts';
import { copyTextToClipboard, formatElementDisplayName } from './ue/dom-utils.ts';
import { InspectorPanelController } from './ue/inspector-panel.ts';
import { detectPreferredTheme, EMPTY_ARTBOARD_PRESETS } from './ue/presets.ts';
import type {
  HubAntigravityProjectItem,
  HubBoardPreviewsPayload,
  HubDraftItem,
  HubDraftsPayload,
  HubProjectItem,
  HubStartChatResult,
  HubTab,
} from './ue/projects-hub-controller.ts';
import { normalizeHubProject, ProjectsHubController } from './ue/projects-hub-controller.ts';

export function refreshSelfSupersededOps(
  ops: readonly DesignOp[],
  currentBoardHashes: Readonly<Record<string, string | undefined>>,
  selfSupersededHashes: ReadonlySet<string>,
): DesignOp[] {
  return ops.map((op) => {
    const bid = op.boardId;
    const expected = typeof op.payload?.expectedContentHash === 'string' ? op.payload.expectedContentHash : undefined;
    if (!bid || !expected) return op;
    const latest = currentBoardHashes[bid];
    if (!latest || latest === expected) return op;
    if (!selfSupersededHashes.has(`${bid}:${expected}`)) return op;
    return {
      ...op,
      payload: {
        ...op.payload,
        expectedContentHash: latest,
      },
    };
  });
}

export class AntigravityCanvasApp {
  private readonly viewportEl: HTMLElement;
  private readonly worldLayerEl: HTMLElement;
  private readonly flowSvgEl: SVGSVGElement;
  private readonly ac = new AbortController();
  private resizeObserver: ResizeObserver | null = null;

  private readonly camera: CameraController;
  private readonly boardTree = new STRTree<BoardSpatialEntry>(9);
  private readonly edgeTree = new STRTree<RoutedFlowEdge>(9);
  private readonly hydrationPool: HydrationPool;
  private readonly bitmapCache: BitmapLruCache<ImageBitmap>;
  private readonly plane0: Plane0Renderer<ImageBitmap, HTMLImageElement>;
  private readonly boardMounter: BoardMounter;
  private readonly threePlane: SharedThreePlane;
  private readonly overlay: OverlayRenderer;

  private readonly scheduler = new BoundedRpcScheduler(14);
  private readonly bridge = new McpAppBridge({ name: 'agy-design-canvas', version: '1.0.0' });
  private readonly undoRedo = new UndoRedoManager(200);
  private readonly persistence: EagerPersistenceQueue;

  private readonly opEngine: OpEngine;
  private readonly sessionSync: SessionSyncController;
  private readonly gestures: GestureController;
  private readonly inspector: InspectorPanelController;
  private readonly chrome: ChromeController;
  private readonly mobileUi: MobileUiController;
  private readonly libraryView: LibraryViewController | null = null;
  private readonly projectsHub: ProjectsHubController | null = null;
  private readonly diffView: DiffViewController | null = null;

  private manifest: CanvasManifestPayload = { schemaVersion: 1, rev: 0, boards: {}, edges: {} };
  private tokensCss = '';
  private packCss = '';
  private tweaksControls: TweakControlSpec[] = [];
  private readonly comments = new Map<string, CommentThreadRecord>();
  private readonly localOverrides = new Map<string, Map<string, Record<string, string>>>();
  private readonly boardTiers = new Map<string, LodTier>();
  private hubPreviewsBatchToolUnsupported = false;
  private readonly selfSupersededHashes = new Set<string>();
  private readonly pendingArrivalBoardIds = new Set<string>();
  private readonly arrivalPulseTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private viewportSize: ViewportSize = { w: 1200, h: 800 };
  private wasViewportHidden = false;
  private isMobileLayout = false;
  private isMobileDeviceBudget = false;
  private surfaceMode: 'light' | 'dark' = 'dark';
  private tool: ToolMode = 'select';
  private flowMode: FlowDisplayMode = 'all';
  private showRawDom = false;
  private activeWorkspaceRoot: string | undefined = undefined;
  private currentAntigravityWorkspace: string | undefined = undefined;
  private antigravityProjects: HubAntigravityProjectItem[] = [];
  private availableProjects: ProjectSummaryItem[] = [];
  private hubProjects: HubProjectItem[] = [];
  private projectsDigest = '';
  private hasAutoOpenedHub = false;
  private activePageId = 'page-1';
  private selectedBoardId: string | null = null;
  private selectedUeId: string | null = null;
  private lastFocusBoardId: string | null = null;
  private pendingInsertKind: MobileInsertKind | null = null;
  private hoveredUeRectWorld: Rect2D | null = null;
  private pendingCommentDraft: { boardId: string; ueId: string | null; worldPt: Point2D } | null = null;

  private visibleBoards: BoardSpatialEntry[] = [];
  private visibleFlows: VisibleFlowEdge[] = [];
  private needsSpatialSync = true;
  private hasReceivedManifest = false;
  private bootLoadingTimer: ReturnType<typeof setTimeout> | null = null;
  private needsRender = true;
  private rafId: number | null = null;
  private lastFrameTime = performance.now();
  private disposed = false;

  constructor() {
    this.viewportEl = document.getElementById('viewport') as HTMLElement;
    this.worldLayerEl = document.getElementById('world-layer') as HTMLElement;
    this.flowSvgEl = document.getElementById('flow-svg') as unknown as SVGSVGElement;
    const gridCanvas = document.getElementById('grid-canvas') as HTMLCanvasElement;
    const threeCanvas = document.getElementById('three-shared-canvas') as HTMLCanvasElement;
    const overlayEl = document.getElementById('overlay-layer') as HTMLElement;

    this.camera = new CameraController({ tx: 160, ty: 100, z: 0.72 });
    const initMobileBudget = this.detectMobileDeviceBudget(window.innerWidth);
    const initialBudget = resolveHydrationBudget(initMobileBudget);
    this.hydrationPool = new HydrationPool(initialBudget);
    this.bitmapCache = new BitmapLruCache<ImageBitmap>(initialBudget.maxBitmapBytes);
    this.plane0 = new Plane0Renderer(gridCanvas, this.bitmapCache, {
      maxThumbnailImages: initMobileBudget ? 48 : 200,
    });
    this.threePlane = new SharedThreePlane(threeCanvas);
    this.boardMounter = new BoardMounter(
      {
        worldLayerEl: this.worldLayerEl,
        getZoom: () => this.camera.state.z,
        getSurfaceMode: () => this.surfaceMode,
        getShowRawDom: () => this.showRawDom,
        getLocalOverrides: (id) => this.localOverrides.get(id),
        onBoardMounted: (boardId, mounted) => {
          this.sessionSync.hydrateImages(mounted.shadow, this.boardMounter.getHtmlCache(boardId)?.externalAssets);
          if (boardId === this.selectedBoardId) {
            const b = this.manifest.boards[boardId];
            if (b) this.boardMounter.ensureLayersExtracted(b);
            this.inspector.renderLayersTree();
            this.inspector.renderDesignInspector();
            this.mobileUi.syncContextPropertyBarContent();
          }
          if (this.pendingArrivalBoardIds.has(boardId)) {
            this.pendingArrivalBoardIds.delete(boardId);
            this.triggerBoardArrivalPulse(boardId);
          }
          this.scheduleRender();
        },
      },
      this.hydrationPool,
      { maxHtmlCacheEntries: initMobileBudget ? 16 : 32 },
    );

    this.overlay = new OverlayRenderer(overlayEl, {
      onPinClick: (thread) => {
        this.selectBoard(thread.anchor.boardId, thread.anchor.ueId);
        const body = thread.text || (thread as unknown as { messages?: Array<{ text?: string }> }).messages?.[0]?.text || '';
        this.chrome.showToast(`Note (${thread.anchor.screenLabel}): ${body}`, 3400);
      },
    });

    this.persistence = new EagerPersistenceQueue({
      initialRev: 0,
      dispatch: (baseRev, ops) => this.dispatchApplyOps(baseRev, ops),
      onStatus: (status, detail) => this.chrome.updateSyncPill(status, detail),
    });

    this.opEngine = new OpEngine({
      getManifest: () => this.manifest,
      getBoardTree: () => this.boardTree,
      getEdgeTree: () => this.edgeTree,
      getMountedBoard: (id) => this.boardMounter.getMounted(id),
      getLocalOverrides: () => this.localOverrides,
      getTweaksControls: () => this.tweaksControls,
      getComments: () => this.comments,
      getSelectedUeId: () => this.selectedUeId,
      clearSelectedUeId: () => {
        this.selectedUeId = null;
      },
      onSelectBoard: (bid, uid) => this.selectBoard(bid, uid),
      resolveHotspotWorldPort: (bid, uid) => this.resolveHotspotWorldPort(bid, uid),
      onReextractBoardLayers: (bid) => this.reextractBoardLayers(bid),
      onRenderInspectorAndLayers: () => {
        this.inspector.renderLayersTree();
        this.inspector.renderDesignInspector();
        this.mobileUi.syncContextPropertyBarContent();
      },
      onSyncUndoRedoButtons: () => this.chrome.syncUndoRedoButtons(),
      onShowToast: (msg) => this.chrome.showToast(msg),
      onRequestRender: () => this.scheduleRender(true),
      undoRedo: this.undoRedo,
      persistence: this.persistence,
    });

    this.sessionSync = new SessionSyncController({
      bridge: this.bridge,
      scheduler: this.scheduler,
      getActiveWorkspaceRoot: () => this.activeWorkspaceRoot,
      getCurrentRev: () => this.persistence.getRev(),
      getBoardContentHash: (id) => this.manifest.boards[id]?.contentHash ?? '',
      onIngestToolResult: (res) => this.ingestToolResult(res),
      onBoardsFetched: (boards) => {
        for (const { id, cached } of boards) {
          this.boardMounter.setHtmlCache(id, cached);
          if (cached.sceneJson && this.manifest.boards[id]) {
            const b = this.manifest.boards[id]!;
            this.threePlane.upsertBoard(id, { x: b.x, y: b.y, w: b.w, h: b.h }, cached.sceneJson);
          }
          if (this.boardTiers.get(id) === 'lod2' || id === this.selectedBoardId) {
            this.boardMounter.enqueueHydrate(id);
          }
        }
        this.scheduleRender(true);
      },
      onSharedAssetsFetched: (shared) => this.applySharedAssets(shared),
      onSnapshotsFetched: (snapshots) => {
        for (const { boardId, hash, dataUri } of snapshots) {
          const img = new Image();
          img.onload = () => {
            if (this.disposed) return;
            this.plane0.setThumbnailImage(boardId, hash, img, dataUri);
            this.scheduleRender();
          };
          img.src = dataUri;
          if (!dataUri.startsWith('data:image/svg+xml') && typeof createImageBitmap === 'function') {
            void fetch(dataUri)
              .then((r) => r.blob())
              .then((blob) => createImageBitmap(blob))
              .then((bmp) => {
                if (this.disposed) {
                  bmp.close();
                  return;
                }
                this.bitmapCache.set(boardId, hash, bmp);
                this.scheduleRender();
              })
              .catch(() => {});
          }
        }
      },
      onRemoteRevisionChanged: () => {
        if (this.persistence.getPendingCount() > 0) return;
        void this.reloadWorkspaceManifest();
      },
      onLoadError: (detail) => this.mobileUi.showErrorBanner(detail),
      onLoadRecovered: () => this.mobileUi.hideErrorBanner(),
    });

    this.inspector = new InspectorPanelController({
      layersTreeEl: document.getElementById('layers-tree') as HTMLElement,
      inspectorDesignEl: document.getElementById('inspector-design-body') as HTMLElement,
      inspectorTweaksEl: document.getElementById('inspector-tweaks-body') as HTMLElement,
      getBoards: () => Object.values(this.manifest.boards),
      getBoard: (id) => this.manifest.boards[id],
      getMountedLayers: (id) => {
        const b = this.manifest.boards[id];
        if (b && id === this.selectedBoardId) {
          this.boardMounter.ensureLayersExtracted(b);
        }
        return this.boardMounter.getMounted(id)?.layers ?? [];
      },
      getSelectedBoardId: () => this.selectedBoardId,
      getSelectedUeId: () => this.selectedUeId,
      getElementComputedStyle: (bid, uid) => {
        const el = this.boardMounter.getMounted(bid)?.shadow.querySelector(`[data-ue-id="${CSS.escape(uid)}"]`);
        return el instanceof HTMLElement ? window.getComputedStyle(el) : null;
      },
      getTweaksControls: () => this.tweaksControls,
      onSelectBoard: (bid, uid) => this.selectBoard(bid, uid),
      onPanToBoard: (bid) => {
        const b = this.manifest.boards[bid];
        if (b) this.panToBoard(b);
      },
      onSetBoardStatus: (bid, st) => void this.bulkSetBoardStatus([bid], st),
      onBranchBoard: (bid) => {
        const b = this.manifest.boards[bid];
        if (b) void this.triggerBranchBoard(b);
      },
      onOpenDiff: (bid) => void this.openDiffModal({ mode: 'git', boardId: bid, gitRef: 'HEAD' }),
      onCompareCandidate: (left,right) => void this.openDiffModal({mode:'boards',boardId:left,compareBoardId:right}),
      onPromoteCandidate: (bid) => void this.persistLifecycle([bid],'promote'),
      onTransformBoard: (bid, patch) => {
        const b = this.manifest.boards[bid];
        if (!b) return;
        if (patch.x !== undefined || patch.y !== undefined) {
          this.opEngine.applyBoardMoveOp(bid, patch.x ?? b.x, patch.y ?? b.y, 'immediate');
        }
        if (patch.w !== undefined || patch.h !== undefined) {
          this.opEngine.applyBoardResizeOp(bid, patch.w ?? b.w, patch.h ?? b.h, 'immediate');
        }
      },
      onApplyStyle: (bid, uid, styles, flush) => {
        this.opEngine.applyElementStyleOp(bid, uid, styles, flush);
        this.mobileUi.syncContextPropertyBarContent();
      },
      onApplyTweak: (key, value, flush) => {
        this.opEngine.applyTweakOp(key, value, flush);
        this.boardMounter.setTweaksControls(this.tweaksControls);
      },
    });

    this.chrome = new ChromeController({
      isMobileLayout: () => this.isMobileLayout,
      getBoardCount: () => this.getOrderedVisibleBoards().length,
      getActivePageName: () => this.getPagesList().find((p) => p.id === this.activePageId)?.name,
      getProjectTitle: () => this.manifest.title,
      getActivePack: () => this.manifest.activePacks?.[0],
      getSurfaceMode: () => this.surfaceMode,
      getUndoCount: () => this.undoRedo.getUndoCount(),
      getRedoCount: () => this.undoRedo.getRedoCount(),
      isLibraryVisible: () => Boolean(this.libraryView?.isVisible()),
      onToggleLibrary: (open) => {
        if (open) this.closeAllPopovers();
        this.toggleLibraryView(open);
      },
      onOpenMobilePagesSheet: () => this.mobileUi.toggleHalfSheet('pages'),
      onOpenDesktopPopover: (kind) => this.mobileUi.toggleHalfSheet(kind),
      onOpenFocusPager: (play) => this.mobileUi.openFocusPager(this.selectedBoardId ?? undefined, play),
      onInsertDockElement: (kind) => {
        this.closeAllPopovers();
        const targetId = this.selectedBoardId ?? this.getOrderedVisibleBoards()[0]?.id ?? null;
        if (targetId && this.boardMounter.hasMounted(targetId)) {
          this.insertElementOnBoard(targetId, kind);
        } else if (targetId) {
          this.pendingInsertKind = kind;
          this.chrome.showToast(`Click a board to insert ${kind}`);
        } else {
          this.chrome.showToast('Create a board first');
        }
      },
      onBeforeOpenAsk: () => this.closeAllPopovers('ask'),
      onCreatePresetArtboard: (k) => void this.createPresetArtboard(k),
      onPromptAgent: (p) => this.handlePromptAgent(p),
      onOpenDiff: () => {
        const bid = this.selectedBoardId ?? Object.keys(this.manifest.boards)[0];
        if (bid) void this.openDiffModal({ mode: 'git', boardId: bid, gitRef: 'HEAD' });
        else this.chrome.showToast('Create or open a board first to compare Diff');
      },
      onToggleRawDom: () => {
        this.showRawDom = !this.showRawDom;
        for (const bid of this.boardMounter.getMountedIds()) this.reextractBoardLayers(bid);
        this.inspector.renderLayersTree();
        return this.showRawDom;
      },
      onSetTool: (tool) => this.setTool(tool),
      onSetFlowMode: (mode) => {
        this.flowMode = mode;
        this.scheduleRender(true);
      },
      onSelectPack: (packId) => {
        if (this.bridge.isConnected()) {
          void this.scheduler.schedule('write', () =>
            this.bridge.callServerTool('design_apply_pack', {
              packId,
              ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            }),
          );
        }
        this.chrome.showToast(`Pack: ${packId}`);
      },
      onToggleTheme: () => this.applyTheme(this.surfaceMode === 'dark' ? 'light' : 'dark', 'user'),
      onUndo: () => this.opEngine.performUndo(),
      onRedo: () => this.opEngine.performRedo(),
      onZoomStep: (factor) => {
        this.camera.applyZoomAt(this.viewportSize.w * 0.5, this.viewportSize.h * 0.5, factor, performance.now());
        this.chrome.syncZoomReadout(this.camera.state.z);
        this.mobileUi.showZoomBadge(this.camera.state.z);
        this.scheduleRender(true);
      },
      onZoomReset: () => {
        this.camera.state = { ...this.camera.state, z: 1 };
        this.chrome.syncZoomReadout(1);
        this.mobileUi.showZoomBadge(1);
        this.scheduleRender(true);
      },
      onZoomFit: () => this.fitAllBoards(),
      onSwitchInspectorTab: (tab) => this.inspector.switchTab(tab),
      onCloseCommentPopover: () => this.closeCommentPopover(),
      onSubmitComment: (send) => void this.submitComment(send),
      onExportFormat: (fmt) => void this.handleExportSelection(fmt),
      onHandleEscape: () => {
        if (this.projectsHub?.handleEscape()) return;
        if (this.mobileUi.handleEscape()) return;
        this.chrome.toggleAskPopover(false);
        this.closeCommentPopover();
        this.selectBoard(null, null);
      },
      onAltKeyChange: (held) => this.gestures.setAltKeyHeld(held),
      onSpaceKeyChange: (held) => this.gestures.setSpaceKeyHeld(held),
      onPanelLayoutChanged: () => this.handleResize(),
    });

    this.mobileUi = new MobileUiController({
      getViewportSize: () => this.viewportSize,
      getCameraState: () => this.camera.state,
      getVisibleBoards: () => this.getOrderedVisibleBoards(),
      getBoardById: (id) => this.manifest.boards[id],
      getSelectedBoardId: () => this.selectedBoardId,
      getSelectedUeId: () => this.selectedUeId,
      getSelectedElement: () => {
        if (!this.selectedBoardId || !this.selectedUeId) return null;
        const board = this.manifest.boards[this.selectedBoardId];
        const mounted = this.boardMounter.getMounted(this.selectedBoardId);
        const localRect = mounted?.localRectsByUeId.get(this.selectedUeId);
        const el = mounted?.shadow.querySelector(`[data-ue-id="${CSS.escape(this.selectedUeId)}"]`);
        return board && localRect && el instanceof HTMLElement ? { board, localRect, el } : null;
      },
      getTokensCss: () => this.tokensCss,
      getPackCss: () => this.packCss,
      getTweaksCss: () => formatTweaksCssBlock(this.tweaksControls),
      getTweaksControls: () => this.tweaksControls,
      getComments: () =>
        Array.from(this.comments.values()).map((c) => ({
          id: c.id,
          screenLabel: c.anchor.screenLabel,
          ueId: c.anchor.ueId,
          text: c.text || (c as unknown as { messages?: Array<{ text?: string }> }).messages?.[0]?.text || '',
          resolved: c.resolved,
        })),
      getFlowEdgesForBoard: (bid) => Object.values(this.manifest.edges).filter((e) => e.sourceBoardId === bid),
      getCachedBoardHtml: (bid) => this.boardMounter.getHtmlCache(bid),
      getThumbnailDataUri: (bid) => this.plane0.getThumbnailImage(bid)?.dataUri,
      isBoardMounted: (bid) => this.boardMounter.hasMounted(bid),
      fetchBoardHtml: (bid) => this.sessionSync.fetchBoardsBatch([bid]),
      onSelectAndPanBoard: (bid) => {
        const b = this.manifest.boards[bid];
        if (b) {
          this.selectBoard(bid, null);
          this.panToBoard(b);
        }
      },
      onSetTool: (tool) => this.setTool(tool),
      onArmInsertTool: (kind) => {
        this.pendingInsertKind = kind;
      },
      onInsertElement: (bid, kind) => this.insertElementOnBoard(bid, kind),
      onApplyStyle: (bid, uid, styles, flush) => {
        this.opEngine.applyElementStyleOp(bid, uid, styles, flush);
        this.mobileUi.syncContextPropertyBarContent();
      },
      onToggleLock: (bid, uid, locked) => {
        this.opEngine.toggleElementLock(bid, uid, locked);
        this.boardMounter.setElementLockedCached(bid, uid, locked);
        this.mobileUi.syncContextPropertyBarContent();
      },
      onDeleteElement: (bid, uid) => this.opEngine.deleteElementOnBoard(bid, uid),
      onApplyTweak: (k, v, flush) => {
        this.opEngine.applyTweakOp(k, v, flush);
        this.boardMounter.setTweaksControls(this.tweaksControls);
      },
      onExportFormat: (fmt) => void this.handleExportSelection(fmt),
      onRetryLoad: () => void this.reloadWorkspaceManifest(),
      onShowToast: (msg) => this.chrome.showToast(msg),
      onRequestRender: () => this.scheduleRender(true),
      getSurfaceMode: () => this.surfaceMode,
      getUndoCount: () => this.undoRedo.getUndoCount(),
      getRedoCount: () => this.undoRedo.getRedoCount(),
      onToggleTheme: () => this.applyTheme(this.surfaceMode === 'dark' ? 'light' : 'dark', 'user'),
      onToggleLayers: () => {
        if (this.isMobileLayout) {
          this.mobileUi.openHalfSheet('pages');
          return;
        }
        const panel = document.getElementById('layers-panel');
        if (!panel) return;
        const collapsed = panel.dataset.collapsed === 'true';
        panel.dataset.collapsed = String(!collapsed);
        this.worldLayerEl.addEventListener('focusin', () => this.scheduleRender(), { signal: this.ac.signal });
    this.worldLayerEl.addEventListener('focusout', () => this.scheduleRender(), { signal: this.ac.signal });
    this.handleResize();
      },
      onOpenDiff: () => {
        const bid = this.selectedBoardId ?? Object.keys(this.manifest.boards)[0];
        if (bid) void this.openDiffModal({ mode: 'git', boardId: bid, gitRef: 'HEAD' });
        else this.chrome.showToast('Create or open a board first to compare Diff');
      },
      onCreatePresetArtboard: (k) => void this.createPresetArtboard(k),
      onUndo: () => this.opEngine.performUndo(),
      onRedo: () => this.opEngine.performRedo(),
      onZoomFit: () => this.fitAllBoards(),
      onBeforeOpenOverlay: (kind) => this.closeAllPopovers(kind === 'prop-popover' ? 'context' : kind),
      getPages: () => {
        const pages = this.getPagesList();
        const defaultId = pages[0]?.id ?? 'page-1';
        return pages.map((pg) => ({
          id: pg.id,
          name: pg.name,
          boardCount: Object.values(this.manifest.boards).filter(
            (b) => !b.hidden && (b.pageId ?? defaultId) === pg.id,
          ).length,
        }));
      },
      getActivePageId: () => this.activePageId,
      onSelectPage: (pageId) => this.selectPage(pageId),
      onAddPage: () => this.addPage(),
      onRenamePage: (pageId, name) => this.renamePage(pageId, name),
      onDeletePage: (pageId) => this.deletePage(pageId),
      getProjects: () =>
        this.hubProjects
          .filter((p) => !p.archived)
          .map((p) => ({
            id: p.slug,
            title: p.title,
            rootPath: p.rootPath,
            boardCount: p.boardCount,
            updatedAt: p.updatedAt,
            linkedWorkspacePath: p.linkedWorkspacePath,
            linkedProjectName: p.linkedProjectName,
            isProjectDefault: p.isProjectDefault,
          })),
      getCurrentAntigravityProject: () => {
        if (!this.currentAntigravityWorkspace) return undefined;
        const match = this.antigravityProjects.find(
          (ag) => ag.workspacePath === this.currentAntigravityWorkspace,
        );
        const fallbackName =
          this.currentAntigravityWorkspace.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ||
          this.currentAntigravityWorkspace;
        return {
          workspacePath: this.currentAntigravityWorkspace,
          name: match?.name || fallbackName,
        };
      },
      onLinkProjectToCurrentWorkspace: async (designProjectRoot) => {
        if (!this.currentAntigravityWorkspace) return;
        const res = await this.linkDesignProject({
          action: 'link',
          designProjectRoot,
          workspacePath: this.currentAntigravityWorkspace,
          setAsDefault: false,
        });
        if (res.ok) {
          this.chrome.showToast('Linked board set to current Antigravity project', 2600);
          await this.refreshProjectsList();
        }
      },
      onSetProjectDefault: async (workspacePath, designProjectRoot) => {
        const res = await this.linkDesignProject({
          action: 'set-default',
          designProjectRoot,
          workspacePath,
        });
        if (res.ok) {
          this.chrome.showToast('Updated default /design canvas for this project', 2600);
          await this.refreshProjectsList();
        }
      },
      getActiveWorkspaceRoot: () => this.activeWorkspaceRoot,
      onRefreshProjects: () => void this.refreshProjectsList(),
      onSelectProject: (p) => void this.switchToProject(p),
      onOpenProjectsHub: () => void this.openProjectsHub('projects'),
      onOpenNewProject: () => this.openNewProjectModal(),
      isLiveChat: () => this.bridge.canSendMessage(),
      onSendAllComments: () => void this.sendAllCommentsToAgent(),
    });

    this.gestures = new GestureController({
      viewportEl: this.viewportEl,
      camera: this.camera,
      getViewportHeight: () => this.viewportSize.h,
      isMobileLayout: () => this.isMobileLayout,
      getTool: () => this.tool,
      getPendingInsertKind: () => this.pendingInsertKind,
      clearPendingInsertKind: () => {
        this.pendingInsertKind = null;
        this.mobileUi.syncMobileToolDockActive('select');
      },
      getBoard: (id) => this.manifest.boards[id],
      getAllBoards: () => Object.values(this.manifest.boards),
      getMountedBoard: (id) => this.boardMounter.getMounted(id),
      getSelectedBoardId: () => this.selectedBoardId,
      queryBoardsAtPoint: (wx, wy) => this.boardTree.queryPoint(wx, wy),
      hitTestShadowElement: (bid, cx, cy, deep, isHover) => this.hitTestShadowElement(bid, cx, cy, deep, isHover),
      onSelectBoard: (bid, uid) => this.selectBoard(bid, uid),
      onFocusPager: (bid) => this.mobileUi.openFocusPager(bid, false),
      onInsertElement: (bid, kind) => this.insertElementOnBoard(bid, kind),
      onOpenCommentPopover: (bid, uid, wpt, spt) => this.openCommentPopover(bid, uid, wpt, spt),
      onClosePopovers: () => this.closeAllPopovers(),
      onBeginGestureTx: (k, lbl, h) => this.undoRedo.beginGesture(k, lbl, h),
      onRecordGestureOp: (op) => {
        this.undoRedo.recordGestureOp(op);
        this.persistence.enqueue([op], 'debounced');
      },
      onCommitGestureTx: () => {
        this.undoRedo.commitGesture();
        this.chrome.syncUndoRedoButtons();
      },
      onPushCommittedOp: (lbl, op, h) => {
        this.undoRedo.pushTransaction(lbl, [op], h);
        this.persistence.enqueue([op], 'immediate');
        this.chrome.syncUndoRedoButtons();
      },
      onExecuteLocalOp: (op) => this.opEngine.executeLocalOp(op),
      onReextractBoardLayers: (bid) => this.reextractBoardLayers(bid),
      onOrbit3dFocus: (bid) => this.threePlane.setFocusedBoard(bid),
      onOrbit3dDelta: (bid, dy, dp) => {
        this.threePlane.orbitBoard(bid, dy, dp);
        this.scheduleRender();
      },
      onSetHoveredUeRectWorld: (rect) => {
        this.hoveredUeRectWorld = rect;
      },
      onPanToBoard: (bid) => {
        const b = this.manifest.boards[bid];
        if (b) this.panToBoard(b);
      },
      onFitAllBoards: () => this.fitAllBoards(),
      onShowZoomBadge: (z) => {
        this.chrome.syncZoomReadout(z);
        this.mobileUi.showZoomBadge(z);
      },
      onShowToast: (msg) => this.chrome.showToast(msg),
      onRequestSyncAndRender: () => this.scheduleRender(true),
      onRequestRender: () => this.scheduleRender(),
    });

    const libEl = document.getElementById('library-view');
    if (libEl) {
      this.libraryView = new LibraryViewController(libEl, {
        onOpenBoardInCanvas: (bid) => {
          this.toggleLibraryView(false);
          const b = this.manifest.boards[bid];
          if (b) {
            this.selectBoard(bid, null);
            this.panToBoard(b);
          }
        },
        onSwitchToCanvas: () => this.toggleLibraryView(false),
        onOpenCanvas: () => this.toggleLibraryView(false),
        onSelectProject: (p) => void this.switchToProject(p),
        onCompareBoards: (l, r) => void this.openDiffModal({ mode: 'boards', boardId: l, compareBoardId: r }),
        onBulkSetStatus: (ids, st) => void this.bulkSetBoardStatus(ids, st),
        onBulkExport: (ids, fmt) => this.requestBulkExport(ids, fmt),
        getSnapshotBitmap: (bid, hash) => this.bitmapCache.get(bid, hash),
        requestSnapshots: (ids) => void this.sessionSync.fetchSnapshotsBatch(ids),
        onPromptAgent: (p) => this.handlePromptAgent(p),
        onStartTemplate: (id, p) => this.handleStartTemplate(id, p),
      });
    }

    const hubEl = document.getElementById('projects-hub-overlay');
    if (hubEl) {
      this.projectsHub = new ProjectsHubController(hubEl, {
        getSurfaceMode: () => this.surfaceMode,
        getCurrentWorkspaceRoot: () => this.activeWorkspaceRoot,
        isLiveChat: () => this.bridge.canSendMessage(),
        onToggleTheme: () => this.applyTheme(this.surfaceMode === 'dark' ? 'light' : 'dark'),
        onCloseHub: () => {
          this.handleResize();
          this.scheduleRender(true);
        },
        onRefreshProjects: (includeArchived) => this.fetchHubProjects(includeArchived),
        onRefreshDrafts: (filters) => this.fetchHubDrafts(filters),
        onOpenProjectCanvas: (proj, focusBoardId) =>
          this.switchToProject(
            { id: proj.slug, title: proj.title, rootPath: proj.rootPath, boardCount: proj.boardCount, updatedAt: proj.updatedAt },
            focusBoardId,
          ),
        onBindProjectToChat: (proj) => this.bindActiveProjectToChat(proj, { toast: true }),
        onStartChatForProject: (proj) => this.startChatForProject(proj),
        onOpenDesign: ({ mode, banana }) => this.chrome.toggleAskPopover(true, banana, mode),
        onCreateProject: (params) => this.createDesignProject(params),
        onLinkProject: (params) => this.linkDesignProject(params),
        onManageProject: (params) => this.manageDesignProject(params),
        onBulkUpdateBoards: (params) => this.bulkUpdateCrossProjectBoards(params),
        onFetchHubPreviews: (params) => this.fetchHubPreviews(params),
        onShowToast: (msg, dur) => this.chrome.showToast(msg, dur),
      });
    }

    document.getElementById('btn-open-hub')?.addEventListener(
      'click',
      () => void this.openProjectsHub('projects'),
      { signal: this.ac.signal },
    );

    const diffEl = document.getElementById('diff-overlay');
    if (diffEl) {
      this.diffView = new DiffViewCtrl(diffEl, {
        canAttachToChat: () => this.bridge.canUpdateModelContext(),
        onAttachDiscrepancies: async (block) => {
          await this.bridge.updateModelContext([block]);
          this.chrome.showToast('Attached diff discrepancies to Antigravity chat');
        },
        onClose: () => this.scheduleRender(),
      });
    }

    this.applyTheme(detectPreferredTheme());
    this.bindLifecycle();
    this.worldLayerEl.addEventListener('focusin', () => this.scheduleRender(), { signal: this.ac.signal });
    this.worldLayerEl.addEventListener('focusout', () => this.scheduleRender(), { signal: this.ac.signal });
    this.handleResize();
    void this.bootBridge();
    this.scheduleRender(true);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.ac.abort();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.gestures.dispose();
    this.sessionSync.dispose();
    this.chrome.dispose();
    this.mobileUi.dispose();
    this.plane0.dispose();
    this.boardMounter.dispose();
    this.overlay.dispose();
    this.threePlane.dispose();
    for (const timer of this.arrivalPulseTimers.values()) clearTimeout(timer);
    this.arrivalPulseTimers.clear();
    this.clearBootLoadingTimer();
    this.libraryView?.dispose();
    this.projectsHub?.dispose();
    this.diffView?.dispose();
    this.persistence.dispose();
  }

  private bindLifecycle(): void {
    const { signal } = this.ac;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.viewportEl);
    }
    window.addEventListener('resize', () => this.handleResize(), { signal });
    window.addEventListener(
      'focus',
      () => {
        if (this.projectsHub?.isOpen()) {
          void this.projectsHub.refreshIfStale(1000);
        }
      },
      { signal },
    );
    window.addEventListener('pagehide', () => this.dispose(), { once: true, signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden && this.rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        } else if (!document.hidden) {
          this.scheduleRender(true);
          if (this.projectsHub?.isOpen()) {
            void this.projectsHub.refreshIfStale(1000);
          } else {
            void this.refreshProjectsList();
          }
        }
      },
      { signal },
    );
  }

  /**
   * Strict mutual exclusion across all floating overlays so 2-3 popovers/bars
   * never stack vertically on narrow Desktop side panes or mobile viewports.
   */
  private closeAllPopovers(except?: 'ask' | 'comment' | 'sheet' | 'context' | 'pager'): void {
    if (except !== 'ask') this.chrome.toggleAskPopover(false);
    if (except !== 'comment') this.closeCommentPopover();
    if (except !== 'sheet') this.mobileUi.closeHalfSheet();
    if (except !== 'context') {
      this.mobileUi.closeContextPropPopover();
      if (except === 'ask' || except === 'comment' || except === 'sheet' || except === 'pager') {
        const bar = document.getElementById('context-prop-bar');
        if (bar) bar.dataset.open = 'false';
        const appEl = document.getElementById('app');
        if (appEl) appEl.dataset.contextBarOpen = 'false';
      }
    }
    if (except !== 'pager' && this.mobileUi.isFocusPagerOpen()) {
      this.mobileUi.closeFocusPager();
    }
  }

  /**
   * Distinguish true mobile devices (native mobile WebView, coarse touch pointer,
   * or phone viewport < 460px) from narrow Desktop side panes (e.g. 500-639px
   * Antigravity aux_pane with fine mouse/trackpad and desktop RAM).
   */
  private detectMobileDeviceBudget(viewportWidth: number): boolean {
    if (this.bridge.getTransportKind() === 'native') return true;
    const coarse =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)').matches
        : false;
    return coarse || viewportWidth < 460;
  }

  private handleResize(): void {
    const rect = this.viewportEl.getBoundingClientRect();
    const isHiddenNow = rect.width === 0 || rect.height === 0;
    const revealedFromHidden = this.wasViewportHidden && !isHiddenNow;
    this.wasViewportHidden = isHiddenNow;
    if (revealedFromHidden && this.projectsHub?.isOpen()) {
      void this.projectsHub.refreshIfStale(1000);
    }
    this.viewportSize = { w: Math.max(1, rect.width), h: Math.max(1, rect.height) };
    this.gestures.updateViewportRect({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.plane0.syncCanvasSize(this.viewportSize, dpr);
    this.threePlane.resize(this.viewportSize.w, this.viewportSize.h, dpr);

    // True mobile devices (<460px / coarse pointer / native) vs narrow Desktop side pane (500-639px)
    this.isMobileDeviceBudget = this.detectMobileDeviceBudget(this.viewportSize.w);
    this.isMobileLayout = this.isMobileDeviceBudget;
    const appEl = document.getElementById('app');
    if (appEl) {
      appEl.dataset.mobile = String(this.isMobileDeviceBudget);
      appEl.dataset.narrowDesktop = String(!this.isMobileDeviceBudget && this.viewportSize.w < 760);
    }
    const budget = resolveHydrationBudget(this.isMobileDeviceBudget);
    this.hydrationPool.setBudget(budget);
    this.bitmapCache.setMaxBytes(budget.maxBitmapBytes);
    this.plane0.setMaxThumbnailImages(this.isMobileDeviceBudget ? 48 : 200);
    this.boardMounter.setMaxHtmlCacheEntries(this.isMobileDeviceBudget ? 16 : 32);

    this.mobileUi.handleViewportResize();
    this.scheduleRender(true);
  }

  // P0-1: Demand-driven idle-gated rAF loop (zero CPU/GPU burn when idle or hidden)
  private scheduleRender(syncSpatial = false): void {
    this.needsRender = true;
    if (syncSpatial) this.needsSpatialSync = true;
    if (this.disposed || this.rafId !== null) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.rafId = requestAnimationFrame((now) => this.onAnimationFrame(now));
  }

  private onAnimationFrame(now: number): void {
    this.rafId = null;
    if (this.disposed || (typeof document !== 'undefined' && document.hidden)) return;
    const dtMs = Math.min(50, Math.max(1, now - this.lastFrameTime));
    const dtSec = dtMs / 1000;
    this.lastFrameTime = now;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const { changed: moved } = this.camera.tick(now, dtMs, dpr);
    if (moved || this.needsSpatialSync) {
      this.syncSpatialAndLod(now);
      this.needsSpatialSync = false;
      this.needsRender = true;
    }

    const hydrated = this.boardMounter.drainHydrationQueue({
      boardsById: this.manifest.boards,
      boardTiers: this.boardTiers,
      selectedBoardId: this.selectedBoardId,
      isGesturing: this.camera.isGesturing,
      nowMs: now,
    });
    if (hydrated > 0) this.needsRender = true;

    const has3dAnim = this.threePlane.hasActiveRotatingSlots();
    const hasBoardLoadingShimmer =
      !this.camera.isGesturing &&
      this.hasUnmountedVisibleBoards() &&
      (this.sessionSync.hasActiveFetches() || this.boardMounter.hasPendingHydrations()) &&
      !this.prefersReducedMotion();
    if (this.needsRender || has3dAnim || hasBoardLoadingShimmer) {
      const shimmerPhase = hasBoardLoadingShimmer ? (now % 1600) / 1600 : undefined;
      this.renderFrame(dtSec, shimmerPhase);
      this.needsRender = false;
    }

    if (
      this.needsRender ||
      this.needsSpatialSync ||
      moved ||
      this.camera.isGesturing ||
      this.boardMounter.hasPendingHydrations() ||
      has3dAnim ||
      hasBoardLoadingShimmer
    ) {
      this.rafId = requestAnimationFrame((t) => this.onAnimationFrame(t));
    }
  }

  private hasUnmountedVisibleBoards(): boolean {
    for (let i = 0; i < this.visibleBoards.length; i++) {
      const b = this.visibleBoards[i];
      if (b && !this.boardMounter.hasMounted(b.id)) return true;
    }
    return false;
  }

  private prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  // P0-2: Zero-reflow 4-plane frame pass
  private renderFrame(dtSec: number, shimmerPhase?: number): void {
    const cam = this.camera.state;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tf = formatWorldLayerTransform(cam, this.camera.isGesturing);
    this.worldLayerEl.style.transform = tf.transform;
    this.worldLayerEl.style.willChange = tf.willChange;

    const useCanvasFlows =
      this.camera.isGesturing || this.visibleFlows.length > FLOW_CANVAS_FALLBACK_THRESHOLD;
    this.plane0.render({
      viewport: this.viewportSize,
      dpr,
      camera: cam,
      surfaceMode: this.surfaceMode,
      totalBoardCount: Object.keys(this.manifest.boards).length,
      visibleBoards: this.visibleBoards,
      mountedBoardIds: this.boardMounter.getMountedIdSet(),
      boardsById: this.manifest.boards,
      fastFlows: useCanvasFlows ? this.visibleFlows : [],
      shimmerPhase,
    });

    this.threePlane.renderFrame(cam, dtSec);
    setFlowSvgVisible(this.flowSvgEl, !useCanvasFlows);
    if (!useCanvasFlows) {
      const memoKey = `${cam.tx.toFixed(1)},${cam.ty.toFixed(1)},${cam.z.toFixed(3)},${this.flowMode},${this.selectedBoardId ?? ''},${this.visibleFlows.map((f) => f.routed.id).join(',')}`;
      renderFlowSvg(this.flowSvgEl, this.visibleFlows, cam, memoKey);
    }

    const rawSelBoard = this.selectedBoardId ? (this.manifest.boards[this.selectedBoardId] ?? null) : null;
    const defaultPageId = this.getPagesList()[0]?.id ?? 'page-1';
    const selBoard =
      rawSelBoard && !rawSelBoard.hidden && (rawSelBoard.pageId ?? defaultPageId) === this.activePageId
        ? rawSelBoard
        : null;
    const selMounted = this.selectedBoardId ? this.boardMounter.getMounted(this.selectedBoardId) : undefined;
    const selLocalRect = this.selectedUeId ? (selMounted?.localRectsByUeId.get(this.selectedUeId) ?? null) : null;
    const selDomEl =
      selMounted && this.selectedUeId
        ? selMounted.shadow.querySelector(`[data-ue-id="${CSS.escape(this.selectedUeId)}"]`)
        : null;
    const isInlineEditing =
      selDomEl instanceof HTMLElement &&
      (selDomEl.contentEditable === 'true' || selDomEl.contentEditable === 'plaintext-only');
    this.overlay.render({
      camera: cam,
      viewport: this.viewportSize,
      isGesturing: this.camera.isGesturing,
      selectedBoard: selBoard,
      selectedUeId: this.selectedUeId,
      selectedUeLocalRect: selLocalRect,
      isSelectedElementLocked:
        this.selectedBoardId && this.selectedUeId
          ? this.boardMounter.isElementLocked(this.selectedBoardId, this.selectedUeId)
          : false,
      isInlineEditing,
      altKeyHeld: this.gestures.isAltKeyHeld(),
      hoveredUeRectWorld: this.hoveredUeRectWorld,
      comments: this.comments.values(),
      boardsById: this.manifest.boards,
    });

    this.chrome.syncZoomReadout(cam.z);
    this.mobileUi.positionContextPropertyBar();
  }

  private syncSpatialAndLod(nowMs: number): void {
    const frustums = computeCullingFrustums(
      this.camera.state,
      this.viewportSize,
      { vx: this.camera.vx, vy: this.camera.vy },
    );
    this.visibleBoards = this.boardTree.queryViewport(frustums.visible);
    const visibleIdSet = new Set(this.visibleBoards.map((b) => b.id));
    const prefetchBoards = this.boardTree.queryViewport(frustums.prefetch);

    const desiredLod2 = new Set<string>();
    const prefetchIds = new Set<string>();
    const pinnedIds = new Set<string>();
    if (this.selectedBoardId) pinnedIds.add(this.selectedBoardId);
    const boardCenters = new Map<string, Point2D>();
    const missingSnaps: string[] = [];
    const missingHtml: string[] = [];
    const lodOpts = {
      isMobile: this.isMobileDeviceBudget,
      visibleBoardCount: this.visibleBoards.length,
      maxLiveBoards: this.hydrationPool.getBudget().maxLiveBoards,
    };

    for (const entry of prefetchBoards) {
      prefetchIds.add(entry.id);
      boardCenters.set(entry.id, { x: entry.x + entry.w * 0.5, y: entry.y + entry.h * 0.5 });
      const prevTier = this.boardTiers.get(entry.id) ?? 'lod0';
      const nextTier = evaluateBoardLodTier(
        entry.w * this.camera.state.z,
        prevTier,
        visibleIdSet.has(entry.id),
        pinnedIds.has(entry.id),
        this.camera.isGesturing,
        lodOpts,
      );
      this.boardTiers.set(entry.id, nextTier);

      if (nextTier === 'lod2') {
        desiredLod2.add(entry.id);
        if (!this.boardMounter.hasHtmlCache(entry.id)) missingHtml.push(entry.id);
      } else if (!this.plane0.hasThumbnailForHash(entry.id, entry.contentHash)) {
        missingSnaps.push(entry.id);
      }
    }

    const plan = this.hydrationPool.reconcile({
      desiredLod2Ids: desiredLod2,
      prefetchIds,
      pinnedIds,
      boardCenters,
      viewportCenter: frustums.viewportCenterWorld,
      nowMs,
      deferCandidateEvictions: this.camera.isGesturing,
    });

    for (const id of plan.toUnmount) {
      this.boardMounter.unmountBoard(id);
      this.boardTiers.set(id, 'culled');
    }
    for (const id of plan.toDemoteToLod1) {
      this.boardMounter.unmountBoard(id);
      this.boardTiers.set(id, 'lod1');
    }
    for (const id of plan.toHydrate) {
      if (this.boardMounter.hasHtmlCache(id)) this.boardMounter.enqueueHydrate(id);
      else if (!missingHtml.includes(id)) missingHtml.push(id);
    }

    if (!this.camera.isGesturing) {
      if (missingHtml.length > 0) void this.sessionSync.fetchBoardsBatch(missingHtml);
      if (missingSnaps.length > 0) void this.sessionSync.fetchSnapshotsBatch(missingSnaps);
    }

    const journeyEdgeIds =
      this.flowMode === 'journey' && this.selectedBoardId
        ? computeJourneySubgraph(
            this.selectedBoardId,
            buildFlowEdgeIndex(Object.values(this.manifest.edges)),
          ).edgeIds
        : null;
    this.visibleFlows = selectVisibleFlowEdges({
      edgeTree: this.edgeTree,
      visibleWorldAABB: frustums.visible,
      mode: this.flowMode,
      boardCount: Object.keys(this.manifest.boards).length,
      zoom: this.camera.state.z,
      selectedBoardId: this.selectedBoardId,
      journeyEdgeIds,
    });
  }

  private applySharedAssets(shared: {
    tokensCss?: string;
    packCss?: string;
    tweaks?: unknown;
    tweaksCss?: string;
    comments?: unknown;
  }): void {
    let changed = false;
    if (typeof shared.tokensCss === 'string' && shared.tokensCss !== this.tokensCss) {
      this.tokensCss = shared.tokensCss;
      this.boardMounter.setTokensCss(shared.tokensCss);
      changed = true;
    }
    if (typeof shared.packCss === 'string' && shared.packCss !== this.packCss) {
      this.packCss = shared.packCss;
      this.boardMounter.setPackCss(shared.packCss);
      changed = true;
    }
    const rawTweaks = Array.isArray(shared.tweaks)
      ? shared.tweaks
      : (shared.tweaks as { controls?: unknown[] } | undefined)?.controls;
    if (Array.isArray(rawTweaks)) {
      this.tweaksControls = rawTweaks as TweakControlSpec[];
      this.boardMounter.setTweaksControls(this.tweaksControls);
      this.inspector.renderTweaksInspector();
      this.mobileUi.refreshOpenSheet();
      changed = true;
    }
    if (shared.comments && typeof shared.comments === 'object') {
      const threads =
        (shared.comments as { threads?: Record<string, CommentThreadRecord> }).threads ?? shared.comments;
      this.comments.clear();
      for (const [id, t] of Object.entries(threads as Record<string, CommentThreadRecord>)) {
        if (t && typeof t === 'object' && t.anchor) this.comments.set(id, t);
      }
      this.mobileUi.refreshOpenSheet();
      changed = true;
    }
    if (changed) {
      this.scheduleRender(true);
    }
  }

  private rebuildSpatialIndices(): void {
    const entries: BoardSpatialEntry[] = [];
    const rectMap = new Map<string, Rect2D>();
    const activeBoards = this.getOrderedVisibleBoards();
    const activeIds = new Set(activeBoards.map((b) => b.id));
    for (const mountedId of this.boardMounter.getMountedIds()) {
      if (!activeIds.has(mountedId)) this.boardMounter.unmountBoard(mountedId);
    }
    for (const b of activeBoards) {
      entries.push({
        id: b.id,
        label: b.label,
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        minX: b.x,
        minY: b.y,
        maxX: b.x + b.w,
        maxY: b.y + b.h,
        platform: b.platform,
        dominantBg: b.dominantBg || '#FFFFFF',
        contentHash: b.contentHash,
        hasWebGL: b.renderMode === 'webgl-3d' || b.platform === '3d',
        hidden: b.hidden,
        locked: b.locked,
      });
      rectMap.set(b.id, { x: b.x, y: b.y, w: b.w, h: b.h });
    }
    this.boardTree.bulkLoad(entries);

    const routed: RoutedFlowEdge[] = [];
    for (const e of Object.values(this.manifest.edges)) {
      const r = routeFlowEdge(e, rectMap, (bid, uid) => this.resolveHotspotWorldPort(bid, uid));
      if (r) routed.push(r);
    }
    this.edgeTree.bulkLoad(routed);
  }

  private resolveHotspotWorldPort(boardId: string, ueId: string): Point2D | null {
    const b = this.manifest.boards[boardId];
    const local = this.boardMounter.getMounted(boardId)?.localRectsByUeId.get(ueId);
    return b && local ? { x: b.x + local.x + local.w, y: b.y + local.y + local.h * 0.5 } : null;
  }

  private reextractBoardLayers(boardId: string): void {
    const b = this.manifest.boards[boardId];
    const m = this.boardMounter.getMounted(boardId);
    if (!b || !m) return;
    const res = this.boardMounter.extractLayersTwoPass(b, m.hostEl, m.shadow);
    m.layers = res.layers;
    m.localRectsByUeId = res.localRectsByUeId;
    m.domNodeCount = res.domNodeCount;
    m.lockedUeIds = res.lockedUeIds;
    m.layersExtracted = true;
  }

  private hitTestShadowElement(
    boardId: string,
    clientX: number,
    clientY: number,
    deepSelect: boolean,
    isHover = false,
  ): string | null {
    const board = this.manifest.boards[boardId];
    const mounted =
      board && !isHover
        ? this.boardMounter.ensureLayersExtracted(board)
        : this.boardMounter.getMounted(boardId);
    if (isHover && (!mounted || !mounted.layersExtracted)) {
      return null;
    }
    const shadow = mounted?.shadow;
    const SVG_CHILD_RE = /^(?:path|circle|rect|line|polyline|polygon|ellipse|g|use|defs|stop)$/i;

    if (shadow && typeof shadow.elementsFromPoint === 'function') {
      const stack = shadow.elementsFromPoint(clientX, clientY);
      for (const rawEl of stack) {
        if (rawEl.getAttribute('data-ue-chrome') === 'true') continue;
        let el: Element | null = rawEl;
        if (SVG_CHILD_RE.test(el.tagName)) {
          const svgHost = el.closest('svg');
          el = svgHost?.parentElement ?? svgHost ?? el;
        }
        const candidate = el.hasAttribute('data-ue-id') ? el : el.closest('[data-ue-id]');
        if (!candidate || candidate.getAttribute('data-ue-chrome') === 'true') continue;
        const ueId = candidate.getAttribute('data-ue-id');
        if (!ueId) continue;
        if (!deepSelect && candidate.parentElement?.getAttribute('data-ue-component')) {
          const compId = candidate.parentElement.getAttribute('data-ue-id');
          if (compId) return compId;
        }
        // Skip outer full-board wrapper if a smaller nested element exists in localRects
        const lr = mounted?.localRectsByUeId.get(ueId);
        if (board && lr && lr.w >= board.w * 0.94 && lr.h >= board.h * 0.94 && stack.length > 1) {
          continue;
        }
        return ueId;
      }
    }

    // Fallback: world-space bounding-box hit test (accurate across scaled Shadow DOM & thin headings)
    if (mounted && board && mounted.localRectsByUeId.size > 0) {
      const vpRect = this.gestures.getCachedViewportRect();
      const wp = screenToWorld(clientX - vpRect.left, clientY - vpRect.top, this.camera.state);
      const lx = wp.x - board.x;
      const ly = wp.y - board.y;
      const slop = Math.min(8, 3 / Math.max(0.25, this.camera.state.z));
      let bestId: string | null = null;
      let bestArea = Infinity;
      for (const [uid, r] of mounted.localRectsByUeId.entries()) {
        if (r.w < 4 || r.h < 4) continue;
        // Skip full-board root wrapper so inner cards/text win cleanly
        if (r.w >= board.w * 0.94 && r.h >= board.h * 0.94) continue;
        if (lx >= r.x - slop && lx <= r.x + r.w + slop && ly >= r.y - slop && ly <= r.y + r.h + slop) {
          const area = r.w * r.h;
          if (area < bestArea) {
            bestArea = area;
            bestId = uid;
          }
        }
      }
      if (bestId) return bestId;
    }
    return null;
  }

  private clearBootLoadingTimer(): void {
    if (this.bootLoadingTimer !== null) {
      clearTimeout(this.bootLoadingTimer);
      this.bootLoadingTimer = null;
    }
  }

  private finishCanvasLoading(): void {
    this.clearBootLoadingTimer();
    this.chrome.setCanvasLoading(false);
    this.chrome.syncEmptyCanvasState();
  }

  private scheduleMcpBootFallback(delayMs: number): void {
    this.clearBootLoadingTimer();
    if (this.disposed || this.hasReceivedManifest) return;
    this.bootLoadingTimer = setTimeout(() => {
      this.bootLoadingTimer = null;
      if (this.disposed || this.hasReceivedManifest) return;
      void this.reloadWorkspaceManifest().finally(() => {
        if (!this.disposed) this.finishCanvasLoading();
      });
    }, delayMs);
  }

  private async bootBridge(): Promise<void> {
    this.chrome.setCanvasLoading(true, 'Loading workspace…');
    this.bridge.ontoolinput = () => {
      this.chrome.updateSyncPill('saving', 'Loading workspace…');
      if (!this.hasReceivedManifest) {
        this.chrome.setCanvasLoading(true, 'Loading workspace…');
        this.scheduleMcpBootFallback(4000);
      }
    };
    this.bridge.ontoolresult = (result) => this.ingestToolResult(result);
    this.bridge.onhostcontextchanged = (ctx) => {
      if (ctx.theme === 'dark' || ctx.theme === 'light') this.applyTheme(ctx.theme);
      this.scheduleRender();
    };

    try {
      const { hostContext } = await this.bridge.connect();
      this.applyTheme(detectPreferredTheme(hostContext.theme));
      const canMsg = this.bridge.canSendMessage();
      this.chrome.syncBridgeStatus(canMsg, this.bridge.canUpdateModelContext());
      this.libraryView?.setCanMessageHost(canMsg);
      this.mobileUi.hideErrorBanner();
      this.toggleLibraryView(false);
      this.chrome.syncEmptyCanvasState();
      this.mobileUi.syncPagerCounterBadge();
      this.sessionSync.startRevisionPoller();
      void this.refreshProjectsList();
      const transportKind = this.bridge.getTransportKind();
      if (transportKind === 'native') {
        try {
          await this.sessionSync.loadNativeManifest();
        } finally {
          this.finishCanvasLoading();
        }
      } else if (transportKind === 'standalone' || !this.bridge.isConnected()) {
        this.finishCanvasLoading();
      } else if (!this.hasReceivedManifest) {
        this.scheduleMcpBootFallback(1200);
      }
    } catch (err) {
      this.applyTheme(detectPreferredTheme());
      this.chrome.syncBridgeStatus(false, false);
      this.libraryView?.setCanMessageHost(false);
      this.toggleLibraryView(false);
      this.finishCanvasLoading();
      this.chrome.updateSyncPill('saved', 'Offline Preview');
      if (this.bridge.getTransportKind() === 'native') {
        this.mobileUi.showErrorBanner(err instanceof Error ? err.message : 'Native host connection lost.');
      }
    }
  }

  private async reloadWorkspaceManifest(): Promise<void> {
    if (!this.bridge.isConnected()) return;
    if (this.bridge.getTransportKind() === 'native') {
      await this.sessionSync.loadNativeManifest();
      return;
    }
    try {
      const res = await this.scheduler.schedule('inspect', () =>
        this.bridge.callServerTool('design_open_canvas', {
          ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
        }),
      );
      if (!res.isError) {
        this.mobileUi.hideErrorBanner();
        this.ingestToolResult(res);
      }
    } catch {
      // Non-fatal reload retry
    }
  }

  private ingestToolResult(result: ToolCallResult): void {
    const sc = result.structuredContent;
    if (!sc || typeof sc !== 'object') return;
    const raw = (sc.manifest ?? sc) as Partial<CanvasManifestPayload> & { boards?: unknown };
    if (!raw.boards || typeof raw.boards !== 'object') return;
    if (typeof sc.workspaceRoot === 'string') this.activeWorkspaceRoot = sc.workspaceRoot;
    else if (typeof sc.activeProjectRoot === 'string') this.activeWorkspaceRoot = sc.activeProjectRoot;

    const rawBoardsRecord: Record<string, BoardManifestItem> = Array.isArray(raw.boards)
      ? Object.fromEntries(
          (raw.boards as BoardManifestItem[]).filter((b) => Boolean(b?.id)).map((b) => [b.id, b]),
        )
      : (raw.boards as Record<string, BoardManifestItem>);

    const prevBoards = this.manifest.boards;
    const hadBoardsBefore = Object.keys(prevBoards).length > 0;
    const prevActiveIds = new Set(this.getOrderedVisibleBoards().map((b) => b.id));
    const boardsRecord: Record<string, BoardManifestItem> = {};
    const arrivedBoardIds: string[] = [];
    for (const [id, b] of Object.entries(rawBoardsRecord)) {
      const prev = prevBoards[id];
      boardsRecord[id] =
        !b.pageId && prev?.pageId
          ? { ...b, pageId: prev.pageId }
          : b;
      if (hadBoardsBefore && (!prev || prev.contentHash !== b.contentHash)) {
        arrivedBoardIds.push(id);
      }
    }

    const mergedPages =
      Array.isArray(raw.pages) && raw.pages.length > 0
        ? raw.pages
        : this.manifest.pages;

    this.manifest = {
      schemaVersion: raw.schemaVersion === 2 ? 2 : 1,
      projectId: raw.projectId,
      title: raw.title,
      rev: typeof raw.rev === 'number' ? raw.rev : this.manifest.rev,
      tokensHash: raw.tokensHash,
      tweaksHash: raw.tweaksHash,
      activePacks: Array.isArray(raw.activePacks) ? raw.activePacks : [],
      defaultCamera: raw.defaultCamera,
      pages: mergedPages,
      sections: raw.sections ?? {},
      boards: boardsRecord,
      edges: (raw.edges as Record<string, FlowEdge> | undefined) ?? {},
    };
    const pages = this.getPagesList();
    if (!pages.some((p) => p.id === this.activePageId)) {
      this.activePageId = pages[0]?.id ?? 'page-1';
    }
    const defaultPageId = pages[0]?.id ?? 'page-1';
    if (this.selectedBoardId) {
      const sb = this.manifest.boards[this.selectedBoardId];
      if (!sb || sb.hidden || (sb.pageId ?? defaultPageId) !== this.activePageId) {
        this.selectedBoardId = null;
        this.selectedUeId = null;
      }
    }
    this.persistence.setRev(this.manifest.rev);

    this.applySharedAssets({
      tokensCss: typeof sc.tokensCss === 'string' ? sc.tokensCss : undefined,
      packCss: typeof sc.packCss === 'string' ? sc.packCss : undefined,
      tweaks: sc.tweaks,
      comments: sc.comments,
    });

    for (const [bid, nextB] of Object.entries(this.manifest.boards)) {
      const oldB = prevBoards[bid];
      if (oldB && oldB.contentHash !== nextB.contentHash) {
        const prefix = `${bid}:`;
        for (const key of Array.from(this.selfSupersededHashes)) {
          if (key.startsWith(prefix)) this.selfSupersededHashes.delete(key);
        }
        this.undoRedo.markBoardExternallyModified(bid, nextB.contentHash);
        this.boardMounter.deleteHtmlCache(bid);
        this.plane0.deleteThumbnail(bid);
        if (this.boardMounter.hasMounted(bid)) void this.sessionSync.fetchBoardsBatch([bid]);
      }
    }

    const count = Object.keys(this.manifest.boards).length;
    if (count > 25 && this.flowMode === 'all') {
      this.flowMode = 'focus';
      const sel = document.getElementById('select-flow-mode') as HTMLSelectElement | null;
      if (sel) sel.value = 'focus';
    }

    this.rebuildSpatialIndices();
    this.chrome.syncPackSelect();
    this.chrome.syncEmptyCanvasState();
    this.syncTopbarProjectLabel();
    this.mobileUi.syncPagerCounterBadge();

    for (const bid of arrivedBoardIds) {
      this.triggerBoardArrivalPulse(bid);
    }

    const focusBoardId =
      typeof (sc as Record<string, unknown>).focusBoardId === 'string'
        ? String((sc as Record<string, unknown>).focusBoardId)
        : typeof (raw as Record<string, unknown>).focusBoardId === 'string'
          ? String((raw as Record<string, unknown>).focusBoardId)
          : null;
    const activePageBoards = this.getOrderedVisibleBoards();
    const prevWasEmpty = Object.keys(prevBoards).length === 0 || prevActiveIds.size === 0;
    const selectedBoardMoved =
      this.selectedBoardId &&
      prevBoards[this.selectedBoardId] &&
      this.manifest.boards[this.selectedBoardId] &&
      (prevBoards[this.selectedBoardId]!.x !== this.manifest.boards[this.selectedBoardId]!.x ||
        prevBoards[this.selectedBoardId]!.y !== this.manifest.boards[this.selectedBoardId]!.y);
    if (focusBoardId && this.manifest.boards[focusBoardId] && (prevWasEmpty || focusBoardId !== this.lastFocusBoardId)) {
      this.lastFocusBoardId = focusBoardId;
      this.panToBoard(this.manifest.boards[focusBoardId]!);
    } else if ((prevWasEmpty && activePageBoards.length > 0) || selectedBoardMoved) {
      this.fitAllBoards();
    }

    // Frame-0 eager hydration fetch for visible boards on desktop (and focused board)
    const maxEager = this.isMobileDeviceBudget ? 2 : Math.min(8, this.hydrationPool.getBudget().maxLiveBoards);
    const eagerBoardIds = this.getOrderedVisibleBoards()
      .slice(0, maxEager)
      .map((b) => b.id)
      .filter((id) => !this.boardMounter.hasHtmlCache(id));
    if (eagerBoardIds.length > 0) {
      void this.sessionSync.fetchBoardsBatch(eagerBoardIds);
    }
    const hudStatsEl = document.getElementById('hud-stats');
    if (hudStatsEl) {
      const visibleCount = this.getOrderedVisibleBoards().length;
      hudStatsEl.textContent = `${visibleCount} ${visibleCount === 1 ? 'board' : 'boards'}`;
    }

    this.hasReceivedManifest = true;
    this.finishCanvasLoading();
    this.inspector.renderLayersTree();
    this.inspector.renderDesignInspector();
    this.mobileUi.syncContextPropertyBarContent();
    this.syncLibraryData();
    this.chrome.updateSyncPill('saved');
    this.scheduleRender(true);
  }

  private async dispatchApplyOps(baseRev: number, ops: DesignOp[]): Promise<ApplyOpsResponse> {
    if (!this.bridge.isConnected()) return { rev: baseRev + 1 };
    const currentHashes: Record<string, string | undefined> = {};
    for (const [bid, b] of Object.entries(this.manifest.boards)) {
      currentHashes[bid] = b.contentHash;
    }
    const refreshedOps = refreshSelfSupersededOps(ops, currentHashes, this.selfSupersededHashes);
    const res = await this.scheduler.schedule('write', () =>
      this.bridge.callServerTool('design_app_apply_ops', {
        baseRev,
        ops: refreshedOps.map(toServerApplyOp),
        ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
      }),
    );
    if (res.isError) {
      throw new Error(String(res.content?.[0]?.text ?? 'design_app_apply_ops failed'));
    }
    const sc = (res.structuredContent ?? {}) as {
      rev?: number;
      boardHashes?: Record<string, string>;
      conflict?: unknown;
    };
    if (sc.boardHashes && !sc.conflict) {
      for (const [bid, hash] of Object.entries(sc.boardHashes)) {
        const b = this.manifest.boards[bid];
        if (b) {
          if (b.contentHash && b.contentHash !== hash) {
            this.selfSupersededHashes.add(`${bid}:${b.contentHash}`);
            if (this.selfSupersededHashes.size > 200) {
              const oldest = this.selfSupersededHashes.values().next().value;
              if (oldest !== undefined) this.selfSupersededHashes.delete(oldest);
            }
          }
          b.contentHash = hash;
        }
      }
    }
    return {
      rev: typeof sc.rev === 'number' ? sc.rev : baseRev + 1,
      updatedHashes: sc.boardHashes,
      conflict: Boolean(sc.conflict),
    };
  }

  private setTool(tool: ToolMode): void {
    this.tool = tool;
    this.viewportEl.dataset.tool = tool;
    this.chrome.syncToolButtons(tool);
  }

  private applyTheme(theme: 'light' | 'dark', source: 'host' | 'user' = 'host'): void {
    this.surfaceMode = theme;
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-surface-mode', theme);
    document.documentElement.style.colorScheme = theme;
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.theme = theme;
    // Only apply preview surface-mode override to mounted boards when the user explicitly
    // clicks the theme toggle in Canvas/Tweaks; never let the dark IDE shell invert light boards.
    if (source === 'user') {
      this.boardMounter.setUserSurfaceModeOverride(theme);
    }
    this.chrome.syncSurfaceModeButton();
    this.projectsHub?.syncThemeButton();
    this.scheduleRender();
  }

  private selectBoard(boardId: string | null, ueId: string | null): void {
    this.selectedBoardId = boardId;
    this.selectedUeId = ueId;
    this.threePlane.setFocusedBoard(boardId);
    if (boardId) {
      const targetBoard = this.manifest.boards[boardId];
      if (this.boardMounter.hasMounted(boardId)) {
        if (targetBoard) this.boardMounter.ensureLayersExtracted(targetBoard);
      } else if (this.boardMounter.hasHtmlCache(boardId)) {
        this.boardMounter.enqueueHydrate(boardId);
      } else {
        void this.sessionSync.fetchBoardsBatch([boardId]);
      }
    }
    this.inspector.renderLayersTree();
    this.inspector.renderDesignInspector();
    this.mobileUi.syncPagerCounterBadge();
    this.mobileUi.syncContextPropertyBarContent();
    this.scheduleRender(true);

    if (boardId && this.bridge.canUpdateModelContext()) {
      const board = this.manifest.boards[boardId];
      if (board) {
        const layer = ueId ? this.boardMounter.getMounted(boardId)?.layers.find((l) => l.ueId === ueId) : undefined;
        const rect: Rect2D = layer?.localRect ?? { x: 0, y: 0, w: board.w, h: board.h };
        const block = buildMentionedElementContextBlock({
          board,
          anchor: {
            boardId: board.id,
            screenLabel: board.label,
            ueId: ueId ?? `board_${board.id}`,
            astPath: layer?.astPath ?? 'root[0]',
            fingerprint: {
              tag: layer?.tag ?? 'section',
              relRect: [rect.x / Math.max(1, board.w), rect.y / Math.max(1, board.h), rect.w / Math.max(1, board.w), rect.h / Math.max(1, board.h)],
            },
          },
          layerName: layer?.name ?? board.label,
          rect,
          styleSummary: `board=${board.w}x${board.h}; platform=${board.platform}; ${this.selectionScope(boardId, ueId)}`,
        });
        const projBlock = this.buildActiveProjectContextBlock();
        const blocks: ModelContextBlock[] = projBlock ? [projBlock, block] : [block];
        void this.bridge.updateModelContext(blocks).catch(() => {});
      }
    }
  }

  private insertElementOnBoard(boardId: string, kind: MobileInsertKind): void {
    const board = this.manifest.boards[boardId];
    if (!board) return;
    if (isFrozenBoardStatus(normalizeBoardStatus(board.status))) {
      this.chrome.showToast(`Board "${board.label}" is ${board.status} — branch first to edit`);
      return;
    }
    const ueId = `${kind}-${createOpId('n').slice(-6)}`;
    const mounted = this.boardMounter.getMounted(boardId);
    const existingInsertedCount = mounted
      ? mounted.shadow.querySelectorAll('[data-ue-kind]').length
      : 0;
    const sizeByKind: Record<MobileInsertKind, { w: number; h: number }> = {
      text: { w: Math.min(240, Math.max(120, board.w - 56)), h: 44 },
      frame: { w: Math.min(280, Math.max(140, board.w - 56)), h: 120 },
      rect: { w: Math.min(180, Math.max(96, board.w - 56)), h: 96 },
      sticky: { w: Math.min(200, Math.max(120, board.w - 56)), h: 88 },
    };
    const { w: elemW, h: elemH } = sizeByKind[kind];
    const maxX = Math.max(28, board.w - elemW - 28);
    const maxY = Math.max(28, board.h - elemH - 28);
    const staggerOffset = ((existingInsertedCount % 5) - 2) * 24;
    const centerLeft = Math.round((board.w - elemW) * 0.5) + staggerOffset;
    const centerTop = Math.round((board.h - elemH) * 0.36) + staggerOffset;
    const leftPx = Math.round(clampNumber(centerLeft, 28, maxX));
    const topPx = Math.round(clampNumber(centerTop, 28, maxY));
    const basePos = {
      position: 'absolute',
      left: `${leftPx}px`,
      top: `${topPx}px`,
      'z-index': '20',
      'box-sizing': 'border-box',
    };

    const defaults: Record<MobileInsertKind, { text?: string; styles: Record<string, string> }> = {
      text: {
        text: 'New heading',
        styles: {
          ...basePos,
          'max-width': `${elemW}px`,
          'font-size': '18px',
          'font-weight': '600',
          color: '#18181B',
          margin: '0',
          padding: '4px 8px',
        },
      },
      frame: {
        text: 'Container',
        styles: {
          ...basePos,
          width: `${elemW}px`,
          'min-height': `${elemH}px`,
          padding: '16px',
          'border-radius': '12px',
          border: '1px solid rgba(0,0,0,0.12)',
          background: '#FFFFFF',
          color: '#18181B',
          margin: '0',
        },
      },
      rect: {
        styles: {
          ...basePos,
          width: `${elemW}px`,
          height: `${elemH}px`,
          'border-radius': '12px',
          background: '#E4E4E7',
          border: '1px solid rgba(0,0,0,0.08)',
          margin: '0',
        },
      },
      sticky: {
        text: 'Review note',
        styles: {
          ...basePos,
          width: `${elemW}px`,
          'min-height': `${elemH}px`,
          padding: '12px 14px',
          'border-radius': '12px',
          background: '#FEF3C7',
          color: '#78350F',
          border: '1px solid rgba(120,53,15,0.16)',
          'box-shadow': '0 4px 14px rgba(0,0,0,0.10)',
          'font-size': '13px',
          'font-weight': '500',
          margin: '0',
        },
      },
    };
    const spec = defaults[kind];
    const op: DesignOp = {
      opId: createOpId('ins'),
      type: 'el.insert',
      boardId: board.id,
      ueId,
      payload: { elementKind: kind, ueId, ...(spec.text ? { text: spec.text } : {}), styles: spec.styles, expectedContentHash: board.contentHash },
      inverse: { ueId },
    };
    this.opEngine.executeLocalOp(op);
    this.persistence.enqueue([op], 'immediate');
    this.chrome.showToast(`Inserted ${formatElementDisplayName(ueId).toLowerCase()}`);
  }

  private openCommentPopover(boardId: string, ueId: string | null, worldPt: Point2D, screenPt: Point2D): void {
    const pop = document.getElementById('comment-popover');
    if (!pop) return;
    this.closeAllPopovers('comment');
    this.pendingCommentDraft = { boardId, ueId, worldPt };
    const lbl = document.getElementById('comment-anchor-label') ?? document.getElementById('comment-target-label');
    const mounted = ueId ? this.boardMounter.getMounted(boardId) : undefined;
    const targetEl = mounted && ueId ? mounted.shadow.querySelector(`[data-ue-id="${ueId.replace(/"/g, '\\"')}"]`) : null;
    const boardLabel = this.manifest.boards[boardId]?.label ?? boardId;
    const friendlyTarget = ueId ? formatElementDisplayName(ueId, targetEl) : '';
    if (lbl) {
      lbl.textContent = friendlyTarget ? `${friendlyTarget} · ${boardLabel}` : boardLabel;
      lbl.title = friendlyTarget ? `${boardLabel} › ${friendlyTarget}` : boardLabel;
    }

    // macOS NSPopover smart dock & viewport-edge avoidance (never overlaps #canvas-dock or topbar)
    const popW = 288;
    const popH = 128;
    const topSafe = 62;
    const bottomSafe = Math.max(topSafe + popH, this.viewportSize.h - 84);
    const preferBelow = screenPt.y + 14 + popH <= bottomSafe;
    const rawTop = preferBelow ? screenPt.y + 14 : screenPt.y - popH - 14;
    const left = clampNumber(screenPt.x + 12, 14, Math.max(14, this.viewportSize.w - popW - 14));
    const top = clampNumber(rawTop, topSafe, Math.max(topSafe, bottomSafe - popH));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.transformOrigin = preferBelow ? 'top left' : 'bottom left';
    pop.dataset.open = 'true';
    (document.getElementById('comment-input') as HTMLTextAreaElement | null)?.focus();
  }

  private closeCommentPopover(): void {
    this.pendingCommentDraft = null;
    const pop = document.getElementById('comment-popover');
    if (pop) pop.dataset.open = 'false';
  }

  private async submitComment(sendToAgent: boolean): Promise<void> {
    const draft = this.pendingCommentDraft;
    const input = document.getElementById('comment-input') as HTMLTextAreaElement | null;
    const text = input?.value.trim() ?? '';
    if (!draft || !text) return;
    const board = this.manifest.boards[draft.boardId];
    const now = new Date().toISOString();
    const relX = board ? clampNumber((draft.worldPt.x - board.x) / Math.max(1, board.w), 0.04, 0.96) : 0.5;
    const relY = board ? clampNumber((draft.worldPt.y - board.y) / Math.max(1, board.h), 0.04, 0.96) : 0.5;
    const thread: CommentThreadRecord = {
      id: createOpId('cmt'),
      anchor: {
        boardId: draft.boardId,
        screenLabel: board?.label ?? draft.boardId,
        ueId: draft.ueId ?? `board_${draft.boardId}`,
        astPath: 'root[0]',
        fingerprint: { tag: 'div', relRect: [0, 0, 1, 1] },
      },
      relX,
      relY,
      text,
      resolved: false,
      createdAt: now,
      updatedAt: now,
      replies: [],
    };
    const formattedPrompt = `Review note on ${thread.anchor.screenLabel} (${formatElementDisplayName(thread.anchor.ueId)}, ${thread.anchor.ueId}): ${text}`;

    // Run synchronous clipboard copy inside user click/key gesture when standalone
    let copiedInGesture = false;
    if (sendToAgent && !this.bridge.canSendMessage()) {
      copiedInGesture = await copyTextToClipboard(formattedPrompt);
    }

    this.comments.set(thread.id, thread);
    this.persistence.enqueue(
      [{ opId: createOpId('cmt'), type: 'comment.upsert', boardId: draft.boardId, ueId: draft.ueId ?? undefined, payload: { thread }, inverse: { id: thread.id } }],
      'immediate',
    );
    if (input) input.value = '';
    this.closeCommentPopover();
    this.syncLibraryData();
    this.scheduleRender();

    if (sendToAgent) {
      if (this.bridge.canSendMessage()) {
        await this.handlePromptAgent(formattedPrompt);
      } else {
        this.chrome.showToast(
          copiedInGesture
            ? 'Note saved & copied — paste in chat, or open /design side pane for live AI'
            : 'Note saved — open /design in a chat side pane to send live to Antigravity',
          3600,
        );
      }
    } else {
      this.chrome.showToast('Note saved on board');
    }
  }

  private async sendAllCommentsToAgent(): Promise<void> {
    const open = Array.from(this.comments.values()).filter((c) => !c.resolved);
    if (open.length === 0) return;
    const lines = open.map(
      (c, i) => `${i + 1}. [${c.anchor.screenLabel} · ${formatElementDisplayName(c.anchor.ueId)} (${c.anchor.ueId})]: ${c.text}`,
    );
    const batchPrompt = `Apply these ${open.length} design review notes to the active boards:\n${lines.join('\n')}`;
    if (this.bridge.canSendMessage()) {
      await this.handlePromptAgent(batchPrompt);
    } else {
      const ok = await copyTextToClipboard(batchPrompt);
      this.chrome.showToast(
        ok
          ? `Copied ${open.length} review notes — paste into Antigravity chat`
          : 'Open /design in a chat side pane to send review notes live',
        3600,
      );
    }
  }

  private selectionScope(boardId: string, ueId?: string | null): string {
    const board = this.manifest.boards[boardId];
    const el = ueId ? this.boardMounter.getMounted(boardId)?.shadow.querySelector(
      `[data-ue-id="${CSS.escape(ueId)}"]`) : null;
    const tag = (value?: string | null) => value?.match(/^[a-zA-Z0-9_-]{1,64}$/)?.[0];
    return JSON.stringify({
      selection: ueId ? 'instance' : 'board',
      status: tag(board?.status), page: tag(board?.pageId),
      role: tag(el?.getAttribute('data-design-role')),
      variant: tag(el?.getAttribute('data-variant')),
    });
  }

  private formatPromptWithContext(prompt: string): string {
    if (!this.selectedBoardId) return prompt;
    const board = this.manifest.boards[this.selectedBoardId];
    if (!board) return prompt;
    const target = this.selectedUeId
      ? `${board.label} (${board.id}, ${board.w}×${board.h}, element: ${this.selectedUeId})`
      : `${board.label} (${board.id}, ${board.w}×${board.h})`;
    return `${prompt}\n\n[AGY Design · Active board: ${target}]\n${this.selectionScope(board.id, this.selectedUeId)}`;
  }

  private async handlePromptAgent(rawPrompt: string): Promise<boolean> {
    const prompt = rawPrompt.trim();
    if (!prompt) return false;
    const enrichedPrompt = this.formatPromptWithContext(prompt);

    if (this.bridge.canSendMessage()) {
      try {
        const sendRes = await this.bridge.sendMessage(enrichedPrompt);
        if (sendRes && (sendRes as { isError?: boolean }).isError) {
          this.chrome.setAskStatus(
            'Antigravity chat declined this message. Copy and paste it into chat.',
            { showCopy: true, copyText: enrichedPrompt },
          );
          return false;
        }
        this.chrome.showToast('Sent to Antigravity chat', 3200);
        return true;
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Unable to send to chat.';
        this.chrome.setAskStatus(`Send failed (${reason}). Copy and paste into chat.`, {
          showCopy: true,
          copyText: enrichedPrompt,
        });
        return false;
      }
    }

    const res = await this.bridge.promptAgent(enrichedPrompt, 'AGY Design Session', this.activeWorkspaceRoot);
    if (res.dispatched) {
      this.chrome.showToast('Started Antigravity conversation', 3200);
      return true;
    }

    const fallbackText = res.prompt || enrichedPrompt;
    const copied = await copyTextToClipboard(fallbackText);
    this.chrome.setAskStatus(
      copied
        ? 'Standalone Studio has no linked chat. Prompt copied — paste into chat, or run /design in a chat side pane for live AI.'
        : 'Standalone Studio has no linked chat. Open /design in a chat side pane for live AI, or click Copy.',
      {
        showCopy: true,
        copyText: fallbackText,
        copyLabel: copied ? 'Copied ✓' : 'Copy',
      },
    );
    return false;
  }

  private async handleStartTemplate(templateId: string, prompt: string): Promise<void> {
    if (this.bridge.canSendMessage()) {
      await this.bridge.sendMessage(prompt);
      this.chrome.showToast('Sent to Antigravity — generating in chat…');
      return;
    }
    if ((templateId === 'mobile-ios' || templateId === 'web-saas' || templateId === 'custom-blank') && this.bridge.isConnected()) {
      try {
        const initRes = await this.scheduler.schedule('write', () => this.bridge.initStarterSpec(templateId, undefined, this.activeWorkspaceRoot));
        if (!initRes.isError) {
          await this.reloadWorkspaceManifest();
          this.toggleLibraryView(false);
        }
      } catch {}
    }
    await this.handlePromptAgent(prompt);
  }

  private async createPresetArtboard(presetKey: string): Promise<void> {
    const spec = EMPTY_ARTBOARD_PRESETS[presetKey as keyof typeof EMPTY_ARTBOARD_PRESETS];
    if (!spec) return;
    const count = Object.keys(this.manifest.boards).length;
    const boardId = `${spec.preset}-${count + 1}`;
    const label = `${String(count + 1).padStart(2, '0')} ${spec.label.replace(/^\d+\s+/, '')}`;
    const html = spec.html.replace(spec.label, label);
    const contentHash = fnv1aHash32(html);
    const existingBoards = this.getOrderedVisibleBoards();
    const maxRight = existingBoards.reduce((acc, b) => Math.max(acc, b.x + b.w), 0);
    let x = existingBoards.length === 0 ? 80 : maxRight + 80;
    let y = 80;
    const pageId = this.activePageId;
    if (this.bridge.isConnected()) {
      try {
        const upRes = await this.scheduler.schedule('write', () =>
          this.bridge.upsertBoard({ id: boardId, title: label, html, platform: spec.platform, width: spec.width, height: spec.height, x, y, pageId, workspaceRoot: this.activeWorkspaceRoot }),
        );
        const srvBoard = (upRes?.structuredContent as { board?: { x?: number; y?: number } } | undefined)?.board;
        if (typeof srvBoard?.x === 'number' && typeof srvBoard?.y === 'number') {
          x = srvBoard.x;
          y = srvBoard.y;
        }
      } catch {}
    }
    this.manifest.boards[boardId] = {
      id: boardId, label, file: `boards/${boardId}.html`, platform: spec.platform,
      renderMode: 'shadow-static', x, y, w: spec.width, h: spec.height, contentHash, pageId, dominantBg: spec.dominantBg, status: 'draft',
    };
    this.boardMounter.setHtmlCache(boardId, { html, css: '', contentHash });
    this.toggleLibraryView(false);
    this.chrome.syncEmptyCanvasState();
    this.rebuildSpatialIndices();
    this.fitAllBoards();
    this.selectBoard(boardId, null);
    this.syncLibraryData();
    this.chrome.showToast(`Created ${label} (${spec.width}×${spec.height})`);
  }

  private toggleLibraryView(open: boolean): void {
    this.libraryView?.setVisible(open);
    const appEl = document.getElementById('app');
    if (appEl) appEl.dataset.view = open ? 'library' : 'canvas';
    const libBtn = document.getElementById('btn-toggle-library');
    if (libBtn) libBtn.dataset.active = String(open);
    const canvasBtn = document.getElementById('btn-canvas-tab');
    if (canvasBtn) canvasBtn.dataset.active = String(!open);
    if (open) {
      this.syncLibraryData();
      void this.refreshProjectsList();
    } else {
      this.worldLayerEl.addEventListener('focusin', () => this.scheduleRender(), { signal: this.ac.signal });
    this.worldLayerEl.addEventListener('focusout', () => this.scheduleRender(), { signal: this.ac.signal });
    this.handleResize();
    }
  }

  private syncLibraryData(): void {
    if (!this.libraryView) return;
    const commentCounts = new Map<string, number>();
    for (const c of this.comments.values()) {
      if (!c.resolved) commentCounts.set(c.anchor.boardId, (commentCounts.get(c.anchor.boardId) ?? 0) + 1);
    }
    const cards: LibraryBoardCard[] = Object.values(this.manifest.boards).map((b) => {
      const status = normalizeBoardStatus(b.status);
      return {
        id: b.id, label: b.label, platform: b.platform, status,
        tags: Array.isArray(b.tags) ? b.tags : [],
        sectionId: b.sectionId, sectionTitle: b.sectionId ? this.manifest.sections?.[b.sectionId]?.title : undefined,
        commentCount: commentCounts.get(b.id) ?? 0, dominantBg: b.dominantBg || '#FFFFFF',
        contentHash: b.contentHash, w: b.w, h: b.h,
        approvedModified: status === 'approved' && Boolean(b.approval?.approvedContentHash && b.approval.approvedContentHash !== b.contentHash),
      };
    });
    this.libraryView.setData(cards, Object.values(this.manifest.edges));
  }

  private syncTopbarProjectLabel(): void {
    const pageLabelEl = document.getElementById('page-switcher-label');
    const dotEl = document.getElementById('hud-project-dot');
    const activeProj = this.hubProjects.find((p) => p.rootPath === this.activeWorkspaceRoot);
    const pageName = this.getPagesList().find((p) => p.id === this.activePageId)?.name?.trim() || 'Page 1';
    const rawTitle = (activeProj?.title || this.manifest.title || '').trim();
    const isMeaningfulTitle =
      Boolean(rawTitle) &&
      rawTitle !== 'Untitled Design' &&
      rawTitle !== 'Page 1' &&
      rawTitle.toLowerCase() !== pageName.toLowerCase();
    if (pageLabelEl) {
      pageLabelEl.textContent = isMeaningfulTitle ? `${rawTitle} · ${pageName}` : pageName;
    }
    if (dotEl) {
      dotEl.dataset.active = String(Boolean(this.activeWorkspaceRoot && (this.hubProjects.length > 0 || this.bridge.canSendMessage())));
    }
  }

  private triggerBoardArrivalPulse(boardId: string): void {
    const hostEl = this.worldLayerEl.querySelector<HTMLElement>(
      `.artboard-host[data-board-id="${CSS.escape(boardId)}"]`,
    );
    if (!hostEl) {
      this.pendingArrivalBoardIds.add(boardId);
      return;
    }
    this.pendingArrivalBoardIds.delete(boardId);
    const prevTimer = this.arrivalPulseTimers.get(boardId);
    if (prevTimer) clearTimeout(prevTimer);
    hostEl.dataset.justSynced = 'false';
    void hostEl.offsetWidth;
    hostEl.dataset.justSynced = 'true';
    const timer = setTimeout(() => {
      hostEl.dataset.justSynced = 'false';
      this.arrivalPulseTimers.delete(boardId);
    }, 560);
    this.arrivalPulseTimers.set(boardId, timer);
  }

  private buildActiveProjectContextBlock(override?: {
    title: string;
    rootPath: string;
    boardCount: number;
  }): ModelContextBlock | null {
    const rootPath = override?.rootPath ?? this.activeWorkspaceRoot;
    if (!rootPath) return null;
    const matched = this.hubProjects.find((p) => p.rootPath === rootPath);
    const title = override?.title || matched?.title || this.manifest.title || 'Design Project';
    const boardCount = override?.boardCount ?? matched?.boardCount ?? Object.keys(this.manifest.boards).length;
    return {
      type: 'text',
      text: [
        '<active-design-project>',
        `title: ${title}`,
        `workspaceRoot: ${rootPath}`,
        `boardCount: ${boardCount}`,
        '</active-design-project>',
      ].join('\n'),
      _meta: {
        'com.google.antigravity/ui': {
          label: `Project: ${title}`,
          description: `${rootPath} · ${boardCount} ${boardCount === 1 ? 'board' : 'boards'}`,
          group: { label: 'Active Design Project' },
        },
      },
    };
  }

  private async bindActiveProjectToChat(
    project: { title: string; rootPath: string; boardCount?: number },
    opts?: { toast?: boolean },
  ): Promise<void> {
    this.activeWorkspaceRoot = project.rootPath;
    if (this.bridge.isConnected()) {
      try {
        await this.scheduler.schedule('write', () =>
          this.bridge.callServerTool('design_app_set_active_project', {
            workspaceRoot: project.rootPath,
          }),
        );
      } catch {
        // Non-fatal if backend is an older harness mock
      }
    }
    if (this.bridge.canUpdateModelContext()) {
      const block = this.buildActiveProjectContextBlock({
        title: project.title,
        rootPath: project.rootPath,
        boardCount: project.boardCount ?? Object.keys(this.manifest.boards).length,
      });
      if (block) {
        void this.bridge.updateModelContext([block]).catch(() => {});
      }
    }
    this.syncTopbarProjectLabel();
    if (opts?.toast) {
      this.chrome.showToast(`Bound "${project.title}" to Chat`, 2800);
    }
  }

  private async openProjectsHub(tab: HubTab = 'projects'): Promise<void> {
    if (!this.projectsHub) return;
    this.closeAllPopovers();
    this.toggleLibraryView(false);
    await this.projectsHub.open(tab);
  }

  private openNewProjectModal(): void {
    if (!this.projectsHub) return;
    this.closeAllPopovers();
    this.toggleLibraryView(false);
    this.projectsHub.openNewProjectModal();
  }

  private async fetchHubProjects(includeArchived: boolean): Promise<{
    activeProjectRoot?: string;
    projects: HubProjectItem[];
  }> {
    if (!this.bridge.isConnected()) {
      return { activeProjectRoot: this.activeWorkspaceRoot, projects: this.hubProjects };
    }
    const res = await this.scheduler.schedule('inspect', () =>
      this.bridge.callServerTool('design_app_list_projects', {
        ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
        ...(includeArchived ? { includeArchived: true } : {}),
      }),
    );
    const sc = (res.structuredContent ?? {}) as {
      projects?: Array<Record<string, unknown>>;
      activeProject?: string;
      activeProjectRoot?: string;
      antigravityProjects?: HubAntigravityProjectItem[];
      currentAntigravityWorkspace?: string;
    };
    const rawList = Array.isArray(sc.projects) ? sc.projects : [];
    const hubList = rawList.map(normalizeHubProject);
    const summaryList = rawList
      .filter((p) => !Boolean(p.archived))
      .map(normalizeServerProjectSummary);
    this.hubProjects = hubList;
    this.availableProjects = summaryList;
    if (Array.isArray(sc.antigravityProjects)) {
      this.antigravityProjects = sc.antigravityProjects;
    }
    if (typeof sc.currentAntigravityWorkspace === 'string' && sc.currentAntigravityWorkspace) {
      this.currentAntigravityWorkspace = sc.currentAntigravityWorkspace;
    }
    this.libraryView?.setProjects(summaryList, sc.activeProject);
    if (typeof sc.activeProjectRoot === 'string' && sc.activeProjectRoot) {
      this.activeWorkspaceRoot = sc.activeProjectRoot;
    }
    this.syncTopbarProjectLabel();
    return {
      activeProjectRoot:
        typeof sc.activeProjectRoot === 'string' ? sc.activeProjectRoot : this.activeWorkspaceRoot,
      projects: hubList,
      antigravityProjects: this.antigravityProjects,
      currentAntigravityWorkspace: this.currentAntigravityWorkspace,
    };
  }

  private async fetchHubDrafts(filters: {
    status?: string;
    platform?: string;
    projectRoot?: string;
    query?: string;
  }): Promise<HubDraftsPayload> {
    if (this.bridge.isConnected()) {
      try {
        const res = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_list_all_drafts', {
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            ...(filters.platform ? { platform: filters.platform } : {}),
            ...(filters.projectRoot ? { projectRoot: filters.projectRoot } : {}),
            ...(filters.query ? { query: filters.query } : {}),
          }),
        );
        const sc = (res.structuredContent ?? {}) as Partial<HubDraftsPayload>;
        if (Array.isArray(sc.drafts)) {
          return {
            totalCount: typeof sc.totalCount === 'number' ? sc.totalCount : sc.drafts.length,
            statusCounts: {
              all: sc.statusCounts?.all ?? sc.drafts.length,
              draft: sc.statusCounts?.draft ?? 0,
              'in-review': sc.statusCounts?.['in-review'] ?? 0,
              approved: sc.statusCounts?.approved ?? 0,
              archived: sc.statusCounts?.archived ?? 0,
            },
            drafts: sc.drafts as HubDraftItem[],
          };
        }
      } catch {
        // Fall through to local manifest fallback
      }
    }
    const localDrafts: HubDraftItem[] = Object.values(this.manifest.boards).map((b) => ({
      boardId: b.id,
      label: b.label,
      platform: b.platform,
      status: normalizeBoardStatus(b.status),
      w: b.w,
      h: b.h,
      contentHash: b.contentHash,
      dominantBg: b.dominantBg,
      commentCount: 0,
      projectRoot: this.activeWorkspaceRoot ?? '.',
      projectTitle: this.manifest.title || 'Workspace',
      projectSlug: this.manifest.projectId || 'default',
      projectSource: 'standalone',
    }));
    const q = (filters.query ?? '').trim().toLowerCase();
    const filtered = localDrafts.filter((d) => {
      if (filters.status && d.status !== filters.status) return false;
      if (filters.platform && d.platform !== filters.platform) return false;
      if (filters.projectRoot && d.projectRoot !== filters.projectRoot) return false;
      if (q && !d.label.toLowerCase().includes(q) && !d.projectTitle.toLowerCase().includes(q)) return false;
      return true;
    });
    return {
      totalCount: localDrafts.length,
      statusCounts: {
        all: localDrafts.length,
        draft: localDrafts.filter((d) => d.status === 'draft').length,
        'in-review': localDrafts.filter((d) => d.status === 'in-review').length,
        approved: localDrafts.filter((d) => d.status === 'approved').length,
        archived: localDrafts.filter((d) => d.status === 'archived').length,
      },
      drafts: filtered,
    };
  }

  private async fetchHubPreviews(params: {
    items: Array<{ projectRoot: string; boardId: string }>;
    knownStyleKeys: string[];
  }): Promise<HubBoardPreviewsPayload> {
    if (!this.bridge.isConnected() || params.items.length === 0) {
      return { previews: [], projectStyles: {}, truncated: false, remainingItems: [] };
    }
    if (!this.hubPreviewsBatchToolUnsupported) {
      try {
        const res = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_get_hub_previews', {
            items: params.items,
            knownStyleKeys: params.knownStyleKeys,
          }),
        );
        if (!res.isError) {
          const sc = (res.structuredContent ?? {}) as Partial<HubBoardPreviewsPayload>;
          return {
            previews: Array.isArray(sc.previews) ? sc.previews : [],
            projectStyles:
              sc.projectStyles && typeof sc.projectStyles === 'object' ? sc.projectStyles : {},
            truncated: Boolean(sc.truncated),
            remainingItems: Array.isArray(sc.remainingItems) ? sc.remainingItems : [],
          };
        }
        const errText = (res.content ?? []).map((c) => c.text ?? '').join(' ');
        if (/unknown tool|not found|unsupported/i.test(errText)) {
          this.hubPreviewsBatchToolUnsupported = true;
        }
      } catch {
        this.hubPreviewsBatchToolUnsupported = true;
      }
    }

    // Compatibility fallback when an already-running MCP server process has not reloaded yet:
    // use existing `design_app_get_snapshots` (for real PNGs) + `design_app_get_boards` (for compiled DOM).
    const knownSet = new Set(params.knownStyleKeys);
    const byProject = new Map<string, string[]>();
    for (const item of params.items) {
      const list = byProject.get(item.projectRoot) ?? [];
      if (!list.includes(item.boardId)) list.push(item.boardId);
      byProject.set(item.projectRoot, list);
    }

    const previews: HubBoardPreviewsPayload['previews'] = [];
    const projectStyles: HubBoardPreviewsPayload['projectStyles'] = {};

    for (const [projectRoot, boardIds] of byProject.entries()) {
      const unresolvedIds: string[] = [];
      const fallbackMeta = new Map<string, { w: number; h: number; platform: string; dominantBg?: string }>();
      const proj = this.hubProjects.find((p) => p.rootPath === projectRoot);
      for (const pb of proj?.previewBoards ?? []) {
        fallbackMeta.set(pb.id, { w: pb.w, h: pb.h, platform: pb.platform, dominantBg: pb.dominantBg });
      }

      try {
        const snapRes = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_get_snapshots', {
            workspaceRoot: projectRoot,
            boardIds,
          }),
        );
        const snapList = ((snapRes.structuredContent as { snapshots?: Array<Record<string, unknown>> })?.snapshots ?? []);
        const snapById = new Map<string, Record<string, unknown>>();
        for (const s of snapList) {
          if (typeof s.boardId === 'string') snapById.set(s.boardId, s);
        }
        for (const boardId of boardIds) {
          const s = snapById.get(boardId);
          const src = typeof s?.source === 'string' ? s.source : '';
          const dataUri = typeof s?.dataUri === 'string' ? s.dataUri : '';
          if ((src === 'snapshot' || src === 'eval-shot') && dataUri) {
            const meta = fallbackMeta.get(boardId);
            previews.push({
              projectRoot,
              boardId,
              contentHash: typeof s?.hash === 'string' ? s.hash : '',
              kind: 'image',
              w: meta?.w ?? (typeof s?.width === 'number' ? s.width : 1280),
              h: meta?.h ?? (typeof s?.height === 'number' ? s.height : 800),
              platform: meta?.platform ?? 'web',
              ...(meta?.dominantBg ? { dominantBg: meta.dominantBg } : {}),
              mimeType: typeof s?.mimeType === 'string' ? s.mimeType : 'image/png',
              dataUri,
              source: src as 'snapshot' | 'eval-shot',
            });
          } else {
            unresolvedIds.push(boardId);
          }
        }
      } catch {
        unresolvedIds.push(...boardIds);
      }

      if (unresolvedIds.length === 0) continue;

      try {
        const styleKey = `${projectRoot}::compat`;
        const needShared = !knownSet.has(styleKey) && !projectStyles[styleKey];
        const bRes = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_get_boards', {
            workspaceRoot: projectRoot,
            boardIds: unresolvedIds,
            includeShared: needShared,
          }),
        );
        const sc = (bRes.structuredContent ?? {}) as {
          boards?: Array<Record<string, unknown>>;
          tokensCss?: string;
          tweaksCss?: string;
          resolvedPacks?: { mergedTokensCss?: string };
        };
        if (needShared) {
          projectStyles[styleKey] = {
            tokensCss: typeof sc.tokensCss === 'string' ? sc.tokensCss : '',
            packCss: typeof sc.resolvedPacks?.mergedTokensCss === 'string' ? sc.resolvedPacks.mergedTokensCss : '',
            tweaksCss: typeof sc.tweaksCss === 'string' ? sc.tweaksCss : '',
          };
        }
        for (const b of sc.boards ?? []) {
          const bid = typeof b.boardId === 'string' ? b.boardId : typeof b.id === 'string' ? b.id : '';
          if (!bid) continue;
          const html = typeof b.html === 'string' ? b.html : '';
          if (!html) continue;
          const meta = fallbackMeta.get(bid);
          previews.push({
            projectRoot,
            boardId: bid,
            contentHash: typeof b.contentHash === 'string' ? b.contentHash : '',
            kind: 'dom',
            w: typeof b.w === 'number' ? b.w : meta?.w ?? 1280,
            h: typeof b.h === 'number' ? b.h : meta?.h ?? 800,
            platform: typeof b.platform === 'string' ? b.platform : meta?.platform ?? 'web',
            ...(meta?.dominantBg ? { dominantBg: meta.dominantBg } : {}),
            html,
            css: typeof b.css === 'string' ? b.css : '',
            styleKey,
          });
        }
      } catch {
        // Keep wireframe fallback on transient error
      }
    }

    return { previews, projectStyles, truncated: false, remainingItems: [] };
  }

  private async startChatForProject(project: HubProjectItem): Promise<HubStartChatResult> {
    await this.bindActiveProjectToChat(project);
    const prompt = `Continue designing in project "${project.title}" (workspaceRoot: ${project.rootPath}).`;
    if (this.bridge.canSendMessage()) {
      try {
        const newRes = await this.bridge.sendNewChatMessage(prompt);
        if (!newRes.isError && !newRes.ignored) {
          const meta = newRes._meta as Record<string, unknown> | undefined;
          const agyMeta = meta?.['com.google.antigravity/message'] as { conversationId?: string } | undefined;
          const conversationId = typeof agyMeta?.conversationId === 'string' ? agyMeta.conversationId : null;
          this.chrome.showToast(`Started new chat for "${project.title}"`, 3200);
          return { status: 'started-new', prompt, conversationId };
        }
      } catch {
        // Fall through to current conversation message
      }
      try {
        const curRes = await this.bridge.sendMessage(prompt);
        if (!curRes.isError && !curRes.ignored) {
          this.chrome.showToast(`Sent "${project.title}" to chat`, 3200);
          return { status: 'sent-current', prompt };
        }
      } catch {
        // Fall through to clipboard/modal fallback below
      }
    }
    const res = await this.bridge.promptAgent(prompt, project.title, project.rootPath);
    if (res.dispatched) {
      this.chrome.showToast(`Started Antigravity chat for "${project.title}"`, 3200);
      return {
        status: 'started-new',
        prompt: res.prompt || prompt,
        conversationId: res.conversationId ?? null,
      };
    }
    const fallbackPrompt = res.prompt || prompt;
    const copied = await copyTextToClipboard(fallbackPrompt);
    this.chrome.showToast(
      copied
        ? 'Prompt copied — paste into any Chat or run /design'
        : 'Bound as active project — copy the prompt to start a Chat',
      3600,
    );
    return {
      status: 'fallback',
      prompt: fallbackPrompt,
      copied,
      reason: res.reason,
    };
  }

  private async createDesignProject(params: {
    name: string;
    storage: 'standalone' | 'repo';
    platform?: string;
    linkedWorkspacePath?: string;
    setAsDefault?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.bridge.isConnected()) {
      return { ok: false, error: 'Offline preview cannot create workspace directories' };
    }
    try {
      const targetRepoRoot =
        params.storage === 'repo'
          ? params.linkedWorkspacePath || this.currentAntigravityWorkspace || this.activeWorkspaceRoot
          : undefined;
      const res = await this.scheduler.schedule('write', () =>
        this.bridge.callServerTool('design_create_project', {
          name: params.name,
          storage: params.storage,
          ...(targetRepoRoot ? { workspaceRoot: targetRepoRoot } : {}),
          ...(params.linkedWorkspacePath ? { linkedWorkspacePath: params.linkedWorkspacePath } : {}),
          ...(params.setAsDefault !== undefined ? { setAsDefault: params.setAsDefault } : {}),
          ...(params.platform ? { platform: params.platform } : {}),
        }),
      );
      if (res.isError) {
        return { ok: false, error: String(res.content?.[0]?.text ?? 'Create project failed') };
      }
      const sc = (res.structuredContent ?? {}) as {
        ok?: boolean;
        workspaceRoot?: string;
        activeProjectRoot?: string;
        project?: Record<string, unknown>;
        manifest?: Partial<CanvasManifestPayload>;
      };
      const newRoot = sc.activeProjectRoot || sc.workspaceRoot;
      if (newRoot) {
        this.activeWorkspaceRoot = newRoot;
      }
      this.manifest = { schemaVersion: 2, rev: 0, title: params.name, boards: {}, edges: {} };
      this.activePageId = 'page-1';
      this.selectedBoardId = null;
      this.selectedUeId = null;
      this.comments.clear();
      this.localOverrides.clear();
      this.boardMounter.reset();
      this.plane0.clearThumbnails();

      if (sc.manifest && typeof sc.manifest === 'object') {
        this.ingestToolResult(res);
      } else {
        await this.reloadWorkspaceManifest();
      }
      await this.bindActiveProjectToChat({
        title: params.name,
        rootPath: this.activeWorkspaceRoot ?? '',
        boardCount: Object.keys(this.manifest.boards).length,
      });
      void this.refreshProjectsList();
      this.chrome.showToast(`Created project: ${params.name}`, 3000);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async linkDesignProject(params: {
    action: 'link' | 'unlink' | 'set-default';
    designProjectRoot: string;
    workspacePath?: string;
    setAsDefault?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.bridge.isConnected()) return { ok: false, error: 'Not connected to workspace' };
    try {
      const res = await this.scheduler.schedule('write', () =>
        this.bridge.callServerTool('design_link_project', params),
      );
      if (res.isError) {
        return { ok: false, error: String(res.content?.[0]?.text ?? 'Project link action failed') };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async manageDesignProject(params: {
    workspaceRoot: string;
    action: 'rename' | 'archive' | 'unarchive' | 'delete';
    title?: string;
  }): Promise<{ ok: boolean; error?: string }> {
    if (!this.bridge.isConnected()) return { ok: false, error: 'Not connected to workspace' };
    try {
      const res = await this.scheduler.schedule('write', () =>
        this.bridge.callServerTool('design_app_manage_project', params),
      );
      if (res.isError) {
        return { ok: false, error: String(res.content?.[0]?.text ?? 'Project action failed') };
      }
      const sc = (res.structuredContent ?? {}) as { activeProjectRoot?: string };
      if (params.action === 'rename' && params.workspaceRoot === this.activeWorkspaceRoot && params.title) {
        this.manifest.title = params.title;
        this.syncTopbarProjectLabel();
      }
      if (typeof sc.activeProjectRoot === 'string' && sc.activeProjectRoot && sc.activeProjectRoot !== this.activeWorkspaceRoot) {
        this.activeWorkspaceRoot = sc.activeProjectRoot;
        await this.reloadWorkspaceManifest();
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async bulkUpdateCrossProjectBoards(params: {
    action: 'approve' | 'archive' | 'delete' | 'move';
    items: Array<{ projectRoot: string; boardId: string }>;
    targetProjectRoot?: string;
  }): Promise<{ ok: boolean; updatedCount?: number; errors?: string[] }> {
    if (!this.bridge.isConnected()) return { ok: false, errors: ['Not connected to workspace'] };
    try {
      const res = await this.scheduler.schedule('write', () =>
        this.bridge.callServerTool('design_app_bulk_update_boards', params),
      );
      const sc = (res.structuredContent ?? {}) as {
        ok?: boolean;
        updatedCount?: number;
        errors?: string[];
      };
      const touchedCurrent =
        Boolean(this.activeWorkspaceRoot) &&
        (params.targetProjectRoot === this.activeWorkspaceRoot ||
          params.items.some((it) => it.projectRoot === this.activeWorkspaceRoot));
      if (touchedCurrent) {
        await this.reloadWorkspaceManifest();
      }
      return {
        ok: sc.ok !== false && !res.isError,
        updatedCount: typeof sc.updatedCount === 'number' ? sc.updatedCount : params.items.length,
        errors: Array.isArray(sc.errors) ? sc.errors : [],
      };
    } catch (err) {
      return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
    }
  }

  private async refreshProjectsList(): Promise<void> {
    if (!this.bridge.isConnected()) return;
    try {
      const { activeProjectRoot, projects: hubList } = await this.fetchHubProjects(false);
      this.projectsHub?.setProjectsSnapshot(hubList, activeProjectRoot);
      const digest = this.availableProjects.map((p) => `${p.rootPath}:${p.title}:${p.boardCount}`).join('|');
      if (digest !== this.projectsDigest) {
        this.projectsDigest = digest;
        if (this.mobileUi.isSheetOpen('pages')) {
          this.mobileUi.refreshOpenSheet();
        }
      }
      // Auto-open Projects Hub ONLY in global Studio mode when >= 2 active projects exist (preserves B1-B7 100%)
      if (
        !this.hasAutoOpenedHub &&
        !this.bridge.canSendMessage() &&
        hubList.filter((p) => !p.archived).length >= 2
      ) {
        this.hasAutoOpenedHub = true;
        void this.openProjectsHub('projects');
      }
    } catch {}
  }

  private async switchToProject(project: ProjectSummaryItem, focusBoardId?: string): Promise<void> {
    if (!this.bridge.isConnected()) return;
    this.chrome.setCanvasLoading(true, `Loading ${project.title}…`);
    try {
      await this.bindActiveProjectToChat(project);
      this.manifest = { schemaVersion: 1, rev: 0, boards: {}, edges: {} };
      this.activePageId = 'page-1';
      this.selectedBoardId = null;
      this.selectedUeId = null;
      this.comments.clear();
      this.localOverrides.clear();
      this.boardMounter.reset();
      this.plane0.clearThumbnails();
      this.chrome.syncEmptyCanvasState();
      await this.reloadWorkspaceManifest();
      if (focusBoardId && this.manifest.boards[focusBoardId]) {
        const targetBoard = this.manifest.boards[focusBoardId]!;
        const defaultPageId = this.getPagesList()[0]?.id ?? 'page-1';
        if (targetBoard.pageId && targetBoard.pageId !== this.activePageId) {
          this.selectPage(targetBoard.pageId);
        } else if (!targetBoard.pageId && this.activePageId !== defaultPageId) {
          this.selectPage(defaultPageId);
        }
        this.selectBoard(focusBoardId, null);
        this.panToBoard(targetBoard);
        this.triggerBoardArrivalPulse(focusBoardId);
      } else {
        this.fitAllBoards();
      }
      this.syncTopbarProjectLabel();
      this.chrome.showToast(`Switched project: ${project.title}`);
      void this.refreshProjectsList();
    } finally {
      this.finishCanvasLoading();
    }
  }

  private async openDiffModal(params: { mode: 'git' | 'boards' | 'live'; boardId: string; compareBoardId?: string; gitRef?: string }): Promise<void> {
    if (!this.diffView) return;
    const base = this.manifest.boards[params.boardId];
    if (!base) return;
    if (this.bridge.isConnected()) {
      try {
        const res = await this.scheduler.schedule('inspect', () =>
          this.bridge.callServerTool('design_app_get_diff_pair', {
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            ...params,
            gitRef: params.gitRef ?? 'HEAD',
          }),
        );
        if (res.structuredContent) {
          this.diffView.open(
            normalizeServerDiffPair(res.structuredContent as Record<string, unknown>, {
              mode: params.mode,
              leftLabel: params.gitRef ?? base.label,
              rightLabel: params.compareBoardId ? (this.manifest.boards[params.compareBoardId]?.label ?? base.label) : `${base.label} (Working)`,
              boardWidth: base.w,
              boardHeight: base.h,
            }),
          );
          return;
        }
      } catch {}
    }
    const l = this.boardMounter.getHtmlCache(params.boardId);
    const rId = params.compareBoardId ?? params.boardId;
    const r = this.boardMounter.getHtmlCache(rId);
    this.diffView.open({
      mode: params.mode, leftLabel: base.label, rightLabel: this.manifest.boards[rId]?.label ?? `${base.label} (Current)`,
      leftHtml: l?.html, rightHtml: r?.html, leftCss: l?.css, rightCss: r?.css, boardWidth: base.w, boardHeight: base.h,
    });
  }

  private async triggerBranchBoard(board: BoardManifestItem): Promise<void> {
    const newId = `${board.id}_v2_${Date.now().toString(36).slice(-3)}`;
    if (this.bridge.isConnected()) {
      try {
        const res = await this.scheduler.schedule('write', () =>
          this.bridge.callServerTool('design_branch_board', {
            ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
            sourceBoardId: board.id, newId, label: `${board.label} (Draft)`,
          }),
        );
        if (!res.isError) {
          this.chrome.showToast(`Branched draft copy: ${newId}`);
          await this.reloadWorkspaceManifest();
          this.selectBoard(newId, null);
          return;
        }
      } catch {}
      if (this.bridge.canSendMessage()) {
        await this.bridge.sendMessage(`Branch approved board "${board.id}" (${board.label}) into an editable draft via design_branch_board.`);
        this.chrome.showToast('Requested branch copy in conversation');
        return;
      }
    }
    this.chrome.showToast('Run design_branch_board to create an editable draft copy');
  }

  private async bulkSetBoardStatus(boardIds: string[], status: BoardLifecycleStatus): Promise<void> {
    await this.persistLifecycle(boardIds,status);
  }

  // Approvals need the server's actual saved layers. A queued edit or an optimistic badge cannot freeze them.
  private async persistLifecycle(boardIds:string[], status:BoardLifecycleStatus|'promote'):Promise<void> {
    const workspaceRoot=this.activeWorkspaceRoot;
    const projectId=this.manifest.projectId;
    const unchanged=()=>this.activeWorkspaceRoot===workspaceRoot&&projectId===this.manifest.projectId;
    let saved=0;
    try{
      if(!this.bridge.isConnected())throw Error('Connect the canvas before changing board status.');
      await this.persistence.flushNow();
      let expectedRev=this.persistence.getRev();
      for(const boardId of new Set(boardIds)){
        if(!unchanged())return;
        if(this.persistence.isSaving())throw Error('Finish saving edits before changing board status.');
        const board=this.manifest.boards[boardId];
        if(!board)throw Error('Board removed. Refresh the canvas.');
        if(status===board.status)continue;
        if(status==='promote'&&board.zone!=='exploration')throw Error('Select an exploration to use as draft.');
        if((status==='draft'||status==='in-review')&&isFrozenBoardStatus(board.status))throw Error('Branch frozen work to make an editable copy.');
        const promote=status==='promote';
        const result=await this.scheduler.schedule('write',()=>this.bridge.callServerTool(
          promote?'design_promote_exploration':'design_set_board_status',
          {...(workspaceRoot?{workspaceRoot}:{}),boardId,expectedRev,...(promote?{explorationSlug:'canvas'}:{status,by:'user'})}
        ));
        const rev=result.structuredContent?.rev;
        if(result.isError||typeof rev!=='number'||rev<=expectedRev)throw Error('Update not confirmed. Check the current revision and try again.');
        if(!unchanged())return;
        saved++;
        expectedRev=rev;
        this.persistence.setRev(rev);
      }
      if(saved)this.chrome.showToast(status==='promote'?'Exploration added to drafts':`Updated ${saved} board(s) → ${status}`);
    }catch(error){
      if(unchanged())this.chrome.showToast((saved?`Saved ${saved}. `:'')+(error instanceof Error?error.message:'Status update failed'));
    }finally{
      if(unchanged()){
        if(this.bridge.isConnected())await this.reloadWorkspaceManifest();
        this.inspector.renderDesignInspector();
        this.syncLibraryData();
      }
    }
  }

  private requestBulkExport(boardIds: string[], format: string): void {
    if (this.bridge.canSendMessage()) {
      void this.bridge.sendMessage(`Export boards [${boardIds.join(', ')}] as ${format} via design_export.`);
      this.chrome.showToast(`Requested ${format} export for ${boardIds.length} boards`);
    } else {
      this.chrome.showToast(`Selected ${boardIds.length} boards — run design_export(format="${format}")`);
    }
  }

  private async handleExportSelection(format: string): Promise<void> {
    if (this.bridge.isConnected()) {
      try {
        this.chrome.showToast(`Exporting ${format}…`);
        const isPng = format === 'png';
        const targetBoardId = this.selectedBoardId ?? this.getOrderedVisibleBoards()[0]?.id;
        const res = await this.scheduler.schedule('inspect', () =>
          isPng && targetBoardId
            ? this.bridge.callServerTool('design_screenshot_board', {
                boardId: targetBoardId,
                ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
              })
            : this.bridge.callServerTool('design_export', {
                format: isPng ? 'review-bundle' : format,
                ...(this.activeWorkspaceRoot ? { workspaceRoot: this.activeWorkspaceRoot } : {}),
                ...(format.startsWith('claude-') ? { privacyMode: 'block' } : {}),
              }),
        );
        const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
        if (res.isError || sc.ok === false) {
          const errText = String(sc.error ?? res.content?.[0]?.text ?? 'Export failed');
          this.chrome.showToast(
            sc.code === 'ERR_PRIVACY_BLOCKED' || /privacy/i.test(errText)
              ? 'Export blocked by privacy scan — scrub sensitive data or use privacyMode="redact"'
              : `Export failed: ${errText.slice(0, 80)}`,
          );
          return;
        }
        this.chrome.showToast(typeof sc.outputPath === 'string' ? `Exported ${format} → ${sc.outputPath}` : `Exported ${format}`);
        return;
      } catch (err) {
        if (/ERR_PRIVACY_BLOCKED|privacy/i.test(err instanceof Error ? err.message : String(err))) {
          this.chrome.showToast('Export blocked by privacy scan — scrub sensitive data or use privacyMode="redact"');
          return;
        }
      }
    }
    if (this.bridge.canSendMessage()) {
      await this.bridge.sendMessage(`Export the current design workspace as ${format}.`);
      this.chrome.showToast(`Requested ${format} export`);
    } else {
      this.chrome.showToast(`Run design_export(format="${format}") in conversation`);
    }
  }

  private fitBoundsWithSafeChrome(bounds: AABB, maxFitZoom = 1.0): CameraState {
    const padTop = 88;
    const padBottom = 88;
    const padX = 48;
    const availW = Math.max(80, this.viewportSize.w - padX * 2);
    const availH = Math.max(80, this.viewportSize.h - padTop - padBottom);
    const z = clampNumber(Math.min(availW / Math.max(1, bounds.maxX - bounds.minX), availH / Math.max(1, bounds.maxY - bounds.minY)), 0.05, maxFitZoom);
    return {
      z,
      tx: padX + availW * 0.5 - (bounds.minX + bounds.maxX) * 0.5 * z,
      ty: padTop + availH * 0.5 - (bounds.minY + bounds.maxY) * 0.5 * z,
    };
  }

  private panToBoard(board: BoardManifestItem): void {
    this.camera.stopInertia();
    this.camera.isGesturing = false;
    const { x, y } = board.frameInsets ?? { x: 0, y: 0 };
    this.camera.state = this.fitBoundsWithSafeChrome({ minX: board.x - x, minY: board.y - y, maxX: board.x + board.w + x, maxY: board.y + board.h + y }, 1.0);
    this.chrome.syncZoomReadout(this.camera.state.z);
    this.mobileUi.showZoomBadge(this.camera.state.z);
    this.scheduleRender(true);
  }

  private fitAllBoards(): void {
    const boards = this.getOrderedVisibleBoards();
    if (boards.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of boards) {
      const { x, y } = b.frameInsets ?? { x: 0, y: 0 };
      minX = Math.min(minX, b.x - x);
      minY = Math.min(minY, b.y - y);
      maxX = Math.max(maxX, b.x + b.w + x);
      maxY = Math.max(maxY, b.y + b.h + y);
    }
    this.camera.stopInertia();
    this.camera.isGesturing = false;
    this.camera.state = this.fitBoundsWithSafeChrome({ minX, minY, maxX, maxY }, 1.0);
    this.chrome.syncZoomReadout(this.camera.state.z);
    this.mobileUi.showZoomBadge(this.camera.state.z);
    this.scheduleRender(true);
  }

  private getPagesList(): Array<{ id: string; name: string; order?: number }> {
    if (Array.isArray(this.manifest.pages) && this.manifest.pages.length > 0) {
      return this.manifest.pages;
    }
    return [{ id: 'page-1', name: 'Page 1', order: 0 }];
  }

  private ensureManifestPages(): Array<{ id: string; name: string; order?: number }> {
    if (!Array.isArray(this.manifest.pages) || this.manifest.pages.length === 0) {
      this.manifest.pages = [{ id: 'page-1', name: 'Page 1', order: 0 }];
    }
    return this.manifest.pages;
  }

  private selectPage(pageId: string): void {
    const pages = this.getPagesList();
    if (!pages.some((p) => p.id === pageId)) return;
    this.activePageId = pageId;
    this.selectedBoardId = null;
    this.selectedUeId = null;
    this.rebuildSpatialIndices();
    this.chrome.syncEmptyCanvasState();
    this.syncTopbarProjectLabel();
    this.mobileUi.syncPagerCounterBadge();
    this.mobileUi.syncContextPropertyBarContent();
    this.inspector.renderLayersTree();
    this.inspector.renderDesignInspector();
    if (this.getOrderedVisibleBoards().length > 0) this.fitAllBoards();
    this.scheduleRender(true);
  }

  private addPage(): void {
    const pages = this.ensureManifestPages();
    const nextNum = pages.length + 1;
    let id = `page-${nextNum}`;
    while (pages.some((p) => p.id === id)) id = `page-${Date.now().toString(36)}`;
    const newPage = { id, name: `Page ${nextNum}`, order: pages.length };
    pages.push(newPage);
    this.persistence.enqueue(
      [{ opId: createOpId('pg'), type: 'page.upsert', payload: { page: newPage }, inverse: { pageId: newPage.id } }],
      'immediate',
    );
    this.selectPage(newPage.id);
    this.chrome.showToast(`Created ${newPage.name}`);
  }

  private renamePage(pageId: string, nextName: string): void {
    const clean = nextName.trim();
    if (!clean) return;
    const pages = this.ensureManifestPages();
    const target = pages.find((p) => p.id === pageId);
    if (!target) return;
    const prevName = target.name;
    target.name = clean;
    this.persistence.enqueue(
      [{ opId: createOpId('pg'), type: 'page.upsert', payload: { page: { ...target } }, inverse: { page: { ...target, name: prevName } } }],
      'immediate',
    );
    this.chrome.syncEmptyCanvasState();
    this.syncTopbarProjectLabel();
  }

  private deletePage(pageId: string): void {
    const pages = this.ensureManifestPages();
    if (pages.length <= 1) return;
    const remaining = pages.filter((p) => p.id !== pageId);
    if (remaining.length === 0) return;
    const fallbackId = remaining[0]!.id;
    for (const b of Object.values(this.manifest.boards)) {
      if (b.pageId === pageId) b.pageId = fallbackId;
    }
    this.manifest.pages = remaining;
    this.persistence.enqueue(
      [{ opId: createOpId('pg'), type: 'page.delete', payload: { pageId }, inverse: {} }],
      'immediate',
    );
    if (this.activePageId === pageId) this.selectPage(fallbackId);
    else {
      this.rebuildSpatialIndices();
      this.chrome.syncEmptyCanvasState();
      this.syncTopbarProjectLabel();
      this.scheduleRender(true);
    }
    this.chrome.showToast('Page removed');
  }

  private getOrderedVisibleBoards(): BoardManifestItem[] {
    const defaultPageId = this.getPagesList()[0]?.id ?? 'page-1';
    return Object.values(this.manifest.boards)
      .filter((b) => !b.hidden && (b.pageId ?? defaultPageId) === this.activePageId)
      .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  }
}

// Auto-boot in browser context (guard allows safe Node ESM import in unit tests)
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const start = () => {
    if (document.getElementById('viewport')) {
      (window as unknown as Record<string, unknown>).__ANTIGRAVITY_CANVAS__ = new AntigravityCanvasApp();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
