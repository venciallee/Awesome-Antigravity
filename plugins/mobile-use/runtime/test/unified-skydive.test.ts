import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, RawUiNode } from '../src/drivers/types.ts';
import {
  credentialScope,
  HubCredentials,
  type KeyStore,
} from '../src/skydive/credentials.ts';
import { DUPLEX_AIORTC_HELPER_SCRIPT } from '../src/skydive/duplex-webrtc.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import {
  buildSkyDiveFastLinePrompt,
  resolveOpenAiCompatibleEndpoint,
  runFastStreamTurn,
  shouldAttachFastStreamImage,
  StreamLineCommandParser,
} from '../src/skydive/providers.ts';
import {
  GOOGLE_OPENAI_BASE_URL,
  resolveSkyDiveTransportMode,
  sanitizeSkyDiveConfig,
  type CapturedFrame,
  type SkyDiveConfig,
} from '../src/skydive/types.ts';

function memoryKeyStore(): KeyStore {
  const map = new Map<string, string>();
  return {
    available: true,
    async has(k) { return map.has(k); },
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async remove(k) { map.delete(k); },
  };
}

function makeFakeFrame(seq = 1, byteFill = 0x42): CapturedFrame {
  const bytes = Buffer.alloc(128, byteFill);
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
    async listDevices() { return []; },
    async getRawUiTree() { return []; },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey() {},
    async launchApp() {},
    async takeScreenshot() {},
    async previewJpeg() {
      shotCount += 1;
      const buf = Buffer.alloc(256, (shotCount * 37) & 0xff);
      buf[0] = 0xff;
      buf[1] = 0xd8;
      return buf;
    },
    ...overrides,
  };
}

