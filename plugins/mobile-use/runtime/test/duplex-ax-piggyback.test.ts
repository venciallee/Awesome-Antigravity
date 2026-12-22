import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver, Platform, RawUiNode } from '../src/drivers/types.ts';
import { SharedStreamHub } from '../src/hub/stream-hub.ts';
import type { ActionExecutionResult } from '../src/skydive/action-executor.ts';
import {
  readTreeAfterChange,
  shouldPiggybackAxAfterDuplexBatch,
} from '../src/skydive/duplex-ax.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import type { SkyDiveCommand } from '../src/skydive/types.ts';

function makeJpegFrame(tag: number, size = 128): Buffer {
  const payload = Buffer.alloc(size, tag & 0xff);
  for (let i = 0; i < payload.length; i += 1) {
    if (payload[i] === 0xff) payload[i] = 0xfe;
  }
  payload[0] = tag & 0x7f;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), payload, Buffer.from([0xff, 0xd9])]);
}

function createFakeProc() {
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  let killed = false;
  let exited = false;
  (proc as unknown as { stdout: PassThrough }).stdout = stdout;
  (proc as unknown as { stderr: PassThrough }).stderr = stderr;
  (proc as unknown as { stdin: PassThrough }).stdin = stdin;
  (proc as unknown as { killed: boolean }).killed = false;
  proc.kill = (() => {
    if (!killed) {
      killed = true;
      (proc as unknown as { killed: boolean }).killed = true;
      if (!exited) {
        exited = true;
        stdout.end();
        stderr.end();
        stdin.end();
        queueMicrotask(() => proc.emit('exit', 0, 'SIGTERM'));
      }
    }
    return true;
  }) as ChildProcess['kill'];
  return { proc, stdout, stderr, stdin };
}

test('shouldPiggybackAxAfterDuplexBatch skips smooth nav steps and triggers on type/error/no-change', () => {
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'tap', target: 'Open menu' }],
      [{ type: 'tap', ok: true, detail: 'tapped' }],
    ),
    false,
  );
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'swipe', from: { x: 0.5, y: 0.7 }, to: { x: 0.5, y: 0.3 } }],
      [{ type: 'swipe', ok: true, detail: 'swiped' }],
    ),
    false,
  );
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'type', text: 'hello' }],
      [{ type: 'type', ok: true, detail: 'typed' }],
    ),
    true,
  );
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'tap', target: 'Missing' }],
      [{ type: 'tap', ok: false, detail: 'unmatched' }],
    ),
    true,
  );
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'tap', target: 'Btn' }],
      [{ type: 'tap', ok: true, detail: 'tapped', screenChanged: false }],
    ),
    true,
  );
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'type', text: 'x' }, { type: 'done', reason: 'finished' }],
      [
        { type: 'type', ok: true, detail: 'typed' },
        { type: 'done', ok: true, detail: 'finished' },
      ],
    ),
    false,
  );
});

test('GPT-Live receives fresh controls after every step except done', () => {
  const tap: [SkyDiveCommand[], ActionExecutionResult[]] = [
    [{ type: 'tap', target: 'Open menu' }],
    [{ type: 'tap', ok: true, detail: 'tapped' }],
  ];
  assert.equal(shouldPiggybackAxAfterDuplexBatch(...tap, 'gpt-live-1.2'), true);
  assert.equal(shouldPiggybackAxAfterDuplexBatch(...tap, 'gemini-live-1'), false);
  assert.equal(
    shouldPiggybackAxAfterDuplexBatch(
      [{ type: 'done', reason: 'finished' }],
      [{ type: 'done', ok: true, detail: 'finished' }],
      'gpt-live-1.2',
    ),
    false,
  );
});

