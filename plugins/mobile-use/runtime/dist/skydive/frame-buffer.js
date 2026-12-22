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

function detectImageMimeType(bytes        , fallback                            )                             {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'image/jpeg';
  }
  return fallback;
}

                                     
                       
                     
                   
              
                              
                                                                                             
                                
                                                                                                             
                                     
     
                                                                                           
                                                                                            
                                                     
     
                                
                                           
                                 
 

/**
 * Decoupled continuous frame observer ("observe while acting").
 * Prefers the shared live video stream (zero extra screenshots, zero disk I/O,
 * latest complete frame only without queueing old frames) and gracefully falls
 * back to in-memory screenshots before touching disk.
 */
export class SkyDiveFrameBuffer {
                   driver              ;
                   platform          ;
                   deviceId        ;
                   intervalMs        ;
                   streamHub                  ;
                   streamRetryBackoffMs        ;
                   streamFirstFrameTimeoutMs        ;
                   streamStallTimeoutMs        ;
                   onFrame                                 ;
                   onError                       ;

          running = false;
          paused = false;
          seq = 0;
          latest                       = null;
          prevBytes                = null;
          timer                                       = null;
          inFlight = false;
          capturePath                = null;

          lease                           = null;
          streamAcquirePromise                                           = null;
          streamRetryAfterMs = 0;
          streamStartedAtMs = 0;
          lastStreamFrameAtMs = 0;
          nextAllowedPublishAtMs = 0;
          streamStalled = false;
          firstFrameTimedOut = false;
          pendingStreamFrame                           = null;
          lastPublishedStreamSeq = 0;
          firstFrameWaiters                                               = [];

  constructor(options                    ) {
    this.driver = options.driver;
    this.platform = options.platform;
    this.deviceId = options.deviceId;
    this.intervalMs = Math.max(180, Math.round(1000 / Math.max(1, Math.min(5, options.fps))));
    this.streamHub = options.streamHub;
    this.streamRetryBackoffMs = options.streamRetryBackoffMs ?? 1500;
    this.streamFirstFrameTimeoutMs = options.streamFirstFrameTimeoutMs ?? 4000;
    this.streamStallTimeoutMs =
      options.streamStallTimeoutMs ?? (options.platform === 'android' ? 0 : 3000);
    this.onFrame = options.onFrame;
    this.onError = options.onError;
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
    const activeLease = this.lease;
    this.lease = null;
    this.pendingStreamFrame = null;
    this.lastPublishedStreamSeq = 0;
    this.lastStreamFrameAtMs = 0;
    this.nextAllowedPublishAtMs = 0;
    this.streamStalled = false;
    this.firstFrameTimedOut = false;
    this.resolveFirstFrameWaiters(null);
    activeLease?.release();
  }

  /** Side-effect-free read of the latest published frame. */
  getLatest()                       {
    return this.latest;
  }

  /**
   * Immediately promotes the freshest pending shared-memory stream frame (bypassing
   * the periodic FPS throttle) for event-driven post-action updates, or returns latest.
   */
  grabLatestSharedFrame()                       {
    if (!this.running || this.paused) return this.latest;
    const promoted = this.promotePendingStreamFrame(true);
    return promoted ?? this.latest;
  }

          isFirstFrameTimedOut(now        )          {
    return (
      this.streamStartedAtMs > 0 &&
      this.lastStreamFrameAtMs === 0 &&
      now - this.streamStartedAtMs >= this.streamFirstFrameTimeoutMs
    );
  }

          isStreamStalled(now        )          {
    return (
      this.streamStallTimeoutMs > 0 &&
      this.lastStreamFrameAtMs > 0 &&
      now - this.lastStreamFrameAtMs >= this.streamStallTimeoutMs
    );
  }

  async captureNow()                                {
    if (this.streamHub) {
      const lease = await this.ensureStream();
      if (lease && !lease.isClosed()) {
        const now = Date.now();
        const stalled = this.isStreamStalled(now);
        const firstFrameTimedOut = this.isFirstFrameTimedOut(now);

        if (!this.paused && !stalled) {
          const promoted = this.promotePendingStreamFrame(!this.latest);
          if (promoted) return promoted;
        }

        if (!stalled && !firstFrameTimedOut && this.latest) {
          return this.latest;
        }

        if (this.lastStreamFrameAtMs === 0 && !firstFrameTimedOut) {
          const remainingStartupMs = this.streamFirstFrameTimeoutMs - (now - this.streamStartedAtMs);
          if (remainingStartupMs > 0) {
            const frame = await this.waitForFirstStreamFrame(Math.min(400, remainingStartupMs));
            if (frame) return frame;
            if (
              this.lease &&
              !this.lease.isClosed() &&
              !this.isFirstFrameTimedOut(Date.now())
            ) {
              return this.latest;
            }
          }
        }
      }
    }

    if (this.inFlight) return this.latest;
    return await this.captureFallbackOnce();
  }

