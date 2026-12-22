import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { getArtifactsDir } from '../config/state.ts';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { MobileDriver, Platform } from '../drivers/types.ts';

export interface SharedStreamFrame {
  /** Monotonically increasing sequence number for this stream session (1, 2, ...) */
  seq: number;
  /** Complete encoded image buffer (JPEG or PNG) */
  bytes: Buffer;
  /** Image MIME type */
  mimeType: 'image/jpeg' | 'image/png';
  /** Wall-clock capture time in milliseconds (Date.now()) */
  capturedAtMs: number;
  /** Monotonic capture timestamp in microseconds */
  monotonicUs: bigint;
  /** True when seeded from an initial still frame before live video arrives */
  isSeed?: boolean;
}

export interface SharedStreamConsumer {
  /** Called whenever a newer complete frame is captured */
  onFrame?: (frame: SharedStreamFrame) => void;
  /** Called when the underlying stream stops or disconnects unexpectedly */
  onClose?: (reason: string) => void;
  /** Optional check invoked once async startup completes to abort attaching */
  isCancelled?: () => boolean;
}

export interface SharedStreamLease {
  readonly platform: Platform;
  readonly deviceId: string;
  /** Returns true if this lease was released or the underlying stream closed */
  isClosed(): boolean;
  /** Returns the latest complete frame held in memory, if any */
  getLatestFrame(): SharedStreamFrame | null;
  /** Releases this consumer's reference without interrupting other consumers */
  release(): void;
}

export interface SharedStreamDiagnostics {
  mode: 'idle' | 'mjpeg' | 'snapshot';
  activeStreams: number;
  fps: number;
  framesTotal: number;
  droppedFrames: number;
  lastFrameBytes: number;
  lastFrameAt: string | null;
  lastError: string | null;
}

export interface SharedStreamHubOptions {
  /** Target capture FPS passed to driver.startMjpegStream (default 45) */
  captureFps?: number;
  /** Idle keep-alive grace period after the last consumer releases (default 1500ms) */
  graceMs?: number;
  /** Delay before seeding static Android screens via driver.previewPng (default 300ms) */
  androidSeedDelayMs?: number;
}

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const CRLF = Buffer.from('\r\n');
const MAX_PARSE_BUFFER_BYTES = 16 * 1024 * 1024;

function detectFrameMimeType(bytes: Buffer): 'image/jpeg' | 'image/png' {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  return 'image/jpeg';
}

interface ActiveConsumerEntry {
  onFrame?: (frame: SharedStreamFrame) => void;
  onClose?: (reason: string) => void;
}

interface PendingStartEntry {
  promise: Promise<DeviceStreamSession | null>;
  waiters: number;
  cancelled: boolean;
}

class DeviceStreamSession {
  readonly key: string;
  readonly platform: Platform;
  readonly deviceId: string;
  readonly consumers = new Set<ActiveConsumerEntry>();

  latestFrame: SharedStreamFrame | null = null;
  closed = false;
  pendingAttachCount = 0;
  private hasEverHadConsumer = false;

  private readonly proc: ChildProcess;
  private readonly driver: MobileDriver;
  private readonly graceMs: number;
  private readonly onSessionClosed: (session: DeviceStreamSession) => void;
  private readonly onFrameStats: (bytes: number, droppedInChunk: number) => void;
  private readonly onStreamError: (message: string) => void;

  private seq = 0;
  private parseBuf: Buffer = Buffer.alloc(0);
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private seedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(params: {
    key: string;
    platform: Platform;
    deviceId: string;
    proc: ChildProcess;
    driver: MobileDriver;
    graceMs: number;
    androidSeedDelayMs: number;
    onSessionClosed: (session: DeviceStreamSession) => void;
    onFrameStats: (bytes: number, droppedInChunk: number) => void;
    onStreamError: (message: string) => void;
  }) {
    this.key = params.key;
    this.platform = params.platform;
    this.deviceId = params.deviceId;
    this.proc = params.proc;
    this.driver = params.driver;
    this.graceMs = params.graceMs;
    this.onSessionClosed = params.onSessionClosed;
    this.onFrameStats = params.onFrameStats;
    this.onStreamError = params.onStreamError;

    this.wireProcess(params.androidSeedDelayMs);
  }

