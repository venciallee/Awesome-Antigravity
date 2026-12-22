                                                             
                                                                             

                                     
                 
                              
 

/**
 * Per-device hot UI tree cache with TTL, generation guard, in-flight request coalescing,
 * post-action invalidation, and deferred / immediate background refresh.
 */
export class UiTreeCache {
                   ttlMs        ;
                   postActionSettleMs        ;
                   cache = new Map                                                     ();
                   inFlight = new Map                                     ();
          generation = 0;
          refreshTimer                                       = null;
          minFetchMs                = null;

  constructor(options                     = {}) {
    this.ttlMs = Math.max(0, options.ttlMs ?? 500);
    this.postActionSettleMs = Math.max(0, options.postActionSettleMs ?? 60);
  }

  getLastFetchMs()                {
    return this.minFetchMs;
  }

          recordFetchDuration(ms        )       {
    const clamped = Math.max(0, Math.round(ms));
    this.minFetchMs = this.minFetchMs === null ? clamped : Math.min(this.minFetchMs, clamped);
  }

  key(platform                 , deviceId        )         {
    return `${platform ?? 'unknown'}:${deviceId}`;
  }

  hasFresh(platform                 , deviceId        )          {
    if (this.ttlMs <= 0) return false;
    const cached = this.cache.get(this.key(platform, deviceId));
    return Boolean(cached && Date.now() - cached.fetchedAtMs <= this.ttlMs);
  }

  hasInFlight(platform                 , deviceId        )          {
    return this.inFlight.has(this.key(platform, deviceId));
  }

  /**
   * Returns cached nodes synchronously if present and not TTL-expired (or if TTL <= 0 and cached).
   */
  getCachedIfFresh(platform                 , deviceId        )                     {
    const cached = this.cache.get(this.key(platform, deviceId));
    if (!cached || cached.nodes.length === 0) return null;
    if (this.ttlMs > 0 && Date.now() - cached.fetchedAtMs > this.ttlMs) return null;
    return cached.nodes;
  }

  /**
   * Returns cached nodes fetched at or after `sinceMs`, independent of the TTL. Mutating actions
   * delete the entry, so a hit always describes the screen as it was after `sinceMs`.
   */
  getCachedSince(platform                 , deviceId        , sinceMs        )                     {
    const cached = this.cache.get(this.key(platform, deviceId));
    if (!cached || cached.nodes.length === 0) return null;
    return cached.fetchedAtMs >= sinceMs ? cached.nodes : null;
  }

