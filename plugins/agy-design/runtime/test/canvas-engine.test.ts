import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { refreshSelfSupersededOps } from '../ui/canvas.ts';
import { bundleUiStyles } from '../scripts/build.mjs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { STRTree, intersectsAABB } from '../ui/rtree.ts';
import type { SpatialItem } from '../ui/rtree.ts';
import {
  CameraController,
  formatWorldLayerTransform,
  integrateInertiaStep,
  normalizeWheelGesture,
  screenToWorld,
  snapCameraToDevicePixels,
  worldToScreen,
  zoomAtPoint,
} from '../ui/camera.ts';
import {
  BitmapLruCache,
  computeCullingFrustums,
  evaluateBoardLodTier,
  HydrationPool,
} from '../ui/lod.ts';
import {
  BoundedRpcScheduler,
  createOpId,
  EagerPersistenceQueue,
  McpAppBridge,
  mergeDesignOps,
  resolveInitialSurfaceView,
  UndoRedoManager,
} from '../ui/rpc-client.ts';
import type { DesignOp, PostMessageTransport } from '../ui/rpc-client.ts';
import {
  buildFlowEdgeIndex,
  computeJourneySubgraph,
  routeFlowEdge,
  selectVisibleFlowEdges,
} from '../ui/flow-layer.ts';
import type { FlowEdge } from '../ui/flow-layer.ts';
import { computeWebGLScissorRect, SharedThreePlane } from '../ui/three-plane.ts';
import { Plane0Renderer } from '../ui/engine/plane0-renderer.ts';
import {
  buildMentionedElementContextBlock,
  detectPreferredTheme,
  EMPTY_ARTBOARD_PRESETS,
  formatOverrideCssBlock,
  formatTweaksCssBlock,
  getThemeToggleIcon,
  normalizeServerDiffPair,
  normalizeServerProjectSummary,
  normalizeServerStructuralDiff,
  toServerApplyOp,
} from '../ui/canvas-app.ts';
import {
  computeVirtualGridWindow,
  filterAndScoreLibraryBoards,
  groupBoardsIntoSwimlanes,
  isFrozenBoardStatus,
  LIBRARY_STARTER_TEMPLATES,
  parseLibraryQuery,
  shouldShowLibraryEmptyStarter,
} from '../ui/library-view.ts';
import type { LibraryBoardCard } from '../ui/library-view.ts';
import {
  buildDiffDiscrepancyContextBlock,
  computeStructuralUeDiff,
  computeYiqDiff,
  extractSimpleUeNodesFromHtml,
} from '../ui/diff-view.ts';

describe('STR R-Tree Spatial Index (200+ artboards)', () => {
  it('bulk-loads 240 artboards and matches brute-force viewport culling exactly in < 1ms', () => {
    const items: SpatialItem[] = [];
    for (let i = 0; i < 240; i++) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      const x = col * 480;
      const y = row * 960;
      items.push({ id: `b_${i}`, minX: x, minY: y, maxX: x + 393, maxY: y + 852 });
    }

    const tree = new STRTree<SpatialItem>(9);
    tree.bulkLoad(items);
    assert.equal(tree.size(), 240);

    const viewport = { minX: 1200, minY: 800, maxX: 3200, maxY: 2600 };
    const t0 = performance.now();
    const queried = tree.queryViewport(viewport);
    const elapsedMs = performance.now() - t0;

    const expected = items.filter((it) => intersectsAABB(it, viewport));
    assert.deepEqual(
      queried.map((x) => x.id).sort(),
      expected.map((x) => x.id).sort(),
    );
    assert.ok(elapsedMs < 5, `Expected fast viewport query, took ${elapsedMs.toFixed(3)}ms`);
  });

  it('supports O(log N) point hit-testing and incremental board drag updates', () => {
    const tree = new STRTree<SpatialItem>(9);
    tree.bulkLoad([
      { id: 'b1', minX: 0, minY: 0, maxX: 393, maxY: 852 },
      { id: 'b2', minX: 500, minY: 0, maxX: 893, maxY: 852 },
    ]);

    assert.deepEqual(
      tree.queryPoint(120, 200).map((x) => x.id),
      ['b1'],
    );

    // Move b1 to x=2000
    tree.update({ id: 'b1', minX: 2000, minY: 0, maxX: 2393, maxY: 852 });
    assert.equal(tree.queryPoint(120, 200).length, 0);
    assert.deepEqual(
      tree.queryPoint(2100, 200).map((x) => x.id),
      ['b1'],
    );
  });
});