  private wireProcess(androidSeedDelayMs: number): void {
    const stdout = this.proc.stdout;
    if (!stdout) {
      this.stop('MJPEG stream stdout unavailable');
      return;
    }

    // A static Android screen may not produce a second AVC frame for the decoder.
    // Seed consumers without waiting for input, and never overwrite newer video.
    const seed = this.driver.previewPng;
    if (seed && androidSeedDelayMs >= 0) {
      this.seedTimer = setTimeout(() => {
        this.seedTimer = null;
        if (this.closed || this.latestFrame || this.consumers.size === 0) return;
        void seed
          .call(this.driver, this.deviceId)
          .then((frameBytes) => {
            if (this.closed || this.latestFrame || !frameBytes || frameBytes.length === 0) return;
            this.publishFrame(frameBytes, true);
          })
          .catch(() => {
            // Consumers handle startup timeout / fallback independently.
          });
      }, androidSeedDelayMs);
      this.seedTimer.unref?.();
    }

    stdout.on('data', (chunk: Buffer) => {
      if (this.closed || !chunk || chunk.length === 0) return;
      this.parseBuf = this.parseBuf.length === 0 ? chunk : Buffer.concat([this.parseBuf, chunk]);

      let latestSlice: Buffer | null = null;
      let parsedInChunk = 0;

      while (true) {
        const start = this.parseBuf.indexOf(SOI);
        if (start < 0) {
          this.parseBuf =
            this.parseBuf.length > 0 && this.parseBuf[this.parseBuf.length - 1] === 0xff
              ? Buffer.from([0xff])
              : Buffer.alloc(0);
          break;
        }
        if (start > 0) {
          this.parseBuf = this.parseBuf.subarray(start);
        }
        const end = this.parseBuf.indexOf(EOI, 2);
        if (end < 0) {
          if (this.parseBuf.length > MAX_PARSE_BUFFER_BYTES) {
            this.parseBuf = Buffer.alloc(0);
          }
          break;
        }
        latestSlice = this.parseBuf.subarray(0, end + 2);
        this.parseBuf = this.parseBuf.subarray(end + 2);
        parsedInChunk += 1;
      }

      if (!latestSlice) return;
      // Copy only the single latest complete frame so old backing buffers can be GC'd.
      const frameBytes = Buffer.from(latestSlice);
      const droppedInChunk = parsedInChunk > 1 ? parsedInChunk - 1 : 0;
      this.driver.observePreviewFrame?.(this.deviceId, frameBytes);
      this.onFrameStats(frameBytes.length, droppedInChunk);
      this.publishFrame(frameBytes, false);
    });

    const onProcessEnded = (reason: string, isError: boolean) => {
      if (this.closed) return;
      if (isError) this.onStreamError(reason);
      this.stop(reason);
    };

    this.proc.on('exit', () => onProcessEnded('MJPEG stream exited', true));
    this.proc.on('error', (err: Error) => onProcessEnded(`MJPEG stream error: ${err.message}`, true));
    stdout.on('close', () => onProcessEnded('MJPEG stream closed', true));
  }

  private publishFrame(bytes: Buffer, isSeed: boolean): void {
    if (this.closed) return;
    this.seq += 1;
    const frame: SharedStreamFrame = {
      seq: this.seq,
      bytes,
      mimeType: detectFrameMimeType(bytes),
      capturedAtMs: Date.now(),
      monotonicUs: process.hrtime.bigint() / 1000n,
      ...(isSeed ? { isSeed: true } : {}),
    };
    this.latestFrame = frame;

    for (const consumer of Array.from(this.consumers)) {
      try {
        consumer.onFrame?.(frame);
      } catch {
        // Isolate broken subscriber from other consumers
      }
    }
  }

  addConsumer(consumer: ActiveConsumerEntry): void {
    if (this.closed) return;
    this.hasEverHadConsumer = true;
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.consumers.add(consumer);
  }

  removeConsumer(consumer: ActiveConsumerEntry): void {
    this.consumers.delete(consumer);
    this.maybeScheduleIdleStop();
  }

