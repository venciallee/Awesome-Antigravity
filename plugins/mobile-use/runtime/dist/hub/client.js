import { request } from 'node:http';
import { resolve as resolvePath } from 'node:path';
                                                     
                                                                
import { sleep } from '../utils/exec.js';
import { windowHeaders } from './access.js';
import { findHub, HUB_API_VERSION, hubUrl, resolveHubPort,               } from './discovery.js';
import { getHubLogPath, HUB_EXIT, startHubProcess,                 } from './hub-process.js';
import { withAbsolutePaths,                } from './input-steps.js';
import { openLease,                      } from './lease-connection.js';
import { matchesTarget,                                     } from './leases.js';

/** Covers a new Hub that waits for an old one to finish its input. */
const JOIN_TIMEOUT_MS = 12_000;
const JOIN_RETRY_MS = 50;
const REPLACEMENT_TIMEOUT_MS = 5000;
const CONTROL_TIMEOUT_MS = 5000;
/** A Hub that ends sooner is probably crashing. The next tool call starts it again, not this window by itself. */
const STABLE_LEASE_MS = 10_000;
const INPUT_ATTEMPTS = 4;

                         
                       
                          
 

                             
                      
                                              
                       
                                  
 

                                
                           
                                                       
                                        
                                                  
                                   
                                                          
                                                                                                                     
                                                                
                  
 

                       
                         
                            
                               
                     
 

                    
               
                
                 
                      
 

const HUB_GONE             = { hubStopped: true, otherWindows: 0, stoppedStreams: [] };

class InputNotSentError extends Error {}

/** Without a reply, the input may or may not have run. Repeating it could tap twice. */
function uncertainInput()        {
  return Object.assign(
    new Error('The Preview Hub stopped while it handled this input. The input may have reached the device, so it was not repeated. Check the screen before retrying.'),
    { code: 'INPUT_UNCERTAIN' },
  );
}

function postInput(baseUrl        , body         , signal              )                    {
  return new Promise((resolve, reject) => {
    const req = request(`${baseUrl}/api/input`, {
      method: 'POST',
      agent: false,
      headers: windowHeaders(baseUrl),
      signal,
    });
    const fail = (error                       ) => {
      if (signal?.aborted) reject(signal.reason);
      else if (error.code === 'ECONNREFUSED') reject(new InputNotSentError(error.message));
      else reject(uncertainInput());
    };
    req.on('error', fail);
    req.once('response', (res) => {
      const chunks           = [];
      res.on('data', (chunk        ) => chunks.push(chunk));
      res.on('error', fail);
      res.once('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))            );
        } catch {
          reject(uncertainInput());
        }
      });
    });
    req.end(JSON.stringify(body));
  });
}

async function postControl(baseUrl        , path        , body         )                    {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: windowHeaders(baseUrl),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
  });
}

async function requestRelease(baseUrl        , body         )                      {
  let res          ;
  try {
    res = await postControl(baseUrl, '/api/lease/release', body);
  } catch (error) {
    if ((error         ).name === 'TimeoutError') throw new Error('The Preview Hub did not answer. Try again.');
    return HUB_GONE;
  }
  const reply = (await res.json())                         ;
  if (reply.code === 'HUB_REPLACED') return HUB_GONE;
  if (!res.ok) throw new Error(reply.error ?? 'The Preview Hub did not release the preview.');
  return { hubStopped: reply.hubStopped, otherWindows: reply.otherWindows, stoppedStreams: reply.stoppedStreams };
}

function startError(exitCode        , basePort        )        {
  return new Error(exitCode === HUB_EXIT.portInUse
    ? `Port ${basePort} is in use by another program. Close it, or set MOBILE_USE_HUB_PORT to a free port.`
    : `The Preview Hub could not start (exit code ${exitCode}). See ${getHubLogPath()}.`);
}

/** One window's connection to the Hub that all windows share. The Hub runs in its own process. */
export class HubClient                          {
          info            ;
          sentInfo             ;
          lease                     = null;
          joining                       = null;
          lastChange                   = Promise.resolve();
          disposed = false;
          releaseAfterWork = false;

  constructor(windowId        ) {
    this.info = { windowId, projectRoot: process.cwd(), previews: [] };
  }