test('readTreeAfterChange skips the outgoing and mid-transition screens and gives up on static ones', async () => {
  const screen = (label: string, x = 0.1): RawUiNode => ({
    role: 'Button',
    label,
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x, y: 0.2, width: 0.8, height: 0.06 },
  });
  const home = [screen('Home')];
  const detail = [screen('Detail')];
  const frames = [home, home, [screen('Home', 0), screen('Detail', 0.6)], detail, detail];
  let reads = 0;
  const readTree = async () => frames[Math.min(reads++, frames.length - 1)]!;

  assert.deepEqual(await readTreeAfterChange(readTree, home, () => true, 2000), detail);
  assert.equal(reads, 5, 'needs two matching reads of the new screen');

  const startedAt = Date.now();
  assert.deepEqual(await readTreeAfterChange(async () => home, home, () => true, 200), home);
  assert.ok(Date.now() - startedAt < 1000, 'an unchanged screen must not block past the limit');

  let attempts = 0;
  const flaky = async () => {
    attempts += 1;
    if (attempts === 2) throw new Error('transient read failure');
    return attempts === 1 ? home : detail;
  };
  assert.deepEqual(await readTreeAfterChange(flaky, home, () => true, 2000), detail);

  let inactiveReads = 0;
  await readTreeAfterChange(async () => { inactiveReads += 1; return home; }, home, () => false, 2000);
  assert.equal(inactiveReads, 1, 'a stopped session must not keep polling the device');
});