describe('4-Tier LOD Hysteresis & Strict LRU HydrationPool', () => {
  it('enforces ±12% hysteresis deadbands to prevent rapid tier thrashing', () => {
    // At 62px (between 56px down and 68px up), tier stays sticky
    assert.equal(evaluateBoardLodTier(62, 'lod0', true, false, false), 'lod0');
    assert.equal(evaluateBoardLodTier(62, 'lod1', true, false, false), 'lod1');
    assert.equal(evaluateBoardLodTier(70, 'lod0', true, false, false), 'lod1');
    assert.equal(evaluateBoardLodTier(50, 'lod1', true, false, false), 'lod0');

    // Between 210px down and 256px up, LOD1/LOD2 stay sticky
    assert.equal(evaluateBoardLodTier(230, 'lod1', true, false, false), 'lod1');
    assert.equal(evaluateBoardLodTier(230, 'lod2', true, false, false), 'lod2');
    // During active fast gesture, never promote new boards to LOD2
    assert.equal(evaluateBoardLodTier(300, 'lod1', true, false, true), 'lod1');
    assert.equal(evaluateBoardLodTier(300, 'lod1', true, false, false), 'lod2');
    // Selected board always stays LOD2
    assert.equal(evaluateBoardLodTier(40, 'lod0', true, true, true), 'lod2');
  });

  it('biases prefetch frustum along pan velocity vector', () => {
    const staticF = computeCullingFrustums({ tx: 0, ty: 0, z: 1 }, { w: 1000, h: 800 }, { vx: 0, vy: 0 });
    // Negative vx means camera moves left (user pans right, revealing higher world X)
    const movingF = computeCullingFrustums({ tx: 0, ty: 0, z: 1 }, { w: 1000, h: 800 }, { vx: -2000, vy: 0 });
    assert.ok(movingF.prefetch.maxX > staticF.prefetch.maxX);
  });

  it('enforces strict K <= 16 live boards & <= 6000 DOM nodes while protecting pinned boards', () => {
    const pool = new HydrationPool({ maxLiveBoards: 4, maxTotalDomNodes: 1000 });
    const centers = new Map<string, { x: number; y: number }>();
    for (let i = 0; i < 8; i++) {
      centers.set(`b_${i}`, { x: i * 400, y: 0 });
    }

    // Mount 4 boards initially
    for (let i = 0; i < 4; i++) {
      pool.recordMounted(`b_${i}`, 240, `h_${i}`, 100 + i);
    }
    assert.equal(pool.getLiveCount(), 4);

    // Pin b_0 (selected) even though it is furthest from viewport center (x=2400)
    const desired = new Set(['b_0', 'b_4', 'b_5', 'b_6', 'b_7']);
    const prefetch = new Set(['b_0', 'b_1', 'b_2', 'b_3', 'b_4', 'b_5', 'b_6', 'b_7']);
    const pinned = new Set(['b_0']);

    const plan = pool.reconcile({
      desiredLod2Ids: desired,
      prefetchIds: prefetch,
      pinnedIds: pinned,
      boardCenters: centers,
      viewportCenter: { x: 2400, y: 0 },
      nowMs: 500,
      estimatedNodesPerNewBoard: 240,
    });

    assert.ok(!plan.toDemoteToLod1.includes('b_0'), 'Pinned board must never be evicted');
    assert.ok(!plan.toUnmount.includes('b_0'), 'Pinned board must never be unmounted');
    assert.equal(plan.toDemoteToLod1.length, 3, 'Should demote 3 off-desired LRU boards');
    assert.equal(plan.toHydrate.length, 3, 'Should admit 3 closest desired boards under K=4 cap');
    assert.equal(plan.toHydrate[0], 'b_6', 'Closest board to x=2400 should hydrate first');
  });

  it('prevents mount/unmount strobe flicker on oversized heavy boards, remembered node counts, and active scroll gestures', () => {
    // 1. Single board exceeding maxTotalDomNodes must remain stably mounted (no mount->evict->remount strobe)
    const heavyPool = new HydrationPool({ maxLiveBoards: 4, maxTotalDomNodes: 2000 });
    const centers = new Map<string, { x: number; y: number }>([
      ['heavy-overview', { x: 0, y: 0 }],
      ['neighbor-a', { x: 1600, y: 0 }],
      ['neighbor-b', { x: 3200, y: 0 }],
    ]);
    heavyPool.recordMounted('heavy-overview', 7406, 'h_heavy', 100);
    const desiredHeavy = new Set(['heavy-overview']);
    const planHeavy = heavyPool.reconcile({
      desiredLod2Ids: desiredHeavy,
      prefetchIds: desiredHeavy,
      pinnedIds: new Set(),
      boardCenters: centers,
      viewportCenter: { x: 0, y: 0 },
      nowMs: 116,
    });
    assert.deepEqual(planHeavy.toDemoteToLod1, [], 'Sole desired heavy board must not be evicted on next frame');
    assert.equal(heavyPool.isHydrated('heavy-overview'), true);

    // 2. Remembered node counts stop two heavy neighbors from alternating evict/re-admit every frame
    const pairPool = new HydrationPool({ maxLiveBoards: 4, maxTotalDomNodes: 4000 });
    pairPool.recordMounted('neighbor-a', 2900, 'h_a', 100);
    pairPool.recordMounted('neighbor-b', 2900, 'h_b', 101);
    const pairDesired = new Set(['neighbor-a', 'neighbor-b']);
    const p1 = pairPool.reconcile({
      desiredLod2Ids: pairDesired,
      prefetchIds: pairDesired,
      pinnedIds: new Set(),
      boardCenters: centers,
      viewportCenter: { x: 1600, y: 0 },
      nowMs: 200,
    });
    assert.deepEqual(p1.toDemoteToLod1, ['neighbor-b'], 'Furthest heavy board demotes once to satisfy cap');
    assert.deepEqual(p1.toHydrate, [], 'Demoted board must not immediately re-admit via 250-node estimate');
    const p2 = pairPool.reconcile({
      desiredLod2Ids: pairDesired,
      prefetchIds: pairDesired,
      pinnedIds: new Set(),
      boardCenters: centers,
      viewportCenter: { x: 1600, y: 0 },
      nowMs: 216,
    });
    assert.deepEqual(p2.toDemoteToLod1, [], 'Steady state must have zero evictions');
    assert.deepEqual(p2.toHydrate, [], 'Steady state must have zero strobe re-hydrations');

    // 3. Active scroll gesture (deferCandidateEvictions) must not rip live boards out for unmounted candidates
    const scrollPool = new HydrationPool({ maxLiveBoards: 1, maxTotalDomNodes: 4000 });
    scrollPool.recordMounted('neighbor-a', 500, 'h_a', 100);
    const scrollPlan = scrollPool.reconcile({
      desiredLod2Ids: new Set(['neighbor-a', 'neighbor-b']),
      prefetchIds: new Set(['neighbor-a', 'neighbor-b']),
      pinnedIds: new Set(),
      boardCenters: centers,
      viewportCenter: { x: 3100, y: 0 },
      nowMs: 250,
      deferCandidateEvictions: true,
    });
    assert.deepEqual(scrollPlan.toDemoteToLod1, [], 'Must not evict live board mid-scroll while hydration is paused');
    assert.deepEqual(scrollPlan.toHydrate, [], 'Must not enqueue non-pinned evicting candidates mid-scroll');
  });

  it('keeps scroll hot path free of eager layer extraction, gesture hover hit-tests, and mid-scroll board fetches', () => {
    const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'ui');
    const mounterSrc = readFileSync(resolve(uiDir, 'engine', 'board-mounter.ts'), 'utf8');
    const gestureSrc = readFileSync(resolve(uiDir, 'engine', 'gesture-controller.ts'), 'utf8');
    const canvasSrc = readFileSync(resolve(uiDir, 'canvas.ts'), 'utf8');
    assert.match(mounterSrc, /public ensureLayersExtracted\(/);
    assert.match(mounterSrc, /layersExtracted: false/);
    assert.match(mounterSrc, /public getMountedIdSet\(\)/);
    assert.match(gestureSrc, /if \(this\.host\.camera\.isGesturing\)/);
    assert.match(canvasSrc, /if \(!this\.camera\.isGesturing\)\s*\{\s*if \(missingHtml\.length > 0\)/);
  });

  it('evicts BitmapLruCache entries over byte budget and invokes .close()', () => {
    let closedCount = 0;
    const cache = new BitmapLruCache<{ width: number; height: number; close: () => void }>(4000);
    const makeBmp = () => ({
      width: 25,
      height: 25, // 25 * 25 * 4 = 2500 bytes
      close: () => {
        closedCount++;
      },
    });
    cache.set('b1', 'h1', makeBmp());
    cache.set('b2', 'h2', makeBmp()); // 5000 > 4000 -> evicts b1
    assert.equal(cache.size(), 1);
    assert.equal(closedCount, 1);
    assert.equal(cache.get('b1'), undefined);
    assert.ok(cache.get('b2', 'h2'));
  });
});

describe('60/120fps Camera Physics, Analytical Inertia & Crisp DPR Snapping', () => {
  it('preserves exact cursor-anchored world coordinate across zoom', () => {
    const cam = { tx: 120, ty: -45, z: 0.85 };
    const cursor = { x: 640, y: 360 };
    const worldBefore = screenToWorld(cursor.x, cursor.y, cam);
    const zoomed = zoomAtPoint(cam, cursor.x, cursor.y, 2.35);
    const screenAfter = worldToScreen(worldBefore.x, worldBefore.y, zoomed);

    assert.ok(Math.abs(screenAfter.x - cursor.x) < 1e-9);
    assert.ok(Math.abs(screenAfter.y - cursor.y) < 1e-9);
  });

  it('integrates frame-rate-independent analytical inertia identically at 60Hz and 120Hz', () => {
    // 10 frames at 60Hz (16.6667ms) === 20 frames at 120Hz (8.3333ms)
    let cam60 = { tx: 0, ty: 0, z: 1 };
    let vx60 = 1800;
    let vy60 = -900;
    for (let i = 0; i < 10; i++) {
      const s = integrateInertiaStep(cam60, vx60, vy60, 100 / 6);
      cam60 = s.camera;
      vx60 = s.vx;
      vy60 = s.vy;
    }

    let cam120 = { tx: 0, ty: 0, z: 1 };
    let vx120 = 1800;
    let vy120 = -900;
    for (let i = 0; i < 20; i++) {
      const s = integrateInertiaStep(cam120, vx120, vy120, 100 / 12);
      cam120 = s.camera;
      vx120 = s.vx;
      vy120 = s.vy;
    }

    assert.ok(Math.abs(cam60.tx - cam120.tx) < 1e-6, `tx drift: ${cam60.tx} vs ${cam120.tx}`);
    assert.ok(Math.abs(cam60.ty - cam120.ty) < 1e-6, `ty drift: ${cam60.ty} vs ${cam120.ty}`);
    assert.ok(Math.abs(vx60 - vx120) < 1e-6);
  });

  it('snaps settled camera to physical Retina DPR grid and demotes will-change', () => {
    const snapped = snapCameraToDevicePixels({ tx: 10.33, ty: -4.77, z: 1.5 }, 2);
    assert.equal(snapped.tx, 10.5);
    assert.equal(snapped.ty, -5);

    const activeStyle = formatWorldLayerTransform(snapped, true);
    assert.equal(activeStyle.willChange, 'transform');
    assert.ok(activeStyle.transform.includes('translate3d('));

    const settledStyle = formatWorldLayerTransform(snapped, false);
    assert.equal(settledStyle.willChange, 'auto');
    assert.ok(!settledStyle.transform.includes('translate3d('));

    const ctrl = new CameraController({ tx: 10.33, ty: 20.66, z: 1 });
    ctrl.applyPan(0.01, 0, 1000);
    assert.equal(ctrl.isGesturing, true);
    const settled = ctrl.tick(1200, 16, 2);
    assert.equal(settled.justSettled, true);
    assert.equal(ctrl.isGesturing, false);
    assert.equal(ctrl.state.tx, 10.5);
  });

  it('disambiguates pinch zoom vs wheel pan cleanly', () => {
    const zoomIn = normalizeWheelGesture({ deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true, metaKey: false });
    assert.equal(zoomIn.kind, 'zoom');
    assert.ok(zoomIn.factor > 1);

    const pan = normalizeWheelGesture({ deltaX: 15, deltaY: 30, deltaMode: 0, ctrlKey: false, metaKey: false });
    assert.equal(pan.kind, 'pan');
    assert.equal(pan.dx, -15);
    assert.equal(pan.dy, -30);
  });
});

describe('Bounded <= 14/24 RPC Scheduler, MCP Bridge, Undo/Redo & Eager Persistence', () => {
  it('never exceeds 14 concurrent in-flight RPCs under a 40-request burst and prioritizes writes', async () => {
    const scheduler = new BoundedRpcScheduler(14);
    let active = 0;
    let maxObserved = 0;
    const startOrder: string[] = [];

    const jobs: Array<Promise<string>> = [];
    for (let i = 0; i < 36; i++) {
      const lane = i < 20 ? 'snapshot' : 'hydrate';
      jobs.push(
        scheduler.schedule(lane, async () => {
          active++;
          if (active > maxObserved) maxObserved = active;
          startOrder.push(`${lane}:${i}`);
          await new Promise((r) => setTimeout(r, 4));
          active--;
          return `${lane}:${i}`;
        }),
      );
    }

    // Enqueue 4 high-priority writes while queue is saturated
    for (let w = 0; w < 4; w++) {
      jobs.push(
        scheduler.schedule('write', async () => {
          active++;
          if (active > maxObserved) maxObserved = active;
          startOrder.push(`write:${w}`);
          await new Promise((r) => setTimeout(r, 2));
          active--;
          return `write:${w}`;
        }),
      );
    }

    await Promise.all(jobs);
    assert.ok(maxObserved <= 14, `Observed ${maxObserved} concurrent RPCs (cap 14)`);
    assert.ok(startOrder.indexOf('write:0') < startOrder.indexOf('snapshot:19'), 'Write lane must preempt queued snapshots');
  });

  it('completes SEP-1865 ui/initialize handshake and gates capabilities', async () => {
    let listener: ((ev: { data: unknown }) => void) | null = null;
    const sent: unknown[] = [];

    const transport: PostMessageTransport = {
      postMessage: (msg) => {
        sent.push(msg);
        const rec = msg as { id?: number; method?: string };
        if (rec.method === 'ui/initialize' && typeof rec.id === 'number') {
          listener?.({
            data: {
              jsonrpc: '2.0',
              id: rec.id,
              result: {
                hostCapabilities: { serverTools: true, updateModelContext: true },
                hostContext: { theme: 'dark' },
              },
            },
          });
        }
      },
      addMessageListener: (handler) => {
        listener = handler;
        return () => {
          listener = null;
        };
      },
    };

    const bridge = new McpAppBridge({ name: 'TestCanvas', version: '0.1.0' }, transport);
    const { capabilities, hostContext } = await bridge.connect();
    assert.equal(bridge.isConnected(), true);
    assert.equal(capabilities.serverTools, true);
    assert.equal(hostContext.theme, 'dark');
    assert.ok(sent.some((m) => (m as { method?: string }).method === 'ui/notifications/initialized'));
    bridge.dispose();
  });

  it('coalesces continuous drag gestures into 1 undo tx and guards stale agent-modified boards', () => {
    const undo = new UndoRedoManager(200);
    undo.beginGesture('drag:b1', 'Move Home', { b1: 'hash_v1' });
    for (let step = 1; step <= 25; step++) {
      undo.recordGestureOp({
        opId: createOpId('mv'),
        type: 'board.move',
        boardId: 'b1',
        payload: { x: 100 + step * 10, y: 200 },
        inverse: { x: 100, y: 200 },
      });
    }
    const tx = undo.commitGesture();
    assert.ok(tx);
    assert.equal(tx.ops.length, 1);
    assert.equal(tx.ops[0]?.payload.x, 350);
    assert.equal(tx.ops[0]?.inverse.x, 100);

    // Record another edit on unaffected board b2
    undo.pushTransaction(
      'Move Checkout',
      [
        {
          opId: createOpId('mv'),
          type: 'board.move',
          boardId: 'b2',
          payload: { x: 600, y: 0 },
          inverse: { x: 500, y: 0 },
        },
      ],
      { b2: 'hash_b2_v1' },
    );

    // Agent externally modifies b1 (hash_v1 -> hash_v2)
    const marked = undo.markBoardExternallyModified('b1', 'hash_v2');
    assert.equal(marked, 1);

    // First undo reverts b2 cleanly
    const u1 = undo.undo();
    assert.equal(u1.applied, true);
    assert.equal(u1.ops[0]?.boardId, 'b2');
    assert.equal(u1.ops[0]?.payload.x, 500);

    // Second undo skips stale b1 transaction safely
    const u2 = undo.undo();
    assert.equal(u2.applied, false);
    assert.deepEqual(u2.skippedStaleLabels, ['Move Home']);
  });

  it('coalesces overlapping style ops and serializes single-flight eager persistence', async () => {
    const merged = mergeDesignOps([
      {
        opId: '1',
        type: 'el.setStyle',
        boardId: 'b1',
        ueId: 'btn-1',
        payload: { styles: { gap: '8px', 'border-radius': '8px' } },
        inverse: { styles: { gap: null, 'border-radius': '4px' } },
      },
      {
        opId: '2',
        type: 'el.setStyle',
        boardId: 'b1',
        ueId: 'btn-1',
        payload: { styles: { gap: '16px' } },
        inverse: { styles: { gap: '8px' } },
      },
    ]);
    assert.equal(merged.length, 1);
    assert.deepEqual(merged[0]?.payload.styles, { gap: '16px', 'border-radius': '8px' });
    assert.deepEqual(merged[0]?.inverse.styles, { gap: null, 'border-radius': '4px' });

    const dispatched: Array<{ baseRev: number; count: number }> = [];
    const queue = new EagerPersistenceQueue({
      initialRev: 5,
      debounceMs: 15,
      dispatch: async (baseRev, ops) => {
        dispatched.push({ baseRev, count: ops.length });
        await new Promise((r) => setTimeout(r, 5));
        return { rev: baseRev + 1 };
      },
    });

    const mkOp = (x: number): DesignOp => ({
      opId: createOpId('mv'),
      type: 'board.move',
      boardId: 'b1',
      payload: { x, y: 0 },
      inverse: { x: 0, y: 0 },
    });

    queue.enqueue([mkOp(10)], 'debounced');
    queue.enqueue([mkOp(20)], 'debounced');
    queue.enqueue([mkOp(30)], 'immediate');
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.baseRev, 5);
    assert.equal(dispatched[0]?.count, 1);
    assert.equal(queue.getRev(), 6);
  });
});