  get baseUrl()         {
    return this.lease?.hub.baseUrl ?? hubUrl(resolveHubPort());
  }

  ensure(use         = {})                  {
    return this.inOrder(() => this.connect(use));
  }

  /** Without this, a release could end the lease that a later call has just opened. */
          inOrder   (change                  )             {
    const result = this.lastChange.then(change);
    this.lastChange = result.catch(() => {});
    return result;
  }

          async connect(use        )                  {
    if (use.preview) this.releaseAfterWork = false;
    this.remember(use);
    if (use.preview && this.lease && this.lease.hub.apiVersion < HUB_API_VERSION) {
      // The older Hub was busy when this window joined it. Try the upgrade again.
      this.drop(this.lease);
    }
    for (;;) {
      if (!this.lease) await this.joinOnce();
      const { lease } = this;
      if (lease && (await this.sync(lease))) return lease.hub.baseUrl;
    }
  }

  boot       = async (platform, selector, waitSec, source) => {
    const url = await this.ensure();
    // A cold boot can take longer than fetch's response-header timeout. Never retry a lost reply.
    const timeout = Math.min(2_000_000_000, Math.ceil((Math.max(120, waitSec ?? 120) * 3 + 60) * 1000));
    return new Promise            ((resolve, reject) => {
      const req = request(url + '/api/simulators/boot', {
        method: 'POST', headers: windowHeaders(url), agent: false, signal: AbortSignal.timeout(timeout),
      }, res => {
        const chunks           = [];
        res.on('data', chunk => chunks.push(chunk));
        res.once('error', reject);
        res.once('end', () => {
          try {
            const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))                                           ;
            if (res.statusCode !== 200 || !result.device) throw new Error(result.error || 'Restart Mobile Use to update the Preview Hub.');
            resolve(result.device);
          } catch (error) { reject(error); }
        });
      });
      req.once('error', reject);
      req.end(JSON.stringify({ ...source, windowId: this.info.windowId, platform, selector, waitSec }));
    });
  };

  /** Keep long tests in the window lease. A crashed client automatically releases them. */
  async withDevice   (target               , run                  )             {
    try {
      await this.inOrder(async () => {
        this.info = { ...this.info, work: [...(this.info.work ?? []), target] };
        await this.connect({});
      });
      return await run();
    } finally {
      await this.inOrder(async () => {
        this.info = { ...this.info, work: this.info.work?.filter(item => item !== target) };
        if (!this.info.work?.length && this.releaseAfterWork) {
          this.releaseAfterWork = false;
          await this.endPreview();
        } else if (this.lease) await this.sync(this.lease);
      });
    }
  }

  async locate()                         {
    return this.lease?.hub.baseUrl ?? (await findHub(resolveHubPort())).shared?.baseUrl ?? null;
  }

  async input(
    platform          ,
    deviceId        ,
    steps                      ,
    signal              ,
  )                     {
    const body = { windowId: this.info.windowId, platform, deviceId, steps: steps.map(withAbsolutePaths) };
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      await this.ensure();
      const { lease } = this;
      if (!lease) continue;
      try {
        const reply = await postInput(lease.hub.baseUrl, body, signal);
        if (reply.ok) return reply.results ?? [];
        if (reply.code !== 'HUB_REPLACED' || attempt >= INPUT_ATTEMPTS) {
          throw Object.assign(new Error(reply.error ?? 'The Preview Hub refused this input.'), { code: reply.code });
        }
      } catch (error) {
        if (!(error instanceof InputNotSentError) || attempt >= INPUT_ATTEMPTS) throw error;
      }
      // Neither outcome reached the device, so the next Hub can take the input.
      this.lost(lease);
    }
  }

  release(target                         )                      {
    return this.inOrder(() => this.endPreview(target));
  }

          async endPreview(target                         )                      {
    await this.joining?.catch(() => {});
    const { lease } = this;
    const { windowId } = this.info;
    this.info = {
      ...this.info,
      previews: target ? this.info.previews.filter((preview) => !matchesTarget(preview, target)) : [],
    };
    const baseUrl = lease?.hub.baseUrl ?? (await this.locate());
    if (!baseUrl) return HUB_GONE;
    // Closing a preview must not drop this window's protection for an ongoing test.
    if (lease && !target && this.info.work?.length) {
      this.releaseAfterWork = true;
      const result = await requestRelease(baseUrl, { windowId, keepWork: true });
      await this.sync(lease);
      return result;
    }
    if (lease && target) await this.sync(lease);
    // Forget the lease first, so that its end is not mistaken for a crash.
    if (!target) this.lease = null;
    try {
      return await requestRelease(baseUrl, { windowId, ...target });
    } finally {
      if (!target) lease?.connection?.close();
    }
  }

  dispose()       {
    this.disposed = true;
    if (this.lease) this.drop(this.lease);
  }

          remember({ projectRoot, preview }        )       {
    // The Hub runs in another folder, so a relative path must be resolved here.
    const root = projectRoot && resolvePath(projectRoot);
    if (root && root !== this.info.projectRoot) this.info = { ...this.info, projectRoot: root };
    if (preview && !this.info.previews.some((item) => matchesTarget(item, preview))) {
      this.info = { ...this.info, previews: [...this.info.previews, preview] };
    }
  }

  /** Returns false if the Hub no longer knows this window. */
          async sync(lease             )                   {
    const { info } = this;
    if (this.sentInfo === info) return true;
    try {
      if ((await postControl(lease.hub.baseUrl, '/api/lease/update', info)).ok) {
        this.sentInfo = info;
        return true;
      }
    } catch {
      // Handled like a refusal: this Hub is gone.
    }
    this.lost(lease);
    return false;
  }

          joinOnce()                {
    this.joining ??= this.join().finally(() => { this.joining = null; });
    return this.joining;
  }

          async join()                {
    const basePort = resolveHubPort();
    const deadline = Date.now() + JOIN_TIMEOUT_MS;
    let starting                    = null;
    while (Date.now() < deadline) {
      if (this.disposed) throw new Error('This window is closing.');
      const exitCode = starting?.exitCode();
      if (exitCode) throw startError(exitCode, basePort);
      const { shared } = await findHub(basePort);
      // Exit code 0 means that the new Hub left an older one in place, because that one is busy.
      const usable = shared && (shared.apiVersion >= HUB_API_VERSION || exitCode === HUB_EXIT.ok);
      if (usable && (await this.take(shared))) return;
      if (!usable && (!starting || exitCode === HUB_EXIT.ok)) starting = startHubProcess(basePort);
      await sleep(JOIN_RETRY_MS);
    }
    throw new Error(`The Preview Hub did not start in time. See ${getHubLogPath()}.`);
  }

          async take(hub          )                   {
    const { info } = this;
    const lease              = { hub, joinedAt: Date.now(), replacing: false };
    try {
      lease.connection = await openLease(hub.baseUrl, info, {
        onReplacing: () => { lease.replacing = true; },
        onClosed: () => this.lost(lease),
      });
    } catch {
      return false;
    }
    this.lease = lease;
    this.sentInfo = info;
    if (this.disposed) this.drop(lease);
    return true;
  }

          drop(lease             )       {
    if (this.lease === lease) this.lease = null;
    lease.connection?.close();
  }

  /** The Hub is gone. Bring the preview back, unless it was too short-lived to try again. */
          lost(lease             )       {
    if (this.lease !== lease) return;
    this.drop(lease);
    if (this.disposed || this.joining) return;
    if (!lease.replacing && Date.now() - lease.joinedAt < STABLE_LEASE_MS) return;
    this.joining = (lease.replacing ? this.waitForReplacement() : Promise.resolve())
      .then(() => this.join())
      .finally(() => { this.joining = null; });
    // The next tool call tries again and reports what is wrong.
    this.joining.catch(() => {});
  }

  /** Whoever replaces the Hub also starts the new one. Starting another here would only compete with it. */
          async waitForReplacement()                {
    const deadline = Date.now() + REPLACEMENT_TIMEOUT_MS;
    while (!this.disposed && Date.now() < deadline) {
      if ((await findHub(resolveHubPort())).shared) return;
      await sleep(JOIN_RETRY_MS);
    }
  }
}
