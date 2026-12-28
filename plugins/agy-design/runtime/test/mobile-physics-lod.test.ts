import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CameraController,
  MOBILE_VIEWPORT_BREAKPOINT_PX,
  TouchGestureTracker,
  applyPinchToCamera,
  detectMobileViewport,
  screenToWorld,
  worldToScreen,
  zoomAtPoint,
} from '../ui/camera.ts';
import type { CameraState } from '../ui/camera.ts';

import {
  BitmapLruCache,
  DEFAULT_HYDRATION_BUDGET,
  DESKTOP_LOD1_TO_LOD2_UP_PX,
  DESKTOP_LOD2_TO_LOD1_DOWN_PX,
  HydrationPool,
  MOBILE_HYDRATION_BUDGET,
  evaluateBoardLodTier,
  resolveHydrationBudget,
} from '../ui/lod.ts';

import {
  BoundedRpcScheduler,
  EagerPersistenceQueue,
  McpAppBridge,
  NativeBridgeTransport,
  OfflineApplyOpsQueue,
  UndoRedoManager,
  createOpId,
  detectNativeBridgeHost,
  isPermanentPersistenceError,
} from '../ui/rpc-client.ts';
import type {
  DesignOp,
  NativeBridgeGlobalLike,
  NativeBridgeRequestPayload,
  PostMessageTransport,
} from '../ui/rpc-client.ts';

import { STRTree } from '../ui/rtree.ts';
import { buildFlowEdgeIndex, renderFlowSvg, selectVisibleFlowEdges } from '../ui/flow-layer.ts';
import { Plane0Renderer, truncateCanvasText } from '../ui/engine/plane0-renderer.ts';
import { OverlayRenderer } from '../ui/engine/overlay-renderer.ts';
import { formatElementDisplayName } from '../ui/ue/dom-utils.ts';
import { BoardMounter } from '../ui/engine/board-mounter.ts';
import { OpEngine } from '../ui/engine/op-engine.ts';
import { SessionSyncController } from '../ui/engine/session-sync.ts';
import type { SharedAssetsPayload } from '../ui/engine/session-sync.ts';
import type {
  BoardManifestItem,
  CanvasManifestPayload,
  CommentThreadRecord,
  MountedBoardState,
  TweakControlSpec,
} from '../ui/engine/types.ts';

describe('Mobile Viewport Detection & TouchGestureTracker Physics', () => {
  it('detects mobile viewports by breakpoint (<640px) or coarse pointer', () => {
    assert.equal(MOBILE_VIEWPORT_BREAKPOINT_PX, 640);
    assert.equal(detectMobileViewport(390, false), true);
    assert.equal(detectMobileViewport(639, false), true);
    assert.equal(detectMobileViewport(640, false), false);
    assert.equal(detectMobileViewport(1280, false), false);
    assert.equal(detectMobileViewport(1024, true), true);
    assert.equal(detectMobileViewport(390, true), true);
  });

  it('preserves exact world midpoint invariance across 2-finger pinch-zoom and simultaneous 2-finger pan', () => {
    const tracker = new TouchGestureTracker();
    let cam: CameraState = { tx: 84, ty: -36, z: 0.75 };

    // Two fingers land symmetrically around (200, 300), distance = 100
    tracker.pointerDown(1, 150, 300, 100);
    tracker.pointerDown(2, 250, 300, 104);
    assert.equal(tracker.getActivePointerCount(), 2);

    const worldUnderInitialMid = screenToWorld(200, 300, cam);

    // Pure symmetric pinch-out: distance doubles to 200, midpoint stays (200, 300)
    const ev1 = tracker.pointerMove(1, 100, 300, 120);
    assert.equal(ev1.kind, 'pinch');
    cam = applyPinchToCamera(cam, ev1);

    const ev2 = tracker.pointerMove(2, 300, 300, 120);
    assert.equal(ev2.kind, 'pinch');
    cam = applyPinchToCamera(cam, ev2);

    assert.ok(Math.abs(cam.z - 1.5) < 1e-9, `Expected z=1.5, got ${cam.z}`);
    const screenAfterPinch = worldToScreen(worldUnderInitialMid.x, worldUnderInitialMid.y, cam);
    assert.ok(Math.abs(screenAfterPinch.x - 200) < 1e-9, `x drift: ${screenAfterPinch.x}`);
    assert.ok(Math.abs(screenAfterPinch.y - 300) < 1e-9, `y drift: ${screenAfterPinch.y}`);

    // Simultaneous 2-finger pan + pinch-in: midpoint shifts by (+45, -25) to (245, 275), distance halves to 100
    const ev3 = tracker.pointerMove(1, 195, 275, 136);
    assert.equal(ev3.kind, 'pinch');
    cam = applyPinchToCamera(cam, ev3);

    const ev4 = tracker.pointerMove(2, 295, 275, 136);
    assert.equal(ev4.kind, 'pinch');
    cam = applyPinchToCamera(cam, ev4);

    assert.ok(Math.abs(cam.z - 0.75) < 1e-9, `Expected z back to 0.75, got ${cam.z}`);
    const screenAfterPanPinch = worldToScreen(worldUnderInitialMid.x, worldUnderInitialMid.y, cam);
    assert.ok(
      Math.abs(screenAfterPanPinch.x - 245) < 1e-9,
      `Expected x=245, got ${screenAfterPanPinch.x}`,
    );
    assert.ok(
      Math.abs(screenAfterPanPinch.y - 275) < 1e-9,
      `Expected y=275, got ${screenAfterPanPinch.y}`,
    );

    // Cross-check directly against zoomAtPoint formula
    const direct = zoomAtPoint({ tx: 84 + 45, ty: -36 - 25, z: 0.75 }, 245, 275, 1);
    assert.ok(Math.abs(cam.tx - direct.tx) < 1e-9);
    assert.ok(Math.abs(cam.ty - direct.ty) < 1e-9);
  });

  it('classifies single-finger tap, double-tap, drag pan, and prevents spurious taps after pinch', () => {
    const tracker = new TouchGestureTracker({
      tapSlopPx: 10,
      tapMaxDurationMs: 300,
      doubleTapDelayMs: 280,
      doubleTapSlopPx: 24,
    });

    // 1. Single tap
    tracker.pointerDown(10, 120, 200, 1000);
    assert.equal(tracker.pointerMove(10, 123, 202, 1040).kind, 'none');
    const tap1 = tracker.pointerUp(10, 123, 202, 1080);
    assert.equal(tap1.kind, 'tap');
    assert.deepEqual(tap1.point, { x: 123, y: 202 });

    // 2. Second tap within delay & slop -> double-tap
    tracker.pointerDown(11, 128, 206, 1200);
    const tap2 = tracker.pointerUp(11, 128, 206, 1250);
    assert.equal(tap2.kind, 'double-tap');

    // 3. Third rapid tap starts fresh as single tap (not triple-tap)
    tracker.pointerDown(12, 128, 206, 1320);
    const tap3 = tracker.pointerUp(12, 128, 206, 1360);
    assert.equal(tap3.kind, 'tap');

    // 4. Tap outside delay -> single tap
    tracker.pointerDown(13, 128, 206, 2000);
    const tap4 = tracker.pointerUp(13, 128, 206, 2050);
    assert.equal(tap4.kind, 'tap');

    // 5. Long drag beyond slop -> pan + gesture-end with inertia velocity, never tap
    const ctrl = new CameraController({ tx: 0, ty: 0, z: 1 });
    tracker.pointerDown(20, 100, 100, 3000);
    const panEv = tracker.pointerMove(20, 140, 120, 3016);
    assert.equal(panEv.kind, 'pan');
    assert.equal(panEv.dx, 40);
    assert.equal(panEv.dy, 20);
    tracker.applyToCamera(ctrl, panEv, 3016);
    assert.equal(ctrl.state.tx, 40);
    assert.equal(ctrl.state.ty, 20);

    const endEv = tracker.pointerUp(20, 140, 120, 3020);
    assert.equal(endEv.kind, 'gesture-end');
    assert.ok(endEv.vx > 0);
    tracker.applyToCamera(ctrl, endEv, 3020);
    assert.ok(ctrl.vx > 0);

    // 6. Pinch-then-lift must NOT emit a spurious tap on final finger lift
    tracker.pointerDown(30, 100, 200, 4000);
    tracker.pointerDown(31, 200, 200, 4010);
    const liftOne = tracker.pointerUp(31, 200, 200, 4050);
    assert.equal(liftOne.kind, 'gesture-end');
    assert.equal(liftOne.pointerCount, 1);
    const liftLast = tracker.pointerUp(30, 100, 200, 4080);
    assert.equal(liftLast.kind, 'gesture-end');
    assert.equal(liftLast.pointerCount, 0);
  });
});