          resolveFirstFrameWaiters(frame                      )       {
    if (this.firstFrameWaiters.length === 0) return;
    const waiters = this.firstFrameWaiters.splice(0, this.firstFrameWaiters.length);
    for (const resolve of waiters) {
      resolve(frame);
    }
  }

          waitForFirstStreamFrame(timeoutMs        )                                {
    return new Promise((resolve) => {
      if (!this.running || !this.lease || this.lease.isClosed()) {
        resolve(this.latest);
        return;
      }
      if (!this.paused) {
        const promoted = this.promotePendingStreamFrame(!this.latest);
        if (promoted) {
          resolve(promoted);
          return;
        }
      }
      let settled = false;
      const done = (frame                      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(frame);
      };
      const timer = setTimeout(() => {
        const idx = this.firstFrameWaiters.indexOf(done);
        if (idx >= 0) this.firstFrameWaiters.splice(idx, 1);
        done(this.latest);
      }, timeoutMs);
      timer.unref?.();
      this.firstFrameWaiters.push(done);
    });
  }

          async ensureStream()                                    {
    if (!this.streamHub) return null;
    if (this.lease && !this.lease.isClosed()) return this.lease;
    if (this.lease?.isClosed()) {
      this.lease = null;
    }
    if (!this.running) return null;
    if (Date.now() < this.streamRetryAfterMs) return null;
    if (this.streamAcquirePromise) return await this.streamAcquirePromise;

    const acquirePromise = this.streamHub
      .acquire(this.platform, this.deviceId, {
        isCancelled: () => !this.running,
        onFrame: (sf) => {
          if (!this.running) return;
          // Overwrite single slot so older unconsumed frames are never queued.
          this.pendingStreamFrame = sf;
          this.lastStreamFrameAtMs = Date.now();
          this.streamStalled = false;
          this.firstFrameTimedOut = false;
          if (!this.paused && (!this.latest || this.firstFrameWaiters.length > 0)) {
            const promoted = this.promotePendingStreamFrame(true);
            if (promoted) {
              this.resolveFirstFrameWaiters(promoted);
            }
          }
        },
        onClose: (reason) => {
          const hadLease = Boolean(this.lease);
          this.lease = null;
          this.pendingStreamFrame = null;
          this.lastPublishedStreamSeq = 0;
          this.lastStreamFrameAtMs = 0;
          this.streamStalled = false;
          this.firstFrameTimedOut = false;
          this.streamRetryAfterMs = Date.now() + this.streamRetryBackoffMs;
          this.resolveFirstFrameWaiters(null);
          if (this.running && hadLease) {
            this.onError?.(
              new Error(`Shared live stream closed (${reason}); switching to screenshot fallback.`),
            );
          }
        },
      })
      .then((lease) => {
        if (!this.running) {
          lease?.release();
          return null;
        }
        if (!lease) {
          this.streamRetryAfterMs = Date.now() + this.streamRetryBackoffMs;
          return null;
        }
        this.lease = lease;
        this.lastPublishedStreamSeq = 0;
        this.streamStartedAtMs = Date.now();
        this.lastStreamFrameAtMs = 0;
        this.streamStalled = false;
        this.firstFrameTimedOut = false;
        const existing = lease.getLatestFrame();
        if (existing) {
          this.pendingStreamFrame = existing;
          this.lastStreamFrameAtMs = existing.capturedAtMs;
          if (!this.paused && (!this.latest || this.firstFrameWaiters.length > 0)) {
            const promoted = this.promotePendingStreamFrame(true);
            if (promoted) {
              this.resolveFirstFrameWaiters(promoted);
            }
          }
        }
        return lease;
      })
      .catch(() => {
        this.streamRetryAfterMs = Date.now() + this.streamRetryBackoffMs;
        return null;
      })
      .finally(() => {
        if (this.streamAcquirePromise === acquirePromise) {
          this.streamAcquirePromise = null;
        }
      });

    this.streamAcquirePromise = acquirePromise;
    return await acquirePromise;
  }

          promotePendingStreamFrame(forceImmediate = false)                       {
    const sf = this.pendingStreamFrame ?? this.lease?.getLatestFrame() ?? null;
    if (!sf || sf.seq <= this.lastPublishedStreamSeq) return null;

    const now = Date.now();
    if (!forceImmediate && this.nextAllowedPublishAtMs > 0 && now < this.nextAllowedPublishAtMs) {
      return null;
    }

    this.lastPublishedStreamSeq = sf.seq;
    this.pendingStreamFrame = null;
    return this.publishFrame(sf.bytes, sf.mimeType, sf.capturedAtMs, sf.monotonicUs, sf.seq);
  }