test('Live WebRTC piggybacks warm initial AX and post-type axDiff while keeping smooth taps zero-overhead', async () => {
  const homeNodes: RawUiNode[] = [
    {
      role: 'Button',
      label: 'Search items',
      testId: 'btn-search',
      interactive: true,
      visible: true,
      enabled: true,
      bounds: { x: 0.8, y: 0.05, width: 0.12, height: 0.05 },
    },
  ];
  const searchResultNodes: RawUiNode[] = [
    {
      role: 'TextField',
      label: 'Search input',
      text: 'Zsh',
      testId: 'search-input',
      interactive: true,
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.06 },
    },
    {
      role: 'Button',
      label: 'Shell Setup Guide',
      testId: 'result-shell-guide',
      interactive: true,
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.22, width: 0.8, height: 0.08 },
    },
  ];

  let activeNodes = homeNodes;
  let treeFetchCount = 0;
  const sentToHelper: Array<Record<string, unknown>> = [];

  const driver: MobileDriver = {
    platform: 'ios' as Platform,
    capabilities: {
      streamProxy: true,
      nativeGfxInfo: false,
      animationHitchesTrace: true,
      networkFaultInjection: false,
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices(): Promise<DeviceInfo[]> { return []; },
    async bootDevice(deviceId = 'SIM-AX'): Promise<DeviceInfo> {
      return { id: deviceId, name: deviceId, platform: 'ios', osVersion: 'iOS', state: 'booted', isSimulator: true };
    },
    async getScreenSize() { return { width: 390, height: 844 }; },
    async appAction(_id, req) { return { action: req.action, target: req.target, detail: 'ok' }; },
    async screenshot() { return { png: makeJpegFrame(1), width: 390, height: 844 }; },
    async getRawUiTree() {
      treeFetchCount += 1;
      return activeNodes;
    },
    async tapPoint() {},
    async swipe() {},
    async typeText() {
      activeNodes = searchResultNodes;
    },
    async pressKey() {},
    async startMjpegStream() {
      const mjpeg = createFakeProc();
      setTimeout(() => {
        mjpeg.stdout.write(makeJpegFrame(10));
      }, 5);
      return mjpeg.proc;
    },
    async readLogs() { return []; },
    async capturePerfMetrics() {
      return { platform: 'ios', deviceId: 'SIM-AX', collectedAt: new Date().toISOString(), fps: 60, jankyFramesPct: 0, p95FrameTimeMs: 16, hitchTimeRatioMsPerSec: 0, sampleCount: 1, status: 'pass', notes: [] };
    },
    async injectFault(_id, req) { return { applied: true, type: req.type, detail: 'ok' }; },
  };

  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry);

  const fakeFetch: typeof fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'inter-ax-1' }), { status: 200 });
    }
    if (s.includes(':webrtc')) {
      return new Response(
        JSON.stringify({ answer_sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const fakeHelper = createFakeProc();
  let helperBuf = '';
  fakeHelper.stdin.on('data', (chunk: Buffer) => {
    helperBuf += chunk.toString('utf8');
    let nl = helperBuf.indexOf('\n');
    while (nl !== -1) {
      const line = helperBuf.slice(0, nl).trim();
      helperBuf = helperBuf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        sentToHelper.push(msg);
        if (msg.cmd === 'init') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\n' })}\n`);
        } else if (msg.cmd === 'answer') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
        } else if (msg.cmd === 'input_text') {
          // Step 1: smooth tap
          fakeHelper.stdout.write(
            `${JSON.stringify({ event: 'function_call', callId: 'c1', name: 'mobile_act', args: { actions: [{ type: 'tap', target: 'btn-search' }] } })}\n`,
          );
        } else if (msg.cmd === 'function_result' && msg.callId === 'c1') {
          // Step 2: type text -> should piggyback fresh searchResultNodes axDiff
          fakeHelper.stdout.write(
            `${JSON.stringify({ event: 'function_call', callId: 'c2', name: 'mobile_act', args: { actions: [{ type: 'type', text: 'Zsh' }] } })}\n`,
          );
        } else if (msg.cmd === 'function_result' && msg.callId === 'c2') {
          fakeHelper.stdout.write(
            `${JSON.stringify({ event: 'function_call', callId: 'c3', name: 'mobile_act', args: { actions: [{ type: 'done', reason: 'done' }] } })}\n`,
          );
        } else if (msg.cmd === 'complete') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
        }
      }
      nl = helperBuf.indexOf('\n');
    }
  });

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    fetchImpl: fakeFetch,
    uiTreeCacheTtlMs: 8000,
    postActionSettleMs: 10,
    duplexOptions: {
      probeAvailability: () => ({ available: true, pythonBin: 'python3' }),
      spawnHelper: () => {
        setTimeout(() => fakeHelper.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`), 5);
        return fakeHelper.proc;
      },
    },
  });

  try {
    await engine.warmUiTree('ios', 'SIM-AX');
    const warmCountBeforeStart = treeFetchCount;
    assert.equal(warmCountBeforeStart, 1);

    await engine.start({
      platform: 'ios',
      deviceId: 'SIM-AX',
      goal: 'Search Zsh and open Shell Setup Guide',
      maxActions: 6,
      timeoutSec: 15,
      config: {
        provider: 'gemini-live',
        model: 'gemini-live-1',
        apiKey: 'test-key-12345',
      },
    });

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(engine.getSnapshot().status, 'completed');

    const inputTextMsg = sentToHelper.find((m) => m.cmd === 'input_text');
    assert.ok(inputTextMsg, 'expected initial input_text turn');
    assert.match(String(inputTextMsg.text), /btn-search/, 'initial warm AX hint should include cached home control');

    const c1Res = sentToHelper.find((m) => m.cmd === 'function_result' && m.callId === 'c1');
    assert.ok(c1Res, 'expected c1 function_result');
    assert.equal((c1Res.result as Record<string, unknown>).axDiff, undefined, 'smooth tap must not piggyback axDiff');

    const c2Res = sentToHelper.find((m) => m.cmd === 'function_result' && m.callId === 'c2');
    assert.ok(c2Res, 'expected c2 function_result');
    const c2Ax = String((c2Res.result as Record<string, unknown>).axDiff ?? '');
    assert.match(c2Ax, /result-shell-guide/, 'post-type function_result must piggyback fresh search result axDiff');
  } finally {
    engine.dispose();
    streamHub.stopAll?.();
  }
});

test('batched type -> tap waits for dynamic UI filter settle and refreshes stale pre-type coordinates', async () => {
  let layoutFiltered = false;
  const tappedPoints: Array<{ x: number; y: number }> = [];

  const preFilterNodes: RawUiNode[] = [
    {
      role: 'Button',
      label: 'Target Item',
      interactive: true,
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.40, width: 0.8, height: 0.07 },
    },
  ];
  const postFilterNodes: RawUiNode[] = [
    {
      role: 'Button',
      label: 'Target Item',
      interactive: true,
      visible: true,
      enabled: true,
      bounds: { x: 0.1, y: 0.18, width: 0.8, height: 0.07 },
    },
  ];

  const driver: MobileDriver = {
    platform: 'ios' as Platform,
    capabilities: {
      streamProxy: true,
      nativeGfxInfo: false,
      animationHitchesTrace: true,
      networkFaultInjection: false,
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices(): Promise<DeviceInfo[]> { return []; },
    async bootDevice(deviceId = 'SIM-TYPE-TAP'): Promise<DeviceInfo> {
      return { id: deviceId, name: deviceId, platform: 'ios', osVersion: 'iOS', state: 'booted', isSimulator: true };
    },
    async getScreenSize() { return { width: 390, height: 844 }; },
    async appAction(_id, req) { return { action: req.action, target: req.target, detail: 'ok' }; },
    async screenshot() { return { png: makeJpegFrame(2), width: 390, height: 844 }; },
    async getRawUiTree() {
      return layoutFiltered ? postFilterNodes : preFilterNodes;
    },
    async tapPoint(_id, pt) {
      tappedPoints.push(pt);
    },
    async swipe() {},
    async typeText() {
      // Simulate async UI search filtering completing 150ms after typing
      setTimeout(() => { layoutFiltered = true; }, 150);
    },
    async pressKey() {},
    async startMjpegStream() {
      const mjpeg = createFakeProc();
      setTimeout(() => { mjpeg.stdout.write(makeJpegFrame(12)); }, 5);
      return mjpeg.proc;
    },
    async readLogs() { return []; },
    async capturePerfMetrics() {
      return { platform: 'ios', deviceId: 'SIM-TYPE-TAP', collectedAt: new Date().toISOString(), fps: 60, jankyFramesPct: 0, p95FrameTimeMs: 16, hitchTimeRatioMsPerSec: 0, sampleCount: 1, status: 'pass', notes: [] };
    },
    async injectFault(_id, req) { return { applied: true, type: req.type, detail: 'ok' }; },
  };

  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry);
  const fakeHelper = createFakeProc();
  let buf = '';
  fakeHelper.stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (msg.cmd === 'init') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'offer', sdp: 'v=0\r\n' })}\n`);
        } else if (msg.cmd === 'answer') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
        } else if (msg.cmd === 'input_text') {
          // Single batched call: type then immediately tap the filtered result!
          fakeHelper.stdout.write(
            `${JSON.stringify({
              event: 'function_call',
              callId: 'b1',
              name: 'mobile_act',
              args: { actions: [{ type: 'type', text: 'Target' }, { type: 'tap', target: 'Target Item' }, { type: 'done', reason: 'opened' }] },
            })}\n`,
          );
        } else if (msg.cmd === 'complete') {
          fakeHelper.stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/v1beta/interactions')) return new Response(JSON.stringify({ id: 'inter-tt-1' }), { status: 200 });
      return new Response(JSON.stringify({ answer_sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' }), { status: 200 });
    },
    uiTreeCacheTtlMs: 8000,
    duplexOptions: {
      probeAvailability: () => ({ available: true, pythonBin: 'python3' }),
      spawnHelper: () => {
        setTimeout(() => fakeHelper.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`), 5);
        return fakeHelper.proc;
      },
    },
  });

  try {
    await engine.warmUiTree('ios', 'SIM-TYPE-TAP');
    await engine.start({
      platform: 'ios',
      deviceId: 'SIM-TYPE-TAP',
      goal: 'Type Target and tap Target Item',
      maxActions: 6,
      timeoutSec: 15,
      config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-key-12345' },
    });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.equal(tappedPoints.length, 1);
    assert.ok(
      tappedPoints[0].y < 0.25,
      `expected post-filter tap y (~0.215), got stale pre-filter y=${tappedPoints[0].y}`,
    );
  } finally {
    engine.dispose();
    streamHub.stopAll?.();
  }
});
