import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, RawUiNode } from '../src/drivers/types.ts';
import { pruneUiTree } from '../src/drivers/ui-tree.ts';
import { IDB_BRIDGE_PY } from '../src/drivers/ios-idb-scripts.ts';
import {
  compactTurnHistoryWithCheckpoint,
  isRetryableFastStreamError,
  shouldCompactAppendOnlyHistory,
} from '../src/skydive/fast-stream-runner.ts';
import {
  AxDiffTracker,
  formatAxNodeLine,
  resolveNodeTapPoint,
  snapTapCoordinateToAxTree,
} from '../src/skydive/ax-diff.ts';
import { DuplexWorkerPool } from '../src/skydive/duplex-webrtc.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import {
  createKeepAliveFastStreamFetch,
  hasConfiguredHttpProxy,
} from '../src/skydive/http-transport.ts';
import { UiTreeCache } from '../src/skydive/ui-tree-cache.ts';
import {
  buildSkyDiveFastLinePrompt,
  runFastStreamTurn,
  StreamLineCommandParser,
} from '../src/skydive/providers.ts';
import { sanitizeSkyDiveConfig, type CapturedFrame } from '../src/skydive/types.ts';

function makeNode(overrides: Partial<RawUiNode> & { role: string }): RawUiNode {
  return {
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x: 0.1, y: 0.2, width: 0.2, height: 0.08 },
    ...overrides,
  };
}

function makeFakeFrame(seq = 1, fill = 0x55): CapturedFrame {
  const bytes = Buffer.alloc(128, fill);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  return {
    seq,
    bytes,
    mimeType: 'image/jpeg',
    capturedAtMs: Date.now(),
    monotonicUs: BigInt(seq * 1000),
    diffRatio: 1,
  };
}

function makeMockDriver(overrides: Partial<MobileDriver> = {}): MobileDriver {
  let shotCount = 0;
  return {
    platform: 'ios',
    capabilities: {
      streamProxy: false,
      nativeGfxInfo: false,
      animationHitchesTrace: false,
      networkFaultInjection: false,
      permissionFaultInjection: false,
      memoryWarningInjection: false,
      appearanceToggle: false,
    },
    async listDevices() { return []; },
    async bootDevice() {
      return { id: 'sim-1', name: 'Sim', platform: 'ios', osVersion: '18.0', state: 'booted', isSimulator: true };
    },
    async getScreenSize() { return { width: 390, height: 844 }; },
    async appAction() { return { action: 'launch', target: 'com.example.app', detail: 'ok' }; },
    async isAppRunning() { return true; },
    async getRawUiTree() { return []; },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey() { return 'ok'; },
    async getRawLogs() { return ''; },
    async injectFault() { return { fault: 'reset_all', applied: true, supported: true, detail: 'ok' }; },
    async takeScreenshot() {},
    async previewJpeg() {
      shotCount += 1;
      const buf = Buffer.alloc(256, (shotCount * 41) & 0xff);
      buf[0] = 0xff;
      buf[1] = 0xd8;
      return buf;
    },
    ...overrides,
  };
}

function makeSseResponse(lines: string[]): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(enc.encode(line));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

