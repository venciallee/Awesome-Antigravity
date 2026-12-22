import assert from 'node:assert/strict';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, RawUiNode } from '../src/drivers/types.ts';
import {
  buildOpenAiLiveSessionPayload,
  DuplexWorkerPool,
  GeminiDuplexWebRtcSession,
  resolveOpenAiLiveOrigin,
} from '../src/skydive/duplex-webrtc.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import {
  disposeFastStreamImageResizer,
  prepareFastStreamImage,
  prewarmFastStreamImageResizer,
  readJpegDimensions,
  readPngDimensions,
} from '../src/skydive/image-prep.ts';
import { runFastStreamTurn } from '../src/skydive/providers.ts';
import { isOpenAiLiveModel, resolveSkyDiveTransportMode, type CapturedFrame } from '../src/skydive/types.ts';
import { encodePng } from '../src/utils/png.ts';

function makePng(width: number, height: number, fillR = 40): Buffer {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    // Non-uniform pattern so PNG compression doesn't collapse to tiny size
    data[i * 4] = (fillR + (i % 197)) & 0xff;
    data[i * 4 + 1] = ((i * 7) % 251) & 0xff;
    data[i * 4 + 2] = ((i * 13) % 239) & 0xff;
    data[i * 4 + 3] = 255;
  }
  return encodePng({ width, height, data });
}

interface FakeHelperProc {
  proc: ChildProcess;
  stdinLines: Array<Record<string, unknown>>;
  killed: boolean;
  emitStdout: (obj: Record<string, unknown>) => void;
}