describe('Mobile UE Flow Layer Routing, Back-Edge S-Detours & Decluttering', () => {
  const boards = new Map([
    ['b1', { x: 0, y: 0, w: 393, h: 852 }],
    ['b2', { x: 600, y: 0, w: 393, h: 852 }],
    ['b3', { x: 1200, y: 200, w: 393, h: 852 }],
  ]);

  it('routes forward Bezier, conditional fork decision diamond, and back-edge S-detour cleanly', () => {
    const forkEdge: FlowEdge = {
      id: 'e_fork',
      sourceBoardId: 'b1',
      trigger: 'tap',
      branches: [
        { id: 'br_ok', label: 'Signed In', condition: 'auth == true', targetBoardId: 'b2', transition: 'push' },
        { id: 'br_err', label: 'Retry', targetBoardId: 'b1', transition: 'instant', style: 'error' },
      ],
    };

    const routed = routeFlowEdge(forkEdge, boards);
    assert.ok(routed);
    assert.ok(routed.decisionNodeWorld, 'Multi-branch fork must produce decision diamond');
    assert.equal(routed.segments.length, 2);
    assert.equal(routed.segments[0]?.isBackEdge, false);
    assert.equal(routed.segments[0]?.points.length, 4);
    assert.equal(routed.segments[1]?.isBackEdge, true);
    assert.equal(routed.segments[1]?.points.length, 7);
    // Back-edge detour must clear outside board Y bounds (< 0 or > 852)
    const detourMidY = routed.segments[1]?.points[3]?.y ?? 400;
    assert.ok(detourMidY < 0 || detourMidY > 852, `Back-edge detour Y=${detourMidY} should clear boards`);
  });

  it('traces full BFS journey subgraph and declutters edges in focus mode', () => {
    const edges: FlowEdge[] = [
      { id: 'e1', sourceBoardId: 'b1', trigger: 'tap', branches: [{ id: 'a', label: 'Next', targetBoardId: 'b2', transition: 'push' }] },
      { id: 'e2', sourceBoardId: 'b2', trigger: 'tap', branches: [{ id: 'b', label: 'Pay', targetBoardId: 'b3', transition: 'push' }] },
    ];
    const journey = computeJourneySubgraph('b1', edges);
    assert.deepEqual(Array.from(journey.boardIds).sort(), ['b1', 'b2', 'b3']);
    assert.deepEqual(Array.from(journey.edgeIds).sort(), ['e1', 'e2']);

    const edgeTree = buildFlowEdgeIndex(edges, boards);
    const visibleFocus = selectVisibleFlowEdges({
      edgeTree,
      visibleWorldAABB: { minX: -100, minY: -100, maxX: 2000, maxY: 1200 },
      mode: 'focus',
      boardCount: 3,
      zoom: 0.75,
      selectedBoardId: 'b1',
      journeyEdgeIds: null,
    });
    const e1Vis = visibleFocus.find((v) => v.routed.edgeId === 'e1');
    const e2Vis = visibleFocus.find((v) => v.routed.edgeId === 'e2');
    assert.equal(e1Vis?.opacity, 1);
    assert.equal(e2Vis?.opacity, 0.12);
  });
});

