import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver, Platform } from '../src/drivers/types.ts';
import {
  attachMjpegHttpStream,
  serveSnapshotHttp,
  SharedStreamHub,
  type SharedStreamFrame,
} from '../src/hub/stream-hub.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import { SkyDiveFrameBuffer } from '../src/skydive/frame-buffer.ts';
import type { CapturedFrame } from '../src/skydive/types.ts';
import { encodePng } from '../src/utils/png.ts';

function makeJpegFrame(tag: number, size = 128): Buffer {
  const payload = Buffer.alloc(size, tag & 0xff);
  // Avoid accidental 0xFF 0xD8 / 0xFF 0xD9 inside payload
  for (let i = 0; i < payload.length; i += 1) {
    if (payload[i] === 0xff) payload[i] = 0xfe;
  }
  payload[0] = tag & 0x7f;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), payload, Buffer.from([0xff, 0xd9])]);
}

interface FakeStreamProcess {
  proc: ChildProcess;
  stdout: PassThrough;
  killedCount: () => number;
  emitExit: (code?: number) => void;
  emitError: (err: Error) => void;
}

function createFakeStreamProcess(): FakeStreamProcess {
  const emitter = new EventEmitter();
  const stdout = new PassThrough();
  let killed = 0;
  const proc = Object.assign(emitter, {
    stdout,
    kill: () => {
      killed += 1;
      if (!stdout.destroyed) stdout.destroy();
      return true;
    },
  }) as unknown as ChildProcess;

  return {
    proc,
    stdout,
    killedCount: () => killed,
    emitExit: (code = 1) => {
      emitter.emit('exit', code, null);
    },
    emitError: (err: Error) => {
      emitter.emit('error', err);
    },
  };
}

class FakeHttpReq extends EventEmitter {
  destroyed = false;
  close(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('close');
  }
}

class FakeHttpRes {
  destroyed = false;
  writableEnded = false;
  writableNeedDrain = false;
  statusCode: number | null = null;
  headers: Record<string, string> = {};
  chunks: Buffer[] = [];
  socket = { setNoDelay: (_v?: boolean) => {} };

  writeHead(status: number, headers: Record<string, string>): this {
    this.statusCode = status;
    this.headers = headers;
    return this;
  }

  write(chunk: Buffer | string): boolean {
    if (this.writableEnded || this.destroyed) return false;
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    return true;
  }

  end(chunk?: Buffer | string): this {
    if (chunk !== undefined) this.write(chunk);
    this.writableEnded = true;
    return this;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('latin1');
  }

  frameCount(): number {
    return (this.text().match(/--frame\r\n/g) ?? []).length;
  }
}

function createStreamDriver(
  platform: Platform,
  opts: {
    startMjpegStream?: (deviceId: string, fps?: number) => Promise<ChildProcess | null>;
    previewJpeg?: (deviceId: string) => Promise<Buffer | null>;
    previewPng?: (deviceId: string) => Promise<Buffer>;
    onTakeScreenshot?: (deviceId: string, outputPath: string) => void;
    onObserveFrame?: (deviceId: string, frame: Buffer) => void;
  } = {},
): MobileDriver {
  return {
    platform,
    capabilities: {
      streamProxy: true,
      nativeGfxInfo: platform === 'android',
      animationHitchesTrace: platform === 'ios',
      networkFaultInjection: platform === 'android',
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices(): Promise<DeviceInfo[]> {
      return [];
    },
    async bootDevice(deviceId = 'dev-1'): Promise<DeviceInfo> {
      return {
        id: deviceId,
        name: deviceId,
        platform,
        osVersion: platform,
        state: 'booted',
        isSimulator: true,
      };
    },
    async getScreenSize() {
      return { width: 390, height: 844 };
    },
    async appAction(_deviceId, req) {
      return { action: req.action, target: req.target, detail: 'ok' };
    },
    async isAppRunning() {
      return true;
    },
    observePreviewFrame: opts.onObserveFrame,
    previewJpeg: opts.previewJpeg,
    previewPng: opts.previewPng,
    startMjpegStream: opts.startMjpegStream,
    async takeScreenshot(deviceId, outputPath) {
      opts.onTakeScreenshot?.(deviceId, outputPath);
      const buf = platform === 'android'
        ? encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(180) })
        : makeJpegFrame(99);
      writeFileSync(outputPath, buf);
    },
    async getRawUiTree() {
      return [];
    },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey() {
      return 'ok';
    },
    async getRawLogs() {
      return '';
    },
    async injectFault(_deviceId, req) {
      return { fault: req.fault, applied: true, supported: true, detail: 'ok' };
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000, stepMs = 15): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  assert.ok(predicate(), `Timed out waiting after ${timeoutMs}ms`);
}