function createFakeDuplexHelper(options: {
  readyDelayMs?: number;
  autoHandshake?: boolean;
  onInputText?: (text: string, helper: FakeHelperProc) => void;
  onFunctionResult?: (msg: Record<string, unknown>, helper: FakeHelperProc) => void;
} = {}): FakeHelperProc {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdinLines: Array<Record<string, unknown>> = [];
  let buf = '';

  const fake: FakeHelperProc = {
    proc: Object.assign(emitter, {
      stdin,
      stdout,
      stderr,
      pid: Math.floor(10000 + Math.random() * 50000),
      killed: false,
      exitCode: null as number | null,
      unref: () => fake.proc,
      kill: () => {
        if (!fake.killed) {
          fake.killed = true;
          (fake.proc as unknown as { killed: boolean; exitCode: number | null }).killed = true;
          (fake.proc as unknown as { exitCode: number | null }).exitCode = 0;
          queueMicrotask(() => emitter.emit('exit', 0, 'SIGTERM'));
        }
        return true;
      },
    }) as unknown as ChildProcess,
    stdinLines,
    killed: false,
    emitStdout: (obj) => {
      if (!fake.killed) {
        stdout.write(`${JSON.stringify(obj)}\n`);
      }
    },
  };

  const emitReady = () => {
    if (!fake.killed) {
      fake.emitStdout({ event: 'ready' });
    }
  };
  if ((options.readyDelayMs ?? 0) > 0) {
    setTimeout(emitReady, options.readyDelayMs);
  } else {
    queueMicrotask(emitReady);
  }

  stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          stdinLines.push(msg);
          if (msg.cmd === 'shutdown') {
            fake.proc.kill('SIGTERM');
          } else if (msg.cmd === 'complete') {
            fake.emitStdout({ event: 'complete_flushed' });
            fake.proc.kill('SIGTERM');
          } else if (options.autoHandshake !== false && msg.cmd === 'init') {
            fake.emitStdout({ event: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', type: 'offer' });
          } else if (options.autoHandshake !== false && msg.cmd === 'answer') {
            fake.emitStdout({ event: 'answer_applied' });
            fake.emitStdout({ event: 'dc_open', label: 'events', origin: 'local' });
          } else if (msg.cmd === 'input_text' && typeof msg.text === 'string') {
            options.onInputText?.(msg.text, fake);
          } else if (msg.cmd === 'function_result') {
            options.onFunctionResult?.(msg, fake);
          }
        } catch {
          // ignore
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  return fake;
}

function makeMockDriver(options: {
  uiNodes?: RawUiNode[];
  uiTreeDelayMs?: number;
  onGetRawUiTree?: (callNum: number, deviceId: string) => Promise<RawUiNode[]> | RawUiNode[];
  onTapPoint?: (deviceId: string, pt: { x: number; y: number }) => void;
} = {}): { driver: MobileDriver; uiTreeCalls: number; tapPoints: Array<{ deviceId: string; x: number; y: number }> } {
  const frameBytes = makePng(64, 64, 90);
  const state = {
    uiTreeCalls: 0,
    tapPoints: [] as Array<{ deviceId: string; x: number; y: number }>,
  };
  const defaultNodes: RawUiNode[] = options.uiNodes ?? [
    {
      role: 'button',
      testId: 'btn-toggle-pinned',
      label: 'Pin',
      visible: true,
      enabled: true,
      bounds: { x: 0.2, y: 0.4, width: 0.2, height: 0.1 },
    },
    {
      role: 'button',
      testId: 'btn-other',
      label: 'Other',
      visible: true,
      enabled: true,
      bounds: { x: 0.6, y: 0.7, width: 0.2, height: 0.1 },
    },
    {
      role: 'text',
      label: 'Header Title',
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.05, width: 0.8, height: 0.08 },
    },
  ];

  const driver: MobileDriver = {
    platform: 'ios',
    listDevices: async () => [],
    previewJpeg: async () => {
      const buf = Buffer.alloc(128, 0x42);
      buf[0] = 0xff;
      buf[1] = 0xd8;
      return buf;
    },
    takeScreenshot: async () => {},
    launchApp: async () => {},
    getRawUiTree: async (deviceId: string) => {
      state.uiTreeCalls += 1;
      const n = state.uiTreeCalls;
      if (options.onGetRawUiTree) {
        return await options.onGetRawUiTree(n, deviceId);
      }
      if (options.uiTreeDelayMs) {
        await new Promise((r) => setTimeout(r, options.uiTreeDelayMs));
      }
      return defaultNodes;
    },
    tapPoint: async (deviceId, pt) => {
      state.tapPoints.push({ deviceId, x: pt.x, y: pt.y });
      options.onTapPoint?.(deviceId, pt);
    },
    swipe: async () => {},
    typeText: async () => {},
    pressKey: async () => {},
  };

  return {
    driver,
    get uiTreeCalls() {
      return state.uiTreeCalls;
    },
    tapPoints: state.tapPoints,
  };
}

function makeMockDuplexFetch(): {
  fetchImpl: typeof fetch;
  createCalls: number;
  webrtcCalls: number;
} {
  const counts = { createCalls: 0, webrtcCalls: 0 };
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      counts.createCalls += 1;
      return new Response(JSON.stringify({ id: `int-${counts.createCalls}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes(':webrtc')) {
      counts.webrtcCalls += 1;
      return new Response(
        JSON.stringify({
          answer_sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host\r\n',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  return {
    fetchImpl,
    get createCalls() {
      return counts.createCalls;
    },
    get webrtcCalls() {
      return counts.webrtcCalls;
    },
  };
}

test('P1-A: DuplexWorkerPool keeps at most 1 warm standby, strips secrets, checks out in ~0ms, replenishes, and disposes cleanly', async () => {
  const prevSecret = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'secret-should-never-reach-helper';
  const spawned: Array<{ helper: FakeHelperProc; env: NodeJS.ProcessEnv }> = [];

  try {
    const pool = new DuplexWorkerPool({
      idleTimeoutMs: 5000,
      spawnHelper: (env) => {
        const helper = createFakeDuplexHelper({ readyDelayMs: 25 });
        spawned.push({ helper, env });
        return helper.proc;
      },
    });

    // Concurrent prewarm() calls must coalesce to at most 1 standby worker.
    const [ok1, ok2] = await Promise.all([pool.prewarm(), pool.prewarm()]);
    assert.equal(ok1, true);
    assert.equal(ok2, true);
    assert.equal(spawned.length, 1);
    assert.equal(pool.hasWarmStandby(), true);
    assert.equal(spawned[0]!.env.GEMINI_API_KEY, undefined);

    // Connect GeminiDuplexWebRtcSession using the warm standby pool.
    const mockFetch = makeMockDuplexFetch();
    const stageEvents: Array<{ stage: string; ms: number; workerReused?: boolean }> = [];
    let sessionReady = false;
    const session = new GeminiDuplexWebRtcSession(
      { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-gemini-key' },
      {
        onReady: () => {
          sessionReady = true;
        },
        onToolCall: async () => ({ ok: true }),
        onStageTiming: (stage, ms, meta) => {
          stageEvents.push({ stage, ms, workerReused: meta?.workerReused });
        },
        onComplete: () => {},
        onError: (err) => {
          throw err;
        },
        onClose: () => {},
      },
      {
        fetchImpl: mockFetch.fetchImpl,
        workerPool: pool,
        spawnHelper: () => {
          throw new Error('Cold spawnHelper should not be called when pool has warm standby');
        },
      },
    );

    await session.connect('Tap Pin');
    assert.equal(sessionReady, true);
    const helperStage = stageEvents.find((e) => e.stage === 'helperReadyMs');
    assert.ok(helperStage, 'Expected helperReadyMs stage_timing');
    assert.equal(helperStage.workerReused, true);
    assert.ok(helperStage.ms <= 15, `Expected ~0ms warm checkout, got ${helperStage.ms}ms`);
    assert.equal(session.getStageTimings().workerReused, true);

    // Wait briefly for async background replenishment of standby worker #2.
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(spawned.length, 2, 'Pool should replenish a second standby worker in background');
    assert.equal(pool.hasWarmStandby(), true);

    session.close();
    pool.dispose();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pool.hasWarmStandby(), false);
    assert.equal(spawned[1]!.helper.killed, true, 'dispose() must terminate standby worker');
  } finally {
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
  }
});

test('P1-B: Warm Live WebRTC session reuse across consecutive runs on same device+model+key and invalidation on change', async () => {
  const mockDriver = makeMockDriver();
  const registry = new DriverRegistry([mockDriver.driver]);
  const mockFetch = makeMockDuplexFetch();
  const helpers: FakeHelperProc[] = [];
  let callSeq = 0;

  const pool = new DuplexWorkerPool({
    spawnHelper: () => {
      const h = createFakeDuplexHelper({
        onInputText: (text, helper) => {
          callSeq += 1;
          queueMicrotask(() => {
            helper.emitStdout({
              event: 'function_call',
              callId: `call-${callSeq}`,
              name: 'mobile_act',
              args: {
                thought: `Completed: ${text.slice(0, 30)}`,
                actions: [{ type: 'done', reason: `Done #${callSeq}` }],
              },
            });
          });
        },
      });
      helpers.push(h);
      return h.proc;
    },
  });

  await pool.prewarm();

  const engine = new SkyDiveEngine({
    drivers: registry,
    workerPool: pool,
    keepWarmSession: true,
    warmSessionIdleMs: 30_000,
    duplexOptions: {
      fetchImpl: mockFetch.fetchImpl,
      workerPool: pool,
    },
  });

  const waitCompleted = async () => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const snap = engine.getSnapshot();
      if (snap.status === 'completed' || snap.status === 'error') return snap;
      await new Promise((r) => setTimeout(r, 10));
    }
    return engine.getSnapshot();
  };

  try {
    // Run 1: establishes /v1beta/interactions + :webrtc and parks warm session on done.
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-1',
      goal: 'First task',
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-a', keepWarmSession: true },
    });
    const snap1 = await waitCompleted();
    assert.equal(snap1.status, 'completed');
    assert.equal(mockFetch.createCalls, 1);
    assert.equal(mockFetch.webrtcCalls, 1);
    // Warm worker from pool was used on Run 1.
    assert.ok(
      snap1.timelineEvidence.some((e) => e.kind === 'stage_timing' && e.detail === 'helperReadyMs' && e.workerReused === true),
      'Run 1 should record workerReused: true on helperReadyMs',
    );
    // Helper 0 should NOT be closed after Run 1 (parked warm).
    assert.equal(helpers[0]!.killed, false);

    // Run 2: same platform + deviceId + model + apiKey => reuses open WebRTC peer & DataChannel!
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-1',
      goal: 'Second task on same device',
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-a', keepWarmSession: true },
    });
    const snap2 = await waitCompleted();
    assert.equal(snap2.status, 'completed');
    assert.equal(mockFetch.createCalls, 1, 'Second run must NOT repeat POST /v1beta/interactions');
    assert.equal(mockFetch.webrtcCalls, 1, 'Second run must NOT repeat :webrtc handshake');
    assert.ok(
      snap2.timelineEvidence.some((e) => e.kind === 'stage_timing' && e.sessionReused === true),
      'Second run should record sessionReused: true',
    );
    const textTurnsOnHelper0 = helpers[0]!.stdinLines.filter((l) => l.cmd === 'input_text');
    assert.equal(textTurnsOnHelper0.length, 2, 'Second run should send fresh input_text turn on existing helper');

    // Run 3: different deviceId => invalidates & closes parked helper 0 and creates a fresh interaction.
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-2',
      goal: 'Task on different device',
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-a', keepWarmSession: true },
    });
    const snap3 = await waitCompleted();
    assert.equal(snap3.status, 'completed');
    assert.equal(helpers[0]!.killed, true, 'Device change must close old warm session');
    assert.equal(mockFetch.createCalls, 2);

    // Run 4: different API key => invalidates & creates fresh interaction.
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-2',
      goal: 'Task with different key',
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-b', keepWarmSession: true },
    });
    const snap4 = await waitCompleted();
    assert.equal(snap4.status, 'completed');
    assert.equal(mockFetch.createCalls, 3, 'API key change must invalidate warm session');

    // Run 5: different model => invalidates & creates fresh interaction.
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-2',
      goal: 'Task with different model',
      config: { provider: 'gemini-live', model: 'gemini-live-1-preview', apiKey: 'test-key-b', keepWarmSession: true },
    });
    const snap5 = await waitCompleted();
    assert.equal(snap5.status, 'completed');
    assert.equal(mockFetch.createCalls, 4, 'Model change must invalidate warm session');
  } finally {
    engine.dispose();
    pool.dispose();
  }
});