test('a) Banner insertion at index 0 preserves stable @<4-hex> refs while naive index refs shift, and collisions get _1/_2 suffixes', () => {
  const baseNodes: RawUiNode[] = [
    makeNode({ role: 'Button', testId: 'btn-submit', label: 'Submit', bounds: { x: 0.1, y: 0.3, width: 0.3, height: 0.08 } }),
    makeNode({ role: 'Button', label: 'Cancel', bounds: { x: 0.5, y: 0.3, width: 0.3, height: 0.08 } }),
    makeNode({ role: 'Button', label: 'Help', bounds: { x: 0.1, y: 0.8, width: 0.2, height: 0.08 } }),
  ];

  const bannerNode = makeNode({
    role: 'StaticText',
    testId: 'toast-banner',
    label: 'Network reconnected',
    bounds: { x: 0.05, y: 0.02, width: 0.9, height: 0.05 },
  });

  // Naive index refs shift every element after index-0 insertion
  const naiveBefore = pruneUiTree(baseNodes, { platform: 'ios', deviceId: 'sim-1', treeVersion: 1 });
  const naiveAfter = pruneUiTree([bannerNode, ...baseNodes], { platform: 'ios', deviceId: 'sim-1', treeVersion: 2 });
  assert.equal(naiveBefore.nodes[0]!.ref, '@e1');
  assert.equal(naiveAfter.nodes[1]!.ref, '@e2', 'Naive index ref shifts when banner is inserted at index 0');

  // Stable fingerprint refs remain invariant
  const tracker = new AxDiffTracker();
  const kf = tracker.update(baseNodes, { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(kf.kind, 'keyframe');
  const submitRefBefore = kf.nodes.find((n) => n.testId === 'btn-submit')!.ref;
  const cancelRefBefore = kf.nodes.find((n) => n.label === 'Cancel')!.ref;
  const helpRefBefore = kf.nodes.find((n) => n.label === 'Help')!.ref;
  assert.match(submitRefBefore, /^@[0-9a-f]{4}$/);
  assert.match(cancelRefBefore, /^@[0-9a-f]{4}$/);
  assert.match(helpRefBefore, /^@[0-9a-f]{4}$/);

  const diff = tracker.update([bannerNode, ...baseNodes], { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(diff.kind, 'diff');
  assert.equal(diff.nodes.find((n) => n.testId === 'btn-submit')!.ref, submitRefBefore);
  assert.equal(diff.nodes.find((n) => n.label === 'Cancel')!.ref, cancelRefBefore);
  assert.equal(diff.nodes.find((n) => n.label === 'Help')!.ref, helpRefBefore);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.modifiedCount, 0);
  assert.equal(diff.removedCount, 0);

  // Collision handling appends _1, _2 suffixes deterministically
  const dupNodes: RawUiNode[] = [
    makeNode({ role: 'Button', label: 'Add', bounds: { x: 0.05, y: 0.05, width: 0.1, height: 0.05 } }),
    makeNode({ role: 'Button', label: 'Add', bounds: { x: 0.06, y: 0.06, width: 0.1, height: 0.05 } }),
    makeNode({ role: 'Button', label: 'Add', bounds: { x: 0.07, y: 0.07, width: 0.1, height: 0.05 } }),
  ];
  const dupTracker = new AxDiffTracker();
  const dupRes = dupTracker.update(dupNodes, { platform: 'ios', deviceId: 'sim-1' });
  const baseRef = dupRes.nodes[0]!.ref;
  assert.match(baseRef, /^@[0-9a-f]{4}$/);
  assert.equal(dupRes.nodes[1]!.ref, `${baseRef}_1`);
  assert.equal(dupRes.nodes[2]!.ref, `${baseRef}_2`);
});

test('b) AxDiffTracker emits AX_KEYFRAME, compact AX_DIFF, >=35% screen-switch reset, >=6 consecutive-diff reset, and forceKeyframe reset', () => {
  const makeScreen = (prefix: string, count: number): RawUiNode[] =>
    Array.from({ length: count }, (_, i) =>
      makeNode({
        role: 'Button',
        testId: `${prefix}-btn-${i}`,
        label: `${prefix} ${i}`,
        bounds: { x: 0.1, y: 0.08 * i + 0.05, width: 0.3, height: 0.06 },
      }),
    );

  const tracker = new AxDiffTracker();
  const screenA = makeScreen('home', 10);

  // Turn 1 -> AX_KEYFRAME
  const t1 = tracker.update(screenA, { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(t1.kind, 'keyframe');
  assert.match(t1.text, /^\[AX_KEYFRAME v=1 nodes=10\]/);

  // Turn 2 -> 1 modified, 1 added, 1 removed (3/11 < 0.35) -> compact AX_DIFF
  const screenA2 = [
    ...screenA.slice(1, 9),
    makeNode({
      role: 'Button',
      testId: 'home-btn-9',
      label: 'home 9 updated',
      bounds: { x: 0.1, y: 0.08 * 9 + 0.05, width: 0.3, height: 0.06 },
    }),
    makeNode({
      role: 'Button',
      testId: 'home-btn-extra',
      label: 'Extra',
      bounds: { x: 0.6, y: 0.2, width: 0.25, height: 0.06 },
    }),
  ];
  const t2 = tracker.update(screenA2, { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(t2.kind, 'diff');
  assert.match(t2.text, /^\[AX_DIFF v=2 changed=3\/10\]/);
  assert.ok(t2.lines.some((l) => l.startsWith('+ ')));
  assert.ok(t2.lines.some((l) => l.startsWith('~ ')));
  assert.ok(t2.lines.some((l) => l.startsWith('- @')));

  // Screen switch (>= 35% changeRatio) triggers automatic AX_KEYFRAME reset
  const screenB = makeScreen('settings', 10);
  const t3 = tracker.update(screenB, { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(t3.kind, 'keyframe');
  assert.ok(t3.changeRatio >= 0.35);
  assert.match(t3.text, /^\[AX_KEYFRAME v=3 nodes=10\]/);

  // 6 consecutive small diffs succeed; the 7th update (when consecutiveDiffs >= 6) resets to AX_KEYFRAME
  for (let d = 1; d <= 6; d += 1) {
    const mutated = screenB.map((n, idx) =>
      idx === 0 ? { ...n, label: `settings 0 tick ${d}` } : n,
    );
    const res = tracker.update(mutated, { platform: 'ios', deviceId: 'sim-1' });
    assert.equal(res.kind, 'diff', `Diff #${d} should remain diff`);
    assert.equal(res.consecutiveDiffs, d);
  }
  const resetAfterSix = tracker.update(screenB, { platform: 'ios', deviceId: 'sim-1' });
  assert.equal(resetAfterSix.kind, 'keyframe', 'Update after 6 consecutive diffs must emit AX_KEYFRAME');
  assert.equal(resetAfterSix.consecutiveDiffs, 0);

  // forceKeyframe=true always emits AX_KEYFRAME even with zero changes
  const forced = tracker.update(screenB, { platform: 'ios', deviceId: 'sim-1', forceKeyframe: true });
  assert.equal(forced.kind, 'keyframe');
});

test('c) StreamLineCommandParser parses tap @<ref> alongside existing forms, and AxDiffTracker resolves live authoritative hitbox centers', () => {
  const prompt = buildSkyDiveFastLinePrompt('Stay offline', { goal: 'Open Profile', maxActionsPerBatch: 2 });
  assert.match(prompt, /tap @<ref>/);
  assert.match(prompt, /\[AX_KEYFRAME\]/);
  assert.match(prompt, /Goal: Open Profile/);

  const parser = new StreamLineCommandParser({ maxActions: 5 });
  parser.feed('tap @a1b2\n');
  parser.feed('tap @c3d4_1 0.25 0.75\n');
  parser.feed('tap @"Settings"\n');
  parser.feed('tap "Profile"\n');
  parser.feed('tap 0.4 0.6\n');
  const flushed = parser.flush();
  assert.equal(flushed.allCommands.length, 5);
  assert.deepEqual(flushed.allCommands[0], { type: 'tap', target: '@a1b2' });
  assert.deepEqual(flushed.allCommands[1], { type: 'tap', target: '@c3d4_1', x: 0.25, y: 0.75 });
  assert.deepEqual(flushed.allCommands[2], { type: 'tap', target: 'Settings' });
  assert.deepEqual(flushed.allCommands[3], { type: 'tap', target: 'Profile' });
  assert.deepEqual(flushed.allCommands[4], { type: 'tap', x: 0.4, y: 0.6 });

  // Authoritative live lookup reflects moved coordinates after an AX_DIFF update
  const tracker = new AxDiffTracker();
  const v1 = tracker.update(
    [
      makeNode({ role: 'Button', testId: 'btn-action', label: 'Run', bounds: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 } }),
      makeNode({ role: 'StaticText', testId: 'hdr-1', label: 'Title', bounds: { x: 0.1, y: 0.02, width: 0.8, height: 0.05 } }),
      makeNode({ role: 'StaticText', testId: 'hdr-2', label: 'Sub', bounds: { x: 0.1, y: 0.08, width: 0.8, height: 0.05 } }),
    ],
    { platform: 'ios', deviceId: 'sim-1' },
  );
  const actionRef = v1.nodes.find((n) => n.testId === 'btn-action')!.ref;
  assert.deepEqual(tracker.resolveRef(actionRef)?.center, [0.2, 0.25]);

  // Same button moves down to y=0.6
  tracker.update(
    [
      makeNode({ role: 'Button', testId: 'btn-action', label: 'Run', bounds: { x: 0.1, y: 0.6, width: 0.2, height: 0.1 } }),
      makeNode({ role: 'StaticText', testId: 'hdr-1', label: 'Title', bounds: { x: 0.1, y: 0.02, width: 0.8, height: 0.05 } }),
      makeNode({ role: 'StaticText', testId: 'hdr-2', label: 'Sub', bounds: { x: 0.1, y: 0.08, width: 0.8, height: 0.05 } }),
    ],
    { platform: 'ios', deviceId: 'sim-1' },
  );
  assert.deepEqual(tracker.resolveRef(actionRef)?.center, [0.2, 0.65]);
});

test('d) Fast-Stream maintains byte-identical append-only prefix across turns, parses SSE usage/cached_tokens, and falls back on HTTP 400 stream_options', async () => {
  // Part 1: Direct runFastStreamTurn HTTP 400 fallback when stream_options is rejected
  const fallbackBodies: Array<Record<string, unknown>> = [];
  let attempt = 0;
  const fallbackFetch: typeof fetch = async (_url, init) => {
    attempt += 1;
    fallbackBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    if (attempt === 1) {
      return new Response(JSON.stringify({ error: { message: 'stream_options unsupported' } }), { status: 400 });
    }
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'done "ok"\n' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };
  const fallbackOut = await runFastStreamTurn(
    sanitizeSkyDiveConfig({
      provider: 'openai-compatible',
      model: 'custom-fast-model',
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-key',
    }),
    {
      goal: 'Finish task',
      frame: makeFakeFrame(1),
      frameAgeMs: 0,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 2,
      axBlock: '[AX_KEYFRAME v=1 nodes=3]\n@1111 [Button] "A" center=[0.2,0.2]\n@2222 [Button] "B" center=[0.5,0.2]\n@3333 [Button] "C" center=[0.8,0.2]',
      axNodeCount: 3,
      appendOnly: true,
    },
    undefined,
    undefined,
    fallbackFetch,
  );
  assert.equal(fallbackBodies.length, 2);
  assert.deepEqual(fallbackBodies[0]!.stream_options, { include_usage: true });
  assert.equal(fallbackBodies[1]!.stream_options, undefined);
  assert.equal(fallbackOut.commands[0]?.type, 'done');

  // Part 2: End-to-end multi-turn SkyDiveEngine append-only prefix + @<ref> tap + SSE usage telemetry
  let phase = 1;
  const tappedPoints: Array<{ x: number; y: number }> = [];
  const makePhaseNodes = (p: number): RawUiNode[] => [
    makeNode({ role: 'Button', testId: 'btn-step-1', label: 'Step 1', bounds: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'Button', testId: 'btn-step-2', label: 'Step 2', bounds: { x: 0.5, y: 0.2, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-status', label: `Phase ${p}`, bounds: { x: 0.1, y: 0.05, width: 0.8, height: 0.05 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-nav-1', label: 'Home', bounds: { x: 0.1, y: 0.82, width: 0.2, height: 0.05 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-nav-2', label: 'Account', bounds: { x: 0.4, y: 0.82, width: 0.2, height: 0.05 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-footer', label: 'Footer', bounds: { x: 0.1, y: 0.9, width: 0.8, height: 0.05 } }),
  ];

  // Pre-compute expected stable refs for btn-step-1 and btn-step-2
  const refProbe = new AxDiffTracker().update(makePhaseNodes(1), { platform: 'ios', deviceId: 'sim-prefix' });
  const refStep1 = refProbe.nodes.find((n) => n.testId === 'btn-step-1')!.ref;
  const refStep2 = refProbe.nodes.find((n) => n.testId === 'btn-step-2')!.ref;

  const sentRequests: Array<{ messages: Array<{ role: string; content: unknown }>; stream_options?: unknown }> = [];
  const sseFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages: Array<{ role: string; content: unknown }>;
      stream_options?: unknown;
    };
    sentRequests.push(body);
    const turnNum = sentRequests.length;
    if (turnNum === 1) {
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: `tap ${refStep1}\n` } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 400, prompt_tokens_details: { cached_tokens: 0 } } })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }
    if (turnNum === 2) {
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: `tap ${refStep2}\n` } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 460, prompt_tokens_details: { cached_tokens: 380 } } })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'done "all steps done"\n' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 510, prompt_tokens_details: { cached_tokens: 440 } } })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const driver = makeMockDriver({
    async getRawUiTree() {
      return makePhaseNodes(phase);
    },
    async tapPoint(_dev, pt) {
      tappedPoints.push(pt);
      phase += 1;
    },
  });
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 2000,
    postActionSettleMs: 15,
    httpBurstSettleMs: 25,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-prefix',
      goal: 'Tap Step 1 then Step 2',
      config: {
        provider: 'openai-compatible',
        model: 'deepseek-flash',
        apiKey: 'test-key',
        maxActionsPerBatch: 1,
      },
    });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && engine.getSnapshot().status === 'running') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed', `Expected completed, got ${snap.status}: ${snap.lastError}`);
    assert.equal(sentRequests.length, 3);

    // Turn 1: [system, user_1 (AX_KEYFRAME)]
    assert.equal(sentRequests[0]!.messages.length, 2);
    assert.match(String(sentRequests[0]!.messages[1]!.content), /^\[AX_KEYFRAME v=1 nodes=6\]/);

    // Turn 2: [system, user_1, assistant_1, user_2 (AX_DIFF)]
    assert.equal(sentRequests[1]!.messages.length, 4);
    assert.equal(
      JSON.stringify(sentRequests[1]!.messages.slice(0, 2)),
      JSON.stringify(sentRequests[0]!.messages),
      'Turn 2 prefix must be byte-identical to Turn 1 messages',
    );
    assert.equal(sentRequests[1]!.messages[2]!.content, `tap ${refStep1}`);
    assert.match(String(sentRequests[1]!.messages[3]!.content), /^\[AX_DIFF v=2 /);

    // Turn 3: [system, user_1, assistant_1, user_2, assistant_2, user_3 (AX_DIFF)]
    assert.equal(sentRequests[2]!.messages.length, 6);
    assert.equal(
      JSON.stringify(sentRequests[2]!.messages.slice(0, 4)),
      JSON.stringify(sentRequests[1]!.messages),
      'Turn 3 prefix must be byte-identical to Turn 2 messages',
    );
    assert.equal(sentRequests[2]!.messages[4]!.content, `tap ${refStep2}`);

    // Verify taps resolved to authoritative hitbox centers of btn-step-1 and btn-step-2
    assert.equal(tappedPoints.length, 2);
    assert.ok(Math.abs(tappedPoints[0]!.x - 0.2) < 1e-6);
    assert.ok(Math.abs(tappedPoints[0]!.y - 0.25) < 1e-6);
    assert.ok(Math.abs(tappedPoints[1]!.x - 0.6) < 1e-6);
    assert.ok(Math.abs(tappedPoints[1]!.y - 0.25) < 1e-6);

    // Verify cumulative telemetry in SkyDiveStats and timelineEvidence
    assert.equal(snap.stats.promptTokens, 400 + 460 + 510);
    assert.equal(snap.stats.cachedTokens, 0 + 380 + 440);
    assert.equal(snap.stats.axKeyframes, 1);
    assert.equal(snap.stats.axDiffs, 2);
    assert.equal(snap.timelineEvidence.filter((e) => e.kind === 'usage').length, 3);
    assert.equal(snap.timelineEvidence.filter((e) => e.kind === 'ax_update').length, 3);
  } finally {
    engine.dispose();
  }
});

