import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getArtifactsDir } from '../config/state.js';
                                                                  
                                                

/**
 * Lightweight byte-sampling frame difference metric (0..1) so we can detect
 * screen updates in < 0.2ms without decoding JPEG/PNG on every observation tick.
 */
export function computeSampledDiff(prev               , next        )         {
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

                                     
                       
                     
                   
              
                                           
                                 
 

/**
 * Decoupled continuous frame observer ("observe while acting").
 * Captures frames asynchronously at target FPS and keeps the freshest frame ready
 * so the model never waits on a stale turn-based screenshot.
 */
export class SkyDiveFrameBuffer {
                   driver              ;
                   platform          ;
                   deviceId        ;
                   intervalMs        ;
                   onFrame                                 ;
                   onError                       ;

          running = false;
          paused = false;
          seq = 0;
          latest                       = null;
          prevBytes                = null;
          timer                                       = null;
          inFlight = false;
                   capturePath        ;

  constructor(options                    ) {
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

  start()       {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    void this.tick();
  }

  setPaused(paused         )       {
    this.paused = paused;
  }

  stop()       {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  getLatest()                       {
    return this.latest;
  }

  async captureNow()                                {
    if (this.inFlight && this.latest) return this.latest;
    return await this.captureOnce();
  }

          async tick()                {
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

          async captureOnce()                                {
    this.inFlight = true;
    try {
      await this.driver.takeScreenshot(this.deviceId, this.capturePath);
      const bytes = readFileSync(this.capturePath);
      const diffRatio = computeSampledDiff(this.prevBytes, bytes);
      this.prevBytes = bytes;
      this.seq += 1;
      const frame                = {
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