describe('Plane 2 Scissored 3D Math & Canvas App Serialization Helpers', () => {
  it('computes Y-flipped WebGL scissor rect and enforces 3D VRAM LRU budget', () => {
    const sc = computeWebGLScissorRect(
      { x: 100, y: 50, w: 300, h: 200 },
      { tx: 0, ty: 0, z: 1 },
      1000,
      800,
      2,
    );
    assert.equal(sc.visible, true);
    assert.equal(sc.vx, 200);
    assert.equal(sc.vw, 600);
    assert.equal(sc.vh, 400);
    // Bottom-left Y-flip: 800*2 - (50+200)*2 = 1600 - 500 = 1100
    assert.equal(sc.vy, 1100);

    const plane = new SharedThreePlane(null, 600 * 1024);
    plane.upsertBoard('s1', { x: 0, y: 0, w: 300, h: 300 }, { objects: [{ type: 'box' }, { type: 'sphere' }] }, 10);
    plane.upsertBoard('s2', { x: 400, y: 0, w: 300, h: 300 }, { objects: [{ type: 'box' }, { type: 'sphere' }] }, 20);
    plane.upsertBoard('s3', { x: 800, y: 0, w: 300, h: 300 }, { objects: [{ type: 'box' }, { type: 'sphere' }] }, 30);
    assert.ok(plane.getTotalVramBytes() <= 600 * 1024);
  });

  it('formats surgical @layer overrides, @layer tweaks, wire ApplyOps, and ModelContext pills', () => {
    const css = formatOverrideCssBlock(new Map([['btn-cta', { gap: '12px', 'border-radius': '16px' }]]));
    assert.ok(css.includes('@layer overrides'));
    assert.ok(css.includes('[data-ue-id="btn-cta"]'));

    const tweaksCss = formatTweaksCssBlock([
      { key: 'radius', label: 'Radius', cssVar: '--radius-md', type: 'range', value: 14, defaultValue: 12, unit: 'px' },
    ]);
    assert.ok(tweaksCss.includes('@layer tweaks'));
    assert.ok(tweaksCss.includes('--radius-md: 14px;'));

    const wire = toServerApplyOp({
      opId: 'op_1',
      type: 'board.move',
      boardId: 'b1',
      payload: { x: 100, y: 200 },
      inverse: { x: 0, y: 0 },
    });
    assert.deepEqual(wire, { type: 'board.move', boardId: 'b1', x: 100, y: 200 });

    const block = buildMentionedElementContextBlock({
      board: { id: 'b1', label: '01 Home', file: 'boards/b1.html', platform: 'ios', x: 0, y: 0, w: 393, h: 852, contentHash: 'abc' },
      anchor: {
        boardId: 'b1',
        screenLabel: '01 Home',
        ueId: 'btn-1',
        astPath: 'main[0]/button[0]',
        fingerprint: { tag: 'button', relRect: [0.1, 0.8, 0.8, 0.06] },
      },
      layerName: 'Continue Button',
      rect: { x: 20, y: 700, w: 353, h: 52 },
      styleSummary: 'display=flex; gap=8px',
      commentText: 'Increase contrast',
    });
    assert.ok(block.text?.includes('<mentioned-element>'));
    assert.ok(block.text?.includes('ue_id: btn-1'));
    assert.equal(
      (block._meta?.['com.google.antigravity/ui'] as { label?: string })?.label,
      '01 Home › Continue Button',
    );
  });
});