test('e) Parallel background UI tree refresh overlaps with httpBurstSettleMs instead of starting cold after settle', async () => {
  let tap1DoneAt = 0;
  let treeFetch2StartedAt = 0;
  let turn2RequestAt = 0;
  let treeCallNum = 0;

  const nodes = [
    makeNode({ role: 'Button', testId: 'btn-go', label: 'Go', bounds: { x: 0.2, y: 0.4, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-1', label: 'A', bounds: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 } }),
    makeNode({ role: 'StaticText', testId: 'lbl-2', label: 'B', bounds: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 } }),
  ];

  const driver = makeMockDriver({
    async getRawUiTree() {
      treeCallNum += 1;
      const n = treeCallNum;
      if (n === 2) {
        treeFetch2StartedAt = Date.now();
        // Takes 100ms, overlapping with httpBurstSettleMs=100ms
        await new Promise((r) => setTimeout(r, 100));
      }
      return nodes;
    },
    async tapPoint() {
      tap1DoneAt = Date.now();
    },
  });

  let reqCount = 0;
  const sseFetch: typeof fetch = async () => {
    reqCount += 1;
    if (reqCount === 1) {
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap @"btn-go"\n' } }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }
    turn2RequestAt = Date.now();
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'done "done"\n' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 3000,
    postActionSettleMs: 120,
    httpBurstSettleMs: 100,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-overlap',
      goal: 'Tap Go then finish',
      config: { provider: 'openai-compatible', model: 'deepseek-flash', apiKey: 'test-key', maxActionsPerBatch: 1 },
    });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && engine.getSnapshot().status === 'running') {
      await new Promise((r) => setTimeout(r, 10));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed');
    assert.ok(tap1DoneAt > 0 && treeFetch2StartedAt > 0 && turn2RequestAt > 0);
    // Refresh #2 must start immediately after tap 1 (well before the 100ms httpBurstSettleMs finishes)
    const startLagMs = treeFetch2StartedAt - tap1DoneAt;
    assert.ok(
      startLagMs < 50,
      `Expected post-action UI tree refresh to start immediately (<50ms after tap), got ${startLagMs}ms`,
    );
    // Total tap1 -> turn2 elapsed must be ~100ms (parallel overlap), NOT ~200ms (serial settle + cold fetch)
    const totalGapMs = turn2RequestAt - tap1DoneAt;
    assert.ok(
      totalGapMs < 175,
      `Expected parallel overlap (<175ms instead of ~200ms serial), got ${totalGapMs}ms`,
    );
  } finally {
    engine.dispose();
  }
});

test('f) live-webrtc snaps bare (x, y) taps to nearest visible AX control within <0.045 Euclidean distance and leaves distant coords untouched', async () => {
  const nodes: RawUiNode[] = [
    makeNode({ role: 'Button', testId: 'btn-save', label: 'Save', bounds: { x: 0.4, y: 0.5, width: 0.2, height: 0.1 } }), // center (0.5, 0.55)
    makeNode({ role: 'Button', testId: 'btn-hidden', label: 'Hidden', visible: false, bounds: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }),
  ];

  // Pure helper checks
  const near = snapTapCoordinateToAxTree(nodes, { x: 0.52, y: 0.57 }); // dist = hypot(0.02, 0.02) = 0.0283 < 0.045
  assert.equal(near.snapped, true);
  assert.ok(Math.abs(near.x - 0.5) < 1e-6);
  assert.ok(Math.abs(near.y - 0.55) < 1e-6);

  const far = snapTapCoordinateToAxTree(nodes, { x: 0.55, y: 0.55 }); // dist = 0.05 >= 0.045
  assert.equal(far.snapped, false);
  assert.equal(far.x, 0.55);
  assert.equal(far.y, 0.55);

  const hiddenNear = snapTapCoordinateToAxTree(nodes, { x: 0.15, y: 0.15 });
  assert.equal(hiddenNear.snapped, false);

  // End-to-end live-webrtc test through SkyDiveEngine
  const tapped: Array<{ x: number; y: number }> = [];
  const driver = makeMockDriver({
    async getRawUiTree() { return nodes; },
    async tapPoint(_dev, pt) { tapped.push(pt); },
  });

  const createFakeHelper = () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let buf = '';
    const proc = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 42424,
      killed: false,
      exitCode: null as number | null,
      unref: () => proc,
      kill: () => {
        proc.killed = true;
        proc.exitCode = 0;
        queueMicrotask(() => emitter.emit('exit', 0, 'SIGTERM'));
        return true;
      },
    }) as unknown as ChildProcess;

    queueMicrotask(() => stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.cmd === 'init') {
            stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', type: 'offer' })}\n`);
          } else if (msg.cmd === 'answer') {
            stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
            stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events', origin: 'local' })}\n`);
          } else if (msg.cmd === 'input_text') {
            setTimeout(() => {
              stdout.write(
                `${JSON.stringify({
                  event: 'function_call',
                  callId: 'snap-call-1',
                  name: 'mobile_act',
                  args: {
                    thought: 'Tap near Save and then tap far empty region',
                    actions: [
                      { type: 'tap', x: 0.52, y: 0.57 },
                      { type: 'tap', x: 0.85, y: 0.85 },
                      { type: 'done', reason: 'snapped' },
                    ],
                  },
                })}\n`,
              );
            }, 30);
          } else if (msg.cmd === 'complete') {
            stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
            proc.kill('SIGTERM');
          }
        }
        nl = buf.indexOf('\n');
      }
    });
    return proc;
  };

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'int-snap-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        answer_sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host\r\n',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const pool = new DuplexWorkerPool({ spawnHelper: createFakeHelper });
  await pool.prewarm();
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    workerPool: pool,
    uiTreeCacheTtlMs: 5000,
    duplexOptions: { fetchImpl: mockFetch, workerPool: pool },
  });

  try {
    await engine.warmUiTree('ios', 'sim-snap');
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-snap',
      goal: 'Tap Save',
      config: {
        provider: 'gemini-live',
        model: 'gemini-live-1',
        apiKey: 'test-key',
        maxActionsPerBatch: 3,
      },
    });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed' && engine.getSnapshot().status !== 'error') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed', `Expected completed, got ${snap.status}: ${snap.lastError}`);
    assert.equal(tapped.length, 2);
    // Tap 1 (0.52, 0.57) snapped to Save center (0.5, 0.55)
    assert.ok(Math.abs(tapped[0]!.x - 0.5) < 1e-6, `Expected snapped x=0.5, got ${tapped[0]!.x}`);
    assert.ok(Math.abs(tapped[0]!.y - 0.55) < 1e-6, `Expected snapped y=0.55, got ${tapped[0]!.y}`);
    // Tap 2 (0.85, 0.85) is distant -> untouched
    assert.ok(Math.abs(tapped[1]!.x - 0.85) < 1e-6);
    assert.ok(Math.abs(tapped[1]!.y - 0.85) < 1e-6);
  } finally {
    engine.dispose();
    pool.dispose();
  }
});