function withIsolatedStateDir<T>(fn: (stateDir: string) => Promise<T>): Promise<T> {
  const prev = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-stream-test-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  return fn(dir).finally(() => {
    if (prev === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });
}

test('Preview first then SkyDive reuses one stream with zero duplicate screenshots or disk files', async () => {
  await withIsolatedStateDir(async (stateDir) => {
    let streamStarts = 0;
    let screenshotCalls = 0;
    let previewJpegCalls = 0;
    const fakeProc = createFakeStreamProcess();

    const driver = createStreamDriver('ios', {
      async startMjpegStream() {
        streamStarts += 1;
        return fakeProc.proc;
      },
      async previewJpeg() {
        previewJpegCalls += 1;
        return makeJpegFrame(77);
      },
      onTakeScreenshot() {
        screenshotCalls += 1;
      },
    });

    const registry = new DriverRegistry([driver]);
    const streamHub = new SharedStreamHub(registry, { graceMs: 30 });
    const req = new FakeHttpReq();
    const res = new FakeHttpRes();

    await attachMjpegHttpStream(streamHub, 'ios', 'SIM-1', req, res, { minFrameIntervalMs: 0 });
    fakeProc.stdout.write(makeJpegFrame(11));
    await waitFor(() => res.frameCount() >= 1);

    const seenFrames: CapturedFrame[] = [];
    const engine = new SkyDiveEngine({
      drivers: registry,
      streamHub,
      customTurnRunner: async (_cfg, frame) => {
        seenFrames.push(frame);
        if (seenFrames.length === 1) {
          return { thought: 'tap', commands: [{ type: 'tap', x: 0.5, y: 0.5 }], rttMs: 5 };
        }
        return { thought: 'done', commands: [{ type: 'done', reason: 'finished' }], rttMs: 5 };
      },
    });

    await engine.start({
      platform: 'ios',
      deviceId: 'SIM-1',
      goal: 'Tap once and complete',
      config: { provider: 'openai-compatible', model: 'test-model', fps: 5 },
    });

    await waitFor(() => seenFrames.length >= 1);
    fakeProc.stdout.write(makeJpegFrame(22));
    await waitFor(() => engine.getSnapshot().status === 'completed');

    assert.equal(streamStarts, 1, 'Preview + SkyDive must start only one underlying stream');
    assert.equal(screenshotCalls, 0, 'SkyDive must not call takeScreenshot when shared stream is active');
    assert.equal(previewJpegCalls, 0, 'SkyDive must not call previewJpeg when shared stream is active');
    assert.equal(existsSync(join(stateDir, 'artifacts')), false, 'No frame files or artifacts dir should be written');
    assert.equal(seenFrames[0]?.streamSeq, 1);
    assert.equal(seenFrames[1]?.streamSeq, 2);
    assert.ok(seenFrames[1]!.capturedAtMs >= seenFrames[0]!.capturedAtMs);
    assert.ok(seenFrames[1]!.monotonicUs >= seenFrames[0]!.monotonicUs);

    // SkyDive finished and released its lease, but Preview is still connected and keeps receiving frames.
    assert.equal(fakeProc.killedCount(), 0);
    assert.equal(streamHub.getConsumerCount('ios', 'SIM-1'), 1);
    const beforeCount = res.frameCount();
    fakeProc.stdout.write(makeJpegFrame(33));
    await waitFor(() => res.frameCount() > beforeCount);
    assert.equal(res.writableEnded, false);

    // Now Preview disconnects -> stream shuts down after graceMs
    req.close();
    await waitFor(() => fakeProc.killedCount() === 1 && streamHub.getActiveStreamCount() === 0);
    streamHub.close();
  });
});

test('SkyDive works without preview and Preview attaches later without restarting capture', async () => {
  await withIsolatedStateDir(async (stateDir) => {
    let streamStarts = 0;
    let screenshotCalls = 0;
    const fakeProc = createFakeStreamProcess();

    const driver = createStreamDriver('ios', {
      async startMjpegStream() {
        streamStarts += 1;
        return fakeProc.proc;
      },
      onTakeScreenshot() {
        screenshotCalls += 1;
      },
    });

    const registry = new DriverRegistry([driver]);
    const streamHub = new SharedStreamHub(registry, { graceMs: 30 });
    const observed: CapturedFrame[] = [];

    const buffer = new SkyDiveFrameBuffer({
      driver,
      platform: 'ios',
      deviceId: 'SIM-2',
      fps: 5,
      streamHub,
      onFrame: (f) => observed.push(f),
    });

    buffer.start();
    await waitFor(() => streamStarts === 1);
    fakeProc.stdout.write(makeJpegFrame(41));
    await waitFor(() => observed.length === 1);

    // Preview connects AFTER SkyDive is already streaming -> immediately gets cached latest frame
    const req = new FakeHttpReq();
    const res = new FakeHttpRes();
    await attachMjpegHttpStream(streamHub, 'ios', 'SIM-2', req, res, { minFrameIntervalMs: 0 });
    assert.equal(streamStarts, 1, 'Late Preview must reuse SkyDive stream');
    assert.equal(res.statusCode, 200);
    assert.equal(res.frameCount(), 1, 'Late Preview should immediately receive the latest in-memory frame');

    // Preview disconnects -> SkyDive keeps receiving frames uninterrupted
    req.close();
    assert.equal(fakeProc.killedCount(), 0);
    assert.equal(streamHub.getConsumerCount('ios', 'SIM-2'), 1);

    fakeProc.stdout.write(makeJpegFrame(42));
    await waitFor(() => buffer.getLatest()?.streamSeq === 2);
    assert.equal(buffer.getLatest()?.streamSeq, 2);
    assert.equal(screenshotCalls, 0);
    assert.equal(existsSync(join(stateDir, 'artifacts')), false);

    // SkyDive stops -> stream cleans up
    buffer.stop();
    await waitFor(() => fakeProc.killedCount() === 1 && streamHub.getActiveStreamCount() === 0);
    streamHub.close();
  });
});

test('Concurrent startup deduplicates capture and handles partial vs total waiter cancellation', async () => {
  let streamStarts = 0;
  let resolveStart!: (p: ChildProcess | null) => void;
  let currentFakeProc = createFakeStreamProcess();

  const driver = createStreamDriver('ios', {
    startMjpegStream() {
      streamStarts += 1;
      return new Promise<ChildProcess | null>((resolve) => {
        resolveStart = resolve;
      });
    },
  });

  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 20 });

  // Case 1: Preview 1 (cancels early), Preview 2, and SkyDive all start concurrently
  const req1 = new FakeHttpReq();
  const res1 = new FakeHttpRes();
  const req2 = new FakeHttpReq();
  const res2 = new FakeHttpRes();

  const p1 = attachMjpegHttpStream(streamHub, 'ios', 'SIM-CONC', req1, res1, { minFrameIntervalMs: 0 });
  const p2 = attachMjpegHttpStream(streamHub, 'ios', 'SIM-CONC', req2, res2, { minFrameIntervalMs: 0 });
  const p3 = streamHub.acquire('ios', 'SIM-CONC');

  // Preview 1 disconnects BEFORE startMjpegStream resolves
  req1.close();
  assert.equal(streamStarts, 1, 'Single-flight must invoke startMjpegStream exactly once');

  resolveStart(currentFakeProc.proc);
  const [, , skydiveLease] = await Promise.all([p1, p2, p3]);

  assert.ok(skydiveLease, 'SkyDive lease should succeed despite cancelled sibling waiter');
  assert.equal(currentFakeProc.killedCount(), 0, 'Active waiters must keep process alive');
  assert.equal(streamHub.getConsumerCount('ios', 'SIM-CONC'), 2, 'Only Preview 2 + SkyDive should be attached');

  currentFakeProc.stdout.write(makeJpegFrame(55));
  await waitFor(() => res2.frameCount() === 1 && skydiveLease!.getLatestFrame()?.seq === 1);
  assert.equal(res1.frameCount(), 0);

  req2.close();
  skydiveLease!.release();
  await waitFor(() => currentFakeProc.killedCount() === 1 && streamHub.getActiveStreamCount() === 0);

  // Case 2: All concurrent waiters cancel before startMjpegStream resolves -> proc killed immediately
  currentFakeProc = createFakeStreamProcess();
  const req3 = new FakeHttpReq();
  const res3 = new FakeHttpRes();
  const p4 = attachMjpegHttpStream(streamHub, 'ios', 'SIM-CONC', req3, res3);
  req3.close();
  resolveStart(currentFakeProc.proc);
  await p4;

  assert.equal(streamStarts, 2);
  assert.equal(currentFakeProc.killedCount(), 1, 'Cancelled sole waiter must immediately kill started proc');
  assert.equal(streamHub.getActiveStreamCount(), 0);
  streamHub.close();
});

