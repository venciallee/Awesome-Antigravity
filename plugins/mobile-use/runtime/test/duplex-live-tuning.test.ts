import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, Platform, RawUiNode } from '../src/drivers/types.ts';
import { SharedStreamHub } from '../src/hub/stream-hub.ts';
import {
  buildDuplexInteractionPayload,
  buildOpenAiLiveSessionPayload,
  GeminiDuplexWebRtcSession,
  type GeminiDuplexCallbacks,
} from '../src/skydive/duplex-webrtc.ts';
import { AxDiffTracker } from '../src/skydive/ax-diff.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import { sanitizeSkyDiveConfig, type CapturedFrame } from '../src/skydive/types.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ANSWER_SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';

type HelperMsg = Record<string, unknown>;

interface FakeHelper {
  proc: ChildProcess;
  sent: HelperMsg[];
  emit: (msg: HelperMsg) => void;
}

function createFakeHelper(
  onMessage?: (msg: HelperMsg, helper: FakeHelper) => void,
  dcOpenDelayMs = 0,
): FakeHelper {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = Object.assign(emitter, {
    stdin,
    stdout,
    stderr: new PassThrough(),
    killed: false,
    exitCode: null as number | null,
    kill() {
      if (!this.killed) {
        this.killed = true;
        this.exitCode = 0;
        queueMicrotask(() => emitter.emit('exit', 0, 'SIGTERM'));
      }
      return true;
    },
  }) as unknown as ChildProcess;
  const helper: FakeHelper = {
    proc,
    sent: [],
    emit: (msg) => { stdout.write(`${JSON.stringify(msg)}\n`); },
  };
  let buf = '';
  stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines.filter((l) => l.trim())) {
      const msg = JSON.parse(line) as HelperMsg;
      helper.sent.push(msg);
      if (msg.cmd === 'init') helper.emit({ event: 'offer', sdp: 'v=0\r\n' });
      if (msg.cmd === 'answer') {
        helper.emit({ event: 'answer_applied' });
        setTimeout(() => helper.emit({ event: 'dc_open', label: 'events' }), dcOpenDelayMs);
      }
      if (msg.cmd === 'complete') helper.emit({ event: 'complete_flushed' });
      onMessage?.(msg, helper);
    }
  });
  setTimeout(() => helper.emit({ event: 'ready' }), 2);
  return helper;
}

function makeSignalingFetch(webrtcDelayMs = 0): typeof fetch {
  return async (url) => {
    if (String(url).endsWith('/v1/live/sessions')) {
      return new Response(JSON.stringify({ session: { id: 'live-1' }, transport: { sdp: ANSWER_SDP } }), { status: 201 });
    }
    if (String(url).endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'inter-tuning-1' }), { status: 200 });
    }
    await sleep(webrtcDelayMs);
    return new Response(JSON.stringify({ answer_sdp: ANSWER_SDP }), { status: 200 });
  };
}

function makeFrame(seq: number): CapturedFrame {
  return {
    seq,
    mimeType: 'image/jpeg',
    bytes: Buffer.from([0xff, 0xd8, seq & 0x7f, 0xff, 0xd9]),
    capturedAtMs: Date.now(),
    monotonicUs: BigInt(seq),
    diffRatio: 1,
  };
}

function button(testId: string, y: number): RawUiNode {
  return {
    role: 'AXButton',
    label: testId,
    testId,
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x: 0.1, y, width: 0.8, height: 0.06 },
  };
}

function makeDriver(
  getTree: () => RawUiNode[] | Promise<RawUiNode[]>,
  onTap: (point: { x: number; y: number }) => void = () => {},
): MobileDriver {
  return {
    platform: 'ios' as Platform,
    async getScreenSize() { return { width: 390, height: 844 }; },
    async screenshot() { return { png: makeFrame(1).bytes, width: 390, height: 844 }; },
    async getRawUiTree() { return getTree(); },
    async tapPoint(_id: string, point: { x: number; y: number }) { onTap(point); },
    async swipe() {},
    async typeText() {},
    async pressKey() {},
    async startMjpegStream() {
      const stream = createFakeHelper();
      setTimeout(() => (stream.proc.stdout as PassThrough).write(makeFrame(7).bytes), 5);
      return stream.proc;
    },
  } as unknown as MobileDriver;
}