  maybeScheduleIdleStop(): void {
    if (this.closed || this.consumers.size > 0 || this.pendingAttachCount > 0) return;
    if (this.graceMs <= 0 || !this.hasEverHadConsumer) {
      this.stop('No active consumers');
      return;
    }
    if (this.graceTimer) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      if (!this.closed && this.consumers.size === 0 && this.pendingAttachCount === 0) {
        this.stop('Idle grace period expired');
      }
    }, this.graceMs);
    this.graceTimer.unref?.();
  }

  stop(reason = 'MJPEG stream stopped'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    if (this.seedTimer) {
      clearTimeout(this.seedTimer);
      this.seedTimer = null;
    }
    this.parseBuf = Buffer.alloc(0);
    this.onSessionClosed(this);

    const activeConsumers = Array.from(this.consumers);
    this.consumers.clear();
    for (const consumer of activeConsumers) {
      try {
        consumer.onClose?.(reason);
      } catch {
        // Ignore consumer cleanup errors
      }
    }

    try {
      this.proc.kill('SIGTERM');
    } catch {
      // Process may have already exited
    }
  }
}

/**
 * Shared live video stream hub keyed by `platform:deviceId`.
 * Multiplexes a single underlying capture process across Preview Hub `/api/stream`
 * subscribers and SkyDive sessions, maintaining the latest complete in-memory frame
 * with monotonic sequence numbers and capture timestamps.
 */
export class SharedStreamHub {
  private readonly drivers?: DriverRegistry;
  private readonly captureFps: number;
  private readonly graceMs: number;
  private readonly androidSeedDelayMs: number;

  private readonly activeStreams = new Map<string, DeviceStreamSession>();
  private readonly pendingStarts = new Map<string, PendingStartEntry>();
  private disposed = false;

  private readonly diag = {
    mode: 'idle' as 'idle' | 'mjpeg' | 'snapshot',
    fps: 0,
    framesTotal: 0,
    droppedFrames: 0,
    lastFrameBytes: 0,
    lastFrameAt: null as string | null,
    lastError: null as string | null,
    _windowFrames: 0,
    _windowStart: Date.now(),
  };

  constructor(drivers?: DriverRegistry, options: SharedStreamHubOptions = {}) {
    this.drivers = drivers;
    this.captureFps = options.captureFps ?? 45;
    this.graceMs = options.graceMs ?? 1500;
    this.androidSeedDelayMs = options.androidSeedDelayMs ?? 300;
  }

  private static makeKey(platform: Platform, deviceId: string): string {
    return `${platform}:${deviceId}`;
  }

  recordDroppedFrame(count = 1): void {
    this.diag.droppedFrames += count;
  }

  getActiveStreamCount(): number {
    return this.activeStreams.size;
  }

  getActiveStreamKeys(): string[] {
    return [...this.activeStreams.keys()];
  }

  getConsumerCount(platform: Platform, deviceId: string): number {
    return this.activeStreams.get(SharedStreamHub.makeKey(platform, deviceId))?.consumers.size ?? 0;
  }

  getLatestFrame(platform: Platform, deviceId: string): SharedStreamFrame | null {
    const session = this.activeStreams.get(SharedStreamHub.makeKey(platform, deviceId));
    if (!session || session.closed) return null;
    return session.latestFrame;
  }

  getFreshFrame(
    platform: Platform,
    deviceId: string,
    options: { maxAgeMs?: number; mimeType?: 'image/jpeg' | 'image/png' } = {},
  ): SharedStreamFrame | null {
    const frame = this.getLatestFrame(platform, deviceId);
    if (!frame || frame.bytes.length === 0) return null;
    const maxAgeMs = options.maxAgeMs ?? 2000;
    if (Date.now() - frame.capturedAtMs > maxAgeMs) return null;
    if (options.mimeType && frame.mimeType !== options.mimeType) return null;
    return frame;
  }

  stopDevice(
    platform: Platform,
    deviceId: string,
    reason = 'Device stream stopped',
  ): boolean {
    const key = SharedStreamHub.makeKey(platform, deviceId);
    let stopped = false;

    const pending = this.pendingStarts.get(key);
    if (pending) {
      pending.cancelled = true;
      this.pendingStarts.delete(key);
      stopped = true;
    }

    const session = this.activeStreams.get(key);
    if (session) {
      this.activeStreams.delete(key);
      try {
        session.stop(reason);
      } catch {
        // Ignore shutdown errors
      }
      stopped = true;
    }

    return stopped;
  }