test('Frame parser emits only complete frames, drops bursts without queueing old frames, and preserves freshness', async () => {
  const fakeProc = createFakeStreamProcess();
  const driver = createStreamDriver('ios', {
    async startMjpegStream() {
      return fakeProc.proc;
    },
  });
  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  const received: SharedStreamFrame[] = [];
  const lease = await streamHub.acquire('ios', 'SIM-FRESH', {
    onFrame: (f) => received.push(f),
  });
  assert.ok(lease);

  // 1. Split a single JPEG frame across 3 chunks -> nothing emitted until EOI arrives
  const splitFrame = makeJpegFrame(10, 64);
  fakeProc.stdout.write(splitFrame.subarray(0, 10));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(received.length, 0, 'Incomplete frame must not be published');
  fakeProc.stdout.write(splitFrame.subarray(10, 40));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(received.length, 0, 'Incomplete frame must not be published');
  fakeProc.stdout.write(splitFrame.subarray(40));
  await waitFor(() => received.length === 1);
  assert.deepEqual(received[0]!.bytes, splitFrame);
  assert.equal(received[0]!.seq, 1);

  // 2. Burst of 5 complete frames in a single chunk -> only latest (5th) frame is published
  const burst = [1, 2, 3, 4, 5].map((tag) => makeJpegFrame(tag + 50, 96));
  fakeProc.stdout.write(Buffer.concat(burst));
  await waitFor(() => received.length === 2);
  assert.deepEqual(received[1]!.bytes, burst[4], 'Only the latest complete frame in a burst should be kept');
  assert.equal(received[1]!.seq, 2);
  assert.ok(received[1]!.monotonicUs >= received[0]!.monotonicUs);
  assert.ok(streamHub.getDiagnostics().droppedFrames >= 4, 'Dropped frames in burst should be accounted for');

  // 3. Slow SkyDive model turn must skip intermediate frames and receive only the freshest frame
  let releaseTurn1!: () => void;
  const turn1Gate = new Promise<void>((r) => {
    releaseTurn1 = r;
  });
  const modelSeenFrames: CapturedFrame[] = [];

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    customTurnRunner: async (_cfg, frame) => {
      modelSeenFrames.push(frame);
      if (modelSeenFrames.length === 1) {
        await turn1Gate;
        return { thought: 'wait', commands: [{ type: 'tap', x: 0.5, y: 0.5 }], rttMs: 10 };
      }
      return { thought: 'done', commands: [{ type: 'done', reason: 'fresh' }], rttMs: 5 };
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'SIM-FRESH',
    goal: 'Check freshness',
    config: { provider: 'openai-compatible', model: 'test-model', fps: 2 },
  });

  await waitFor(() => modelSeenFrames.length === 1);
  assert.equal(modelSeenFrames[0]!.streamSeq, 2);

  // Push 6 distinct newer frames while model turn 1 is still in flight
  const intermediateFrames: Buffer[] = [];
  for (let i = 0; i < 6; i += 1) {
    const f = makeJpegFrame(80 + i, 128 + i * 8);
    intermediateFrames.push(f);
    fakeProc.stdout.write(f);
  }
  await waitFor(() => lease.getLatestFrame()?.seq === 8);

  const latestStreamFrame = lease.getLatestFrame()!;
  releaseTurn1();
  await waitFor(() => engine.getSnapshot().status === 'completed');

  assert.equal(modelSeenFrames.length, 2, 'Old frames must not be queued into extra model turns');
  assert.equal(modelSeenFrames[1]!.streamSeq, latestStreamFrame.seq, 'Second turn must receive the latest stream frame');
  assert.deepEqual(modelSeenFrames[1]!.bytes, intermediateFrames[5]);
  assert.equal(modelSeenFrames[1]!.capturedAtMs, latestStreamFrame.capturedAtMs);
  assert.equal(modelSeenFrames[1]!.monotonicUs, latestStreamFrame.monotonicUs);

  lease.release();
  streamHub.close();
});