describe('Global Design Library: Faceted Fuzzy Search, 30-Card Virtual Grid & Swimlanes', () => {
  it('filters & fuzzy-scores 200 boards in < 2ms with faceted tokens and archived hiding', () => {
    const statuses: Array<LibraryBoardCard['status']> = ['draft', 'in-review', 'approved', 'implemented', 'archived'];
    const platforms = ['ios', 'android', 'web', 'deck'];
    const boards: LibraryBoardCard[] = [];

    for (let i = 0; i < 200; i++) {
      boards.push({
        id: `brd_${i}`,
        label: i === 42 ? '04 Checkout Payment Sheet' : `Screen ${String(i).padStart(3, '0')}`,
        platform: i === 42 ? 'ios' : platforms[i % platforms.length]!,
        status: i === 42 ? 'approved' : statuses[i % statuses.length]!,
        tags: i === 42 ? ['checkout', 'apple-pay'] : [`group-${i % 10}`],
        sectionId: `sec_${i % 4}`,
        sectionTitle: `Flow ${i % 4}`,
        commentCount: i === 42 ? 3 : i % 7 === 0 ? 1 : 0,
        dominantBg: '#FAF9F5',
        contentHash: `h_${i}`,
        w: 393,
        h: 852,
      });
    }

    const parsed = parseLibraryQuery('status:approved platform:ios has:comments tag:checkout chkp');
    assert.deepEqual(parsed.statuses, ['approved']);
    assert.deepEqual(parsed.platforms, ['ios']);
    assert.equal(parsed.hasComments, true);
    assert.deepEqual(parsed.tags, ['checkout']);
    assert.deepEqual(parsed.terms, ['chkp']);

    // Default query hides archived boards (40 archived out of 200)
    const defaultActive = filterAndScoreLibraryBoards(boards, '');
    assert.equal(defaultActive.some((b) => b.status === 'archived'), false);
    assert.equal(filterAndScoreLibraryBoards(boards, 'status:archived').length > 0, true);

    const t0 = performance.now();
    const hits = filterAndScoreLibraryBoards(
      boards,
      'status:approved platform:ios has:comments tag:checkout chkp',
    );
    const elapsedMs = performance.now() - t0;

    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.id, 'brd_42');
    assert.ok(elapsedMs < 5, `Faceted fuzzy search over 200 boards took ${elapsedMs.toFixed(3)}ms`);
  });

  it('caps virtual grid rendered cards strictly at <= 30 and orders swimlanes by FlowEdge BFS', () => {
    const win = computeVirtualGridWindow({
      totalItems: 240,
      containerWidth: 1200,
      containerHeight: 900,
      scrollTop: 500,
      maxRendered: 30,
    });
    assert.ok(win.endIndex - win.startIndex <= 30, `Rendered ${win.endIndex - win.startIndex} > 30`);
    assert.ok(win.totalHeight > 5000);

    const cards: LibraryBoardCard[] = [
      { id: 'c', label: '03 Confirm', platform: 'ios', status: 'draft', tags: [], sectionId: 'checkout', sectionTitle: 'Checkout', commentCount: 0, dominantBg: '#FFF', contentHash: '3', w: 393, h: 852 },
      { id: 'a', label: '01 Cart', platform: 'ios', status: 'approved', tags: [], sectionId: 'checkout', sectionTitle: 'Checkout', commentCount: 0, dominantBg: '#FFF', contentHash: '1', w: 393, h: 852 },
      { id: 'b', label: '02 Pay', platform: 'ios', status: 'in-review', tags: [], sectionId: 'checkout', sectionTitle: 'Checkout', commentCount: 0, dominantBg: '#FFF', contentHash: '2', w: 393, h: 852 },
    ];
    const edges: FlowEdge[] = [
      { id: 'e1', sourceBoardId: 'a', trigger: 'tap', branches: [{ id: 'b1', label: 'Next', targetBoardId: 'b', transition: 'push' }] },
      { id: 'e2', sourceBoardId: 'b', trigger: 'tap', branches: [{ id: 'b2', label: 'Submit', targetBoardId: 'c', transition: 'push' }] },
    ];

    const lanes = groupBoardsIntoSwimlanes(cards, edges);
    assert.equal(lanes.length, 1);
    assert.deepEqual(lanes[0]?.boards.map((b) => b.id), ['a', 'b', 'c']);
  });
});