/** Runs one slow-signaling session where the screen changes mid-connect; returns the first text turn. */
async function captureFirstTurn(timing: { dcOpenDelayMs: number; refreshDelayMs: number }): Promise<string> {
  let screen = 'btn-splash';
  const registry = new DriverRegistry([
    makeDriver(async () => {
      const nodes = [button(screen, 0.4)];
      if (screen === 'btn-home') await sleep(timing.refreshDelayMs);
      return nodes;
    }),
  ]);
  const streamHub = new SharedStreamHub(registry);
  const helper = createFakeHelper((msg, h) => {
    if (msg.cmd === 'input_text') {
      h.emit({ event: 'function_call', callId: 'c1', name: 'mobile_act', args: { actions: [{ type: 'done', reason: 'ok' }] } });
    }
  }, timing.dcOpenDelayMs);
  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    fetchImpl: makeSignalingFetch(180),
    uiTreeCacheTtlMs: 40,
    duplexOptions: {
      probeAvailability: () => ({ available: true, pythonBin: 'python3' }),
      spawnHelper: () => helper.proc,
    },
  });
  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'SIM-SLOW-CONNECT',
      goal: 'Finish',
      timeoutSec: 10,
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-12345' },
    });
    setTimeout(() => { screen = 'btn-home'; }, 60);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') await sleep(10);
    return String(helper.sent.find((m) => m.cmd === 'input_text')?.text ?? '');
  } finally {
    engine.dispose();
    streamHub.stopAll?.();
  }
}

test('slow WebRTC signaling refreshes the tree so the first turn carries the current screen', async () => {
  const firstTurn = await captureFirstTurn({ dcOpenDelayMs: 150, refreshDelayMs: 10 });
  assert.match(firstTurn, /btn-home/);
  assert.doesNotMatch(firstTurn, /btn-splash/);
});

test('first turn omits the AX hint instead of sending the pre-connect screen when the refresh is late', async () => {
  const firstTurn = await captureFirstTurn({ dcOpenDelayMs: 0, refreshDelayMs: 400 });
  assert.match(firstTurn, /Goal: Finish/);
  assert.doesNotMatch(firstTurn, /btn-splash|Visible UI controls/);
});

test('turnGapMs measures function_result -> next function_call and ignores video frames in between', async () => {
  const helper = createFakeHelper();
  const calls: Array<{ callId: string; rttMs: number; turnGapMs?: number }> = [];
  const callbacks: GeminiDuplexCallbacks = {
    onReady: () => {},
    onToolCall: async (callId, _name, _args, rttMs, turnGapMs) => {
      calls.push({ callId, rttMs, turnGapMs });
      return { ok: true };
    },
    onComplete: () => {},
    onError: (err) => { throw err; },
    onClose: () => {},
  };
  const session = new GeminiDuplexWebRtcSession(
    { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-12345' },
    callbacks,
    {
      fetchImpl: makeSignalingFetch(),
      probeAvailability: () => ({ available: true, pythonBin: 'python3' }),
      spawnHelper: () => helper.proc,
    },
  );
  const callTool = async (callId: string) => {
    helper.emit({ event: 'function_call', callId, name: 'mobile_act', args: {} });
    await sleep(15);
  };
  try {
    await session.connect('Goal');
    await callTool('c1');
    await sleep(150);
    session.sendFrame(makeFrame(2), { urgent: true });
    await sleep(10);
    await callTool('c2');

    assert.equal(calls[0]?.turnGapMs, undefined, 'first call has no preceding function_result');
    assert.ok((calls[1]?.turnGapMs ?? 0) >= 140, `expected full turn gap, got ${calls[1]?.turnGapMs}`);
    assert.ok((calls[1]?.rttMs ?? 999) < 100, `rttMs keeps last-input semantics, got ${calls[1]?.rttMs}`);

    session.rebindCallbacks(callbacks);
    await callTool('c3');
    assert.equal(calls[2]?.turnGapMs, undefined, 'reused session must not count idle time between runs');
  } finally {
    session.close();
  }
});

test('OpenAI Live delegation forwards the configured backend model and reasoning effort', () => {
  const readBackend = (config: Parameters<typeof sanitizeSkyDiveConfig>[0]) => {
    const payload = buildOpenAiLiveSessionPayload(sanitizeSkyDiveConfig(config), 'Tap Pin', 'v=0\r\n');
    const session = payload.session as { delegation: { responses: Record<string, unknown> } };
    return session.delegation.responses;
  };
  const base = { provider: 'openai-compatible' as const, model: 'gpt-live-1.2' };

  const tuned = readBackend({ ...base, liveBackendModel: 'openai/gpt-6-luna', liveBackendEffort: 'low' });
  assert.equal(tuned.model, 'gpt-6-luna');
  assert.deepEqual(tuned.reasoning, { effort: 'low' });

  const invalid = readBackend({ ...base, liveBackendModel: 'bad model\n', liveBackendEffort: 'turbo' as never });
  assert.equal(invalid.model, 'gpt-6.1-terra');
  assert.deepEqual(invalid.reasoning, readBackend(base).reasoning, 'invalid effort falls back to the default');
});

test('only Gemini Live is told about control lists; GPT-Live rarely gets one and plans from text', () => {
  const gemini = buildDuplexInteractionPayload(sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-1' }), 'Tap Pin');
  assert.match(String(gemini.system_instruction), /axDiff/);
  const gpt = buildOpenAiLiveSessionPayload(
    sanitizeSkyDiveConfig({ provider: 'openai-compatible', model: 'gpt-live-1.2' }), 'Tap Pin', 'v=0\r\n',
  );
  assert.doesNotMatch(JSON.stringify(gpt), /axDiff/);
});

/** Plays scripted `mobile_act` calls through the engine and returns each `function_result` payload. */
async function runScriptedCalls(options: {
  model: string;
  driver: MobileDriver;
  calls: Array<(previous: Record<string, unknown> | null) => Record<string, unknown> | Promise<Record<string, unknown>>>;
}): Promise<Array<Record<string, unknown>>> {
  const registry = new DriverRegistry([options.driver]);
  const streamHub = new SharedStreamHub(registry);
  const results: Array<Record<string, unknown>> = [];
  let started = false;
  const helper = createFakeHelper((msg, h) => {
    const isResult = msg.cmd === 'function_result';
    if (!isResult && (msg.cmd !== 'answer' || started)) return;
    started = true;
    if (isResult) results.push(msg.result as Record<string, unknown>);
    const next = options.calls[results.length];
    if (!next) return;
    setTimeout(async () => {
      const action = await next(results.at(-1) ?? null);
      h.emit({ event: 'function_call', callId: `c${results.length}`, name: 'mobile_act', args: { actions: [action] } });
    }, 60);
  });
  const isOpenAi = options.model.startsWith('gpt-');
  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    fetchImpl: makeSignalingFetch(),
    duplexOptions: {
      probeAvailability: () => ({ available: true, pythonBin: 'python3' }),
      spawnHelper: () => helper.proc,
    },
  });
  try {
    await engine.start({
      platform: 'ios',
      deviceId: 'SIM-SCRIPTED',
      goal: 'Scripted',
      timeoutSec: 15,
      config: {
        provider: isOpenAi ? 'openai-compatible' : 'gemini-live',
        ...(isOpenAi ? { baseUrl: 'https://api.openai.com/v1' } : {}),
        model: options.model,
        apiKey: 'test-key-12345',
      },
    });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') await sleep(10);
    assert.equal(engine.getSnapshot().status, 'completed', String(engine.getSnapshot().lastError));
    return results;
  } finally {
    engine.dispose();
    streamHub.stopAll?.();
  }
}