test('Stream disconnect cleans up and SkyDive degrades to in-memory screenshot without touching disk (iOS/watchOS/Android)', async () => {
  await withIsolatedStateDir(async (stateDir) => {
    // 1. iOS disconnect -> degrades to previewJpeg in memory
    let iosStreamCount = 0;
    let iosPreviewJpegCalls = 0;
    let iosTakeScreenshotCalls = 0;
    const iosProc = createFakeStreamProcess();

    const iosDriver = createStreamDriver('ios', {
      async startMjpegStream() {
        iosStreamCount += 1;
        return iosStreamCount === 1 ? iosProc.proc : null;
      },
      async previewJpeg() {
        iosPreviewJpegCalls += 1;
        return makeJpegFrame(100 + iosPreviewJpegCalls);
      },
      onTakeScreenshot() {
        iosTakeScreenshotCalls += 1;
      },
    });

    // 2. watchOS with unavailable stream -> degrades directly to previewJpeg in memory
    let watchPreviewJpegCalls = 0;
    let watchTakeScreenshotCalls = 0;
    const watchDriver = createStreamDriver('watchos', {
      async startMjpegStream() {
        return null;
      },
      async previewJpeg() {
        watchPreviewJpegCalls += 1;
        return makeJpegFrame(120 + watchPreviewJpegCalls);
      },
      onTakeScreenshot() {
        watchTakeScreenshotCalls += 1;
      },
    });

    // 3. Android with unavailable stream -> degrades directly to previewPng in memory
    let androidPreviewPngCalls = 0;
    let androidTakeScreenshotCalls = 0;
    const androidPng = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(140) });
    const androidDriver = createStreamDriver('android', {
      async startMjpegStream() {
        return null;
      },
      async previewPng() {
        androidPreviewPngCalls += 1;
        return androidPng;
      },
      onTakeScreenshot() {
        androidTakeScreenshotCalls += 1;
      },
    });

    const registry = new DriverRegistry([iosDriver, watchDriver, androidDriver]);
    const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

    // Attach HTTP Preview + SkyDive to iOS
    const req = new FakeHttpReq();
    const res = new FakeHttpRes();
    await attachMjpegHttpStream(streamHub, 'ios', 'SIM-FALLBACK', req, res, { minFrameIntervalMs: 0 });

    const iosErrors: string[] = [];
    const iosBuf = new SkyDiveFrameBuffer({
      driver: iosDriver,
      platform: 'ios',
      deviceId: 'SIM-FALLBACK',
      fps: 5,
      streamHub,
      streamRetryBackoffMs: 5000,
      onError: (e) => iosErrors.push(e.message),
    });
    iosBuf.start();

    iosProc.stdout.write(makeJpegFrame(1));
    await waitFor(() => iosBuf.getLatest()?.streamSeq === 1 && res.frameCount() === 1);
    assert.equal(iosPreviewJpegCalls, 0);

    // Simulate unexpected stream process exit
    iosProc.emitExit(1);
    await waitFor(() => res.writableEnded && streamHub.getActiveStreamCount() === 0);
    assert.ok(iosErrors.some((m) => m.includes('fallback')));

    // SkyDive seamlessly degrades to in-memory previewJpeg
    await waitFor(() => iosPreviewJpegCalls >= 1 && (iosBuf.getLatest()?.seq ?? 0) >= 2);
    assert.equal(iosBuf.getLatest()?.mimeType, 'image/jpeg');
    assert.equal(iosTakeScreenshotCalls, 0, 'iOS fallback must prefer previewJpeg over disk takeScreenshot');
    iosBuf.stop();

    // watchOS in-memory fallback
    const watchBuf = new SkyDiveFrameBuffer({
      driver: watchDriver,
      platform: 'watchos',
      deviceId: 'WATCH-1',
      fps: 5,
      streamHub,
    });
    watchBuf.start();
    await waitFor(() => watchPreviewJpegCalls >= 1 && watchBuf.getLatest() !== null);
    assert.equal(watchBuf.getLatest()?.mimeType, 'image/jpeg');
    assert.equal(watchTakeScreenshotCalls, 0, 'watchOS fallback must prefer previewJpeg over disk takeScreenshot');
    watchBuf.stop();

    // Android in-memory fallback
    const androidBuf = new SkyDiveFrameBuffer({
      driver: androidDriver,
      platform: 'android',
      deviceId: 'emulator-5554',
      fps: 5,
      streamHub,
    });
    androidBuf.start();
    await waitFor(() => androidPreviewPngCalls >= 1 && androidBuf.getLatest() !== null);
    assert.equal(androidBuf.getLatest()?.mimeType, 'image/png');
    assert.equal(androidTakeScreenshotCalls, 0, 'Android fallback must prefer previewPng over disk takeScreenshot');
    androidBuf.stop();

    // Verify ZERO disk artifacts created across iOS, watchOS, and Android in-memory paths
    const artifactsDir = join(stateDir, 'artifacts');
    assert.equal(
      existsSync(artifactsDir) ? readdirSync(artifactsDir).length : 0,
      0,
      'In-memory stream and fallback paths must not write any frame files to disk',
    );
    streamHub.close();
  });
});