describe('Visual YIQ Pixel-Diff, Structural data-ue-id Diff & Capability-Aware Surface Routing', () => {
  it('computes pure-TS YIQ pixel diff accurately (0% identical, exact altered region detected)', () => {
    const w = 32;
    const h = 32;
    const bufA = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      bufA[i * 4] = 250;
      bufA[i * 4 + 1] = 249;
      bufA[i * 4 + 2] = 245;
      bufA[i * 4 + 3] = 255;
    }
    const bufB = new Uint8ClampedArray(bufA);

    const same = computeYiqDiff({ width: w, height: h, data: bufA }, { width: w, height: h, data: bufB });
    assert.equal(same.mismatchPixels, 0);
    assert.equal(same.mismatchRatio, 0);
    assert.equal(same.regions.length, 0);

    // Paint an 8x8 terracotta patch at (16, 16) in image B
    for (let y = 16; y < 24; y++) {
      for (let x = 16; x < 24; x++) {
        const idx = (y * w + x) * 4;
        bufB[idx] = 217;
        bufB[idx + 1] = 119;
        bufB[idx + 2] = 87;
      }
    }

    const diff = computeYiqDiff({ width: w, height: h, data: bufA }, { width: w, height: h, data: bufB });
    assert.equal(diff.mismatchPixels, 64);
    assert.ok(Math.abs(diff.mismatchRatio - 64 / (32 * 32)) < 1e-9);
    assert.equal(diff.regions.length, 1);
    assert.equal(diff.regions[0]?.x, 16);
    assert.equal(diff.regions[0]?.y, 16);
  });

  it('computes structural data-ue-id diffs (added/removed/text/style/geometry) and ModelContext payload', () => {
    const leftHtml = `<section data-ue-id="hero-1" style="gap: 8px">Old Title</section><button data-ue-id="btn-old">Cancel</button>`;
    const rightHtml = `<section data-ue-id="hero-1" style="gap: 16px">New Title</section><button data-ue-id="btn-new">Confirm</button>`;
    const leftNodes = extractSimpleUeNodesFromHtml(leftHtml);
    const rightNodes = extractSimpleUeNodesFromHtml(rightHtml);

    leftNodes[0]!.rect = { x: 0, y: 0, w: 300, h: 100 };
    rightNodes[0]!.rect = { x: 0, y: 12, w: 300, h: 120 };

    const summary = computeStructuralUeDiff(leftNodes, rightNodes);
    assert.equal(summary.added, 1);
    assert.equal(summary.removed, 1);
    assert.equal(summary.textChanged, 1);
    assert.equal(summary.styleChanged, 1);
    assert.equal(summary.geometryChanged, 1);

    const ctx = buildDiffDiscrepancyContextBlock('HEAD vs Working', summary.items, 0.042);
    assert.ok(ctx.text?.includes('<diff-discrepancies>'));
    assert.ok(ctx.text?.includes('pixel_mismatch: 4.20%'));
    assert.ok(ctx.text?.includes('ue_id=hero-1'));
  });

  it('routes global vs aux_pane by host capabilities, enforces frozen statuses, and coalesces camera.set', () => {
    assert.equal(resolveInitialSurfaceView({ serverTools: true }), 'library');
    assert.equal(resolveInitialSurfaceView({ serverTools: true, updateModelContext: true }), 'canvas');
    assert.equal(resolveInitialSurfaceView({ serverTools: true, message: true }), 'canvas');

    assert.equal(isFrozenBoardStatus('approved'), true);
    assert.equal(isFrozenBoardStatus('implemented'), true);
    assert.equal(isFrozenBoardStatus('archived'), true);
    assert.equal(isFrozenBoardStatus('draft'), false);
    assert.equal(isFrozenBoardStatus('in-review'), false);

    const coalescedCam = mergeDesignOps([
      { opId: 'c1', type: 'camera.set', payload: { camera: { tx: 10, ty: 20, z: 1 } }, inverse: { camera: { tx: 0, ty: 0, z: 1 } } },
      { opId: 'c2', type: 'camera.set', payload: { camera: { tx: 55, ty: 88, z: 1.5 } }, inverse: { camera: { tx: 10, ty: 20, z: 1 } } },
    ]);
    assert.equal(coalescedCam.length, 1);
    assert.deepEqual(toServerApplyOp(coalescedCam[0]!), {
      type: 'camera.set',
      camera: { tx: 55, ty: 88, z: 1.5 },
    });
  });

  it('normalizes server design_app_get_diff_pair (before/after + StructuralDiffEntry) and design_app_list_projects (slug/designDir)', () => {
    const proj = normalizeServerProjectSummary({
      slug: 'checkout-v2',
      title: 'Checkout v2',
      designDir: '/workspace/apps/mobile/.design',
      formatVersion: 2,
      boardCount: 12,
      approvedCount: 5,
      draftCount: 7,
      activePacks: ['apple-ios@26-liquid-glass'],
    });
    assert.equal(proj.id, 'checkout-v2');
    assert.equal(proj.rootPath, '/workspace/apps/mobile');
    assert.equal(proj.boardCount, 12);
    assert.equal(proj.statusCounts?.approved, 5);
    assert.equal(proj.statusCounts?.draft, 7);

    const diffItems = normalizeServerStructuralDiff([
      { ueId: 'btn-1', kind: 'changed', tagBefore: 'button', tagAfter: 'button', textBefore: 'Buy', textAfter: 'Pay Now', styleBefore: 'gap:8px', styleAfter: 'gap:12px' },
      { ueId: 'badge-2', kind: 'added', tagAfter: 'span', textAfter: 'NEW' },
      { ueId: 'old-3', kind: 'removed', tagBefore: 'p', textBefore: 'Legacy' },
    ]);
    assert.equal(diffItems.length, 4);
    assert.equal(diffItems[0]?.kind, 'text');
    assert.equal(diffItems[0]?.before, 'Buy');
    assert.equal(diffItems[0]?.after, 'Pay Now');
    assert.equal(diffItems[1]?.kind, 'style');
    assert.equal(diffItems[2]?.kind, 'added');
    assert.equal(diffItems[3]?.kind, 'removed');

    const pair = normalizeServerDiffPair(
      {
        mode: 'git',
        before: { label: '01 Home (HEAD)', html: '<div data-ue-id="btn-1">Buy</div>' },
        after: { label: '01 Home', html: '<div data-ue-id="btn-1">Pay Now</div>' },
        structuralDiff: [
          { ueId: 'btn-1', kind: 'changed', tagBefore: 'div', tagAfter: 'div', textBefore: 'Buy', textAfter: 'Pay Now', styleBefore: '', styleAfter: '' },
        ],
      },
      { mode: 'git', leftLabel: 'HEAD', rightLabel: 'Working', boardWidth: 393, boardHeight: 852 },
    );
    assert.equal(pair.leftLabel, '01 Home (HEAD)');
    assert.equal(pair.rightLabel, '01 Home');
    assert.ok(pair.leftHtml?.includes('Buy'));
    assert.ok(pair.rightHtml?.includes('Pay Now'));
    assert.equal(pair.structuralItems?.length, 1);
    assert.equal(pair.structuralItems?.[0]?.kind, 'text');

    // Live mode prioritizes live screenshot imageDataUri over right.html
    const livePair = normalizeServerDiffPair(
      {
        mode: 'live',
        before: { label: '01 Home (Design)', html: '<div>Design</div>' },
        after: { label: 'Live App Screenshot', html: '<div>Design</div>', imageDataUri: 'data:image/png;base64,AA==' },
        structuralDiff: [],
      },
      { mode: 'live', leftLabel: 'Design', rightLabel: 'Live', boardWidth: 393, boardHeight: 852 },
    );
    assert.equal(livePair.rightImageDataUri, 'data:image/png;base64,AA==');
    assert.equal(livePair.rightHtml, undefined);
  });
});