describe('Mobile LOD Hydration Budget & Strict K<=2 Eviction', () => {
  it('exposes MOBILE_HYDRATION_BUDGET constants and resolves mobile vs desktop budgets', () => {
    assert.deepEqual(MOBILE_HYDRATION_BUDGET, {
      maxLiveBoards: 2,
      maxTotalDomNodes: 1500,
      maxBitmapBytes: 32 * 1024 * 1024,
      hydrateFrameBudgetMs: 4.0,
    });

    const mobile = resolveHydrationBudget(true);
    const desktop = resolveHydrationBudget(false);
    assert.deepEqual(mobile, MOBILE_HYDRATION_BUDGET);
    assert.deepEqual(desktop, DEFAULT_HYDRATION_BUDGET);
    // Returned objects are fresh copies so callers cannot mutate shared constants
    mobile.maxLiveBoards = 99;
    assert.equal(MOBILE_HYDRATION_BUDGET.maxLiveBoards, 2);
  });

  it('strictly caps live hydrated boards at K<=2 and evicts excess boards on mobile budget', () => {
    const pool = new HydrationPool(resolveHydrationBudget(true));
    const centers = new Map<string, { x: number; y: number }>();
    const allIds: string[] = [];

    for (let i = 0; i < 12; i++) {
      const id = `screen_${i}`;
      allIds.push(id);
      centers.set(id, { x: i * 440, y: 0 });
    }

    // Reconcile 12 visible desired boards around x=2200 (screen_5) with screen_0 pinned
    const desired = new Set(allIds);
    const prefetch = new Set(allIds);
    const pinned = new Set(['screen_0']);

    const plan1 = pool.reconcile({
      desiredLod2Ids: desired,
      prefetchIds: prefetch,
      pinnedIds: pinned,
      boardCenters: centers,
      viewportCenter: { x: 2200, y: 0 },
      nowMs: 100,
      estimatedNodesPerNewBoard: 400,
    });

    assert.equal(plan1.toHydrate.length, 2, 'Mobile budget must admit at most K=2 live boards');
    assert.equal(plan1.toHydrate[0], 'screen_0', 'Pinned active board hydrates first');
    assert.equal(plan1.toHydrate[1], 'screen_5', 'Closest neighbor to viewport center hydrates second');

    for (const id of plan1.toHydrate) {
      pool.recordMounted(id, 400, `hash_${id}`, 100);
    }
    assert.equal(pool.getLiveCount(), 2);

    // Switch active pin to screen_9 and move viewport to x=3960 -> evicts non-pinned board, keeps K<=2
    const plan2 = pool.reconcile({
      desiredLod2Ids: desired,
      prefetchIds: prefetch,
      pinnedIds: new Set(['screen_9']),
      boardCenters: centers,
      viewportCenter: { x: 3960, y: 0 },
      nowMs: 200,
      estimatedNodesPerNewBoard: 400,
    });

    assert.ok(plan2.toHydrate.includes('screen_9'));
    assert.ok(plan2.toDemoteToLod1.length >= 1);
    for (const id of plan2.toHydrate) {
      pool.recordMounted(id, 400, `hash_${id}`, 200);
    }
    assert.ok(pool.getLiveCount() <= 2, `Expected live count <= 2, got ${pool.getLiveCount()}`);
    assert.ok(pool.getTotalDomNodes() <= MOBILE_HYDRATION_BUDGET.maxTotalDomNodes);

    // Dynamic downgrade from desktop (6 live boards) -> mobile (K<=2)
    const dynamicPool = new HydrationPool(resolveHydrationBudget(false));
    for (let i = 0; i < 6; i++) {
      dynamicPool.recordMounted(`screen_${i}`, 250, `h_${i}`, 50 + i);
    }
    assert.equal(dynamicPool.getLiveCount(), 6);

    dynamicPool.setBudget(resolveHydrationBudget(true));
    const shrinkPlan = dynamicPool.reconcile({
      desiredLod2Ids: new Set(['screen_0', 'screen_1', 'screen_2', 'screen_3', 'screen_4', 'screen_5']),
      prefetchIds: prefetch,
      pinnedIds: new Set(['screen_2']),
      boardCenters: centers,
      viewportCenter: { x: 880, y: 0 },
      nowMs: 300,
    });

    assert.equal(shrinkPlan.toDemoteToLod1.length, 4, 'Should evict 4 boards down to K=2');
    assert.equal(dynamicPool.getLiveCount(), 2);
    assert.equal(dynamicPool.isHydrated('screen_2'), true);
  });

  it('respects MOBILE_HYDRATION_BUDGET 32 MiB BitmapLruCache cap and disposes evicted bitmaps', () => {
    let closed = 0;
    const cache = new BitmapLruCache<{ width: number; height: number; close: () => void }>(
      MOBILE_HYDRATION_BUDGET.maxBitmapBytes,
    );
    // Each 2048x2048 RGBA bitmap = 16 MiB -> 3rd insertion exceeds 32 MiB and evicts 1st
    const makeBig = () => ({
      width: 2048,
      height: 2048,
      close: () => {
        closed++;
      },
    });
    cache.set('b1', 'h1', makeBig());
    cache.set('b2', 'h2', makeBig());
    assert.equal(cache.size(), 2);
    assert.equal(cache.getBytes(), 32 * 1024 * 1024);

    cache.set('b3', 'h3', makeBig());
    assert.equal(cache.size(), 2);
    assert.equal(closed, 1);
    assert.equal(cache.get('b1'), undefined);
    assert.ok(cache.get('b3', 'h3'));
  });
});

