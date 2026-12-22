                                                             
                                                                             

                                     
                 
                              
 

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

  constructor(options                     = {}) {
    this.ttlMs = Math.max(0, options.ttlMs ?? 500);
    this.postActionSettleMs = Math.max(0, options.postActionSettleMs ?? 60);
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
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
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
  )       {
    if (this.ttlMs <= 0 || typeof driver.getRawUiTree !== 'function') return;
    if (this.hasFresh(platform, deviceId)) return;
    const k = this.key(platform, deviceId);
    if (this.inFlight.has(k)) return;
    const gen = this.generation;
    const promise = Promise.resolve()
      .then(() => driver.getRawUiTree(deviceId))
      .then((nodes) => {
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
   * Triggers an immediate async background UI tree refresh (cancelling any deferred timer)
   * so Fast-Stream overlaps UI tree perception with the httpBurstSettleMs animation window.
   */
  triggerImmediateRefresh(
    driver              ,
    platform                 ,
    deviceId        ,
    isRunning               ,
  )       {
    if (!isRunning()) return;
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
    const nodes = await driver.getRawUiTree(deviceId);
    if (this.ttlMs > 0 && gen === this.generation) {
      this.cache.set(k, { nodes, fetchedAtMs: Date.now() });
    }
    return nodes;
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