test('Streams are isolated by platform+deviceId and Android static screen seed feeds both Preview and SkyDive', async () => {
  const iosProc = createFakeStreamProcess();
  const watchProc = createFakeStreamProcess();
  const androidProc = createFakeStreamProcess();
  const startedKeys: string[] = [];

  const iosDriver = createStreamDriver('ios', {
    async startMjpegStream(deviceId) {
      startedKeys.push(`ios:${deviceId}`);
      return iosProc.proc;
    },
  });
  const watchDriver = createStreamDriver('watchos', {
    async startMjpegStream(deviceId) {
      startedKeys.push(`watchos:${deviceId}`);
      return watchProc.proc;
    },
  });
  const seedPng = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(210) });
  const androidDriver = createStreamDriver('android', {
    async startMjpegStream(deviceId) {
      startedKeys.push(`android:${deviceId}`);
      return androidProc.proc;
    },
    async previewPng() {
      return seedPng;
    },
  });

  const registry = new DriverRegistry([iosDriver, watchDriver, androidDriver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0, androidSeedDelayMs: 40 });

  const iosLease = await streamHub.acquire('ios', 'SAME-ID');
  const watchLease = await streamHub.acquire('watchos', 'SAME-ID');
  assert.ok(iosLease && watchLease);
  assert.deepEqual(startedKeys, ['ios:SAME-ID', 'watchos:SAME-ID']);

  // Android static screen seed arrives for both HTTP Preview and SkyDive, then live JPEG supersedes it
  const req = new FakeHttpReq();
  const res = new FakeHttpRes();
  await attachMjpegHttpStream(streamHub, 'android', 'emulator-5554', req, res, { minFrameIntervalMs: 0 });
  const androidBuf = new SkyDiveFrameBuffer({
    driver: androidDriver,
    platform: 'android',
    deviceId: 'emulator-5554',
    fps: 5,
    streamHub,
  });
  androidBuf.start();

  await waitFor(() => androidBuf.getLatest()?.mimeType === 'image/png' && res.text().includes('Content-Type: image/png'));
  assert.equal(androidBuf.getLatest()?.streamSeq, 1);

  androidProc.stdout.write(makeJpegFrame(7));
  await waitFor(() => androidBuf.getLatest()?.mimeType === 'image/jpeg' && res.text().includes('Content-Type: image/jpeg'));
  assert.equal(androidBuf.getLatest()?.streamSeq, 2);

  req.close();
  androidBuf.stop();
  iosLease.release();
  watchLease.release();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  streamHub.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('SkyDiveFrameBuffer getLatest is pure and strictly paces frames to configured FPS without duplicates', async () => {
  const proc = createFakeStreamProcess();
  const driver = createStreamDriver('ios', {
    async startMjpegStream() {
      return proc.proc;
    },
  });
  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  const emitted: CapturedFrame[] = [];

  // 4 FPS => 250ms cadence
  const buf = new SkyDiveFrameBuffer({
    driver,
    platform: 'ios',
    deviceId: 'IOS-FPS-1',
    fps: 4,
    streamHub,
    onFrame(frame) {
      emitted.push(frame);
    },
  });
  buf.start();
  await waitFor(() => streamHub.getActiveStreamCount() === 1);

  // First frame is available immediately
  proc.stdout.write(makeJpegFrame(1));
  await waitFor(() => emitted.length === 1);
  assert.equal(emitted[0].streamSeq, 1);
  assert.equal(buf.getLatest()?.streamSeq, 1);

  // Push a high-rate burst AND call getLatest() 200 times within <100ms:
  // getLatest() must NOT trigger extra emissions and cadence must hold.
  for (let i = 2; i <= 30; i += 1) {
    proc.stdout.write(makeJpegFrame(i));
    buf.getLatest();
  }
  for (let i = 0; i < 200; i += 1) {
    buf.getLatest();
  }
  await sleep(100);
  assert.equal(emitted.length, 1, 'high-frequency getLatest() and burst must not bypass FPS pacing');

  // Wait for next 250ms slot: should emit latest frame (seq 30), not stale queued frames
  await waitFor(() => emitted.length === 2, 1000);
  assert.equal(emitted[1].streamSeq, 30);

  // With no new frames arriving, further ticks & getLatest() calls must NOT re-emit seq 30
  for (let i = 0; i < 50; i += 1) {
    buf.getLatest();
  }
  await sleep(320);
  assert.equal(emitted.length, 2, 'must never emit duplicate frame for same streamSeq');

  // New frame after interval promotes on next tick
  proc.stdout.write(makeJpegFrame(31));
  await waitFor(() => emitted.length === 3, 1000);
  assert.equal(emitted[2].streamSeq, 31);

  buf.stop();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  streamHub.close();
});