test('P2: Fast-Stream downscales oversized PNG in pure JS and gracefully falls back on JPEG resize failure', async () => {
  // Oversized 1024x768 PNG -> shrinks to <= 512px longest edge.
  const largePng = makePng(1024, 768);
  const largeFrame: CapturedFrame = {
    seq: 1,
    mimeType: 'image/png',
    bytes: largePng,
    capturedAtMs: Date.now(),
    monotonicUs: 1000n,
    diffRatio: 1,
  };

  const prepared = await prepareFastStreamImage(largeFrame);
  assert.equal(prepared.compressed, true);
  assert.equal(prepared.mimeType, 'image/png');
  const dims = readPngDimensions(prepared.bytes);
  assert.ok(dims, 'Prepared output should be valid PNG');
  assert.ok(Math.max(dims.width, dims.height) <= 512, `Expected <=512px longest edge, got ${dims.width}x${dims.height}`);
  assert.equal(dims.width, 512);
  assert.equal(dims.height, 384);
  assert.ok(prepared.bytes.length < largePng.length, 'Downscaled PNG should be smaller than original');

  // Verify runFastStreamTurn sends the downscaled image when attaching a pixel frame.
  let sentImageDataUrl = '';
  const mockFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages?: Array<{ role: string; content: unknown }>;
    };
    const userMsg = body.messages?.find((m) => m.role === 'user');
    if (Array.isArray(userMsg?.content)) {
      const imgPart = userMsg.content.find((p: { type?: string }) => p.type === 'image_url') as
        | { image_url?: { url?: string } }
        | undefined;
      sentImageDataUrl = imgPart?.image_url?.url ?? '';
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'done "ok"' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  await runFastStreamTurn(
    { provider: 'gemini-live', model: 'gemini-3.1-flash-lite-preview', apiKey: 'test-key' },
    {
      goal: 'Tap the red icon',
      frame: largeFrame,
      frameAgeMs: 0,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 2,
      uiTreeLines: [],
    },
    undefined,
    undefined,
    mockFetch,
  );
  assert.ok(sentImageDataUrl.startsWith('data:image/png;base64,'));
  const decodedSent = Buffer.from(sentImageDataUrl.slice('data:image/png;base64,'.length), 'base64');
  const sentDims = readPngDimensions(decodedSent);
  assert.deepEqual(sentDims, { width: 512, height: 384 });

  // Small PNG (<= 512px and <= 40 KiB) passes through untouched.
  const smallPng = makePng(128, 128);
  const smallPrepared = await prepareFastStreamImage({ ...largeFrame, bytes: smallPng });
  assert.equal(smallPrepared.compressed, false);
  assert.equal(smallPrepared.bytes, smallPng);

  // Oversized JPEG with unavailable resize helper falls back cleanly to original bytes without throwing.
  const fakeLargeJpeg = Buffer.alloc(60 * 1024, 0xff);
  fakeLargeJpeg[0] = 0xff;
  fakeLargeJpeg[1] = 0xd8;
  const jpegPrepared = await prepareFastStreamImage(
    { ...largeFrame, mimeType: 'image/jpeg', bytes: fakeLargeJpeg },
    {
      jpegResizer: async () => null,
    },
  );
  assert.equal(jpegPrepared.compressed, false);
  assert.equal(jpegPrepared.bytes, fakeLargeJpeg);

  // Oversized JPEG with working downscale helper returns resized bytes.
  const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const jpegResized = await prepareFastStreamImage(
    { ...largeFrame, mimeType: 'image/jpeg', bytes: fakeLargeJpeg },
    {
      jpegResizer: async () => tinyJpeg,
    },
  );
  assert.equal(jpegResized.compressed, true);
  assert.equal(jpegResized.bytes, tinyJpeg);
});