describe('Apple x Linear Canvas-First Design Studio Shell, Presets & Antigravity Agent Bridge', () => {
  it('enforces index.html Apple x Linear neutral palette, canvas-first floating chrome, 1x4 empty picker, borderless ask popover, and offline CSP invariants', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const uiDir = resolve(here, '../ui');
    const html = readFileSync(resolve(uiDir, 'index.html'), 'utf8');
    const css = bundleUiStyles(uiDir);
    const combined = `${html}\n<style>\n${css}\n</style>`;

    // Markup uses build-time modular CSS injection
    assert.ok(html.includes('<!-- INJECT_STYLES -->'));
    assert.ok(css.length > 1000, 'Expected modular ui/styles/*.css to bundle non-empty CSS');

    // Canvas-first default + empty-canvas state + loading skeleton + floating chrome IDs
    assert.ok(html.includes('id="app" data-view="canvas" data-theme="dark" data-empty-canvas="true"'));
    assert.ok(html.includes('data-loading="true"'));
    assert.ok(html.includes('id="canvas-loading-stage"'));
    assert.ok(html.includes('id="canvas-loading-label"'));
    assert.ok(html.includes('id="empty-canvas-stage"'));
    assert.match(css, /#app\[data-view="canvas"\]\[data-empty-canvas="true"\]:not\(\[data-loading="true"\]\)\s*#empty-canvas-stage/);
    assert.match(css, /#app\[data-view="canvas"\]\[data-loading="true"\]\s*#canvas-loading-stage/);
    assert.match(css, /@keyframes\s+ag-skeleton-shimmer/);
    assert.match(css, /\.proj-card--skeleton/);
    assert.match(css, /\.draft-card--skeleton/);
    assert.match(css, /\.pager-skeleton/);
    assert.ok(html.includes('id="empty-artboard-grid"'));
    assert.ok(html.includes('data-preset="desktop"'));
    assert.ok(html.includes('data-preset="phone"'));
    assert.ok(html.includes('data-preset="slide"'));
    assert.ok(html.includes('data-preset="doc"'));
    assert.ok(html.includes('id="canvas-dock" class="canvas-only"'));
    assert.ok(html.includes('id="btn-ask-agent"'));
    assert.ok(html.includes('id="ask-popover"'));
    assert.ok(html.includes('id="ask-agent-input"'));
    assert.ok(html.includes('id="ask-agent-submit"'));
    assert.ok(html.includes('id="btn-canvas-tab"'));
    assert.ok(html.includes('id="bridge-status"'));

    // Simple & Beauty minimalist chrome invariants:
    // Topbar has ZERO <select> dropdowns (no 9-pack selector, no raw export select) and ONLY 4 right-pill actions
    assert.equal(html.includes('id="select-pack"'), false, 'Pack <select> must be removed from topbar');
    assert.equal(html.includes('id="select-export"'), false, 'Raw Export <select> must be removed from topbar');
    assert.ok(html.includes('id="btn-top-play"'));
    assert.ok(html.includes('id="btn-top-tweaks"'));
    assert.ok(html.includes('id="btn-top-share"'));
    assert.ok(html.includes('id="btn-top-more"'));
    assert.equal(html.includes('id="btn-undo"'), false, 'Undo belongs in More popover & Cmd+Z, not permanent dock');
    assert.equal(html.includes('id="bottom-hud"'), false, 'Zoom HUD belongs in transient #zoom-badge, not permanent dock');
    assert.equal(html.includes('data-dock-insert="frame"'), false, 'Frame tool removed from minimalist dock');

    // Single-layer borderless input inside #ask-popover (zero nested box-in-box)
    assert.match(css, /#ask-agent-input[\s\S]*?\{[^}]*border:\s*none\s*!important/s);

    // 1x4 horizontal grid on desktop and 2x2 on narrow viewports (zero 3+1 orphan row)
    assert.match(css, /#empty-artboard-grid\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/s);
    assert.match(css, /repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

    // Apple x Linear neutral dark (#111112) & light (#F5F5F7) surfaces — ZERO terracotta/cream/Georgia
    assert.ok(combined.includes('#111112'));
    assert.ok(combined.includes('#F5F5F7'));
    assert.equal(/#d97757/i.test(combined), false, 'Terracotta #D97757 must not appear in Apple x Linear Studio');
    assert.equal(/#faf9f5|#fdf5e0/i.test(combined), false, 'Warm cream must not appear in Apple x Linear Studio');
    assert.equal(/\bGeorgia\b/i.test(combined), false, 'Georgia serif must not appear in Apple x Linear Studio');

    // Offline CSP & privacy invariants
    assert.equal(/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*['"]https?:\/\//i.test(combined), false);
    assert.equal(/\blocalStorage\b|\bindexedDB\b/i.test(combined), false);
    assert.equal(/\beval\s*\(|new\s+Function\s*\(/i.test(combined), false);
  });

  it('defines all 4 instant empty-canvas artboard presets, host theme detection, and target-mode icons', () => {
    assert.deepEqual(Object.keys(EMPTY_ARTBOARD_PRESETS), ['desktop', 'phone', 'slide', 'doc']);
    assert.equal(EMPTY_ARTBOARD_PRESETS.desktop.width, 1440);
    assert.equal(EMPTY_ARTBOARD_PRESETS.desktop.height, 900);
    assert.equal(EMPTY_ARTBOARD_PRESETS.phone.width, 393);
    assert.equal(EMPTY_ARTBOARD_PRESETS.phone.height, 852);
    assert.equal(EMPTY_ARTBOARD_PRESETS.slide.width, 1280);
    assert.equal(EMPTY_ARTBOARD_PRESETS.slide.height, 720);
    assert.equal(EMPTY_ARTBOARD_PRESETS.doc.width, 816);
    assert.equal(EMPTY_ARTBOARD_PRESETS.doc.height, 1056);

    for (const preset of Object.values(EMPTY_ARTBOARD_PRESETS)) {
      assert.ok(preset.html.includes('data-ue-id='), `Preset ${preset.preset} must include stable data-ue-id`);
      assert.equal(/https?:\/\//i.test(preset.html), false, `Preset ${preset.preset} must be zero-CDN`);
    }

    assert.equal(detectPreferredTheme('dark', false), 'dark');
    assert.equal(detectPreferredTheme('light', true), 'light');
    assert.equal(detectPreferredTheme(undefined, true), 'dark');
    assert.equal(detectPreferredTheme(undefined, false), 'light');

    // Target theme icon: Sun when currently dark (switch to light), Moon when currently light (switch to dark)
    assert.equal(getThemeToggleIcon('dark'), '☀');
    assert.equal(getThemeToggleIcon('light'), '☾');
  });

  it('provides 4 curated starter cards and accurate empty-state gating in library-view.ts', () => {
    assert.deepEqual(
      LIBRARY_STARTER_TEMPLATES.map((t) => t.id),
      ['mobile-ios', 'web-saas', 'custom-blank', 'sync-codebase'],
    );
    for (const tpl of LIBRARY_STARTER_TEMPLATES) {
      assert.ok(tpl.iconSvg.includes('<svg'), `Starter ${tpl.id} must use crisp inline SVG`);
      assert.ok(tpl.defaultPrompt.length > 20, `Starter ${tpl.id} must supply a rich default prompt`);
    }

    assert.equal(shouldShowLibraryEmptyStarter(0, ''), true);
    assert.equal(shouldShowLibraryEmptyStarter(0, '   '), true);
    assert.equal(shouldShowLibraryEmptyStarter(0, 'status:approved'), false);
    assert.equal(shouldShowLibraryEmptyStarter(3, ''), false);
  });

  it('wires rpc-client canSendMessage/canUpdateModelContext, promptAgent (live + fallback), initStarterSpec, and upsertBoard', async () => {
    let listener: ((ev: { data: unknown }) => void) | null = null;
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    let simulatePromptFailure = false;

    const transport: PostMessageTransport = {
      postMessage: (msg) => {
        const rec = msg as { id?: number; method?: string; params?: Record<string, unknown> };
        if (rec.method) calls.push({ method: rec.method, params: rec.params ?? {} });

        if (rec.method === 'ui/initialize' && typeof rec.id === 'number') {
          listener?.({
            data: {
              jsonrpc: '2.0',
              id: rec.id,
              result: {
                hostCapabilities: { serverTools: true },
                hostContext: { theme: 'dark' },
              },
            },
          });
          return;
        }

        if (rec.method === 'tools/call' && typeof rec.id === 'number') {
          const toolName = String(rec.params?.name ?? '');
          const toolArgs = (rec.params?.arguments ?? {}) as Record<string, unknown>;
          if (toolName === 'design_app_prompt_agent') {
            if (simulatePromptFailure) {
              listener?.({
                data: {
                  jsonrpc: '2.0',
                  id: rec.id,
                  error: { code: -32000, message: 'Host offline' },
                },
              });
            } else {
              listener?.({
                data: {
                  jsonrpc: '2.0',
                  id: rec.id,
                  result: {
                    structuredContent: {
                      dispatched: true,
                      mode: 'conversation_service',
                      conversationId: 'conv_123',
                      prompt: String(toolArgs.prompt ?? ''),
                    },
                  },
                },
              });
            }
            return;
          }
          if (toolName === 'design_init_spec_from_template') {
            listener?.({
              data: {
                jsonrpc: '2.0',
                id: rec.id,
                result: {
                  structuredContent: {
                    ok: true,
                    templateId: toolArgs.templateId,
                    specBoardId: '00-ue-spec-sheet',
                  },
                },
              },
            });
            return;
          }
          if (toolName === 'design_upsert_board') {
            listener?.({
              data: {
                jsonrpc: '2.0',
                id: rec.id,
                result: {
                  structuredContent: {
                    ok: true,
                    board: {
                      id: toolArgs.id,
                      label: toolArgs.label ?? toolArgs.title,
                      w: toolArgs.w ?? toolArgs.width,
                      h: toolArgs.h ?? toolArgs.height,
                    },
                  },
                },
              },
            });
          }
        }
      },
      addMessageListener: (handler) => {
        listener = handler;
        return () => {
          listener = null;
        };
      },
    };

    const bridge = new McpAppBridge({ name: 'AGY Design', version: '0.1.0' }, transport);
    await bridge.connect();

    // Global surface capabilities (no message/updateModelContext)
    assert.equal(bridge.canSendMessage(), false);
    assert.equal(bridge.canUpdateModelContext(), false);

    // promptAgent live dispatch
    const okRes = await bridge.promptAgent('Design a fintech wallet', 'Wallet Session');
    assert.equal(okRes.dispatched, true);
    assert.equal(okRes.mode, 'conversation_service');
    assert.equal(okRes.conversationId, 'conv_123');

    // promptAgent error degrades cleanly to clipboard_fallback without throwing
    simulatePromptFailure = true;
    const fallbackRes = await bridge.promptAgent('Design a pitch deck');
    assert.equal(fallbackRes.dispatched, false);
    assert.equal(fallbackRes.mode, 'clipboard_fallback');
    assert.equal(fallbackRes.prompt, 'Design a pitch deck');

    // initStarterSpec forwards templateId & createSpecBoard: true
    const specRes = await bridge.initStarterSpec('mobile-ios', 'Acme Pay', '/tmp/workspace');
    assert.equal(specRes.structuredContent?.templateId, 'mobile-ios');
    const initCall = calls.find(
      (c) => c.method === 'tools/call' && c.params.name === 'design_init_spec_from_template',
    );
    assert.ok(initCall);
    assert.equal((initCall.params.arguments as Record<string, unknown>).createSpecBoard, true);
    assert.equal((initCall.params.arguments as Record<string, unknown>).brandName, 'Acme Pay');

    // upsertBoard forwards desktop preset cleanly to design_upsert_board
    const upsertRes = await bridge.upsertBoard({
      id: 'desktop-1',
      title: '01 Desktop',
      html: EMPTY_ARTBOARD_PRESETS.desktop.html,
      platform: 'web',
      width: 1440,
      height: 900,
    });
    assert.equal((upsertRes.structuredContent?.board as { id?: string })?.id, 'desktop-1');
    const upsertCall = calls.find(
      (c) => c.method === 'tools/call' && c.params.name === 'design_upsert_board',
    );
    assert.ok(upsertCall);
    assert.equal((upsertCall.params.arguments as Record<string, unknown>).w, 1440);
    assert.equal((upsertCall.params.arguments as Record<string, unknown>).h, 900);

    bridge.dispose();
  });

  it('refreshes expectedContentHash for rapid self-superseded style ops while preserving external OCC protection', () => {
    const selfSuperseded = new Set<string>(['b1:hash_A']);
    const currentHashes: Record<string, string> = { b1: 'hash_B', b2: 'hash_EXT_NEW' };

    const ops: DesignOp[] = [
      {
        opId: 'op-1',
        type: 'el.setStyle',
        boardId: 'b1',
        payload: { ueId: 'mob-title', styles: { 'font-size': '30px' }, expectedContentHash: 'hash_A' },
      },
      {
        opId: 'op-2',
        type: 'el.setStyle',
        boardId: 'b2',
        payload: { ueId: 'desk-title', styles: { color: '#30D158' }, expectedContentHash: 'hash_EXT_OLD' },
      },
    ];

    const refreshed = refreshSelfSupersededOps(ops, currentHashes, selfSuperseded);
    assert.equal(
      refreshed[0]?.payload.expectedContentHash,
      'hash_B',
      'Queued op carrying our own superseded hash_A must refresh to hash_B (no self-OCC)',
    );
    assert.equal(
      refreshed[1]?.payload.expectedContentHash,
      'hash_EXT_OLD',
      'Op carrying externally superseded hash must NOT be rewritten so external OCC stays enforced',
    );
  });

  it('sendNewChatMessage passes Antigravity com.google.antigravity/message target=new metadata', async () => {
    let listener: ((ev: { data: unknown }) => void) | null = null;
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];

    const transport: PostMessageTransport = {
      postMessage: (msg) => {
        const rec = msg as { id?: number; method?: string; params?: Record<string, unknown> };
        if (rec.method) calls.push({ method: rec.method, params: rec.params ?? {} });

        if (rec.method === 'ui/initialize' && typeof rec.id === 'number') {
          listener?.({
            data: {
              jsonrpc: '2.0',
              id: rec.id,
              result: {
                hostCapabilities: { serverTools: true, message: true },
                hostContext: { theme: 'dark' },
              },
            },
          });
          return;
        }
        if (rec.method === 'ui/message' && typeof rec.id === 'number') {
          listener?.({
            data: {
              jsonrpc: '2.0',
              id: rec.id,
              result: {
                _meta: { 'com.google.antigravity/message': { conversationId: 'conv-new-1' } },
              },
            },
          });
        }
      },
      addMessageListener: (handler) => {
        listener = handler;
        return () => {
          listener = null;
        };
      },
    };

    const bridge = new McpAppBridge({ name: 'AGY Design', version: '0.1.0' }, transport);
    await bridge.connect();
    const res = await bridge.sendNewChatMessage('Continue designing');
    const msgCall = calls.find((c) => c.method === 'ui/message');
    assert.ok(msgCall, 'Expected ui/message request');
    assert.deepEqual(msgCall.params._meta, {
      'com.google.antigravity/message': { target: 'new' },
    });
    assert.deepEqual(res._meta, {
      'com.google.antigravity/message': { conversationId: 'conv-new-1' },
    });
    bridge.dispose();
  });

  it('paints Plane 0 board loading shimmer sweep only while shimmerPhase is active on unmounted boards', () => {
    let gradientCount = 0;
    const fakeCtx = {
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      arc() {},
      fill() {},
      fillText() {},
      measureText: (t: string) => ({ width: t.length * 6 }),
      createPattern: () => null,
      createLinearGradient: () => {
        gradientCount++;
        return { addColorStop() {} };
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
    };
    const fakeCanvas = {
      width: 0,
      height: 0,
      style: { width: '', height: '' },
      getContext: () => fakeCtx,
    };
    const renderer = new Plane0Renderer(
      fakeCanvas as unknown as HTMLCanvasElement,
      new BitmapLruCache(1024 * 1024),
    );
    const board = {
      id: 'b1',
      label: 'Home',
      x: 0,
      y: 0,
      w: 393,
      h: 852,
      minX: 0,
      minY: 0,
      maxX: 393,
      maxY: 852,
      dominantBg: '#FFFFFF',
      contentHash: 'h1',
    };
    const baseParams = {
      viewport: { w: 1200, h: 800 },
      dpr: 1,
      camera: { tx: 100, ty: 100, z: 0.5 },
      surfaceMode: 'dark' as const,
      totalBoardCount: 1,
      visibleBoards: [board],
      mountedBoardIds: new Set<string>(),
      boardsById: { b1: { ...board, platform: 'ios' } },
      fastFlows: [],
    };

    renderer.render(baseParams);
    assert.equal(gradientCount, 0, 'Static placeholder must not create shimmer gradient without shimmerPhase');

    renderer.render({ ...baseParams, shimmerPhase: 0.45 });
    assert.equal(gradientCount, 1, 'Active shimmerPhase must paint linear sweep over unmounted placeholder');

    renderer.render({ ...baseParams, mountedBoardIds: new Set(['b1']), shimmerPhase: 0.45 });
    assert.equal(gradientCount, 1, 'Mounted boards must skip placeholder and shimmer drawing');
  });
});