test('iOS first-frame timeout and post-first-frame stall degrade to in-memory fallback and recover, while static Android does not spam', async () => {
  const iosProc = createFakeStreamProcess();
  let iosPreviewCalls = 0;
  let iosDiskShots = 0;
  const iosDriver = createStreamDriver('ios', {
    async startMjpegStream() {
      return iosProc.proc;
    },
    async previewJpeg() {
      iosPreviewCalls += 1;
      return makeJpegFrame(100 + iosPreviewCalls);
    },
    onTakeScreenshot() {
      iosDiskShots += 1;
      throw new Error('should not touch disk when previewJpeg is available');
    },
  });
  const registry = new DriverRegistry([iosDriver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  const iosFrames: CapturedFrame[] = [];

  const iosBuf = new SkyDiveFrameBuffer({
    driver: iosDriver,
    platform: 'ios',
    deviceId: 'IOS-STALL-1',
    fps: 10,
    streamHub,
    streamFirstFrameTimeoutMs: 120,
    streamStallTimeoutMs: 160,
    onFrame(frame) {
      iosFrames.push(frame);
    },
  });
  iosBuf.start();
  await waitFor(() => streamHub.getActiveStreamCount() === 1);

  // First-frame timeout triggers in-memory fallback (no streamSeq, uses previewJpeg)
  await waitFor(() => iosPreviewCalls >= 1 && iosFrames.some((f) => f.streamSeq === undefined), 1500);
  assert.equal(iosDiskShots, 0);

  // Live stream frame arrives -> recovers to shared stream (streamSeq === 1)
  iosProc.stdout.write(makeJpegFrame(10));
  await waitFor(() => iosBuf.getLatest()?.streamSeq === 1, 1500);

  // Process stays alive (no exit) but goes silent past streamStallTimeoutMs -> falls back to memory
  const previewCountBeforeStall = iosPreviewCalls;
  await waitFor(() => iosPreviewCalls > previewCountBeforeStall && iosBuf.getLatest()?.streamSeq === undefined, 1500);
  assert.equal(iosProc.killedCount(), 0, 'live process was silent without exiting');
  assert.equal(iosDiskShots, 0);

  // Live stream resumes -> recovers automatically to shared stream (streamSeq === 2)
  iosProc.stdout.write(makeJpegFrame(11));
  await waitFor(() => iosBuf.getLatest()?.streamSeq === 2, 1500);

  iosBuf.stop();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  streamHub.close();

  // Android static screen after first frame: must NOT spam fallback screenshots
  const androidProc = createFakeStreamProcess();
  let androidFallbackCalls = 0;
  const androidDriver = createStreamDriver('android', {
    async startMjpegStream() {
      return androidProc.proc;
    },
    async previewPng() {
      androidFallbackCalls += 1;
      return encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(180) });
    },
  });
  const androidRegistry = new DriverRegistry([androidDriver]);
  const androidHub = new SharedStreamHub(androidRegistry, { graceMs: 0, androidSeedDelayMs: 5000 });
  const androidBuf = new SkyDiveFrameBuffer({
    driver: androidDriver,
    platform: 'android',
    deviceId: 'emulator-5554',
    fps: 10,
    streamHub: androidHub,
    streamFirstFrameTimeoutMs: 120,
  });
  androidBuf.start();
  await waitFor(() => androidHub.getActiveStreamCount() === 1);
  androidProc.stdout.write(makeJpegFrame(1));
  await waitFor(() => androidBuf.getLatest()?.streamSeq === 1, 1000);

  await sleep(350);
  assert.equal(androidFallbackCalls, 0, 'normal static Android screen must not trigger fallback screenshot spam');
  assert.equal(androidBuf.getLatest()?.streamSeq, 1);

  androidBuf.stop();
  await waitFor(() => androidHub.getActiveStreamCount() === 0);
  androidHub.close();
});