test('P3: Cross-session warmUiTree() avoids cold fetch on start() and in-batch same-target taps reuse coordinates (~0ms)', async () => {
  let slowUiTreeAfterFirst = false;
  const mockDriver = makeMockDriver({
    onGetRawUiTree: async (callNum) => {
      if (slowUiTreeAfterFirst && callNum > 1) {
        await new Promise((r) => setTimeout(r, 400));
      }
      return [
        {
          role: 'button',
          testId: 'btn-toggle-pinned',
          label: 'Pin',
          visible: true,
          enabled: true,
          bounds: { x: 0.2, y: 0.4, width: 0.2, height: 0.1 },
        },
        {
          role: 'button',
          testId: 'btn-other',
          label: 'Other',
          visible: true,
          enabled: true,
          bounds: { x: 0.6, y: 0.7, width: 0.2, height: 0.1 },
        },
        {
          role: 'text',
          label: 'Header',
          visible: true,
          enabled: true,
          bounds: { x: 0.1, y: 0.05, width: 0.8, height: 0.05 },
        },
      ];
    },
  });
  const registry = new DriverRegistry([mockDriver.driver]);

  // SSE stream emitting: tap @"btn-toggle-pinned" -> wait 50 -> tap @"btn-toggle-pinned" -> done
  const sseFetch: typeof fetch = async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"tap @\\"btn-toggle-pinned\\"\\n"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"wait 50\\n"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"tap @\\"btn-toggle-pinned\\"\\n"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"done \\"toggled twice\\"\\n"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        for (const c of chunks) controller.enqueue(enc.encode(c));
        controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  const engine = new SkyDiveEngine({
    drivers: registry,
    fetchImpl: sseFetch,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 120,
  });

  try {
    // Pre-warm UI tree BEFORE engine.start() (as Preview Hub does on device preview/selection).
    const prewarmed = await engine.warmUiTree('ios', 'sim-device-1');
    assert.ok(prewarmed && prewarmed.length === 3);
    assert.equal(mockDriver.uiTreeCalls, 1);

    // Enable 400ms latency on any subsequent getRawUiTree call to prove neither start() nor the
    // second same-target tap stalls on a mid-batch UI tree re-fetch.
    slowUiTreeAfterFirst = true;

    const tStart = Date.now();
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-1',
      goal: 'Toggle pin twice',
      config: {
        provider: 'gemini-live',
        model: 'gemini-3.1-flash-lite-preview',
        apiKey: 'test-key',
        maxActionsPerBatch: 4,
      },
    });

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const elapsedMs = Date.now() - tStart;
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed');
    assert.equal(mockDriver.tapPoints.length, 2, 'Both same-target taps should execute');
    assert.equal(mockDriver.tapPoints[0]!.deviceId, 'sim-device-1');
    assert.ok(Math.abs(mockDriver.tapPoints[0]!.x - 0.3) < 1e-6);
    assert.ok(Math.abs(mockDriver.tapPoints[0]!.y - 0.45) < 1e-6);
    assert.deepEqual(mockDriver.tapPoints[1], mockDriver.tapPoints[0]);
    // Total runtime should be well under the 400ms slow UI tree penalty!
    assert.ok(elapsedMs < 350, `Expected <350ms without mid-batch UI tree stall, got ${elapsedMs}ms`);
    assert.equal(
      mockDriver.uiTreeCalls,
      1,
      'start() + both same-target taps must incur 0 extra getRawUiTree() calls when pre-warmed',
    );
  } finally {
    engine.dispose();
  }
});