function makeFakeSseResponse(chunks: Array<{ delayMs: number; text: string }>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const item of chunks) {
        if (item.delayMs > 0) {
          await new Promise((r) => setTimeout(r, item.delayMs));
        }
        controller.enqueue(encoder.encode(item.text));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

test('resolveSkyDiveTransportMode routes models and shares vendor:google credential scope', async () => {
  // live-webrtc models
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-live-1' }),
    'live-webrtc',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-live-duplex-1' }),
    'live-webrtc',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'models/gemini-live-1' }),
    'live-webrtc',
  );

  // fast-stream models (including flash-lite under provider: 'gemini-live')
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-3.1-flash-lite' }),
    'fast-stream',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-3.5-flash-lite' }),
    'fast-stream',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-2.5-flash' }),
    'fast-stream',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openai-compatible', model: 'deepseek-flash' }),
    'fast-stream',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openai-compatible', model: 'gpt-4o-mini' }),
    'fast-stream',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'openrouter', model: 'openai/gpt-6.1-terra' }),
    'fast-stream',
  );

  // legacy non-Interactions gemini-live models -> live-ws
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-live-2.5-flash-preview' }),
    'live-ws',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-2.5-flash-native-audio-preview' }),
    'live-ws',
  );
  assert.equal(
    resolveSkyDiveTransportMode({ provider: 'gemini-live', model: 'gemini-2.0-flash-live-001' }),
    'live-ws',
  );

  // Seamless Google OpenAI-compat endpoint routing under provider: 'gemini-live'
  const flashUnderLive = sanitizeSkyDiveConfig({
    provider: 'gemini-live',
    model: 'gemini-3.1-flash-lite',
    apiKey: 'test-google-key',
  });
  assert.equal(
    resolveOpenAiCompatibleEndpoint(flashUnderLive),
    `${GOOGLE_OPENAI_BASE_URL}/chat/completions`,
  );

  // Shared vendor:google credential scope without re-entering API key
  assert.equal(credentialScope(flashUnderLive), 'vendor:google');
  assert.equal(
    credentialScope(sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-1' })),
    'vendor:google',
  );
  assert.throws(
    () => credentialScope(sanitizeSkyDiveConfig({
      provider: 'gemini-live',
      model: 'gemini-3.1-flash-lite',
      baseUrl: 'https://evil.example.com/v1',
    })),
    /Invalid Gemini Live endpoint/,
  );

  const creds = new HubCredentials(memoryKeyStore());
  await creds.save({ provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-shared-google-key' });
  const resolvedFlash = await creds.resolve({ provider: 'gemini-live', model: 'gemini-3.1-flash-lite' });
  assert.equal(resolvedFlash.apiKey, 'test-shared-google-key');
  const statusFlash = await creds.status({ provider: 'gemini-live', model: 'gemini-3.1-flash-lite' });
  assert.equal(statusFlash.scope, 'vendor:google');
  assert.equal(statusFlash.hasApiKey, true);
  assert.equal(statusFlash.transportMode, 'fast-stream');
});

test('StreamLineCommandParser handles chunk splits, quotes, semantic targets, and JSON fallback', () => {
  assert.match(buildSkyDiveFastLinePrompt('Stay in Settings'), /tap @"<id or exact visible label>"/);
  assert.match(buildSkyDiveFastLinePrompt('Stay in Settings'), /Stay in Settings/);

  const parser = new StreamLineCommandParser({ maxActions: 6 });
  const streamed: unknown[] = [];

  // Feed split across arbitrary chunk boundaries
  const fragments = [
    'thought: I see the ',
    'Search bar\ntap @"Sea',
    'rch \\"Main\\""\n',
    'type "hello \\"world\\"" sub',
    'mit\r\nswipe 0.5 0.8 -> 0.5 0.2 220\n',
    'key enter\nwait 300\ndone "completed',
    ' cleanly"',
  ];
  for (const frag of fragments) {
    const step = parser.feed(frag);
    streamed.push(...step.commands);
  }
  // 5 newline-terminated commands arrived before flush
  assert.equal(streamed.length, 5);
  const flushed = parser.flush();
  assert.equal(flushed.usedJsonFallback, false);
  assert.equal(flushed.thought, 'I see the Search bar');
  assert.equal(flushed.commands.length, 1);
  assert.equal(flushed.allCommands.length, 6);
  assert.deepEqual(flushed.allCommands[0], { type: 'tap', target: 'Search "Main"' });
  assert.deepEqual(flushed.allCommands[1], { type: 'type', text: 'hello "world"', submit: true });
  assert.deepEqual(flushed.allCommands[2], {
    type: 'swipe',
    from: { x: 0.5, y: 0.8 },
    to: { x: 0.5, y: 0.2 },
    durationMs: 220,
  });
  assert.deepEqual(flushed.allCommands[3], { type: 'key', key: 'enter' });
  assert.deepEqual(flushed.allCommands[4], { type: 'wait', ms: 300 });
  assert.deepEqual(flushed.allCommands[5], { type: 'done', reason: 'completed cleanly' });

  // JSON fallback when a model returns JSON object instead of line DSL
  const jsonParser = new StreamLineCommandParser({ maxActions: 2 });
  const r1 = jsonParser.feed('```json\n{"thought":"Tap OK","actions":[{"type":"tap","x":0.4,"y":0.6}]}');
  assert.equal(r1.commands.length, 1, 'a complete JSON action does not wait for the end of the reply');
  const r2 = jsonParser.feed('\n```');
  assert.equal(r2.commands.length, 0);
  const jf = jsonParser.flush();
  assert.equal(jf.usedJsonFallback, true);
  assert.equal(jf.thought, 'Tap OK');
  assert.deepEqual(jf.allCommands, [{ type: 'tap', x: 0.4, y: 0.6, label: undefined }]);
});

test('runFastStreamTurn and SkyDiveEngine execute line 1 before SSE stream ends (firstActionMs < streamEndMs)', async () => {
  let requestedUrl = '';
  let requestedStreamFlag = false;
  let tapExecutedAt = 0;
  let streamClosedAt = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    requestedUrl = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
    requestedStreamFlag = body.stream === true;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await new Promise((r) => setTimeout(r, 15));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'thought: Tap settings now\n' } }] })}\n\n`),
        );
        await new Promise((r) => setTimeout(r, 10));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'tap 0.25 0.50\n' } }] })}\n\n`),
        );
        // Hold stream open for 140ms before sending second line + [DONE]
        await new Promise((r) => setTimeout(r, 140));
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done "Tapped settings"\n' } }] })}\n\n`),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        streamClosedAt = Date.now();
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  // Direct runFastStreamTurn timing check
  const directConfig: SkyDiveConfig = sanitizeSkyDiveConfig({
    provider: 'gemini-live',
    model: 'gemini-3.1-flash-lite',
    apiKey: 'test-key',
  });
  const directCallbacks: Array<{ type: string; elapsedMs: number }> = [];
  const directOut = await runFastStreamTurn(
    directConfig,
    {
      goal: 'Open Settings',
      frame: makeFakeFrame(1),
      frameAgeMs: 5,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 2,
    },
    {
      onCommand: (cmd, _idx, elapsedMs) => {
        directCallbacks.push({ type: cmd.type, elapsedMs });
      },
    },
    undefined,
    mockFetch,
  );
  assert.equal(requestedUrl, `${GOOGLE_OPENAI_BASE_URL}/chat/completions`);
  assert.equal(requestedStreamFlag, true);
  assert.ok(directOut.ttftMs !== null && directOut.ttftMs >= 0);
  assert.ok(directOut.firstActionMs !== null);
  assert.ok(
    directOut.firstActionMs! < directOut.streamEndMs - 50,
    `Expected firstActionMs (${directOut.firstActionMs}) to be well before streamEndMs (${directOut.streamEndMs})`,
  );
  assert.equal(directCallbacks.length, 2);
  assert.equal(directCallbacks[0]!.type, 'tap');

  // End-to-end SkyDiveEngine execution while stream is still open
  const taps: Array<{ x: number; y: number }> = [];
  const driver = makeMockDriver({
    async tapPoint(_id, pt) {
      tapExecutedAt = Date.now();
      taps.push(pt);
    },
  });
  const registry = new DriverRegistry([driver]);
  const engine = new SkyDiveEngine({ drivers: registry, fetchImpl: mockFetch });

  await engine.start({
    platform: 'ios',
    deviceId: 'test-sim-001',
    goal: 'Tap Settings',
    config: { provider: 'gemini-live', model: 'gemini-3.1-flash-lite', apiKey: 'test-key' },
  });

  // Wait for completion
  const deadline = Date.now() + 3000;
  while (engine.getSnapshot().status === 'running' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const snap = engine.getSnapshot();
  engine.stop();

  assert.equal(snap.status, 'completed');
  assert.equal(snap.transportMode, 'fast-stream');
  assert.equal(taps.length, 1);
  assert.ok(tapExecutedAt > 0 && streamClosedAt > 0);
  assert.ok(
    tapExecutedAt < streamClosedAt,
    `Expected tap (${tapExecutedAt}) to execute before SSE stream closed (${streamClosedAt})`,
  );
  assert.ok(snap.stats.ttftMs !== null);
  assert.ok(snap.stats.firstActionMs !== null);
  assert.ok(snap.timelineEvidence.some((e) => e.kind === 'ttft'));
  assert.ok(snap.timelineEvidence.some((e) => e.kind === 'first_action'));

  // Non-streaming application/json fallback compatibility
  const jsonFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ thought: 'Fallback JSON', actions: [{ type: 'tap', x: 0.5, y: 0.5 }] }) } }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const fallbackOut = await runFastStreamTurn(
    directConfig,
    {
      goal: 'Fallback check',
      frame: makeFakeFrame(2),
      frameAgeMs: 0,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 1,
    },
    undefined,
    undefined,
    jsonFetch,
  );
  assert.equal(fallbackOut.usedJsonFallback, true);
  assert.equal(fallbackOut.commands.length, 1);
  assert.equal(fallbackOut.commands[0]!.type, 'tap');
});

