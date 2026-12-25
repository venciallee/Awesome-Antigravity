                                                
                                                    

                                
                     
                   
 

                             
                   
                                                                            
                       
                                     
                                  
 

                                                

                 
                            
                                  
 

const WINDOW_ID = /^[\w-]{1,64}$/;
const PLATFORMS                      = ['ios', 'watchos', 'android'];

export function matchesTarget(target               , filter                        )          {
  return (filter.platform === undefined || filter.platform === target.platform) &&
    (filter.deviceId === undefined || filter.deviceId === target.deviceId);
}

function parseTarget(value         )                {
  const { platform, deviceId } = (value ?? {})                           ;
  const known = PLATFORMS.find((item) => item === platform);
  if (!known || typeof deviceId !== 'string' || !deviceId) throw new Error('Each preview needs a platform and deviceId.');
  return { platform: known, deviceId };
}

export function parseWindowId(value         )         {
  if (typeof value !== 'string' || !WINDOW_ID.test(value)) throw new Error('windowId is missing or invalid.');
  return value;
}

export function parseWindowInfo(value         )             {
  const { windowId, projectRoot, previews = [], work = [] } = (value ?? {})                           ;
  if (projectRoot !== undefined && typeof projectRoot !== 'string') throw new Error('projectRoot must be a string.');
  if (!Array.isArray(previews)) throw new Error('previews must be a list.');
  if (!Array.isArray(work)) throw new Error('work must be a list.');
  return { windowId: parseWindowId(windowId), projectRoot, previews: previews.map(parseTarget), work: work.map(parseTarget) };
}

/**
 * The windows that use this Hub. A lease is one open response, and it ends when that connection closes.
 * A window that crashes therefore loses its lease at once, without heartbeats.
 */
export class WindowLeases {
                   leases = new Map               ();

  has(windowId        ) { return this.leases.has(windowId); }

  isWorking(platform          , deviceId        )          {
    return [...this.leases.values()].some(({ info }) =>
      info.work?.some(target => matchesTarget(target, { platform, deviceId })));
  }

  get size()         {
    return this.leases.size;
  }

  open(info            , stream                )       {
    // The window gave up while its request was read. Its lease would never end.
    if (stream.destroyed) return;
    const previous = this.leases.get(info.windowId);
    this.leases.set(info.windowId, { info, stream });
    previous?.stream.end();
    stream.once('close', () => {
      if (this.leases.get(info.windowId)?.stream === stream) this.leases.delete(info.windowId);
    });
    stream.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    this.send(stream, 'joined');
  }

  /** Returns false if the window has no lease. */
  update(info            )          {
    const lease = this.leases.get(info.windowId);
    if (!lease) return false;
    this.leases.set(info.windowId, { ...lease, info });
    return true;
  }

  release(windowId        )       {
    const lease = this.leases.get(windowId);
    this.leases.delete(windowId);
    lease?.stream.end();
  }

  countOthers(windowId        )         {
    return this.leases.size - (this.leases.has(windowId) ? 1 : 0);
  }

  projectRoot(windowId               )                     {
    return windowId ? this.leases.get(windowId)?.info.projectRoot : undefined;
  }

  work(windowId        )                           {
    return this.leases.get(windowId)?.info.work ?? [];
  }

  previews(windowId        )                           {
    return this.leases.get(windowId)?.info.previews ?? [];
  }

  isPreviewedByOthers(windowId        , target               )          {
    return [...this.leases.values()].some(({ info }) =>
      info.windowId !== windowId && info.previews.some((preview) => matchesTarget(preview, target)));
  }

  announce(event            )       {
    for (const { stream } of this.leases.values()) this.send(stream, event);
  }

          send(stream                , event            )       {
    if (!stream.writableEnded) stream.write(`${JSON.stringify({ event })}\n`);
  }
}