test('g) live-webrtc snaps fallback (x, y) when semantic target is unmatched, and prefers interactive/leaf controls over huge containers', async () => {
  // Pure helper checks: interactive control beats huge non-interactive container even if container center is closer
  const containerAndButton: RawUiNode[] = [
    {
      role: 'Group',
      visible: true,
      enabled: true,
      interactive: false,
      bounds: { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }, // center (0.5, 0.5), area = 1.0
    },
    {
      role: 'Button',
      testId: 'btn-center',
      label: 'Confirm',
      visible: true,
      enabled: true,
      interactive: true,
      bounds: { x: 0.43, y: 0.47, width: 0.16, height: 0.08 }, // center (0.51, 0.51), area = 0.0128
    },
  ];
  const preferInteractive = snapTapCoordinateToAxTree(containerAndButton, { x: 0.5, y: 0.5 });
  assert.equal(preferInteractive.snapped, true);
  assert.equal(preferInteractive.matchedNode?.testId, 'btn-center');
  assert.ok(Math.abs(preferInteractive.x - 0.51) < 1e-6);
  assert.ok(Math.abs(preferInteractive.y - 0.51) < 1e-6);

  // When interactivity is unspecified, smaller leaf element beats huge container
  const unspecifiedNodes: RawUiNode[] = [
    {
      role: 'View',
      visible: true,
      enabled: true,
      bounds: { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }, // center (0.5, 0.5), area = 1.0
    },
    {
      role: 'StaticText',
      testId: 'leaf-badge',
      label: 'Back',
      visible: true,
      enabled: true,
      bounds: { x: 0.46, y: 0.49, width: 0.1, height: 0.04 }, // center (0.51, 0.51), area = 0.004
    },
  ];
  const preferLeaf = snapTapCoordinateToAxTree(unspecifiedNodes, { x: 0.5, y: 0.5 });
  assert.equal(preferLeaf.snapped, true);
  assert.equal(preferLeaf.matchedNode?.testId, 'leaf-badge');

  // End-to-end live-webrtc: localized Back button label does not match target="Back",
  // so execution falls back to model-supplied (x, y) and snaps to the Back button center (<0.045)
  const screenNodes: RawUiNode[] = [
    {
      role: 'Group',
      visible: true,
      enabled: true,
      interactive: false,
      bounds: { x: 0.0, y: 0.0, width: 1.0, height: 0.16 }, // header container center (0.5, 0.08)
    },
    makeNode({
      role: 'Button',
      testId: 'nav-back',
      label: 'Settings', // localized / previous-page title, does not match "Back"
      interactive: true,
      bounds: { x: 0.02, y: 0.05, width: 0.12, height: 0.06 }, // center (0.08, 0.08)
    }),
  ];

  const tapped: Array<{ x: number; y: number }> = [];
  const driver = makeMockDriver({
    async getRawUiTree() { return screenNodes; },
    async tapPoint(_dev, pt) { tapped.push(pt); },
  });

  const createFakeHelper = () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let buf = '';
    const proc = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 42425,
      killed: false,
      exitCode: null as number | null,
      unref: () => proc,
      kill: () => {
        proc.killed = true;
        proc.exitCode = 0;
        queueMicrotask(() => emitter.emit('exit', 0, 'SIGTERM'));
        return true;
      },
    }) as unknown as ChildProcess;

    queueMicrotask(() => stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.cmd === 'init') {
            stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', type: 'offer' })}\n`);
          } else if (msg.cmd === 'answer') {
            stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
            stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events', origin: 'local' })}\n`);
          } else if (msg.cmd === 'input_text') {
            setTimeout(() => {
              stdout.write(
                `${JSON.stringify({
                  event: 'function_call',
                  callId: 'snap-fallback-1',
                  name: 'mobile_act',
                  args: {
                    thought: 'Tap Back button with fallback coordinates',
                    actions: [
                      // target="Back" will NOT match label="Settings", falling back to (0.095, 0.095) -> dist 0.0212 < 0.045
                      { type: 'tap', target: 'Back', x: 0.095, y: 0.095 },
                      { type: 'done', reason: 'navigated back' },
                    ],
                  },
                })}\n`,
              );
            }, 30);
          } else if (msg.cmd === 'complete') {
            stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
            proc.kill('SIGTERM');
          }
        }
        nl = buf.indexOf('\n');
      }
    });
    return proc;
  };

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'int-snap-fallback-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({
        answer_sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host\r\n',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const pool = new DuplexWorkerPool({ spawnHelper: createFakeHelper });
  await pool.prewarm();
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    workerPool: pool,
    uiTreeCacheTtlMs: 5000,
    duplexOptions: { fetchImpl: mockFetch, workerPool: pool },
  });

  try {
    await engine.warmUiTree('ios', 'sim-snap-fallback');
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-snap-fallback',
      goal: 'Go back',
      config: {
        provider: 'gemini-live',
        model: 'gemini-live-1',
        apiKey: 'test-key',
        maxActionsPerBatch: 2,
      },
    });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed' && engine.getSnapshot().status !== 'error') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed', `Expected completed, got ${snap.status}: ${snap.lastError}`);
    assert.equal(tapped.length, 1);
    assert.ok(Math.abs(tapped[0]!.x - 0.08) < 1e-6, `Expected snapped x=0.08, got ${tapped[0]!.x}`);
    assert.ok(Math.abs(tapped[0]!.y - 0.08) < 1e-6, `Expected snapped y=0.08, got ${tapped[0]!.y}`);
  } finally {
    engine.dispose();
    pool.dispose();
  }
});