test('Live WebRTC: schedulePostActionUrgentFramePush does not cancel post-action uiTreeRefreshTimer (Tap #2 hits warm refreshed cache)', async () => {
  let collapsed = false;
  let tapCount = 0;
  let uiTreeCallsBeforeTap2 = 0;
  let uiTreeCallsDuringTap2 = 0;
  let inTap2 = false;

  const mockDriver = makeMockDriver({
    onGetRawUiTree: async () => {
      if (inTap2) {
        uiTreeCallsDuringTap2 += 1;
        await new Promise((r) => setTimeout(r, 350));
      }
      if (!collapsed) {
        return [
          {
            role: 'button',
            testId: 'btn-toggle-pinned',
            label: 'Collapse Pinned',
            visible: true,
            enabled: true,
            bounds: { x: 0.2, y: 0.4, width: 0.2, height: 0.1 },
          },
        ];
      }
      return [
        {
          role: 'button',
          testId: 'btn-toggle-pinned',
          label: 'Expand Pinned',
          visible: true,
          enabled: true,
          bounds: { x: 0.5, y: 0.6, width: 0.2, height: 0.1 },
        },
      ];
    },
    onTapPoint: () => {
      tapCount += 1;
      if (tapCount === 1) {
        collapsed = true;
      }
    },
  });

  const registry = new DriverRegistry([mockDriver.driver]);
  const mockFetch = makeMockDuplexFetch();
  let step = 0;

  const pool = new DuplexWorkerPool({
    spawnHelper: () => {
      const h = createFakeDuplexHelper({
        onInputText: (_text, helper) => {
          step = 1;
          setTimeout(() => {
            helper.emitStdout({
              event: 'function_call',
              callId: 'c-tap-1',
              name: 'mobile_act',
              args: {
                thought: 'Collapse pinned',
                actions: [{ type: 'tap', target: 'Collapse Pinned' }],
              },
            });
          }, 30);
        },
        onFunctionResult: (msg, helper) => {
          if (msg.callId === 'c-tap-1' && step === 1) {
            step = 2;
            // Wait longer than postActionSettleMs (25ms) so BOTH urgent frame push and
            // background uiTreeRefreshTimer complete before Tap #2 arrives.
            setTimeout(() => {
              uiTreeCallsBeforeTap2 = mockDriver.uiTreeCalls;
              inTap2 = true;
              helper.emitStdout({
                event: 'function_call',
                callId: 'c-tap-2',
                name: 'mobile_act',
                args: {
                  thought: 'Expand pinned',
                  actions: [{ type: 'tap', target: 'Expand Pinned' }],
                },
              });
            }, 90);
          } else if (msg.callId === 'c-tap-2' && step === 2) {
            inTap2 = false;
            step = 3;
            setTimeout(() => {
              helper.emitStdout({
                event: 'function_call',
                callId: 'c-done',
                name: 'mobile_act',
                args: {
                  thought: 'All done',
                  actions: [{ type: 'done', reason: 'Collapsed and restored' }],
                },
              });
            }, 20);
          }
        },
      });
      return h.proc;
    },
  });

  await pool.prewarm();

  const engine = new SkyDiveEngine({
    drivers: registry,
    workerPool: pool,
    uiTreeCacheTtlMs: 5000,
    postActionSettleMs: 25,
    duplexOptions: {
      fetchImpl: mockFetch.fetchImpl,
      workerPool: pool,
    },
  });

  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'sim-device-1',
      goal: 'Collapse then restore pinned',
      config: {
        provider: 'gemini-live',
        model: 'gemini-live-1',
        apiKey: 'test-key',
        maxActionsPerBatch: 1,
      },
    });

    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed' && engine.getSnapshot().status !== 'error') {
      await new Promise((r) => setTimeout(r, 15));
    }
    const snap = engine.getSnapshot();
    assert.equal(snap.status, 'completed', `Expected completed, got ${snap.status}: ${snap.lastError}`);
    assert.equal(mockDriver.tapPoints.length, 2);
    assert.ok(Math.abs(mockDriver.tapPoints[0]!.x - 0.3) < 1e-6);
    assert.ok(Math.abs(mockDriver.tapPoints[1]!.x - 0.6) < 1e-6, 'Tap #2 must resolve from refreshed post-Tap-1 UI tree');
    assert.ok(Math.abs(mockDriver.tapPoints[1]!.y - 0.65) < 1e-6);
    assert.ok(uiTreeCallsBeforeTap2 >= 2, `Expected background post-Tap-1 UI tree refresh before Tap #2, got ${uiTreeCallsBeforeTap2}`);
    assert.equal(uiTreeCallsDuringTap2, 0, 'Tap #2 must hit warm refreshed UI tree with 0 synchronous getRawUiTree stalls');
    const urgentFrames = snap.timelineEvidence.filter((e) => e.kind === 'frame_sent' && e.detail === 'post_action_urgent');
    assert.ok(urgentFrames.length >= 1, 'Expected post_action_urgent frame push to still fire');
  } finally {
    engine.dispose();
    pool.dispose();
  }
});