          publishFrame(
    bytes        ,
    mimeType                            ,
    capturedAtMs        ,
    monotonicUs        ,
    streamSeq         ,
  )                {
    const now = Date.now();
    this.nextAllowedPublishAtMs = now + this.intervalMs;
    const diffRatio = computeSampledDiff(this.prevBytes, bytes);
    this.prevBytes = bytes;
    this.seq += 1;
    const frame                = {
      seq: this.seq,
      ...(streamSeq !== undefined ? { streamSeq } : {}),
      bytes,
      mimeType,
      capturedAtMs,
      monotonicUs,
      diffRatio: Math.round(diffRatio * 1000) / 1000,
    };
    this.latest = frame;
    this.onFrame?.(frame);
    return frame;
  }

          getDiskCapturePath()         {
    if (!this.capturePath) {
      const ext = this.platform === 'android' ? 'png' : 'jpg';
      const safeId = this.deviceId.replace(/[^a-zA-Z0-9_-]/g, '_');
      this.capturePath = join(getArtifactsDir(), `skydive-${this.platform}-${safeId}.${ext}`);
    }
    return this.capturePath;
  }

          async tick()                {
    if (!this.running) return;
    const t0 = Date.now();
    if (!this.paused) {
      const lease = await this.ensureStream();
      const now = Date.now();
      if (lease && !lease.isClosed()) {
        const promoted = this.promotePendingStreamFrame(false);
        if (!promoted) {
          const timedOutFirst = this.isFirstFrameTimedOut(now);
          const stalled = this.isStreamStalled(now);
          if (
            (timedOutFirst || stalled) &&
            !this.inFlight &&
            (this.nextAllowedPublishAtMs === 0 || now >= this.nextAllowedPublishAtMs)
          ) {
            if (timedOutFirst && !this.firstFrameTimedOut) {
              this.firstFrameTimedOut = true;
              this.onError?.(
                new Error(
                  'Shared live stream timed out waiting for first frame; using in-memory screenshot fallback.',
                ),
              );
            } else if (stalled && !this.streamStalled) {
              this.streamStalled = true;
              this.onError?.(
                new Error(
                  'Shared live stream stalled; using in-memory screenshot fallback until stream resumes.',
                ),
              );
            }
            await this.captureFallbackOnce();
          }
        }
      } else if (
        !this.inFlight &&
        (this.nextAllowedPublishAtMs === 0 || now >= this.nextAllowedPublishAtMs)
      ) {
        await this.captureFallbackOnce();
      }
    }
    if (!this.running) return;
    const nowAfter = Date.now();
    const waitMs =
      this.nextAllowedPublishAtMs > nowAfter
        ? Math.min(this.intervalMs, Math.max(15, this.nextAllowedPublishAtMs - nowAfter))
        : Math.max(20, this.intervalMs - (nowAfter - t0));
    this.timer = setTimeout(() => {
      void this.tick();
    }, waitMs);
    this.timer.unref?.();
  }

          async captureInMemoryFallback()                                                                          {
    const preferPng = this.platform === 'android';
    const tryJpeg = async ()                                                                          => {
      if (!this.driver.previewJpeg) return null;
      const bytes = await this.driver.previewJpeg(this.deviceId);
      if (bytes && bytes.length > 0) {
        return { bytes, mimeType: detectImageMimeType(bytes, 'image/jpeg') };
      }
      return null;
    };
    const tryPng = async ()                                                                          => {
      if (!this.driver.previewPng) return null;
      const bytes = await this.driver.previewPng(this.deviceId);
      if (bytes && bytes.length > 0) {
        return { bytes, mimeType: detectImageMimeType(bytes, 'image/png') };
      }
      return null;
    };

    const attempts = preferPng ? [tryPng, tryJpeg] : [tryJpeg, tryPng];
    for (const attempt of attempts) {
      try {
        const res = await attempt();
        if (res) return res;
      } catch {
        // Try next in-memory method or fall back to takeScreenshot
      }
    }
    return null;
  }

          async captureFallbackOnce()                                {
    this.inFlight = true;
    try {
      const inMemory = await this.captureInMemoryFallback();
      if (inMemory) {
        return this.publishFrame(
          inMemory.bytes,
          inMemory.mimeType,
          Date.now(),
          process.hrtime.bigint() / 1000n,
        );
      }

      const capturePath = this.getDiskCapturePath();
      await this.driver.takeScreenshot(this.deviceId, capturePath);
      const bytes = readFileSync(capturePath);
      const fallbackMime = this.platform === 'android' ? 'image/png' : 'image/jpeg';
      return this.publishFrame(
        bytes,
        detectImageMimeType(bytes, fallbackMime),
        Date.now(),
        process.hrtime.bigint() / 1000n,
      );
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
      return null;
    } finally {
      this.inFlight = false;
    }
  }
}