test('h) UiTreeCache adaptive refresh delays fast persistent gRPC fetches so they land after settle while slow fetches overlap immediately', async () => {
  const sampleNode = makeNode({ role: 'Button', label: 'General', bounds: { x: 0.1, y: 0.4, width: 0.8, height: 0.08 } });
  let fastStartedAt = 0;
  let fastCalls = 0;
  const fastDriver = makeMockDriver({
    async getRawUiTree() {
      fastCalls += 1;
      if (fastCalls === 2) fastStartedAt = Date.now();
      await new Promise((r) => setTimeout(r, 30));
      return [sampleNode];
    },
  });

  const fastCache = new UiTreeCache({ ttlMs: 5000, postActionSettleMs: 120 });
  await fastCache.getCachedOrFetch(fastDriver, 'ios', 'sim-fast');
  assert.ok((fastCache.getLastFetchMs() ?? 0) >= 20 && (fastCache.getLastFetchMs() ?? 999) < 90);
  fastCache.clearKey('ios', 'sim-fast');
  const tFastTrigger = Date.now();
  fastCache.triggerImmediateRefresh(fastDriver, 'ios', 'sim-fast', () => true, 120);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fastCalls, 2);
  assert.ok(
    fastStartedAt - tFastTrigger >= 55,
    `Expected fast gRPC refresh to delay until near settle end, started after ${fastStartedAt - tFastTrigger}ms`,
  );

  // Slow driver (>= settleWindowMs) must still start immediately at t=0ms for full overlap.
  let slowStartedAt = 0;
  let slowCalls = 0;
  const slowDriver = makeMockDriver({
    async getRawUiTree() {
      slowCalls += 1;
      if (slowCalls === 2) slowStartedAt = Date.now();
      await new Promise((r) => setTimeout(r, 140));
      return [sampleNode];
    },
  });
  const slowCache = new UiTreeCache({ ttlMs: 5000, postActionSettleMs: 120 });
  await slowCache.getCachedOrFetch(slowDriver, 'ios', 'sim-slow');
  slowCache.clearKey('ios', 'sim-slow');
  const tSlowTrigger = Date.now();
  slowCache.triggerImmediateRefresh(slowDriver, 'ios', 'sim-slow', () => true, 120);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(slowCalls, 2);
  assert.ok(
    slowStartedAt - tSlowTrigger < 35,
    `Expected slow CLI refresh to start immediately, started after ${slowStartedAt - tSlowTrigger}ms`,
  );
  await new Promise((r) => setTimeout(r, 130));
});