test('P2 persistent worker: downscales real 604x1312 Retina JPEG within 150ms budget and safely handles missing Python', async (t) => {
  try {
    // Missing python binary gracefully falls back without throwing and marks cooldown.
    const fakeJpeg = Buffer.alloc(60 * 1024, 0xaa);
    fakeJpeg[0] = 0xff;
    fakeJpeg[1] = 0xd8;
    const missing = await prepareFastStreamImage(
      { bytes: fakeJpeg, mimeType: 'image/jpeg' },
      { pythonBin: '/nonexistent/python-binary-for-test', jpegTimeoutMs: 150 },
    );
    assert.equal(missing.compressed, false);
    assert.equal(missing.bytes, fakeJpeg);

    const pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
    let retinaJpeg: Buffer | null = null;
    try {
      const b64 = execFileSync(
        pythonBin,
        [
          '-c',
          [
            'import base64, io',
            'from PIL import Image, ImageDraw',
            'img = Image.new("RGB", (604, 1312), (245, 244, 240))',
            'draw = ImageDraw.Draw(img)',
            'for y in range(0, 1312, 16):',
            '    draw.rectangle([20, y, 580, y + 10], fill=((y * 7) % 255, (y * 13) % 255, (y * 19) % 255))',
            'out = io.BytesIO()',
            'img.save(out, format="JPEG", quality=85)',
            'print(base64.b64encode(out.getvalue()).decode("ascii"))',
          ].join('\n'),
        ],
        { encoding: 'utf8', timeout: 10_000 },
      ).trim();
      if (b64) retinaJpeg = Buffer.from(b64, 'base64');
    } catch {
      retinaJpeg = null;
    }

    if (!retinaJpeg) {
      t.skip('Pillow (PIL) is not available in current Python environment');
      return;
    }

    const origDims = readJpegDimensions(retinaJpeg);
    assert.deepEqual(origDims, { width: 604, height: 1312 });
    assert.ok(retinaJpeg.length > 40 * 1024, `Expected >40 KiB Retina JPEG, got ${retinaJpeg.length}`);

    const warmed = await prewarmFastStreamImageResizer(pythonBin);
    assert.equal(warmed, true, 'Persistent PIL worker should prewarm cleanly');

    const t1 = Date.now();
    const res1 = await prepareFastStreamImage(
      { bytes: retinaJpeg, mimeType: 'image/jpeg' },
      { pythonBin, jpegTimeoutMs: 150 },
    );
    const ms1 = Date.now() - t1;

    const t2 = Date.now();
    const res2 = await prepareFastStreamImage(
      { bytes: retinaJpeg, mimeType: 'image/jpeg' },
      { pythonBin, jpegTimeoutMs: 150 },
    );
    const ms2 = Date.now() - t2;

    assert.equal(res1.compressed, true, `Expected compressed JPEG on warm worker (elapsed ${ms1}ms)`);
    assert.equal(res2.compressed, true, `Expected compressed JPEG on 2nd frame (elapsed ${ms2}ms)`);
    assert.ok(ms1 < 150 && ms2 < 150, `Expected <150ms per frame, got ${ms1}ms and ${ms2}ms`);
    assert.equal(res1.height, 512);
    assert.ok((res1.width ?? 999) <= 240, `Expected proportional width ~236, got ${res1.width}`);
    assert.ok(
      res1.finalBytes < retinaJpeg.length * 0.6,
      `Expected meaningful JPEG size reduction: ${retinaJpeg.length} -> ${res1.finalBytes}`,
    );
  } finally {
    disposeFastStreamImageResizer();
  }
});