  /**
   * Pre-warms the per-device UI tree cache asynchronously so consecutive SkyDive start()
   * calls on the same device hit cache (~0ms) without a cold fetch.
   */
  async warm(
    drivers                            ,
    platform          ,
    deviceId        ,
  )                              {
    if (!drivers || this.ttlMs <= 0) return null;
    let driver              ;
    try {
      driver = drivers.get(platform);
    } catch {
      return null;
    }
    if (typeof driver.getRawUiTree !== 'function') return null;
    const k = this.key(platform, deviceId);
    const cached = this.cache.get(k);
    if (cached && Date.now() - cached.fetchedAtMs <= this.ttlMs) {
      return cached.nodes;
    }
    const existing = this.inFlight.get(k);
    if (existing) {
      return await existing;
    }
    const gen = this.generation;
    const t0 = Date.now();
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
        this.recordFetchDuration(Date.now() - t0);
        if (gen === this.generation) {
          this.cache.set(k, { nodes, fetchedAtMs: Date.now() });
        }
        return nodes;
      })
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(k) === promise) {
          this.inFlight.delete(k);
        }
      });
    this.inFlight.set(k, promise);
    return await promise;
  }

  warmAsync(
    driver              ,
    platform                 ,
    deviceId        ,
    isActive               ,
    options                      = {},
  )       {
    if (this.ttlMs <= 0 || typeof driver.getRawUiTree !== 'function') return;
    if (!options.force && this.hasFresh(platform, deviceId)) return;
    const k = this.key(platform, deviceId);
    if (this.inFlight.has(k)) return;
    const gen = this.generation;
    const t0 = Date.now();
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
        this.recordFetchDuration(Date.now() - t0);
        if (gen === this.generation && isActive()) {
          this.cache.set(k, { nodes, fetchedAtMs: Date.now() });
        }
        return nodes;
      })
      .catch(() => null)
      .finally(() => {
        if (this.inFlight.get(k) === promise) {
          this.inFlight.delete(k);
        }
      });
    this.inFlight.set(k, promise);
  }

  invalidateAndRefresh(
    driver              ,
    platform                 ,
    deviceId        ,
    isRunning               ,
  )       {
    const k = this.key(platform, deviceId);
    this.generation += 1;
    this.cache.delete(k);
    this.inFlight.delete(k);
    this.clearTimer();
    const gen = this.generation;
    if (this.postActionSettleMs <= 0) {
      this.warmAsync(driver, platform, deviceId, isRunning);
      return;
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      if (gen !== this.generation || !isRunning()) return;
      this.warmAsync(driver, platform, deviceId, isRunning);
    }, this.postActionSettleMs);
    this.refreshTimer.unref?.();
  }

  /**
   * Adaptive post-action background refresh:
   * - Slow drivers (cold CLI / Android uiautomator, lastFetchMs >= settleWindowMs) start immediately
   *   at t=0ms so perception overlaps 100% with the animation settle window.
   * - Fast persistent gRPC drivers (10ms <= lastFetchMs < settleWindowMs) delay by
   *   (settleWindowMs - lastFetchMs) so the fast fetch completes right after the OS transition settles
   *   instead of racing ahead at ~30ms and caching a pre-transition stale tree.
   */
  triggerImmediateRefresh(
    driver              ,
    platform                 ,
    deviceId        ,
    isRunning               ,
    settleWindowMs = 0,
  )       {
    if (!isRunning()) return;
    // Use minFetchMs (true driver transport floor) rather than EMA so one-off slow UIKit
    // Push transitions (~500ms) never disguise a fast persistent gRPC bridge (~30ms) as slow CLI.
    const fastBridge =
      settleWindowMs > 0 &&
      this.minFetchMs !== null &&
      this.minFetchMs >= 10 &&
      this.minFetchMs < settleWindowMs;
    if (fastBridge) {
      const delayMs = Math.max(0, settleWindowMs - this.minFetchMs );
      if (delayMs >= 15) {
        this.clearTimer();
        const gen = this.generation;
        this.refreshTimer = setTimeout(() => {
          this.refreshTimer = null;
          if (gen !== this.generation || !isRunning()) return;
          this.warmAsync(driver, platform, deviceId, isRunning);
        }, delayMs);
        this.refreshTimer.unref?.();
        return;
      }
    }
    this.clearTimer();
    this.warmAsync(driver, platform, deviceId, isRunning);
  }

  async getCachedOrFetch(
    driver              ,
    platform                 ,
    deviceId        ,
  )                       {
    const k = this.key(platform, deviceId);
    const cached = this.cache.get(k);
    if (cached && this.ttlMs > 0 && Date.now() - cached.fetchedAtMs <= this.ttlMs) {
      return cached.nodes;
    }
    const inFlight = this.inFlight.get(k);
    if (inFlight) {
      const nodes = await inFlight;
      if (nodes) return nodes;
    }
    const gen = this.generation;
    const t0 = Date.now();
    const nodes = await driver.getRawUiTree(deviceId);
    this.recordFetchDuration(Date.now() - t0);
    if (this.ttlMs > 0 && gen === this.generation) {
      this.cache.set(k, { nodes, fetchedAtMs: Date.now() });
    }
    return nodes;
  }

  clearKey(platform                 , deviceId        )       {
    const k = this.key(platform, deviceId);
    this.generation += 1;
    this.cache.delete(k);
    this.inFlight.delete(k);
    this.clearTimer();
  }

  clearTimer()       {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  clearOnStop(preserveKey         )       {
    this.clearTimer();
    if (preserveKey) {
      const cached = this.cache.get(preserveKey);
      const isFresh = Boolean(cached && this.ttlMs > 0 && Date.now() - cached.fetchedAtMs <= this.ttlMs);
      const hasInFlight = this.inFlight.has(preserveKey);
      for (const k of [...this.cache.keys()]) {
        if (k !== preserveKey) this.cache.delete(k);
      }
      for (const k of [...this.inFlight.keys()]) {
        if (k !== preserveKey) this.inFlight.delete(k);
      }
      if (!isFresh && !hasInFlight) {
        this.generation += 1;
        this.cache.delete(preserveKey);
        this.inFlight.delete(preserveKey);
      }
    } else {
      this.generation += 1;
      this.cache.clear();
      this.inFlight.clear();
    }
  }
}