describe('NativeBridgeTransport, TransportKind & Offline ApplyOps Retry Queue', () => {
  it('routes callServerTool through window.__AGY_NATIVE_BRIDGE__ with __AGY_NATIVE_BRIDGE_RESOLVE__ callback', async () => {
    const dispatched: NativeBridgeRequestPayload[] = [];
    const mockGlobal: NativeBridgeGlobalLike = {
      __AGY_NATIVE_BRIDGE__: {
        hostContext: { theme: 'dark', platform: 'ios' },
        postMessage: (msg) => {
          const req = msg as NativeBridgeRequestPayload;
          dispatched.push(req);
          queueMicrotask(() => {
            mockGlobal.__AGY_NATIVE_BRIDGE_RESOLVE__?.(
              req.requestId,
              JSON.stringify({
                content: [{ type: 'text', text: 'Manifest loaded' }],
                structuredContent: { rev: 7, title: 'Mobile App' },
              }),
            );
          });
        },
      },
    };

    assert.equal(detectNativeBridgeHost(mockGlobal), 'custom');

    const bridge = new McpAppBridge(
      { name: 'agy-design', version: '0.1.0' },
      undefined,
      { nativeGlobal: mockGlobal },
    );
    assert.equal(bridge.getTransportKind(), 'native');

    const init = await bridge.connect();
    assert.equal(bridge.isConnected(), true);
    assert.equal(init.hostContext.theme, 'dark');
    assert.equal(init.capabilities.serverTools, true);

    const res = await bridge.callServerTool('design_app_get_manifest', { workspaceRoot: '/sample' });
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.method, 'tools/call');
    assert.equal(dispatched[0]?.params.name, 'design_app_get_manifest');
    assert.equal(res.structuredContent?.rev, 7);

    bridge.dispose();
  });

  it('supports iOS WKWebView messageHandlers.agyDesign and Android AgyDesignAndroid JSON bridge', async () => {
    // 1. iOS WKWebView path
    const iosMessages: NativeBridgeRequestPayload[] = [];
    const iosGlobal: NativeBridgeGlobalLike = {
      webkit: {
        messageHandlers: {
          agyDesign: {
            postMessage: (msg) => {
              const req = msg as NativeBridgeRequestPayload;
              iosMessages.push(req);
              queueMicrotask(() => {
                iosGlobal.__AGY_NATIVE_BRIDGE_RESOLVE__?.({
                  requestId: req.requestId,
                  result: { structuredContent: { snapshots: [{ id: 'b1', dataUri: 'data:image/svg+xml;base64,PHN2Zz4=' }] } },
                });
              });
            },
          },
        },
      },
    };
    assert.equal(detectNativeBridgeHost(iosGlobal), 'ios-wkwebview');
    const iosBridge = new McpAppBridge(
      { name: 'agy-design', version: '0.1.0' },
      new NativeBridgeTransport(iosGlobal),
    );
    assert.equal(iosBridge.getTransportKind(), 'native');
    const snapRes = await iosBridge.callServerTool('design_app_get_snapshots', { boardIds: ['b1'] });
    assert.equal(iosMessages.length, 1);
    assert.equal((snapRes.structuredContent?.snapshots as Array<{ id: string }>)[0]?.id, 'b1');
    iosBridge.dispose();

    // 2. Android WebView path (JSON stringified)
    const androidPayloads: string[] = [];
    const androidGlobal: NativeBridgeGlobalLike = {
      AgyDesignAndroid: {
        postMessage: (jsonStr: string) => {
          androidPayloads.push(jsonStr);
          const parsed = JSON.parse(jsonStr) as NativeBridgeRequestPayload;
          queueMicrotask(() => {
            androidGlobal.__AGY_NATIVE_BRIDGE_RESOLVE__?.(
              JSON.stringify({
                requestId: parsed.requestId,
                result: { structuredContent: { ok: true, rev: 12 } },
              }),
            );
          });
        },
      },
    };
    assert.equal(detectNativeBridgeHost(androidGlobal), 'android-webview');
    const androidBridge = new McpAppBridge(
      { name: 'agy-design', version: '0.1.0' },
      undefined,
      { nativeGlobal: androidGlobal },
    );
    assert.equal(androidBridge.getTransportKind(), 'native');
    const androidRes = await androidBridge.callServerTool('design_app_poll_revision', {});
    assert.equal(androidPayloads.length, 1);
    assert.equal(androidRes.structuredContent?.rev, 12);
    androidBridge.dispose();

    // 3. MCP postMessage and standalone transport kinds
    const dummyMcp: PostMessageTransport = {
      postMessage: () => {},
      addMessageListener: () => () => {},
    };
    const mcpBridge = new McpAppBridge({ name: 'agy-design', version: '0.1.0' }, dummyMcp);
    assert.equal(mcpBridge.getTransportKind(), 'mcp');

    const standaloneBridge = new McpAppBridge({ name: 'agy-design', version: '0.1.0' }, null);
    assert.equal(standaloneBridge.getTransportKind(), 'standalone');
  });

  it('queues design_app_apply_ops in memory while offline and replays in strict FIFO order upon reconnect', async () => {
    let online = false;
    const appliedOrder: number[] = [];

    const mockGlobal: NativeBridgeGlobalLike = {
      __AGY_NATIVE_BRIDGE__: {
        callTool: async (name, args) => {
          if (name === 'design_app_apply_ops') {
            if (args.forceFrozen) {
              throw new Error('ERR_BOARD_FROZEN: approved board cannot be mutated');
            }
            if (!online) {
              throw new Error('Network offline: host unreachable');
            }
            const seq = Number(args.seq ?? 0);
            appliedOrder.push(seq);
            return {
              content: [{ type: 'text', text: `Applied batch ${seq}` }],
              structuredContent: { rev: 10 + seq },
            };
          }
          return { structuredContent: {} };
        },
      },
    };

    const bridge = new McpAppBridge(
      { name: 'agy-design', version: '0.1.0' },
      undefined,
      { nativeGlobal: mockGlobal },
    );
    await bridge.connect();

    // Offline batches 1 & 2 queue cleanly in memory
    const r1 = await bridge.callServerTool('design_app_apply_ops', { seq: 1, ops: [{ type: 'el.insert' }] });
    assert.equal(r1.structuredContent?.queued, true);
    assert.equal(bridge.getOfflineApplyOpsCount(), 1);

    const r2 = await bridge.callServerTool('design_app_apply_ops', { seq: 2, ops: [{ type: 'el.toggleLock' }] });
    assert.equal(r2.structuredContent?.queued, true);
    assert.equal(bridge.getOfflineApplyOpsCount(), 2);

    // Restore connectivity -> calling apply_ops with batch 3 flushes 1 & 2 first, then sends 3
    online = true;
    const r3 = await bridge.callServerTool('design_app_apply_ops', { seq: 3, ops: [{ type: 'el.delete' }] });
    assert.equal(r3.structuredContent?.rev, 13);
    assert.equal(bridge.getOfflineApplyOpsCount(), 0);
    assert.deepEqual(appliedOrder, [1, 2, 3]);

    // Non-retryable business error while online must reject and NOT be queued silently
    await assert.rejects(
      () => bridge.callServerTool('design_app_apply_ops', { seq: 99, forceFrozen: true }),
      /ERR_BOARD_FROZEN/,
    );
    assert.equal(bridge.getOfflineApplyOpsCount(), 0);

    // Direct flushOfflineApplyOps() check
    online = false;
    await bridge.callServerTool('design_app_apply_ops', { seq: 4, ops: [] });
    assert.equal(bridge.getOfflineApplyOpsCount(), 1);

    online = true;
    const flush = await bridge.flushOfflineApplyOps();
    assert.equal(flush.flushed, 1);
    assert.equal(flush.remaining, 0);
    assert.deepEqual(appliedOrder, [1, 2, 3, 4]);

    // Standalone OfflineApplyOpsQueue cap verification
    const q = new OfflineApplyOpsQueue(10);
    for (let i = 0; i < 15; i++) {
      q.enqueue({ seq: i }, 'offline');
    }
    assert.equal(q.size(), 10);
    assert.equal(q.getEntries()[0]?.args.seq, 5);

    bridge.dispose();
  });
});