test('OpenAI direct gpt-6.1-terra uses reasoning_effort=none and max_completion_tokens with HTTP 400 fallback', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let attempt = 0;
  const mockFetch: typeof fetch = async (_url, init) => {
    attempt += 1;
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    if (attempt === 1) {
      return new Response(JSON.stringify({ error: { message: 'Unsupported reasoning_effort' } }), { status: 400 });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: 'tap @"btn-toggle-pinned"\ndone "ok"' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openai-compatible', model: 'gpt-6.1-terra' }),
    'fast-stream',
  );
  const frame: CapturedFrame = {
    seq: 1,
    mimeType: 'image/png',
    bytes: makePng(64, 64),
    capturedAtMs: Date.now(),
    monotonicUs: 1000n,
    diffRatio: 1,
  };
  const out = await runFastStreamTurn(
    {
      provider: 'openai-compatible',
      model: 'gpt-6.1-terra',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-openai',
    },
    {
      goal: 'Toggle pinned',
      frame,
      frameAgeMs: 0,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 3,
      uiTreeLines: ['[button] id="btn-toggle-pinned" label="Collapse Pinned" @(0.74,0.35)', '[text] "A"', '[text] "B"'],
    },
    undefined,
    undefined,
    mockFetch,
  );
  assert.equal(out.commands.length, 2);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]!.reasoning_effort, 'none');
  assert.equal(bodies[0]!.max_completion_tokens, 128);
  assert.equal(bodies[0]!.max_tokens, undefined);
  assert.equal(bodies[1]!.reasoning_effort, undefined);
  assert.equal(bodies[1]!.temperature, undefined);
  assert.equal(bodies[1]!.max_completion_tokens, 512);
});