test('i) hasConfiguredHttpProxy detects proxy env vars and createKeepAliveFastStreamFetch aborts cleanly on pre-aborted AbortSignal', async () => {
  assert.equal(hasConfiguredHttpProxy({}), false);
  assert.equal(hasConfiguredHttpProxy({ HTTPS_PROXY: 'http://127.0.0.1:7890' }), true);
  assert.equal(hasConfiguredHttpProxy({ all_proxy: 'socks5://127.0.0.1:1080' }), true);

  const keepAlive = createKeepAliveFastStreamFetch();
  const ac = new AbortController();
  ac.abort(new DOMException('Cancelled', 'AbortError'));
  await assert.rejects(
    () => keepAlive('https://example.com/v1/chat/completions', { method: 'POST', body: '{}', signal: ac.signal }),
    /Cancelled|Abort/i,
  );
});

test('j) Fast-Stream invalidates UI tree cache after explicit wait actions so subsequent turns read fresh UI', async () => {
  let treeFetches = 0;
  const driver = makeMockDriver({
    async getRawUiTree() {
      treeFetches += 1;
      return [
        makeNode({
          role: 'StaticText',
          testId: `screen-${treeFetches}`,
          label: treeFetches >= 2 ? 'Loaded' : 'Loading',
          bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.1 },
        }),
        makeNode({ role: 'Button', testId: 'ok-btn', label: 'OK', bounds: { x: 0.2, y: 0.5, width: 0.6, height: 0.1 } }),
        makeNode({ role: 'StaticText', testId: 'sub', label: 'Info', bounds: { x: 0.1, y: 0.35, width: 0.6, height: 0.05 } }),
      ];
    },
  });

  let turn = 0;
  const seenPrompts: string[] = [];
  const sseFetch: typeof fetch = async (_input, init) => {
    turn += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
    const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user');
    seenPrompts.push(String(lastUser?.content ?? ''));
    const line = turn === 1 ? 'wait 40\n' : 'done "loaded"\n';
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: line } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 8000,
    postActionSettleMs: 10,
    httpBurstSettleMs: 10,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-wait-cache',
      goal: 'Wait until Loaded appears then finish',
      config: { provider: 'openai-compatible', baseUrl: 'https://example.com/v1', model: 'test-model', apiKey: 'sk-test' },
    });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed' && engine.getSnapshot().status !== 'error') {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.ok(treeFetches >= 2, `Expected wait action to invalidate 8s cache and re-fetch tree, got ${treeFetches} fetches`);
    assert.match(seenPrompts[1] ?? '', /Loaded/);
  } finally {
    engine.dispose();
  }
});

test('k) Streamed multi-action batch trips fail-fast circuit breaker on failure, drops buffered actions, aborts SSE early, and recovers', async () => {
  const tapped: Array<{ x: number; y: number }> = [];
  const nodes = [
    makeNode({ role: 'Button', testId: 'btn-a', label: 'BtnA', bounds: { x: 0.1, y: 0.3, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'Button', testId: 'btn-b', label: 'BtnB', bounds: { x: 0.5, y: 0.3, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'StaticText', testId: 'title', label: 'Form', bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 } }),
  ];

  const driver = makeMockDriver({
    async getRawUiTree() {
      return nodes;
    },
    async tapPoint(_id, pt) {
      tapped.push(pt);
    },
  });

  let turnNum = 0;
  let turn1AbortedEarly = false;
  let turn1DurationMs = 0;
  const turn2Prompts: string[] = [];

  const sseFetch: typeof fetch = async (_input, init) => {
    turnNum += 1;
    if (turnNum === 1) {
      const tStart = Date.now();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Action #1 will fail (missing target), Action #2 arrives right behind it into the FIFO buffer,
          // and a slow trailing chunk arrives 400ms later (must be aborted early before arriving).
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "MissingBtn"\ntap "BtnB"\n' } }] })}\n\n`,
            ),
          );
          const timer = setTimeout(() => {
            try {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "BtnA"\n' } }] })}\n\n`,
                ),
              );
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            } catch {
              // Stream already cancelled by fail-fast abort
            }
          }, 400);
          init?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              turn1AbortedEarly = true;
              turn1DurationMs = Date.now() - tStart;
            },
            { once: true },
          );
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }

    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: unknown }> };
    const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === 'user');
    const txt =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : Array.isArray(lastUser?.content)
          ? (lastUser.content as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n')
          : '';
    turn2Prompts.push(txt);
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "BtnB"\ndone "recovered"\n' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 10,
    httpBurstSettleMs: 10,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-failfast',
      goal: 'Tap button safely',
      config: {
        provider: 'openai-compatible',
        baseUrl: 'https://example.com/v1',
        model: 'test-model',
        apiKey: 'sk-test',
        maxActionsPerBatch: 3,
      },
    });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed' && engine.getSnapshot().status !== 'error') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed', `Expected completed, got ${snap.status}: ${snap.lastError}`);
    assert.equal(turn1AbortedEarly, true, 'Expected SSE stream to abort early when action #1 failed');
    assert.ok(turn1DurationMs < 250, `Expected early abort < 250ms, got ${turn1DurationMs}ms`);
    assert.equal(tapped.length, 1, 'Buffered BtnB from turn 1 must be dropped; only turn 2 recovery tap should run');
    assert.ok(Math.abs(tapped[0]!.x - 0.6) < 1e-6);
    assert.match(turn2Prompts[0] ?? '', /MissingBtn/);
    const droppedEv = snap.timelineEvidence.find((e) => e.kind === 'action_end' && e.droppedReason === 'batch_aborted');
    assert.ok(droppedEv, 'Expected batch_aborted timeline evidence for dropped buffered command');
  } finally {
    engine.dispose();
  }
});