  getDiagnostics(): SharedStreamDiagnostics {
    let activeConsumers = 0;
    for (const session of this.activeStreams.values()) {
      activeConsumers += session.consumers.size;
    }
    return {
      mode: this.diag.mode,
      activeStreams: activeConsumers,
      fps: this.diag.fps,
      framesTotal: this.diag.framesTotal,
      droppedFrames: this.diag.droppedFrames,
      lastFrameBytes: this.diag.lastFrameBytes,
      lastFrameAt: this.diag.lastFrameAt,
      lastError: this.diag.lastError,
    };
  }

  async acquire(
    platform: Platform,
    deviceId: string,
    consumer: SharedStreamConsumer = {},
  ): Promise<SharedStreamLease | null> {
    if (this.disposed || !this.drivers || !deviceId || consumer.isCancelled?.()) {
      return null;
    }

    const key = SharedStreamHub.makeKey(platform, deviceId);
    let session = this.activeStreams.get(key) ?? null;
    let fromPendingStart = false;

    if (!session || session.closed) {
      session = await this.startSingleFlight(key, platform, deviceId);
      fromPendingStart = Boolean(session);
    }

    try {
      if (!session || session.closed || this.disposed) {
        return null;
      }

      if (consumer.isCancelled?.()) {
        return null;
      }

      let released = false;
      const entry: ActiveConsumerEntry = {
        onFrame: (frame) => {
          if (!released) consumer.onFrame?.(frame);
        },
        onClose: (reason) => {
          if (!released) {
            released = true;
            consumer.onClose?.(reason);
          }
        },
      };

      session.addConsumer(entry);
      const boundSession = session;

      return {
        platform,
        deviceId,
        isClosed: () => released || boundSession.closed,
        getLatestFrame: () => (released || boundSession.closed ? null : boundSession.latestFrame),
        release: () => {
          if (released) return;
          released = true;
          boundSession.removeConsumer(entry);
        },
      };
    } finally {
      if (fromPendingStart && session) {
        session.pendingAttachCount = Math.max(0, session.pendingAttachCount - 1);
        session.maybeScheduleIdleStop();
      }
    }
  }

  private async startSingleFlight(
    key: string,
    platform: Platform,
    deviceId: string,
  ): Promise<DeviceStreamSession | null> {
    let pending = this.pendingStarts.get(key);
    if (!pending) {
      const driver = this.drivers!.get(platform);
      const startFn = driver.startMjpegStream;
      if (!startFn) {
        return null;
      }

      const createdEntry: PendingStartEntry = {
        waiters: 0,
        cancelled: false,
        promise: Promise.resolve(null),
      };

      createdEntry.promise = (async (): Promise<DeviceStreamSession | null> => {
        let proc: ChildProcess | null = null;
        try {
          proc = await startFn.call(driver, deviceId, this.captureFps);
        } catch (err) {
          this.diag.lastError = `MJPEG stream start failed: ${err instanceof Error ? err.message : String(err)}`;
          return null;
        }

        if (!proc || !proc.stdout) {
          if (proc) {
            try { proc.kill('SIGTERM'); } catch {}
          }
          return null;
        }

        if (this.disposed || createdEntry.cancelled || createdEntry.waiters <= 0) {
          try { proc.kill('SIGTERM'); } catch {}
          return null;
        }

        const existing = this.activeStreams.get(key);
        if (existing && !existing.closed) {
          try { proc.kill('SIGTERM'); } catch {}
          return existing;
        }

        const session = new DeviceStreamSession({
          key,
          platform,
          deviceId,
          proc,
          driver,
          graceMs: this.graceMs,
          androidSeedDelayMs: this.androidSeedDelayMs,
          onSessionClosed: (closedSession) => {
            if (this.activeStreams.get(key) === closedSession) {
              this.activeStreams.delete(key);
            }
          },
          onFrameStats: (bytes, droppedInChunk) => {
            const now = Date.now();
            this.diag.mode = 'mjpeg';
            this.diag.lastError = null;
            this.diag.framesTotal += 1;
            if (droppedInChunk > 0) this.diag.droppedFrames += droppedInChunk;
            this.diag.lastFrameBytes = bytes;
            this.diag.lastFrameAt = new Date(now).toISOString();
            this.diag._windowFrames += 1;
            const elapsedMs = now - this.diag._windowStart;
            if (elapsedMs >= 1000) {
              this.diag.fps = Math.round((this.diag._windowFrames * 1000) / elapsedMs);
              this.diag._windowFrames = 0;
              this.diag._windowStart = now;
            }
          },
          onStreamError: (message) => {
            this.diag.lastError = message;
          },
        });
        session.pendingAttachCount = createdEntry.waiters;
        this.activeStreams.set(key, session);
        return session;
      })().finally(() => {
        if (this.pendingStarts.get(key) === createdEntry) {
          this.pendingStarts.delete(key);
        }
      });

      this.pendingStarts.set(key, createdEntry);
      pending = createdEntry;
    }

    pending.waiters += 1;
    try {
      return await pending.promise;
    } finally {
      pending.waiters -= 1;
    }
  }

