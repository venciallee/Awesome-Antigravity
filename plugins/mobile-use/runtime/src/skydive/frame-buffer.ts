import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '../config/state.ts';
import type { MobileDriver, Platform } from '../drivers/types.ts';
import type { CapturedFrame } from './types.ts';

/**
 * Lightweight byte-sampling frame difference metric (0..1) so we can detect
 * screen updates in < 0.2ms without decoding JPEG/PNG on every observation tick.
 */
export function computeSampledDiff(prev: Buffer | null, next: Buffer): number {
  if (!prev || prev.length === 0) return 1;
  const lenRatio = Math.abs(prev.length - next.length) / Math.max(prev.length, next.length, 1);
  const sampleCount = 192;
  const minLen = Math.min(prev.length, next.length);
  if (minLen < 32) return 1;
  const step = Math.max(1, Math.floor(minLen / sampleCount));
  let diffSamples = 0;
  let totalSamples = 0;
  for (let i = 16; i < minLen; i += step) {
    if (Math.abs((prev[i] ?? 0) - (next[i] ?? 0)) > 6) {
      diffSamples += 1;
    }
    totalSamples += 1;
  }
  const byteRatio = totalSamples > 0 ? diffSamples / totalSamples : 0;
  return Math.min(1, Math.max(lenRatio * 2, byteRatio));
}

export interface FrameBufferOptions {
  driver: MobileDriver;
  platform: Platform;
  deviceId: string;
  fps: number;
  onFrame?: (frame: CapturedFrame) => void;
  onError?: (err: Error) => void;
}

/**
 * Decoupled continuous frame observer ("observe while acting").
 * Captures frames asynchronously at target FPS and keeps the freshest frame ready
 * so the model never waits on a stale turn-based screenshot.
 */
export class SkyDiveFrameBuffer {
  private readonly driver: MobileDriver;
  private readonly platform: Platform;
  private readonly deviceId: string;
  private readonly intervalMs: number;
  private readonly onFrame?: (frame: CapturedFrame) => void;
  private readonly onError?: (err: Error) => void;

  private running = false;
  private paused = false;
  private seq = 0;
  private latest: CapturedFrame | null = null;
  private prevBytes: Buffer | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private readonly capturePath: string;

  constructor(options: FrameBufferOptions) {
    this.driver = options.driver;
    this.platform = options.platform;
    this.deviceId = options.deviceId;
    this.intervalMs = Math.max(180, Math.round(1000 / Math.max(1, Math.min(5, options.fps))));
    this.onFrame = options.onFrame;
    this.onError = options.onError;
    const ext = options.platform === 'ios' ? 'jpg' : 'png';
    const safeId = options.deviceId.replace(/[^a-zA-Z0-9_-]/g, '_');
    this.capturePath = join(getArtifactsDir(), `skydive-${options.platform}-${safeId}.${ext}`);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    void this.tick();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  getLatest(): CapturedFrame | null {
    return this.latest;
  }

  async captureNow(): Promise<CapturedFrame | null> {
    if (this.inFlight && this.latest) return this.latest;
    return await this.captureOnce();
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    const t0 = Date.now();
    if (!this.paused && !this.inFlight) {
      await this.captureOnce();
    }
    if (!this.running) return;
    const elapsed = Date.now() - t0;
    const waitMs = Math.max(40, this.intervalMs - elapsed);
    this.timer = setTimeout(() => {
      void this.tick();
    }, waitMs);
  }

  private async captureOnce(): Promise<CapturedFrame | null> {
    this.inFlight = true;
    try {
      await this.driver.takeScreenshot(this.deviceId, this.capturePath);
      const bytes = readFileSync(this.capturePath);
      const diffRatio = computeSampledDiff(this.prevBytes, bytes);
      this.prevBytes = bytes;
      this.seq += 1;
      const frame: CapturedFrame = {
        seq: this.seq,
        bytes,
        mimeType: this.platform === 'ios' ? 'image/jpeg' : 'image/png',
        capturedAtMs: Date.now(),
        monotonicUs: process.hrtime.bigint() / 1000n,
        diffRatio: Math.round(diffRatio * 1000) / 1000,
      };
      this.latest = frame;
      this.onFrame?.(frame);
      return frame;
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
      return null;
    } finally {
      this.inFlight = false;
    }
  }
}