test('l) Streamed done immediately trips batch guard, drops trailing buffered commands, and aborts slow trailing SSE stream', async () => {
  const tapped: Array<{ x: number; y: number }> = [];
  const nodes = [
    makeNode({ role: 'Button', testId: 'btn-a', label: 'BtnA', bounds: { x: 0.1, y: 0.3, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'Button', testId: 'btn-b', label: 'BtnB', bounds: { x: 0.5, y: 0.3, width: 0.2, height: 0.1 } }),
    makeNode({ role: 'StaticText', testId: 'title', label: 'DoneTest', bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 } }),
  ];

  const driver = makeMockDriver({
    async getRawUiTree() {
      return nodes;
    },
    async tapPoint(_id, pt) {
      await new Promise((r) => setTimeout(r, 25));
      tapped.push(pt);
    },
  });

  let streamAborted = false;
  const sseFetch: typeof fetch = async (_input, init) => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "BtnA"\ndone "all set"\ntap "BtnB"\n' } }] })}\n\n`,
          ),
        );
        const timer = setTimeout(() => {
          try {
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          } catch {
            // Cancelled early
          }
        }, 600);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            streamAborted = true;
          },
          { once: true },
        );
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 10,
    httpBurstSettleMs: 10,
  });

  try {
    const t0 = Date.now();
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-done-abort',
      goal: 'Tap BtnA then done',
      config: {
        provider: 'openai-compatible',
        baseUrl: 'https://example.com/v1',
        model: 'test-model',
        apiKey: 'sk-test',
        maxActionsPerBatch: 3,
      },
    });
    const deadline = Date.now() + 2500;
    while (
      Date.now() < deadline &&
      (engine.getSnapshot().status !== 'completed' || !streamAborted) &&
      engine.getSnapshot().status !== 'error'
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const elapsed = Date.now() - t0;
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.equal(streamAborted, true, 'Expected trailing SSE stream to abort after done grace window');
    assert.ok(elapsed < 450, `Expected early abort well before 600ms tail, got ${elapsed}ms`);
    assert.equal(tapped.length, 1, 'Trailing BtnB after done must never execute');
    assert.ok(Math.abs(tapped[0]!.x - 0.2) < 1e-6);
  } finally {
    engine.dispose();
  }
});

test('m) Wide iOS AXCheckBox/Switch exposes val=on/off, emits AX_DIFF on flip, and taps right-side knob instead of center label', () => {
  const tracker = new AxDiffTracker();
  const wideSwitchOn: RawUiNode = makeNode({
    role: 'AXCheckBox',
    label: 'Character Preview',
    text: '1',
    testId: 'KeyboardAllowPaddle',
    bounds: { x: 0.04, y: 0.35, width: 0.92, height: 0.055 },
  });
  const compactCheckbox: RawUiNode = makeNode({
    role: 'AXCheckBox',
    label: 'Remember me',
    text: '0',
    bounds: { x: 0.1, y: 0.5, width: 0.2, height: 0.05 },
  });

  const unchanged1 = makeNode({ role: 'Button', label: 'Back', bounds: { x: 0.02, y: 0.05, width: 0.15, height: 0.04 } });
  const unchanged2 = makeNode({ role: 'StaticText', label: 'Keyboards', bounds: { x: 0.04, y: 0.15, width: 0.4, height: 0.04 } });
  const unchanged3 = makeNode({ role: 'StaticText', label: 'Dictation', bounds: { x: 0.04, y: 0.75, width: 0.4, height: 0.04 } });

  const kf = tracker.update([wideSwitchOn, compactCheckbox, unchanged1, unchanged2, unchanged3], { platform: 'ios', deviceId: 'sim-sw' });
  assert.equal(kf.kind, 'keyframe');
  const switchNode = kf.nodes.find((n) => n.testId === 'KeyboardAllowPaddle')!;
  assert.ok(switchNode, 'Switch node must exist');
  const formattedOn = formatAxNodeLine(switchNode);
  assert.match(formattedOn, /\bval=on\b/, `Expected val=on in "${formattedOn}"`);

  // Wide switch row (>= 0.55) biases tap x toward right knob (~0.85), NOT center label (0.50)
  const widePt = resolveNodeTapPoint(switchNode);
  assert.ok(widePt.x >= 0.82 && widePt.x <= 0.93, `Expected right-knob tap x in [0.82, 0.93], got ${widePt.x}`);
  assert.ok(Math.abs(widePt.y - switchNode.center[1]) < 1e-6);

  // Compact checkbox (< 0.55) keeps geometric center
  const compactNode = kf.nodes.find((n) => n.label === 'Remember me')!;
  const compactPt = resolveNodeTapPoint(compactNode);
  assert.ok(Math.abs(compactPt.x - compactNode.center[0]) < 1e-6);
  assert.match(formatAxNodeLine(compactNode), /\bval=off\b/);

  // Flipping wide switch '1' -> '0' triggers AX_DIFF with modifiedCount=1 and val=off
  const wideSwitchOff: RawUiNode = { ...wideSwitchOn, text: '0' };
  const diff = tracker.update([wideSwitchOff, compactCheckbox, unchanged1, unchanged2, unchanged3], { platform: 'ios', deviceId: 'sim-sw' });
  assert.equal(diff.kind, 'diff');
  assert.equal(diff.modifiedCount, 1);
  assert.match(diff.text, /~ .*val=off/, `Expected ~ ... val=off in AX_DIFF:\n${diff.text}`);
});

test('n) Streamed tap -> type automatically waits for keyboard focus settle window before calling driver.typeText', async () => {
  const nodes: RawUiNode[] = [
    makeNode({
      role: 'AXTextField',
      label: 'Search',
      bounds: { x: 0.05, y: 0.88, width: 0.9, height: 0.05 },
    }),
  ];

  let tapCompletedAt = 0;
  let typeStartedAt = 0;
  const typedValues: string[] = [];

  const driver = makeMockDriver({
    async getRawUiTree() {
      return nodes;
    },
    async tapPoint() {
      tapCompletedAt = Date.now();
    },
    async typeText(_id, text) {
      typeStartedAt = Date.now();
      typedValues.push(text);
    },
  });

  let turn = 0;
  const sseFetch: typeof fetch = async () => {
    turn += 1;
    if (turn === 1) {
      return makeSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "Search"\ntype "Safari"\ndone "typed"\n' } }] })}\n\n`,
        'data: [DONE]\n\n',
      ]);
    }
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'done "ok"\n' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 10,
    httpBurstSettleMs: 10,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-tap-type',
      goal: 'Tap Search and type Safari',
      config: {
        provider: 'openai-compatible',
        baseUrl: 'https://example.com/v1',
        model: 'test-model',
        apiKey: 'sk-test',
        maxActionsPerBatch: 3,
      },
    });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && engine.getSnapshot().status === 'running') {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.deepEqual(typedValues, ['Safari']);
    assert.ok(tapCompletedAt > 0 && typeStartedAt > 0);
    const gapMs = typeStartedAt - tapCompletedAt;
    assert.ok(
      gapMs >= 210,
      `Expected streamed tap -> type focus settle delay (>=210ms), got ${gapMs}ms`,
    );
  } finally {
    engine.dispose();
  }
});