  close(): void {
    this.disposed = true;
    for (const pending of this.pendingStarts.values()) {
      pending.cancelled = true;
    }
    this.pendingStarts.clear();
    for (const session of Array.from(this.activeStreams.values())) {
      try {
        session.stop('Preview Hub closed');
      } catch {
        // Ignore shutdown errors
      }
    }
    this.activeStreams.clear();
  }
}

function sendJsonResponse(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/**
 * Attaches an HTTP `/api/stream` multipart MJPEG subscriber to the shared stream hub.
 */
export async function attachMjpegHttpStream(
  streamHub: SharedStreamHub,
  platform: Platform,
  deviceId: string,
  req: Pick<IncomingMessage, 'destroyed' | 'on' | 'once' | 'removeListener'>,
  res: Pick<
    ServerResponse,
    'destroyed' | 'writableEnded' | 'writableNeedDrain' | 'socket' | 'writeHead' | 'write' | 'end'
  >,
  options: { startupTimeoutMs?: number; minFrameIntervalMs?: number } = {},
): Promise<void> {
  const startupTimeoutMs = options.startupTimeoutMs ?? 4000;
  const minFrameIntervalMs = options.minFrameIntervalMs ?? 14;

  let clientClosed = Boolean(req.destroyed || res.destroyed);
  const onEarlyClose = () => {
    clientClosed = true;
  };
  req.once('close', onEarlyClose);

  let headersSent = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let androidStillTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSentAt = 0;
  let lastSentSeq = 0;
  let lease: SharedStreamLease | null = null;
  let detached = false;

  const clearTimers = () => {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (androidStillTimer) {
      clearTimeout(androidStillTimer);
      androidStillTimer = null;
    }
  };

  const cleanup = () => {
    if (detached) return;
    detached = true;
    req.removeListener('close', onEarlyClose);
    clearTimers();
    lease?.release();
    lease = null;
    if (!res.writableEnded) res.end();
  };

  const writeFrame = (frame: SharedStreamFrame) => {
    if (detached || res.writableEnded || res.destroyed) return;
    if (frame.seq <= lastSentSeq) return;

    const firstFrame = !headersSent;
    const now = Date.now();
    if (!firstFrame) {
      if (res.writableNeedDrain || (minFrameIntervalMs > 0 && now - lastSentAt < minFrameIntervalMs)) {
        streamHub.recordDroppedFrame();
        return;
      }
    }

    if (firstFrame) {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      headersSent = true;
      res.writeHead(200, {
        'content-type': 'multipart/x-mixed-replace; boundary=frame',
        'cache-control': 'no-store, no-cache, must-revalidate',
        connection: 'keep-alive',
      });
    }

    lastSentAt = now;
    lastSentSeq = frame.seq;
    const header = Buffer.from(
      `--frame\r\nContent-Type: ${frame.mimeType}\r\nContent-Length: ${frame.bytes.length}\r\n\r\n`,
    );
    const packet = Buffer.concat([header, frame.bytes, CRLF]);
    try {
      res.write(packet);
      // Multipart image decoders may wait for the next header to display a still.
      if (platform === 'android' && firstFrame) {
        const sentSeq = frame.seq;
        androidStillTimer = setTimeout(() => {
          androidStillTimer = null;
          if (
            !detached &&
            !res.destroyed &&
            !res.writableEnded &&
            lease?.getLatestFrame()?.seq === sentSeq
          ) {
            try {
              res.write(packet);
            } catch {
              // Subscriber disconnected mid-write
            }
          }
        }, 80);
        androidStillTimer.unref?.();
      }
    } catch {
      // Subscriber disconnected mid-write
    }
  };

  lease = await streamHub.acquire(platform, deviceId, {
    isCancelled: () => clientClosed || Boolean(req.destroyed || res.destroyed),
    onFrame: writeFrame,
    onClose: () => {
      if (detached) return;
      detached = true;
      req.removeListener('close', onEarlyClose);
      clearTimers();
      lease = null;
      if (!headersSent && !res.writableEnded) {
        sendJsonResponse(res as ServerResponse, 503, { ok: false, error: 'MJPEG stream stopped.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    },
  });

  req.removeListener('close', onEarlyClose);
  if (!lease) {
    if (!clientClosed && !res.destroyed && !res.writableEnded) {
      sendJsonResponse(res as ServerResponse, 503, { ok: false, error: 'Live MJPEG stream unavailable.' });
    }
    return;
  }

  if (clientClosed || req.destroyed || res.destroyed) {
    cleanup();
    return;
  }

  res.socket?.setNoDelay?.(true);
  req.on('close', cleanup);

  const initial = lease.getLatestFrame();
  if (!headersSent && initial) {
    writeFrame(initial);
  } else if (!headersSent) {
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (!detached && !headersSent && !res.writableEnded) {
        sendJsonResponse(res as ServerResponse, 504, {
          ok: false,
          error: 'MJPEG stream timed out waiting for first frame.',
        });
        cleanup();
      }
    }, startupTimeoutMs);
    startupTimer.unref?.();
  }
}

export type SnapshotFrameSource = 'shared-stream' | 'preview-jpeg' | 'preview-png' | 'screenshot';

/**
 * Serves `/api/snapshot` requests.
 * When `preview=1` is set, reuses a fresh compatible in-memory frame from `SharedStreamHub`
 * for the same `platform+deviceId` before falling back to in-memory preview capture or
 * `driver.takeScreenshot`. Explicit snapshots (without `preview=1`) always take a fresh screenshot.
 */
export async function serveSnapshotHttp(
  streamHub: SharedStreamHub,
  drivers: DriverRegistry,
  platform: Platform,
  deviceId: string,
  url: URL,
  res: Pick<ServerResponse, 'writeHead' | 'end'>,
  options: { maxAgeMs?: number } = {},
): Promise<SnapshotFrameSource> {
  const format = url.searchParams.get('format');
  const useJpeg = platform === 'ios' && format === 'jpeg';
  const isPreview = url.searchParams.get('preview') === '1';
  const driver = drivers.get(platform);

  if (isPreview) {
    const requestedMime: 'image/jpeg' | 'image/png' | undefined = useJpeg
      ? 'image/jpeg'
      : format === 'png'
        ? 'image/png'
        : undefined;
    const fresh = streamHub.getFreshFrame(platform, deviceId, {
      maxAgeMs: options.maxAgeMs ?? 2000,
      mimeType: requestedMime,
    });
    if (fresh) {
      res.writeHead(200, {
        'content-type': fresh.mimeType,
        'cache-control': 'no-store',
        'x-mobile-use-frame-source': 'shared-stream',
      });
      res.end(fresh.bytes);
      return 'shared-stream';
    }

    if (useJpeg && driver.previewJpeg) {
      const frame = await driver.previewJpeg(deviceId);
      if (frame && frame.length > 0) {
        res.writeHead(200, {
          'content-type': 'image/jpeg',
          'cache-control': 'no-store',
          'x-mobile-use-frame-source': 'preview-jpeg',
        });
        res.end(frame);
        return 'preview-jpeg';
      }
    }

    if (!useJpeg && driver.previewPng) {
      const frame = await driver.previewPng(deviceId);
      if (frame && frame.length > 0) {
        res.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'no-store',
          'x-mobile-use-frame-source': 'preview-png',
        });
        res.end(frame);
        return 'preview-png';
      }
    }
  }

  const ext = useJpeg ? 'jpg' : 'png';
  const shotPath = join(
    getArtifactsDir(),
    `hub-live-${platform}-${deviceId.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`,
  );
  await driver.takeScreenshot(deviceId, shotPath);
  const buf = readFileSync(shotPath);
  res.writeHead(200, {
    'content-type': useJpeg ? 'image/jpeg' : 'image/png',
    'cache-control': 'no-store',
    'x-mobile-use-frame-source': 'screenshot',
  });
  res.end(buf);
  return 'screenshot';
}