test('GPT-Live gets controls after typing and no extra tree wait on a smooth tap', async () => {
  const driver = makeDriver(() => [button('btn-list', 0.4)]);
  const results = await runScriptedCalls({
    model: 'gpt-live-1.2',
    driver,
    calls: [
      () => ({ type: 'tap', target: 'btn-list' }),
      () => ({ type: 'type', text: 'query' }),
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.equal(results[0]?.axDiff, undefined);
  assert.match(String(results[1]?.axDiff), /btn-list/);
});

function firstRef(result: Record<string, unknown> | null, line: RegExp): string {
  const ref = String(result?.axDiff).split('\n').find((l) => line.test(l))?.match(/@[0-9a-f]{4}/)?.[0];
  assert.ok(ref, `expected a listed control matching ${line}, got: ${JSON.stringify(result)}`);
  return ref;
}

test('a tap on an @ref from axDiff follows the control to its current position', async () => {
  let rows = [button('search-field', 0.1)];
  const taps: Array<{ x: number; y: number }> = [];
  const driver = makeDriver(() => rows, (point) => taps.push(point));
  await runScriptedCalls({
    model: 'gemini-live-1',
    driver,
    calls: [
      () => {
        rows = [button('search-field', 0.1), button('row-target', 0.3)];
        return { type: 'type', text: 'query' };
      },
      async (previous) => {
        const target = firstRef(previous, /row-target/);
        rows = [button('search-field', 0.1), button('row-target', 0.6)];
        await sleep(600);
        return { type: 'tap', target };
      },
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.equal(taps.length, 1);
  assert.ok(Math.abs(taps[0]!.y - 0.63) < 0.01, `expected the moved row (y=0.63), got y=${taps[0]!.y}`);
});

test('a tap on an @ref still lands when several controls share its label', async () => {
  const open = (y: number): RawUiNode => ({ ...button('Open', y), testId: undefined });
  let rows = [button('search-field', 0.1)];
  const taps: Array<{ x: number; y: number }> = [];
  const driver = makeDriver(() => rows, (point) => taps.push(point));
  await runScriptedCalls({
    model: 'gemini-live-1',
    driver,
    calls: [
      () => {
        rows = [button('search-field', 0.1), open(0.3), open(0.6)];
        return { type: 'type', text: 'query' };
      },
      (previous) => ({ type: 'tap', target: firstRef(previous, /"Open".*0\.63/) }),
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.equal(taps.length, 1, 'the tap must reach the device');
  assert.ok(Math.abs(taps[0]!.y - 0.63) < 0.01, `expected the second "Open" (y=0.63), got y=${taps[0]!.y}`);
});

test('AxDiffTracker maxChars never marks an unsent control as known', () => {
  const rows = Array.from({ length: 12 }, (_, i) => button(`row-with-a-long-identifier-${i}`, 0.05 + i * 0.07));
  const tracker = new AxDiffTracker({ maxNodes: 20, maxChars: 600 });
  const options = { platform: 'ios' as Platform, deviceId: 'SIM' };

  const first = tracker.update(rows, options);
  assert.ok(first.text.length <= 600);
  assert.equal(first.text.split('\n').length - 1, first.nodeCount, 'every counted control is in the text');
  assert.ok(first.nodeCount > 1 && first.nodeCount < rows.length);

  const second = tracker.update(rows.slice(1), options);
  const firstUnsent = `row-with-a-long-identifier-${first.nodeCount}`;
  assert.match(second.text, new RegExp(`${firstUnsent}\\b`), 'a control that did not fit is added once it does');
  assert.ok(second.text.length <= 600);
});

/** Drivers that shell out per read (e.g. Android uiautomator) are slow and fail on overlapping reads. */
function makeSlowDriver(readMs: number) {
  const reads = { active: 0, peak: 0 };
  let screen = 'before';
  const driver: MobileDriver = {
    ...makeDriver(async () => {
      reads.active += 1;
      reads.peak = Math.max(reads.peak, reads.active);
      const seen = screen;
      await sleep(readMs);
      reads.active -= 1;
      return [button(`btn-${seen}`, 0.4)];
    }),
    async typeText() { screen = 'after'; },
  };
  return { driver, reads };
}

test('a 600 ms driver reports the screen after typing without overlapping tree reads', async () => {
  const { driver, reads } = makeSlowDriver(600);
  const [typeResult] = await runScriptedCalls({
    model: 'gemini-live-1',
    driver,
    calls: [
      async () => {
        await sleep(800);
        return { type: 'type', text: 'query' };
      },
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.match(String(typeResult?.axDiff), /btn-after/);
  assert.equal(reads.peak, 1, 'tree reads must not overlap');
});

test('a driver slower than the read limit returns the result without axDiff', async () => {
  const { driver } = makeSlowDriver(1400);
  const [typeResult] = await runScriptedCalls({
    model: 'gemini-live-1',
    driver,
    calls: [
      async () => {
        await sleep(1600);
        return { type: 'type', text: 'query' };
      },
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.equal(typeResult?.ok, true);
  assert.equal(typeResult?.axDiff, undefined);
});

test('a screen without controls is not reported as an empty control list', async () => {
  const bareRoot: RawUiNode = {
    role: 'AXApplication', label: 'Demo', visible: true, enabled: true, interactive: false,
    bounds: { x: 0, y: 0, width: 1, height: 1 },
  };
  const [typeResult] = await runScriptedCalls({
    model: 'gemini-live-1',
    driver: makeDriver(() => [bareRoot]),
    calls: [() => ({ type: 'type', text: 'query' }), () => ({ type: 'done', reason: 'ok' })],
  });
  assert.equal(typeResult?.ok, true);
  assert.equal(typeResult?.axDiff, undefined);
});

test('typing does not wait out a blocked tree read, and the next tap still uses the new position', async () => {
  let typed = false;
  const taps: Array<{ x: number; y: number }> = [];
  const driver: MobileDriver = {
    ...makeDriver(
      async () => {
        // iOS blocks tree reads for seconds while it presents the keyboard.
        await sleep(typed && taps.length === 0 ? 1800 : 10);
        return [button('row-target', typed ? 0.6 : 0.3)];
      },
      (point) => taps.push(point),
    ),
    async typeText() { typed = true; },
  };
  let typeSentAt = 0;
  let typeMs = 0;
  const [typeResult] = await runScriptedCalls({
    model: 'gpt-live-1.2',
    driver,
    calls: [
      () => { typeSentAt = Date.now(); return { type: 'type', text: 'query' }; },
      () => { typeMs = Date.now() - typeSentAt; return { type: 'tap', target: 'row-target' }; },
      () => ({ type: 'done', reason: 'ok' }),
    ],
  });
  assert.equal(typeResult?.axDiff, undefined);
  assert.ok(typeMs < 1750, `the result must not wait for the blocked read, took ${typeMs} ms`);
  assert.ok(Math.abs(taps[0]!.y - 0.63) < 0.01, `expected the moved row (y=0.63), got y=${taps[0]!.y}`);
});