test('Background warm UI tree cache hits in ~0ms, invalidates on tap, and refreshes asynchronously', async () => {
  let treeFetchCount = 0;
  let tapCount = 0;
  const nodesPhase1: RawUiNode[] = [
    {
      type: 'Button',
      label: 'Continue',
      text: 'Continue',
      visible: true,
      enabled: true,
      bounds: { x: 0.2, y: 0.4, width: 0.2, height: 0.1 },
    },
  ];
  const nodesPhase2: RawUiNode[] = [
    {
      type: 'Button',
      label: 'Confirm',
      text: 'Confirm',
      visible: true,
      enabled: true,
      bounds: { x: 0.6, y: 0.7, width: 0.2, height: 0.1 },
    },
  ];

  const driver = makeMockDriver({
    async getRawUiTree() {
      treeFetchCount += 1;
      await new Promise((r) => setTimeout(r, 50));
      return tapCount === 0 ? nodesPhase1 : nodesPhase2;
    },
    async tapPoint() {
      tapCount += 1;
    },
  });

  let turnIdx = 0;
  const registry = new DriverRegistry([driver]);
  const engine = new SkyDiveEngine({
    drivers: registry,
    uiTreeCacheTtlMs: 2000,
    postActionSettleMs: 20,
    httpBurstSettleMs: 90,
    customTurnRunner: async () => {
      turnIdx += 1;
      if (turnIdx === 1) {
        // Wait briefly so the session-start async warm fetch has populated the cache
        await new Promise((r) => setTimeout(r, 80));
        return {
          thought: 'Tap Continue via semantic target',
          commands: [{ type: 'tap', target: 'Continue' }],
          rttMs: 10,
        };
      }
      // Wait briefly so the post-tap async refresh has populated phase 2
      await new Promise((r) => setTimeout(r, 80));
      return {
        thought: 'Tap Confirm and finish',
        commands: [{ type: 'tap', target: 'Confirm' }, { type: 'done', reason: 'Both tapped' }],
        rttMs: 10,
      };
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'test-sim-cache',
    goal: 'Tap Continue then Confirm',
    config: { provider: 'openai-compatible', model: 'deepseek-flash', apiKey: 'test-key' },
  });

  const deadline = Date.now() + 3000;
  while (engine.getSnapshot().status === 'running' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const snap = engine.getSnapshot();
  engine.stop();

  assert.equal(snap.status, 'completed');
  assert.equal(tapCount, 2);
  // 1 warm on start + 1 async post-settle refresh after tap 1 (tap 2 is immediately followed by done/stop)
  assert.ok(treeFetchCount >= 2 && treeFetchCount <= 3, `Expected 2-3 tree fetches, got ${treeFetchCount}`);
  const tapExecs = snap.recentEvents.filter((e) => e.kind === 'exec' && e.command.type === 'tap');
  assert.equal(tapExecs.length, 2);
  for (const ev of tapExecs) {
    assert.equal(ev.kind, 'exec');
    // Cached semantic tap should resolve without waiting for the 50ms getRawUiTree()
    assert.ok(ev.latencyMs < 35, `Expected warm cache hit (<35ms), got ${ev.latencyMs}ms`);
    assert.ok(ev.command.type === 'tap' && Number.isFinite(ev.command.x) && Number.isFinite(ev.command.y));
  }
});

test('Stale pre-tap in-flight UI tree fetch cannot overwrite post-tap UI tree cache', async () => {
  let fetchIndex = 0;
  let releaseStaleFetch!: () => void;
  const staleGate = new Promise<void>((resolve) => {
    releaseStaleFetch = resolve;
  });
  const tappedPoints: Array<{ x: number; y: number }> = [];

  const staleNodes: RawUiNode[] = [
    {
      type: 'Button',
      label: 'TargetButton',
      text: 'TargetButton',
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
    },
  ];
  const freshNodes: RawUiNode[] = [
    {
      type: 'Button',
      label: 'TargetButton',
      text: 'TargetButton',
      visible: true,
      enabled: true,
      bounds: { x: 0.7, y: 0.7, width: 0.1, height: 0.1 },
    },
  ];

  const driver = makeMockDriver({
    async getRawUiTree() {
      fetchIndex += 1;
      if (fetchIndex === 1) {
        // Initial warm fetch hangs until AFTER tap 1 + post-tap refresh complete
        await staleGate;
        return staleNodes;
      }
      return freshNodes;
    },
    async tapPoint(_dev, pt) {
      tappedPoints.push(pt);
    },
  });

  let turnIdx = 0;
  const registry = new DriverRegistry([driver]);
  const engine = new SkyDiveEngine({
    drivers: registry,
    uiTreeCacheTtlMs: 2000,
    postActionSettleMs: 15,
    httpBurstSettleMs: 30,
    customTurnRunner: async () => {
      turnIdx += 1;
      if (turnIdx === 1) {
        // Coordinate tap triggers cache invalidation while fetch #1 is still in-flight
        return {
          thought: 'Tap first button by coords',
          commands: [{ type: 'tap', x: 0.5, y: 0.5 }],
          rttMs: 5,
        };
      }
      // Wait for post-tap refresh #2 to populate freshNodes, then release stale fetch #1
      await new Promise((r) => setTimeout(r, 40));
      releaseStaleFetch();
      await new Promise((r) => setTimeout(r, 20));
      return {
        thought: 'Tap TargetButton semantically after stale fetch finishes',
        commands: [{ type: 'tap', target: 'TargetButton' }, { type: 'done', reason: 'Verified fresh cache' }],
        rttMs: 5,
      };
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'test-sim-race',
    goal: 'Verify stale UI tree does not overwrite cache',
    config: { provider: 'openai-compatible', model: 'deepseek-flash', apiKey: 'test-key' },
  });

  const deadline = Date.now() + 3000;
  while (engine.getSnapshot().status === 'running' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const snap = engine.getSnapshot();
  engine.stop();

  assert.equal(snap.status, 'completed');
  assert.equal(tappedPoints.length, 2);
  // Second tap MUST hit freshNodes center (0.75, 0.75), NOT staleNodes (0.15, 0.15)
  assert.ok(Math.abs(tappedPoints[1]!.x - 0.75) < 0.01, `Expected fresh x=0.75, got ${tappedPoints[1]!.x}`);
  assert.ok(Math.abs(tappedPoints[1]!.y - 0.75) < 0.01, `Expected fresh y=0.75, got ${tappedPoints[1]!.y}`);
});

test('live-webrtc returns tool_result immediately without postActionVerifyMs block and pushes urgent post-action frame', async () => {
  // Verify Python helper includes urgent frame wakeup logic
  assert.match(DUPLEX_AIORTC_HELPER_SCRIPT, /_urgent_event/);
  assert.match(DUPLEX_AIORTC_HELPER_SCRIPT, /push_frame\(self, raw_bytes, urgent=False\)/);

  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sentToHelper: Array<Record<string, unknown>> = [];
  let stdinBuf = '';
  let toolResultReceivedAt = 0;
  let urgentFrameReceivedAt = 0;
  let functionCallSentAt = 0;

  const fakeProc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    killed: false,
    kill() {
      this.killed = true;
      return true;
    },
  }) as unknown as ChildProcess;

  stdin.on('data', (chunk: Buffer) => {
    stdinBuf += chunk.toString('utf8');
    let nl = stdinBuf.indexOf('\n');
    while (nl !== -1) {
      const line = stdinBuf.slice(0, nl).trim();
      stdinBuf = stdinBuf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        sentToHelper.push(msg);
        if (msg.cmd === 'init') {
          stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n', type: 'offer' })}\n`);
        } else if (msg.cmd === 'answer') {
          stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
          stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events', origin: 'local' })}\n`);
        } else if (msg.cmd === 'function_result') {
          toolResultReceivedAt = Date.now();
        } else if (msg.cmd === 'frame' && msg.urgent === true) {
          urgentFrameReceivedAt = Date.now();
          stdout.write(`${JSON.stringify({ event: 'interaction_complete', status: 'completed', reason: 'done_after_urgent' })}\n`);
        }
      }
      nl = stdinBuf.indexOf('\n');
    }
  });

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'inter_test_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes(':webrtc')) {
      return new Response(
        JSON.stringify({ answer_sdp: 'v=0\r\na=candidate:1 1 udp 2122260223 192.0.2.1 54400 typ host\r\n' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('not found', { status: 404 });
  };

  const driver = makeMockDriver({
    async tapPoint() {
      await new Promise((r) => setTimeout(r, 15));
    },
  });
  const registry = new DriverRegistry([driver]);
  const engine = new SkyDiveEngine({
    drivers: registry,
    postActionVerifyMs: 500, // Large value to prove tool_result is NOT blocked by it
    postActionSettleMs: 40,
    duplexOptions: {
      fetchImpl: mockFetch,
      targetFps: 1, // Normal pacing is 1000ms
      probeAvailability: () => ({ available: true }),
      spawnHelper: () => {
        setTimeout(() => {
          stdout.write(`${JSON.stringify({ event: 'ready' })}\n`);
        }, 5);
        return fakeProc;
      },
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'test-sim-webrtc',
    goal: 'Tap center button',
    config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-google-key' },
  });

  // Wait until WebRTC session is running
  const connectDeadline = Date.now() + 2000;
  while (engine.getSnapshot().status === 'connecting' && Date.now() < connectDeadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(engine.getSnapshot().status, 'running');
  assert.equal(engine.getSnapshot().transportMode, 'live-webrtc');

  // Inject a tool call from Gemini Live WebRTC
  functionCallSentAt = Date.now();
  stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-fast-1',
      name: 'mobile_act',
      args: { thought: 'Tap center', actions: [{ type: 'tap', x: 0.5, y: 0.5 }] },
    })}\n`,
  );

  // Wait for completion triggered after urgent post-action frame push
  const doneDeadline = Date.now() + 2000;
  while (engine.getSnapshot().status === 'running' && Date.now() < doneDeadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  const snap = engine.getSnapshot();
  engine.stop();

  assert.equal(snap.status, 'completed');
  assert.ok(toolResultReceivedAt > 0, 'Expected function_result to be sent');
  const toolRoundTripMs = toolResultReceivedAt - functionCallSentAt;
  assert.ok(
    toolRoundTripMs < 250,
    `Expected immediate tool_result (<250ms, not blocked by 500ms postActionVerifyMs), got ${toolRoundTripMs}ms`,
  );
  assert.ok(urgentFrameReceivedAt > 0, 'Expected urgent post-action frame to be pushed');
  const urgentDelayMs = urgentFrameReceivedAt - toolResultReceivedAt;
  assert.ok(
    urgentDelayMs < 300,
    `Expected event-driven urgent frame push (<300ms instead of 1000ms 1 FPS tick), got ${urgentDelayMs}ms`,
  );
  assert.ok(
    sentToHelper.some((m) => m.cmd === 'frame' && m.urgent === true),
    'Expected helper stdin to receive { cmd: "frame", urgent: true }',
  );
  assert.ok(
    snap.timelineEvidence.some((e) => e.kind === 'frame_sent' && e.detail === 'post_action_urgent'),
    'Expected post_action_urgent frame_sent evidence',
  );
});

test('Fast-Stream sends reasoning_effort=minimal with HTTP 400 fallback, uses compact UI tree without image when rich, and carries rolling turnHistory', async () => {
  const frame = makeFakeFrame(1);
  const richUiLines = [
    '@e1 [Button] "Collapse Pinned" id=btn-toggle-pinned center=[0.739,0.352]',
    '@e2 [Cell] "Release Checklist" id=drawer-conv-1 center=[0.42,0.41]',
    '@e3 [StaticText] "Projects" id=project-header center=[0.2,0.52]',
  ];

  assert.equal(
    shouldAttachFastStreamImage({
      goal: 'Collapse Pinned then expand Pinned',
      frame,
      frameAgeMs: 5,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 3,
      uiTreeLines: richUiLines,
    }),
    false,
  );
  assert.equal(
    shouldAttachFastStreamImage({
      goal: 'Check if the card color is RED',
      frame,
      frameAgeMs: 5,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 3,
      uiTreeLines: richUiLines,
    }),
    true,
  );
  assert.equal(
    shouldAttachFastStreamImage({
      goal: 'Tap button',
      frame,
      frameAgeMs: 5,
      lastRttMs: null,
      recentExecSummary: [],
      steeringNotes: [],
      maxActionsPerBatch: 3,
      uiTreeLines: [richUiLines[0]!],
    }),
    true,
  );

  const bodies: Array<Record<string, unknown>> = [];
  let attempt = 0;
  const fallbackFetch: typeof fetch = async (_input, init) => {
    attempt += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    bodies.push(body);
    if (attempt === 1) {
      return new Response(JSON.stringify({ error: { message: 'unsupported reasoning_effort' } }), { status: 400 });
    }
    return makeFakeSseResponse([
      { delayMs: 0, text: `data: ${JSON.stringify({ choices: [{ delta: { content: 'tap @"btn-toggle-pinned"\n' } }] })}\n\n` },
      { delayMs: 0, text: 'data: [DONE]\n\n' },
    ]);
  };

  const out = await runFastStreamTurn(
    sanitizeSkyDiveConfig({
      provider: 'gemini-live',
      model: 'gemini-3.1-flash-lite',
      apiKey: 'test-google-key',
    }),
    {
      goal: 'Collapse Pinned then expand Pinned',
      frame,
      frameAgeMs: 5,
      lastRttMs: null,
      recentExecSummary: ['tap(0.74,0.35 target="Collapse Pinned") -> ok 65ms'],
      steeringNotes: [],
      maxActionsPerBatch: 3,
      uiTreeLines: richUiLines,
      turnHistory: [
        { role: 'user', content: 'Frame #1 UI: Collapse Pinned' },
        { role: 'assistant', content: 'tap @"btn-toggle-pinned" [result: tap:ok]' },
      ],
    },
    undefined,
    undefined,
    fallbackFetch,
  );

  assert.equal(bodies.length, 2);
  assert.equal(bodies[0]!.reasoning_effort, 'minimal');
  assert.equal(bodies[1]!.reasoning_effort, undefined);
  const msgs = bodies[0]!.messages as Array<{ role: string; content: unknown }>;
  // system + 2 history messages + current text-only user message (no base64 image!)
  assert.equal(msgs.length, 4);
  assert.equal(typeof msgs[3]!.content, 'string');
  assert.match(String(msgs[3]!.content), /btn-toggle-pinned/);
  assert.equal(out.commands.length, 1);
  assert.deepEqual(out.commands[0], { type: 'tap', target: 'btn-toggle-pinned' });
});
