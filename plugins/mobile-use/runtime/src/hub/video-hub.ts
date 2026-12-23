import type { ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DriverRegistry } from '../drivers/registry.ts';
import type { Platform } from '../drivers/types.ts';
import { declareNoReordering } from './h264-config.ts';

// Wire format, shared with simvideo.m and video-player.js:
//   u32 length | u8 type | u64 ptsUs | payload     (big endian, length covers type+pts+payload)
// A config starts with the size of the upright picture. The coded one can lie on its side.
export const VIDEO_PACKET = { config: 1, key: 2, delta: 3, activity: 16 } as const;
const HEADER_BYTES = 13;
/** Picture width and height, u16 each, in front of the avcC record. */
const CONFIG_SIZE_BYTES = 4;
const MAX_PACKET_BYTES = 16 * 1024 * 1024;
/** A helper that shows nothing for this long is stuck. The viewer reconnects and gets a new one. */
const FIRST_PACKET_TIMEOUT_MS = 6000;
/** Beyond this the viewer is behind. Skip to a fresh keyframe instead of playing late video. */
const MAX_VIEWER_BACKLOG_BYTES = 768 * 1024;

export interface VideoPacket {
  type: number;
  /** The complete packet including its length prefix. */
  bytes: Buffer;
}

/** Splits helper output into packets. Throws on a corrupt length. */
export class VideoPacketParser {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): VideoPacket[] {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const packets: VideoPacket[] = [];
    while (this.pending.length >= HEADER_BYTES) {
      const length = this.pending.readUInt32BE(0);
      if (length < HEADER_BYTES - 4 || length > MAX_PACKET_BYTES) throw new Error('Corrupt video packet');
      if (this.pending.length < length + 4) break;
      packets.push({ type: this.pending[4]!, bytes: this.pending.subarray(0, length + 4) });
      this.pending = this.pending.subarray(length + 4);
    }
    return packets;
  }
}

export function encodePacket(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32BE(payload.length + HEADER_BYTES - 4, 0);
  header[4] = type;
  return Buffer.concat([header, payload]);
}

export interface VideoViewer {
  write(bytes: Buffer): void;
  /** Bytes accepted but not yet delivered. */
  backlog(): number;
  close(reason: string): void;
}

interface ViewerState {
  viewer: VideoViewer;
  needsKey: boolean;
}

interface SessionOptions {
  graceMs: number;
  firstPacketMs: number;
  onClosed(): void;
  onSize(width: number, height: number): void;
  onFrame(bytes: number): void;
  onDropped(): void;
}

class VideoSession {
  closed = false;
  private readonly proc: ChildProcess;
  private readonly options: SessionOptions;
  private readonly parser = new VideoPacketParser();
  private readonly viewers = new Set<ViewerState>();
  private config: Buffer | null = null;
  private graceTimer: NodeJS.Timeout | null = null;
  private readonly startTimer: NodeJS.Timeout;

  constructor(proc: ChildProcess, options: SessionOptions) {
    this.proc = proc;
    this.options = options;
    proc.once('error', () => this.stop('Video encoder failed'));
    proc.once('exit', () => this.stop('Video encoder exited'));
    proc.stdin?.on('error', () => this.stop('Video encoder closed'));
    proc.stdout?.on('data', (chunk: Buffer) => this.receive(chunk));
    this.startTimer = setTimeout(() => this.stop('Video encoder sent nothing'), options.firstPacketMs);
    this.startTimer.unref();
    this.scheduleIdleStop();
  }

  get viewerCount(): number {
    return this.viewers.size;
  }

  attach(viewer: VideoViewer): () => void {
    const state: ViewerState = { viewer, needsKey: true };
    this.viewers.add(state);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    if (this.config) {
      viewer.write(this.config);
      this.requestKeyframe();
    }
    return () => {
      this.viewers.delete(state);
      this.scheduleIdleStop();
    };
  }

  /** Called when a slow viewer has caught up. */
  resume(viewer: VideoViewer): void {
    if ([...this.viewers].some((state) => state.viewer === viewer && state.needsKey)) this.requestKeyframe();
  }