test('OpenAI gpt-live-1.2 routes to live-webrtc, pins api.openai.com, and negotiates single-HTTP /v1/live/sessions with Responses delegation', async () => {
  assert.equal(isOpenAiLiveModel('gpt-live-1.2'), true);
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openai-compatible', model: 'gpt-live-1.2' }),
    'live-webrtc',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openrouter', model: 'openai/gpt-live-1.2' }),
    'fast-stream',
  );
  assert.equal(resolveOpenAiLiveOrigin('https://api.openai.com/v1'), 'https://api.openai.com');
  assert.throws(() => resolveOpenAiLiveOrigin('https://evil.example.com/v1'));

  const payload = buildOpenAiLiveSessionPayload(
    { provider: 'openai-compatible', model: 'gpt-live-1.2', baseUrl: 'https://api.openai.com/v1' },
    'Tap Pin',
    'v=0\r\n',
  );
  const sessionObj = payload.session as Record<string, unknown>;
  assert.equal(sessionObj.model, 'gpt-live-1.2');
  const delegation = sessionObj.delegation as Record<string, unknown>;
  assert.equal(delegation.type, 'responses');
  assert.equal((delegation.responses as Record<string, unknown>).model, 'gpt-6.1-terra');

  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return new Response(
      JSON.stringify({
        session: { id: 'live_test_123' },
        transport: {
          type: 'webrtc',
          sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=candidate:1 1 udp 2122260223 127.0.0.1 50000 typ host\r\n',
        },
      }),
      { status: 201, headers: { 'content-type': 'application/json' } },
    );
  };

  let fakeHelper!: FakeHelperProc;
  const pool = new DuplexWorkerPool({
    spawnHelper: () => {
      fakeHelper = createFakeDuplexHelper();
      return fakeHelper.proc;
    },
  });
  await pool.prewarm();

  let ready = false;
  const session = new GeminiDuplexWebRtcSession(
    {
      provider: 'openai-compatible',
      model: 'gpt-live-1.2',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-openai',
    },
    {
      onReady: () => { ready = true; },
      onToolCall: async () => ({ ok: true }),
      onComplete: () => {},
      onError: (err) => { throw err; },
      onClose: () => {},
    },
    {
      fetchImpl: mockFetch,
      workerPool: pool,
    },
  );

  try {
    await session.connect('Tap Pin');
    assert.equal(ready, true);
    assert.equal(requests.length, 1, 'OpenAI Live WebRTC should negotiate in 1 HTTP call');
    assert.equal(requests[0]!.url, 'https://api.openai.com/v1/live/sessions');
    const initCmd = fakeHelper.stdinLines.find((l) => l.cmd === 'init');
    assert.equal(initCmd?.protocol, 'openai');
    assert.equal(initCmd?.dcLabel, 'oai-events');
  } finally {
    session.close();
    pool.dispose();
  }
});