test('SharedStreamHub.stopDevice isolates other devices and kills in-flight startMjpegStream processes', async () => {
  const procA = createFakeStreamProcess();
  const procB = createFakeStreamProcess();
  let resolvePendingC!: (proc: ChildProcess) => void;
  const pendingCProc = createFakeStreamProcess();

  const iosDriver = createStreamDriver('ios', {
    async startMjpegStream(deviceId) {
      if (deviceId === 'DEV-A') return procA.proc;
      if (deviceId === 'DEV-B') return procB.proc;
      return new Promise<ChildProcess>((resolve) => {
        resolvePendingC = resolve;
      });
    },
  });
  const registry = new DriverRegistry([iosDriver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  let endedA = 0;
  let endedB = 0;
  const leaseA = await streamHub.acquire('ios', 'DEV-A', { onClose: () => { endedA += 1; } });
  const leaseB = await streamHub.acquire('ios', 'DEV-B', { onClose: () => { endedB += 1; } });
  assert.ok(leaseA && leaseB);

  // Start DEV-C in-flight, then stopDevice('ios', 'DEV-C') before startMjpegStream resolves
  const pendingAcquireC = streamHub.acquire('ios', 'DEV-C');
  await sleep(15);
  const stoppedC = streamHub.stopDevice('ios', 'DEV-C', 'device-shutdown');
  assert.equal(stoppedC, true);
  resolvePendingC(pendingCProc.proc);
  const leaseC = await pendingAcquireC;
  assert.equal(leaseC, null, 'canceled in-flight acquire should return null');
  assert.equal(pendingCProc.killedCount(), 1, 'late-resolving process must be killed immediately to avoid leak');

  // Stop DEV-A: DEV-B must stay alive and unaffected
  const stoppedA = streamHub.stopDevice('ios', 'DEV-A', 'device-shutdown');
  assert.equal(stoppedA, true);
  assert.equal(procA.killedCount(), 1);
  assert.equal(endedA, 1);
  assert.equal(procB.killedCount(), 0);
  assert.equal(endedB, 0);
  assert.equal(streamHub.getActiveStreamCount(), 1);

  // Stopping non-existent device returns false
  assert.equal(streamHub.stopDevice('ios', 'NO-SUCH-DEV'), false);

  leaseB.release();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  streamHub.close();
});

test('MJPEG parser preserves trailing 0xFF when SOI spans two chunks', async () => {
  const proc = createFakeStreamProcess();
  const driver = createStreamDriver('ios', {
    async startMjpegStream() {
      return proc.proc;
    },
  });
  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  const received: SharedStreamFrame[] = [];
  const lease = await streamHub.acquire('ios', 'SOI-SPLIT-1', { onFrame: (f) => received.push(f) });
  assert.ok(lease);

  const frame = makeJpegFrame(42, 64);
  // Chunk 1: noise bytes ending with the SOI first byte 0xFF
  proc.stdout.write(Buffer.concat([Buffer.from([0x10, 0x20, 0x30]), frame.subarray(0, 1)]));
  await sleep(20);
  assert.equal(received.length, 0);

  // Chunk 2: starts with 0xD8 and finishes the JPEG frame
  proc.stdout.write(frame.subarray(1));
  await waitFor(() => received.length === 1);
  assert.equal(received[0].bytes.equals(frame), true);
  assert.equal(received[0].seq, 1);

  lease.release();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  streamHub.close();
});

test('/api/snapshot?preview=1 reuses fresh compatible shared frame while explicit /api/snapshot always captures', async () => {
  await withIsolatedStateDir(async () => {
    const proc = createFakeStreamProcess();
    let previewJpegCalls = 0;
    let takeScreenshotCalls = 0;
    const pngBytes = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(90) });

    const iosDriver = createStreamDriver('ios', {
      async startMjpegStream() {
        return proc.proc;
      },
      async previewJpeg() {
        previewJpegCalls += 1;
        return makeJpegFrame(77);
      },
      onTakeScreenshot(_deviceId, outPath) {
        takeScreenshotCalls += 1;
        writeFileSync(outPath, pngBytes);
      },
    });
    const registry = new DriverRegistry([iosDriver]);
    const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
    const lease = await streamHub.acquire('ios', 'SNAP-1');
    assert.ok(lease);

    const liveFrame = makeJpegFrame(55, 96);
    proc.stdout.write(liveFrame);
    await waitFor(() => streamHub.getLatestFrame('ios', 'SNAP-1')?.seq === 1);

    const localBase = ['http:', '', '127.0.0.1:4310'].join('/');

    // 1) Preview polling with ?preview=1&format=jpeg reuses shared frame with 0 driver calls
    const resPreview = new FakeHttpRes();
    await serveSnapshotHttp(
      streamHub,
      registry,
      'ios',
      'SNAP-1',
      new URL('/api/snapshot?platform=ios&device=SNAP-1&format=jpeg&preview=1', localBase),
      resPreview as unknown as import('node:http').ServerResponse,
    );
    assert.equal(resPreview.statusCode, 200);
    assert.equal(resPreview.headers['content-type'], 'image/jpeg');
    assert.equal(resPreview.headers['x-mobile-use-frame-source'], 'shared-stream');
    assert.equal(Buffer.concat(resPreview.chunks).equals(liveFrame), true);
    assert.equal(previewJpegCalls, 0);
    assert.equal(takeScreenshotCalls, 0);

    // 2) Explicit /api/snapshot (no preview=1) still performs explicit takeScreenshot
    const resExplicit = new FakeHttpRes();
    await serveSnapshotHttp(
      streamHub,
      registry,
      'ios',
      'SNAP-1',
      new URL('/api/snapshot?platform=ios&device=SNAP-1', localBase),
      resExplicit as unknown as import('node:http').ServerResponse,
    );
    assert.equal(resExplicit.statusCode, 200);
    assert.equal(resExplicit.headers['content-type'], 'image/png');
    assert.equal(takeScreenshotCalls, 1);
    assert.equal(previewJpegCalls, 0);

    // 3) Stale shared frame (maxAgeMs exceeded) falls back to previewJpeg on ?preview=1
    const resStale = new FakeHttpRes();
    await sleep(30);
    await serveSnapshotHttp(
      streamHub,
      registry,
      'ios',
      'SNAP-1',
      new URL('/api/snapshot?platform=ios&device=SNAP-1&format=jpeg&preview=1', localBase),
      resStale as unknown as import('node:http').ServerResponse,
      { maxAgeMs: 10 },
    );
    assert.equal(resStale.statusCode, 200);
    assert.equal(previewJpegCalls, 1);

    lease.release();
    await waitFor(() => streamHub.getActiveStreamCount() === 0);
    streamHub.close();
  });
});