  private requestKeyframe(): void {
    if (!this.closed && this.proc.stdin?.writable) this.proc.stdin.write('k');
  }

  private receive(chunk: Buffer): void {
    if (this.closed) return;
    try {
      for (const packet of this.parser.push(chunk)) {
        clearTimeout(this.startTimer);
        this.deliver(packet);
      }
    } catch (error) {
      this.stop(error instanceof Error ? error.message : 'Corrupt video stream');
    }
  }

  private deliver({ type, bytes }: VideoPacket): void {
    if (type === VIDEO_PACKET.config) {
      this.config = this.readConfig(bytes);
    } else {
      this.options.onFrame(bytes.length);
    }
    for (const state of this.viewers) {
      const isKey = type === VIDEO_PACKET.key;
      if (type === VIDEO_PACKET.config) {
        state.needsKey = true;
      } else if (state.needsKey && !isKey) {
        continue;
      } else if (state.viewer.backlog() > MAX_VIEWER_BACKLOG_BYTES) {
        // A stalled viewer gets no key frames either. It asks for one once it has caught up.
        state.needsKey = true;
        this.options.onDropped();
        continue;
      } else if (isKey) {
        state.needsKey = false;
      }
      state.viewer.write(type === VIDEO_PACKET.config && this.config ? this.config : bytes);
    }
  }

  private readConfig(bytes: Buffer): Buffer {
    const avcCAt = HEADER_BYTES + CONFIG_SIZE_BYTES;
    if (bytes.length <= avcCAt) return Buffer.from(bytes);
    this.options.onSize(bytes.readUInt16BE(HEADER_BYTES), bytes.readUInt16BE(HEADER_BYTES + 2));
    return encodePacket(VIDEO_PACKET.config, Buffer.concat([
      bytes.subarray(HEADER_BYTES, avcCAt),
      declareNoReordering(bytes.subarray(avcCAt)),
    ]));
  }

  private scheduleIdleStop(): void {
    if (this.closed || this.viewers.size > 0 || this.graceTimer) return;
    this.graceTimer = setTimeout(() => this.stop('Idle'), this.options.graceMs);
    this.graceTimer.unref();
  }

  stop(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.startTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.options.onClosed();
    const viewers = [...this.viewers];
    this.viewers.clear();
    for (const { viewer } of viewers) viewer.close(reason);
    this.proc.kill('SIGTERM');
  }
}

export interface VideoDiagnostics {
  sessions: number;
  viewers: number;
  frames: number;
  droppedForSlowViewer: number;
  lastFrameBytes: number;
  lastFrameAt: string | null;
}

/** One native encoder per device, shared by every open preview of it. */
export class VideoStreamHub {
  private readonly drivers?: DriverRegistry;
  private readonly graceMs: number;
  private readonly firstPacketMs: number;
  private readonly sessions = new Map<string, Promise<VideoSession | null>>();
  private readonly live = new Map<string, VideoSession>();
  private disposed = false;
  private stats = { frames: 0, droppedForSlowViewer: 0, lastFrameBytes: 0, lastFrameAt: null as string | null };

  // An idle encoder costs nothing while the screen is still, and a warm one hides its 1-2 s startup.
  constructor(drivers?: DriverRegistry, options: { graceMs?: number; firstPacketMs?: number } = {}) {
    this.drivers = drivers;
    this.graceMs = options.graceMs ?? 20_000;
    this.firstPacketMs = options.firstPacketMs ?? FIRST_PACKET_TIMEOUT_MS;
  }

  /** Devices someone is watching. Their input helpers must not be reaped. */
  getActiveStreamKeys(): string[] {
    return [...this.live].filter(([, session]) => session.viewerCount > 0).map(([key]) => key);
  }

  getDiagnostics(): VideoDiagnostics {
    const viewers = [...this.live.values()].reduce((sum, session) => sum + session.viewerCount, 0);
    return { sessions: this.live.size, viewers, ...this.stats };
  }