// ============================================================================
// Wave 1B Performance Fixes: P0-2 Pooling, P0-3 Backoff, P1-1 Pattern, P1-4 Flow Memo, P1-6/8 LRU
// ============================================================================

class MockDomNode {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public type = '';
  public title = '';
  public textContent = '';
  public style: Record<string, string> = {};
  public dataset: Record<string, string> = {};
  public attrs = new Map<string, string>();
  public children: MockDomNode[] = [];
  public parentNode: MockDomNode | null = null;
  public ownerDocument: MockDocument | null = null;
  private listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tagName: string, doc: MockDocument | null = null) {
    this.tagName = tagName;
    this.ownerDocument = doc;
  }

  public appendChild(child: MockDomNode): MockDomNode {
    if (child.tagName === '#fragment') {
      for (const c of child.children) {
        c.parentNode = this;
        this.children.push(c);
      }
      child.children = [];
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public append(...nodes: MockDomNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  public replaceChildren(...nodes: MockDomNode[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public addEventListener(
    type: string,
    fn: (ev: unknown) => void,
    opts?: { signal?: AbortSignal },
  ): void {
    if (opts?.signal?.aborted) return;
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
    opts?.signal?.addEventListener('abort', () => {
      const cur = this.listeners.get(type);
      if (!cur) return;
      const idx = cur.indexOf(fn);
      if (idx >= 0) cur.splice(idx, 1);
    });
  }

  public dispatchClick(target: MockDomNode): void {
    const list = this.listeners.get('click') ?? [];
    for (const fn of list) {
      fn({ target, stopPropagation: () => {} });
    }
  }

  public closest(selector: string): MockDomNode | null {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      let cur: MockDomNode | null = this;
      while (cur) {
        if (cur.className.split(/\s+/).includes(cls)) return cur;
        cur = cur.parentNode;
      }
    }
    return null;
  }
}

class MockDocument {
  public createElement(tag: string): MockDomNode {
    return new MockDomNode(tag.toUpperCase(), this);
  }
  public createElementNS(_ns: string, tag: string): MockDomNode {
    return new MockDomNode(tag, this);
  }
  public createDocumentFragment(): MockDomNode {
    return new MockDomNode('#fragment', this);
  }
}

describe('Wave 1B Perf Fixes: P0-3 Backoff, BitmapLruCache.setMaxBytes, Plane0Renderer, OverlayRenderer & Flow Memo', () => {
  it('P0-3: stops immediately on permanent errors (ERR_BOARD_FROZEN / OCC_CONFLICT / 4xx) and caps transient retries with exponential backoff', async () => {
    assert.equal(isPermanentPersistenceError(new Error('ERR_BOARD_FROZEN: locked')), true);
    assert.equal(isPermanentPersistenceError(new Error('OCC_CONFLICT: rev mismatch')), true);
    assert.equal(isPermanentPersistenceError(new Error('HTTP 403 Forbidden')), true);
    assert.equal(isPermanentPersistenceError(new Error('HTTP 429 Too Many Requests')), false);
    assert.equal(isPermanentPersistenceError(new Error('Network timeout')), false);

    // 1. Permanent error must NEVER spin-loop
    let permCalls = 0;
    const statuses: string[] = [];
    const op: DesignOp = {
      opId: createOpId('st'),
      type: 'el.setStyle',
      boardId: 'b1',
      ueId: 'u1',
      payload: { styles: { color: '#000' } },
      inverse: { styles: { color: null } },
    };

    const permQueue = new EagerPersistenceQueue({
      initialRev: 1,
      dispatch: async () => {
        permCalls++;
        throw new Error('ERR_BOARD_FROZEN: board b1 is approved');
      },
      onStatus: (s) => statuses.push(s),
    });

    permQueue.enqueue([op], 'immediate');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(permCalls, 1, 'Permanent error must invoke dispatch exactly once');
    assert.equal(permQueue.getPendingCount(), 0, 'Rejected permanent batch must be quarantined, not re-queued');
    assert.equal(permQueue.getQuarantinedOps().length, 1);
    assert.ok(statuses.includes('error'));
    permQueue.dispose();

    // 2. Transient error retries with bounded exponential backoff and stops after maxRetries
    let transientCalls = 0;
    let shouldFail = true;
    const transientQueue = new EagerPersistenceQueue({
      initialRev: 1,
      maxRetries: 2,
      baseBackoffMs: 12,
      maxBackoffMs: 40,
      dispatch: async () => {
        transientCalls++;
        if (shouldFail) throw new Error('Network offline');
        return { rev: 2 };
      },
    });

    transientQueue.enqueue([op], 'immediate');
    // 1 initial + 12ms retry #1 + 24ms retry #2 = 3 calls max, then stops
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(transientCalls, 3, 'Should execute 1 initial + 2 retries and stop');
    assert.equal(transientQueue.isRetryExhausted(), true);
    assert.equal(transientQueue.getPendingCount(), 1, 'Pending op preserved for recovery');

    // Recovery when connectivity returns
    shouldFail = false;
    await transientQueue.flushNow();
    assert.equal(transientCalls, 4);
    assert.equal(transientQueue.getRev(), 2);
    assert.equal(transientQueue.getPendingCount(), 0);
    assert.equal(transientQueue.isRetryExhausted(), false);
    transientQueue.dispose();
  });

  it('P1-6: shrinks BitmapLruCache immediately on setMaxBytes(32 MiB) and closes evicted bitmaps', () => {
    let closedCount = 0;
    const cache = new BitmapLruCache<{ width: number; height: number; close: () => void }>(
      128 * 1024 * 1024,
    );
    const make16MiB = () => ({
      width: 2048,
      height: 2048, // 16 MiB RGBA
      close: () => {
        closedCount++;
      },
    });

    cache.set('b1', 'h1', make16MiB());
    cache.set('b2', 'h2', make16MiB());
    cache.set('b3', 'h3', make16MiB());
    cache.set('b4', 'h4', make16MiB());
    assert.equal(cache.size(), 4);
    assert.equal(cache.getBytes(), 64 * 1024 * 1024);

    // Shrink to mobile 32 MiB cap -> immediately evicts b1 & b2 and invokes .close()
    const evicted = cache.setMaxBytes(MOBILE_HYDRATION_BUDGET.maxBitmapBytes);
    assert.equal(evicted, 2);
    assert.equal(closedCount, 2);
    assert.equal(cache.size(), 2);
    assert.equal(cache.getBytes(), 32 * 1024 * 1024);
    assert.equal(cache.get('b1'), undefined);
    assert.equal(cache.get('b2'), undefined);
    assert.ok(cache.get('b3', 'h3'));
    assert.ok(cache.get('b4', 'h4'));
  });

  it('P1-1 & P1-8: Plane0Renderer draws dot grid in 1 CanvasPattern fillRect call and bounds thumbnailImages LRU', () => {
    let fillRectCalls = 0;
    let drawImageCalls = 0;
    let patternCreates = 0;
    const mockCtx = {
      fillStyle: '' as unknown,
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      clearRect: () => {},
      translate: () => {},
      scale: () => {},
      createPattern: () => {
        patternCreates++;
        return { setTransform: () => {} };
      },
      fillRect: () => {
        fillRectCalls++;
      },
      strokeRect: () => {},
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      fillText: () => {},
      drawImage: () => {
        drawImageCalls++;
      },
    };
    const mockCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: () => mockCtx,
    };

    const bmpCache = new BitmapLruCache<{ width: number; height: number; close?: () => void }>(
      MOBILE_HYDRATION_BUDGET.maxBitmapBytes,
    );
    const renderer = new Plane0Renderer(
      mockCanvas as unknown as HTMLCanvasElement,
      bmpCache,
      {
        maxThumbnailImages: 3,
        createPatternTile: () => ({} as CanvasImageSource),
      },
    );

    // Verify bounded LRU on thumbnailImages clears img.src on eviction
    const imgs = [0, 1, 2, 3].map((i) => ({
      complete: true,
      naturalWidth: 320,
      src: `data:image/svg+xml;base64,img${i}`,
    }));
    renderer.setThumbnailImage('b0', 'h0', imgs[0] as unknown as HTMLImageElement, imgs[0]!.src);
    renderer.setThumbnailImage('b1', 'h1', imgs[1] as unknown as HTMLImageElement, imgs[1]!.src);
    renderer.setThumbnailImage('b2', 'h2', imgs[2] as unknown as HTMLImageElement, imgs[2]!.src);
    renderer.setThumbnailImage('b3', 'h3', imgs[3] as unknown as HTMLImageElement, imgs[3]!.src);
    assert.equal(renderer.getThumbnailImageCount(), 3);
    assert.equal(imgs[0]!.src, '', 'Evicted HTMLImageElement must clear src to release decoded image');

    const board: BoardManifestItem = {
      id: 'b1',
      label: 'Home',
      file: 'boards/b1.html',
      platform: 'ios',
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      contentHash: 'h1',
      status: 'draft',
    };

    // Render 5 pan frames at same zoom -> dot grid uses 1 fillRect call/frame and builds pattern ONCE
    for (let f = 0; f < 5; f++) {
      fillRectCalls = 0;
      renderer.render({
        viewport: { w: 1440, h: 900 },
        dpr: 2,
        camera: { tx: 20 + f * 15, ty: 10, z: 0.5 },
        surfaceMode: 'dark',
        totalBoardCount: 40,
        visibleBoards: [
          {
            id: 'b1',
            label: 'Home',
            x: 0,
            y: 0,
            w: 390,
            h: 844,
            minX: 0,
            minY: 0,
            maxX: 390,
            maxY: 844,
            platform: 'ios',
            dominantBg: '#FFFFFF',
            contentHash: 'h1',
          },
        ],
        mountedBoardIds: new Set<string>(),
        boardsById: { b1: board },
        fastFlows: [],
      });
      assert.equal(renderer.getLastGridDrawCalls(), 1, 'Dot grid must render in 1 pattern draw call');
      assert.equal(fillRectCalls, 1, 'Expected 1 fillRect (grid pattern) when board has real thumbnail');
    }

    assert.equal(patternCreates, 1, 'CanvasPattern must be cached across pan frames');
    assert.equal(renderer.getPatternRebuildCount(), 1);
    assert.equal(drawImageCalls, 5);
    assert.equal(renderer.syncCanvasSize({ w: 1440, h: 900 }, 2), false, 'Unchanged DPR size skips resize');

    renderer.dispose();
    assert.equal(renderer.getThumbnailImageCount(), 0);
  });

  it('P0-2: OverlayRenderer pools selection, handles, redlines, and comment pins with 0 DOM creations across pan/zoom frames', () => {
    const doc = new MockDocument();
    const overlayEl = doc.createElement('div');
    let clickedThreadId = '';

    const renderer = new OverlayRenderer(overlayEl as unknown as HTMLElement, {
      documentRef: doc as unknown as Document,
      onPinClick: (thread) => {
        clickedThreadId = thread.id;
      },
    });

    const board: BoardManifestItem = {
      id: 'b1',
      label: 'Login',
      file: 'boards/b1.html',
      platform: 'ios',
      x: 100,
      y: 100,
      w: 390,
      h: 844,
      contentHash: 'h1',
      status: 'draft',
    };

    const thread: CommentThreadRecord = {
      id: 'cmt-1',
      anchor: {
        boardId: 'b1',
        screenLabel: 'Login',
        ueId: 'btn-submit',
        astPath: 'div[0]/button[0]',
        fingerprint: { tag: 'button', relRect: [0.1, 0.8, 0.8, 0.08] },
      },
      relX: 0.5,
      relY: 0.5,
      text: 'Increase contrast',
      resolved: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      replies: [],
    };

    // Frame 1 creates the 1 pooled pin for cmt-1
    const r1 = renderer.render({
      camera: { tx: 0, ty: 0, z: 1 },
      viewport: { w: 1200, h: 900 },
      isGesturing: false,
      selectedBoard: board,
      selectedUeId: 'btn-submit',
      selectedUeLocalRect: { x: 20, y: 700, w: 350, h: 48 },
      isSelectedElementLocked: false,
      altKeyHeld: true,
      hoveredUeRectWorld: { x: 120, y: 620, w: 350, h: 40 },
      comments: [thread],
      boardsById: { b1: board },
    });
    assert.equal(r1.domCreationsThisFrame, 1);
    assert.equal(r1.visiblePinCount, 1);
    assert.ok(r1.selectionScreenRect);
    const hoverBoxNode = overlayEl.children.find((c) => c.className === 'hover-box');
    assert.ok(hoverBoxNode, 'Pooled hover-box should be mounted in constructor');
    assert.equal(hoverBoxNode.style.display, 'block', 'Hover box shows when hovering a non-selected element');
    assert.ok(hoverBoxNode.style.transform?.startsWith('translate3d('), 'Hover box positions via translate3d');

    // Frames 2..20 pan/zoom -> STRICTLY ZERO DOM node creations!
    for (let i = 0; i < 19; i++) {
      const rNext = renderer.render({
        camera: { tx: i * 12, ty: -i * 6, z: 1 + i * 0.05 },
        viewport: { w: 1200, h: 900 },
        isGesturing: true,
        selectedBoard: board,
        selectedUeId: 'btn-submit',
        selectedUeLocalRect: { x: 20, y: 700, w: 350, h: 48 },
        isSelectedElementLocked: false,
        altKeyHeld: false,
        hoveredUeRectWorld: null,
        comments: [thread],
        boardsById: { b1: board },
      });
      assert.equal(rNext.domCreationsThisFrame, 0, `Frame ${i + 2} must reuse pooled DOM nodes`);
    }

    // Verify delegated click listener works on pooled comment pin
    const pinNode = overlayEl.children.find((c) => c.className === 'comment-pin');
    assert.ok(pinNode, 'Pooled comment pin should be mounted');
    assert.ok(pinNode.style.transform?.startsWith('translate3d('), 'Pin must position via translate3d');
    overlayEl.dispatchClick(pinNode);
    assert.equal(clickedThreadId, 'cmt-1');

    // Dispose cleans up listener and nodes
    renderer.dispose();
    clickedThreadId = '';
    overlayEl.dispatchClick(pinNode);
    assert.equal(clickedThreadId, '', 'Disposed renderer must abort delegated click listener');
    assert.equal(renderer.getPooledPinCount(), 0);

    // formatElementDisplayName prefers inner heading over long card body or raw ueId suffix
    const cardEl = {
      tagName: 'ARTICLE',
      textContent: '方案 B · 推荐 Linear 轻双色玻璃体 1.45px 描边叠加 14% 透光填色，更有实体玻璃层感与层次',
      getAttribute: () => null,
      querySelector: (sel: string) =>
        sel.includes('h2') ? { textContent: 'Linear 轻双色玻璃体' } : null,
    } as unknown as Element;
    assert.equal(formatElementDisplayName('dir-b-card-bar', cardEl), 'Linear 轻双色玻璃体');
  });

  it('P1-4 & P1-8: memoizes renderFlowSvg with static <defs> and bounds BoardMounter htmlCache LRU', () => {
    const doc = new MockDocument();
    const prevDoc = (globalThis as unknown as { document?: unknown }).document;
    (globalThis as unknown as { document?: unknown }).document = doc;
    try {
      const svgEl = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const rectMap = new Map([
        ['a', { x: 0, y: 0, w: 390, h: 844 }],
        ['b', { x: 500, y: 0, w: 390, h: 844 }],
      ]);
      const edgeTree = buildFlowEdgeIndex(
        [
          {
            id: 'e1',
            fromBoard: 'a',
            toBoard: 'b',
            trigger: 'tap',
            label: 'Continue',
          },
        ],
        rectMap,
      );
      const visible = selectVisibleFlowEdges({
        edgeTree,
        visibleWorldAABB: { minX: -100, minY: -100, maxX: 1200, maxY: 1000 },
        mode: 'all',
        boardCount: 2,
        zoom: 1,
        selectedBoardId: 'a',
      });

      const cam = { tx: 0, ty: 0, z: 1 };
      assert.equal(renderFlowSvg(svgEl as unknown as SVGSVGElement, visible, cam), true);
      const defsNode = svgEl.children[0];
      assert.equal(defsNode?.id, 'flow-defs');
      assert.equal(svgEl.children[1]?.id, 'flow-edges-group');

      // Identical frame -> memo hit (false) and same <defs> instance preserved
      assert.equal(renderFlowSvg(svgEl as unknown as SVGSVGElement, visible, cam), false);
      assert.equal(svgEl.children[0], defsNode);

      // Camera shift -> re-renders edges group while STILL preserving exact same <defs> node
      assert.equal(renderFlowSvg(svgEl as unknown as SVGSVGElement, visible, { tx: 50, ty: 0, z: 1 }), true);
      assert.equal(svgEl.children[0], defsNode);
    } finally {
      (globalThis as unknown as { document?: unknown }).document = prevDoc;
    }

    // BoardMounter LRU htmlCache & O(1) lock cache test
    const worldLayerEl = doc.createElement('div');
    const pool = new HydrationPool(resolveHydrationBudget(true));
    const mounter = new BoardMounter(
      {
        worldLayerEl: worldLayerEl as unknown as HTMLElement,
        getZoom: () => 1,
        getSurfaceMode: () => 'dark',
        getShowRawDom: () => false,
        getLocalOverrides: () => undefined,
      },
      pool,
      { maxHtmlCacheEntries: 4 },
    );

    for (let i = 0; i < 6; i++) {
      mounter.setHtmlCache(`b${i}`, { html: `<div>${i}</div>`, css: '', contentHash: `h${i}` });
    }
    assert.equal(mounter.getHtmlCacheSize(), 4);
    assert.equal(mounter.hasHtmlCache('b0'), false);
    assert.equal(mounter.hasHtmlCache('b5'), true);
    mounter.dispose();
    assert.equal(mounter.getHtmlCacheSize(), 0);
  });

  it('Desktop 600px side-pane smart LOD2 hydration & Plane0Renderer truncateCanvasText + dark-mode placeholder', () => {
    assert.equal(DESKTOP_LOD1_TO_LOD2_UP_PX, 64);
    assert.equal(DESKTOP_LOD2_TO_LOD1_DOWN_PX, 52);

    // 1. Desktop 600px side pane: 4 visible boards at 140px (or even 48px) immediately hydrate to lod2
    assert.equal(
      evaluateBoardLodTier(140, 'culled', true, false, false, {
        isMobile: false,
        visibleBoardCount: 4,
        maxLiveBoards: 16,
      }),
      'lod2',
    );
    assert.equal(
      evaluateBoardLodTier(48, 'lod0', true, false, false, {
        isMobile: false,
        visibleBoardCount: 4,
        maxLiveBoards: 16,
      }),
      'lod2',
    );
    // Desktop large workspace (40 boards): uses 64px up / 52px down hysteresis
    assert.equal(
      evaluateBoardLodTier(70, 'lod1', true, false, false, {
        isMobile: false,
        visibleBoardCount: 40,
        maxLiveBoards: 16,
      }),
      'lod2',
    );
    assert.equal(
      evaluateBoardLodTier(56, 'lod2', true, false, false, {
        isMobile: false,
        visibleBoardCount: 40,
        maxLiveBoards: 16,
      }),
      'lod2',
    );
    assert.equal(
      evaluateBoardLodTier(48, 'lod2', true, false, false, {
        isMobile: false,
        visibleBoardCount: 40,
        maxLiveBoards: 16,
      }),
      'lod0',
    );

    // 2. Mobile keeps strict 256px / K <= 2 protection intact!
    assert.equal(
      evaluateBoardLodTier(140, 'lod1', true, false, false, {
        isMobile: true,
        visibleBoardCount: 4,
        maxLiveBoards: 2,
      }),
      'lod1',
    );
    assert.equal(
      evaluateBoardLodTier(260, 'lod1', true, false, false, {
        isMobile: true,
        visibleBoardCount: 4,
        maxLiveBoards: 2,
      }),
      'lod2',
    );

    // 3. truncateCanvasText cleanly ellipsizes long board titles without squashing
    const mockMeasureCtx = { measureText: (s: string) => ({ width: s.length * 7 }) };
    assert.equal(truncateCanvasText(mockMeasureCtx, 'Short', 100), 'Short');
    const ellipsized = truncateCanvasText(mockMeasureCtx, '00 UE Spec Sheet Overview', 70);
    assert.ok(ellipsized.endsWith('…'), `Expected ellipsis, got "${ellipsized}"`);
    assert.ok(mockMeasureCtx.measureText(ellipsized).width <= 70);
    assert.equal(truncateCanvasText(mockMeasureCtx, 'Long Title', 0), '');

    // 4. Plane0Renderer uses dark-theme surface (not glaring white) and non-squashed fillText in dark mode
    const fillStyles: unknown[] = [];
    const fillTextCalls: Array<{ text: string; argCount: number }> = [];
    const mockCtx = {
      fillStyle: '' as unknown,
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      clearRect: () => {},
      translate: () => {},
      scale: () => {},
      createPattern: () => ({ setTransform: () => {} }),
      measureText: (s: string) => ({ width: s.length * 7 }),
      fillRect: () => {
        fillStyles.push(mockCtx.fillStyle);
      },
      strokeRect: () => {},
      beginPath: () => {},
      arc: () => {},
      fill: () => {},
      fillText: (text: string, _x: number, _y: number, maxW?: number) => {
        fillTextCalls.push({ text, argCount: maxW !== undefined ? 4 : 3 });
      },
      drawImage: () => {},
    };
    const mockCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: () => mockCtx,
    };
    const p0 = new Plane0Renderer(
      mockCanvas as unknown as HTMLCanvasElement,
      new BitmapLruCache(1024 * 1024),
      { createPatternTile: () => ({} as CanvasImageSource) },
    );
    const board: BoardManifestItem = {
      id: 'b-dark',
      label: '01 Mobile Overview Dashboard Screen',
      file: 'boards/b-dark.html',
      platform: 'ios',
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      dominantBg: '#FFFFFF',
      contentHash: 'h-dark',
      status: 'draft',
    };
    p0.render({
      viewport: { w: 600, h: 900 },
      dpr: 2,
      camera: { tx: 20, ty: 40, z: 0.25 },
      surfaceMode: 'dark',
      totalBoardCount: 4,
      visibleBoards: [
        {
          id: 'b-dark',
          label: board.label,
          x: 0,
          y: 0,
          w: 390,
          h: 844,
          minX: 0,
          minY: 0,
          maxX: 390,
          maxY: 844,
          platform: 'ios',
          dominantBg: '#FFFFFF',
          contentHash: 'h-dark',
        },
      ],
      mountedBoardIds: new Set<string>(),
      boardsById: { 'b-dark': board },
      fastFlows: [],
    });

    assert.ok(fillStyles.includes('#1A1A1F'), 'Dark-mode fallback placeholder must use dark surface instead of white');
    assert.equal(fillStyles.includes('#FFFFFF'), false, 'Dark-mode fallback placeholder must not flash glaring white');
    const titleCall = fillTextCalls.find((c) => c.text !== '↗');
    assert.ok(titleCall, 'Title should be rendered');
    assert.equal(titleCall.argCount, 3, 'fillText must not pass 4th maxWidth squash arg');
    assert.ok(titleCall.text.endsWith('…'), `Long title must be cleanly ellipsized, got "${titleCall.text}"`);
    p0.dispose();
  });

  it('P0-1 & P0-2: OpEngine.applyElementStyleOp updates overrideSheet + undo/persistence, and SessionSyncController hydrates shared assets', async () => {
    // 1. P0-1 OpEngine tests
    const board: BoardManifestItem = {
      id: 'b1',
      label: '01 Home',
      file: 'boards/b1.html',
      platform: 'ios',
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      contentHash: 'h_b1',
      status: 'draft',
    };
    const manifest: CanvasManifestPayload = {
      schemaVersion: 2,
      rev: 1,
      boards: { b1: board },
      edges: {},
    };

    let lastReplacedSheetCss = '';
    const overridesStyleEl = { textContent: '' };
    const hostEl = { style: { transform: '', width: '', height: '' } };
    const shadowInlineStyles = new Map<string, string>([['font-size', '26px']]);
    const shadowEl = new MockDomNode('DIV');
    shadowEl.textContent = 'Hello';
    (shadowEl as unknown as { style: Record<string, unknown> }).style = {
      getPropertyValue: (k: string) => shadowInlineStyles.get(k) ?? '',
      setProperty: (k: string, v: string) => {
        shadowInlineStyles.set(k, v);
      },
      removeProperty: (k: string) => {
        shadowInlineStyles.delete(k);
      },
    };
    const fakeMounted = {
      boardId: 'b1',
      hostEl,
      shadow: { querySelector: () => shadowEl },
      overridesStyleEl,
      overrideSheet: {
        replaceSync: (css: string) => {
          lastReplacedSheetCss = css;
        },
      },
      contentHash: 'h_b1',
      domNodeCount: 5,
      layers: [],
      localRectsByUeId: new Map(),
    } as unknown as MountedBoardState;

    const localOverrides = new Map<string, Map<string, Record<string, string>>>();
    const tweaksControls: TweakControlSpec[] = [
      { key: 'radius', label: 'Radius', cssVar: '--ag-radius', type: 'range', value: 12, defaultValue: 12, unit: 'px' },
    ];
    const persistedOps: DesignOp[] = [];
    let inspectorRenders = 0;
    let canvasRenders = 0;
    const undoRedo = new UndoRedoManager(50);
    const persistence = new EagerPersistenceQueue({
      initialRev: 1,
      dispatch: async (_rev, ops) => {
        persistedOps.push(...ops);
        return { rev: 2 };
      },
    });

    const opEngine = new OpEngine({
      getManifest: () => manifest,
      getBoardTree: () => new STRTree(9),
      getEdgeTree: () => new STRTree(9),
      getMountedBoard: (id) => (id === 'b1' ? fakeMounted : undefined),
      getLocalOverrides: () => localOverrides,
      getTweaksControls: () => tweaksControls,
      getComments: () => new Map(),
      getSelectedUeId: () => 'ue-title',
      clearSelectedUeId: () => {},
      onSelectBoard: () => {},
      resolveHotspotWorldPort: () => null,
      onReextractBoardLayers: () => {},
      onRenderInspectorAndLayers: () => {
        inspectorRenders++;
      },
      onSyncUndoRedoButtons: () => {},
      onShowToast: () => {},
      onRequestRender: () => {
        canvasRenders++;
      },
      undoRedo,
      persistence,
    });

    // Apply style edit via applyElementStyleOp -> beats pre-existing inline style="font-size:26px" and updates overrideSheet
    opEngine.applyElementStyleOp('b1', 'ue-title', { color: '#2563EB', 'font-size': '28px' }, 'immediate');
    assert.ok(lastReplacedSheetCss.includes('[data-ue-id="ue-title"]'));
    assert.ok(lastReplacedSheetCss.includes('color: #2563EB;'));
    assert.ok(lastReplacedSheetCss.includes('font-size: 28px;'));
    assert.equal(shadowInlineStyles.get('font-size'), '28px', 'Inline style must update from 26px to 28px');
    assert.equal(shadowInlineStyles.get('color'), '#2563EB');
    assert.ok(inspectorRenders >= 1);
    assert.equal(canvasRenders, 1);
    assert.equal(undoRedo.getUndoCount(), 1);

    // Undo cleanly restores pre-existing inline font-size:26px and removes newly added color
    opEngine.performUndo();
    assert.equal(lastReplacedSheetCss.includes('#2563EB'), false);
    assert.equal(shadowInlineStyles.get('font-size'), '26px', 'Undo must restore original inline font-size:26px');
    assert.equal(shadowInlineStyles.has('color'), false, 'Undo must remove newly added inline color');

    // Board move & resize clamp to MIN_ARTBOARD_PX (160)
    opEngine.applyBoardMoveOp('b1', 120, 80, 'immediate');
    assert.equal(board.x, 120);
    assert.equal(board.y, 80);
    opEngine.applyBoardResizeOp('b1', 50, 90, 'immediate');
    assert.equal(board.w, 160);
    assert.equal(board.h, 160);

    // Toggle lock & tweak op
    opEngine.toggleElementLock('b1', 'ue-title', true);
    assert.equal(shadowEl.getAttribute('data-ue-locked'), 'true');
    opEngine.toggleElementLock('b1', 'ue-title', false);
    assert.equal(shadowEl.getAttribute('data-ue-locked'), null);

    await new Promise((r) => setTimeout(r, 20));
    assert.ok(persistedOps.some((o) => o.type === 'el.setStyle'));
    assert.ok(persistedOps.some((o) => o.type === 'board.move'));
    assert.ok(persistedOps.some((o) => o.type === 'board.resize'));
    assert.ok(persistedOps.some((o) => o.type === 'el.toggleLock'));
    persistence.dispose();

    // 2. P0-2 SessionSyncController shared assets hydration from design_app_get_boards
    const callOrder: string[] = [];
    let hydratedShared: SharedAssetsPayload | null = null;
    let hydratedBoardsCount = 0;

    const mockGlobal: NativeBridgeGlobalLike = {
      __AGY_NATIVE_BRIDGE__: {
        callTool: async (name) => {
          if (name === 'design_app_get_boards') {
            return {
              structuredContent: {
                rev: 4,
                boards: [{ boardId: 'b1', html: '<div data-ue-id="r">Hi</div>', css: '.r{}', contentHash: 'h1' }],
                tokensCss: ':root { --ag-accent: #2563EB; }',
                tweaks: { controls: [{ key: 'accent', label: 'Accent', type: 'color', value: '#2563EB', defaultValue: '#2563EB' }] },
                tweaksCss: '@layer tweaks { :root { --ag-accent: #2563EB; } }',
                comments: { threads: { c1: { id: 'c1', text: 'Tighten padding' } } },
                resolvedPacks: { mergedTokensCss: '@layer pack { :root { --p: 1; } }' },
              },
            };
          }
          return { structuredContent: {} };
        },
      },
    };

    const bridge = new McpAppBridge({ name: 'agy-design', version: '0.1.0' }, undefined, { nativeGlobal: mockGlobal });
    await bridge.connect();
    const sync = new SessionSyncController({
      bridge,
      scheduler: new BoundedRpcScheduler(14),
      getActiveWorkspaceRoot: () => '/tmp/ws',
      getCurrentRev: () => 1,
      getBoardContentHash: () => 'h1',
      onIngestToolResult: () => {},
      onSharedAssetsFetched: (shared) => {
        callOrder.push('shared');
        hydratedShared = shared;
      },
      onBoardsFetched: (boards) => {
        callOrder.push('boards');
        hydratedBoardsCount = boards.length;
      },
      onSnapshotsFetched: () => {},
      onRemoteRevisionChanged: () => {},
      onLoadError: () => {},
      onLoadRecovered: () => {},
    });

    await sync.fetchBoardsBatch(['b1']);
    assert.deepEqual(callOrder, ['shared', 'boards'], 'Shared assets must hydrate before mounting boards');
    assert.equal(hydratedBoardsCount, 1);
    assert.ok(hydratedShared);
    assert.equal((hydratedShared as SharedAssetsPayload).tokensCss, ':root { --ag-accent: #2563EB; }');
    assert.equal((hydratedShared as SharedAssetsPayload).packCss, '@layer pack { :root { --p: 1; } }');
    assert.ok((hydratedShared as SharedAssetsPayload).tweaks);
    assert.ok((hydratedShared as SharedAssetsPayload).comments);

    sync.dispose();
    bridge.dispose();
  });
});