test('o) Persistent IosIdbBridge Python script supports op="text" via native client.text gRPC', () => {
  assert.match(IDB_BRIDGE_PY, /elif op == "text":/);
  assert.match(IDB_BRIDGE_PY, /await client\.text\(str\(req\["text"\]\)\)/);
});

test('p) Append-only history compaction preserves full progress ledger via [PROGRESS_CHECKPOINT] and enforces char budget', () => {
  const shortHist = Array.from({ length: 10 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: 'x'.repeat(200),
  }));
  assert.equal(shouldCompactAppendOnlyHistory(shortHist), false);

  // Heavy character payload triggers compaction even well below 160 messages
  const heavyHist = Array.from({ length: 20 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: 'a'.repeat(10_000),
  }));
  assert.equal(shouldCompactAppendOnlyHistory(heavyHist), true);

  // Compaction produces an immutable 2-message seed pair retaining exact step count & labels
  const steps35 = Array.from({ length: 35 }, (_, i) => `tap @e${i + 1} ("Step${i + 1}")`);
  const seed = compactTurnHistoryWithCheckpoint(steps35);
  assert.equal(seed.length, 2);
  assert.equal(seed[0]!.role, 'user');
  assert.equal(seed[1]!.role, 'assistant');
  assert.match(seed[0]!.content, /\[PROGRESS_CHECKPOINT completed=35\]/);
  assert.match(seed[0]!.content, /#1 tap @e1 \("Step1"\)/);
  assert.match(seed[0]!.content, /#35 tap @e35 \("Step35"\)/);
  assert.match(seed[1]!.content, /continuing strictly from step 36/i);

  // Very long sessions (>80 steps) stay bounded by keeping head 10 + omitted count + tail 60
  const steps120 = Array.from({ length: 120 }, (_, i) => `tap @e${i + 1}`);
  const boundedSeed = compactTurnHistoryWithCheckpoint(steps120);
  assert.match(boundedSeed[0]!.content, /\[PROGRESS_CHECKPOINT completed=120\]/);
  assert.match(boundedSeed[0]!.content, /50 earlier steps completed/);
  assert.match(boundedSeed[0]!.content, /#120 tap @e120/);
  assert.ok(boundedSeed[0]!.content.length < 3000);
});

test('q) Fast-Stream retries transient HTTP 503 before any device action is dispatched, and never retries HTTP 401', async () => {
  assert.equal(isRetryableFastStreamError(new Error('SkyDive model HTTP 503')), true);
  assert.equal(isRetryableFastStreamError(new Error('SkyDive model HTTP 429')), true);
  assert.equal(isRetryableFastStreamError(new Error('HTTPS request timed out')), true);
  assert.equal(isRetryableFastStreamError(new Error('SkyDive model HTTP 401')), false);
  assert.equal(isRetryableFastStreamError(new Error('SkyDive model HTTP 400')), false);
  assert.equal(isRetryableFastStreamError(new Error('The operation was aborted')), false);

  const nodes: RawUiNode[] = [
    makeNode({ role: 'Button', label: 'RetryOK', bounds: { x: 0.2, y: 0.2, width: 0.3, height: 0.08 } }),
  ];
  let tapCount = 0;
  const driver = makeMockDriver({
    async getRawUiTree() {
      return nodes;
    },
    async tapPoint() {
      tapCount += 1;
    },
  });

  let fetchCalls = 0;
  const flakyFetch: typeof fetch = async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return new Response('Service Unavailable', { status: 503 });
    }
    return makeSseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap "RetryOK"\ndone "recovered"\n' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
  };

  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: flakyFetch,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 10,
    httpBurstSettleMs: 10,
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-503-retry',
      goal: 'Tap RetryOK',
      config: {
        provider: 'openai-compatible',
        baseUrl: 'https://example.com/v1',
        model: 'test-model',
        apiKey: 'sk-test',
        maxActionsPerBatch: 2,
      },
    });
    const deadline = Date.now() + 4000;
    while (
      Date.now() < deadline &&
      engine.getSnapshot().status !== 'completed' &&
      engine.getSnapshot().status !== 'error'
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.equal(fetchCalls, 2, 'Expected 1 transient 503 retry followed by success');
    assert.equal(tapCount, 1, 'Device tap must execute exactly once');
  } finally {
    engine.dispose();
  }
});

test('r) Live WebRTC signaling retries transient HTTP 503 on :webrtc and connects cleanly on retry', async () => {
  const nodes: RawUiNode[] = [
    makeNode({ role: 'Button', label: 'Go', bounds: { x: 0.4, y: 0.5, width: 0.2, height: 0.1 } }),
  ];
  const driver = makeMockDriver({
    async getRawUiTree() {
      return nodes;
    },
  });

  const createFakeHelper = () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let buf = '';
    const proc = Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: 42499,
      killed: false,
      exitCode: null as number | null,
      unref: () => proc,
      kill: () => {
        proc.killed = true;
        proc.exitCode = 0;
        queueMicrotask(() => emitter.emit('exit', 0, 'SIGTERM'));
        return true;
      },
    }) as unknown as ChildProcess;

    queueMicrotask(() => stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
    stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.cmd === 'init') {
            stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', type: 'offer' })}\n`);
          } else if (msg.cmd === 'answer') {
            stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
            stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events', origin: 'local' })}\n`);
          } else if (msg.cmd === 'input_text') {
            setTimeout(() => {
              stdout.write(
                `${JSON.stringify({
                  event: 'function_call',
                  callId: 'retry-503-call',
                  name: 'mobile_act',
                  args: {
                    thought: 'Connected after 503 retry',
                    actions: [{ type: 'done', reason: 'webrtc_recovered' }],
                  },
                })}\n`,
              );
            }, 20);
          } else if (msg.cmd === 'complete') {
            stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
            proc.kill('SIGTERM');
          }
        }
        nl = buf.indexOf('\n');
      }
    });
    return proc;
  };

  let webrtcCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'int-retry-503' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes(':webrtc')) {
      webrtcCalls += 1;
      if (webrtcCalls === 1) {
        return new Response('Upstream 503', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          answer_sdp:
            'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host\r\n',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const pool = new DuplexWorkerPool({ spawnHelper: createFakeHelper });
  await pool.prewarm();
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    workerPool: pool,
    uiTreeCacheTtlMs: 5000,
    duplexOptions: { fetchImpl: mockFetch, workerPool: pool },
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-webrtc-503',
      goal: 'Recover from :webrtc 503',
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key' },
    });
    const deadline = Date.now() + 4000;
    while (
      Date.now() < deadline &&
      engine.getSnapshot().status !== 'completed' &&
      engine.getSnapshot().status !== 'error'
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.equal(webrtcCalls, 2, 'Expected :webrtc signaling to retry once after HTTP 503 and succeed');
  } finally {
    engine.dispose();
    pool.dispose();
  }
});