  /** Starts the encoder ahead of the first viewer. */
  warm(platform: Platform, deviceId: string): void {
    void this.session(platform, deviceId);
  }

  async attach(
    platform: Platform,
    deviceId: string,
    viewer: VideoViewer,
  ): Promise<{ detach(): void; resume(): void } | null> {
    const session = await this.session(platform, deviceId);
    if (!session || session.closed) return null;
    return { detach: session.attach(viewer), resume: () => session.resume(viewer) };
  }

  private session(platform: Platform, deviceId: string): Promise<VideoSession | null> {
    const key = `${platform}:${deviceId}`;
    const existing = this.sessions.get(key);
    if (existing) return existing;
    const forget = () => {
      if (this.sessions.get(key) === opening) this.sessions.delete(key);
      this.live.delete(key);
    };
    const opening = this.open(platform, deviceId, forget).then((session) => {
      if (!session) forget();
      else if (!session.closed) this.live.set(key, session);
      return session;
    });
    this.sessions.set(key, opening);
    return opening;
  }

  private async open(platform: Platform, deviceId: string, onClosed: () => void): Promise<VideoSession | null> {
    if (this.disposed || !this.drivers) return null;
    const driver = this.drivers.get(platform);
    const proc = await driver.startVideoStream?.(deviceId).catch(() => null);
    if (!proc) return null;
    if (this.disposed) {
      proc.kill('SIGTERM');
      return null;
    }
    return new VideoSession(proc, {
      graceMs: this.graceMs,
      firstPacketMs: this.firstPacketMs,
      onClosed,
      onSize: (width, height) => driver.observePreviewSize?.(deviceId, width, height),
      onFrame: (bytes) => {
        this.stats = {
          ...this.stats,
          frames: this.stats.frames + 1,
          lastFrameBytes: bytes,
          lastFrameAt: new Date().toISOString(),
        };
      },
      onDropped: () => {
        this.stats = { ...this.stats, droppedForSlowViewer: this.stats.droppedForSlowViewer + 1 };
      },
    });
  }

  stopDevice(platform: Platform, deviceId: string): boolean {
    const session = this.sessions.get(`${platform}:${deviceId}`);
    // One that is still starting has to stop too.
    void session?.then((opened) => opened?.stop('Device stopped'));
    return Boolean(session);
  }

  close(): void {
    this.disposed = true;
    for (const session of [...this.live.values()]) session.stop('Preview Hub closed');
  }
}

type StreamRequest = Pick<IncomingMessage, 'destroyed'>;
type StreamResponse = Pick<
  ServerResponse,
  'destroyed' | 'writableEnded' | 'writableLength' | 'socket' | 'writeHead' | 'flushHeaders' | 'write' | 'end' | 'on'
>;

/** Serves one viewer. False means no native video here, and nothing has been written yet. */
export async function attachVideoHttpStream(
  hub: VideoStreamHub,
  platform: Platform,
  deviceId: string,
  req: StreamRequest,
  res: StreamResponse,
  /** Lets other events share this connection. Returns its cleanup. */
  onOpen?: (write: (type: number, payload: Buffer) => void) => () => void,
): Promise<boolean> {
  const open = () => !res.destroyed && !res.writableEnded;
  let started = false;
  const waiting: Buffer[] = [];
  const attached = await hub.attach(platform, deviceId, {
    // The first packets may arrive before the headers are written.
    write: (bytes) => {
      if (!started) waiting.push(bytes);
      else if (open()) res.write(bytes);
    },
    backlog: () => res.writableLength,
    close: () => {
      if (started && open()) res.end();
    },
  });
  if (!attached) return false;
  if (req.destroyed || !open()) {
    attached.detach();
    return true;
  }
  res.on('close', attached.detach);
  res.on('drain', attached.resume);
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
  res.socket?.setNoDelay(true);
  res.flushHeaders();
  started = true;
  for (const bytes of waiting) res.write(bytes);
  const stopSharing = onOpen?.((type, payload) => {
    if (open()) res.write(encodePacket(type, payload));
  });
  if (stopSharing) res.on('close', stopSharing);
  return true;
}
