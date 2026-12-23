                                                    
                                                                

                           
                   
                                                                                                               
                     
                              
 

/** Resolves to false when the device has no live keyboard and nothing was sent. */
                                                                         

                
                              
                          
                                
                            
                         
 

/** A page reports the keys it holds every second. The limit is the same as for a finger that rests. */
const IDLE_MS = 3000;

const isUp = ({ down }          )          => !down;

/** Leaves out presses of keys that are down already. They only say that the page is still there. */
function applyEvents(before                     , events                     ) {
  const down = new Set(before);
  const changes = events.filter((event) => {
    if (event.down && down.has(event.usage)) return false;
    if (event.down) down.add(event.usage);
    else down.delete(event.usage);
    return true;
  });
  return { down, changes };
}

/**
 * A key that is down changes the input of everyone else, such as Shift, or repeats. So a keyboard keeps its turn from
 * its first press until all its keys are up.
 */
export class KeyHolds {
                   queue            ;
                   active = new Map              ();

  constructor(queue            ) {
    this.queue = queue;
  }

  async handle(input          , send          , signal              )                   {
    const hold = this.active.get(input.deviceId);
    if (hold?.keyboardId === input.keyboardId) return this.update(input.deviceId, hold, input.events);
    // These keys went down before their turn ended or the Hub was replaced. Waiting would only keep them down.
    if (input.events.every(isUp)) return this.releaseLate(input, send);
    return this.begin(input, send, signal);
  }

  /** Lifts all keys, because nobody can do it once the Hub is gone. */
  async close()                {
    await Promise.all([...this.active].map(([deviceId, hold]) => this.end(deviceId, hold, hold.down)));
  }

          async begin({ deviceId, keyboardId, events }          , send          , signal              )                   {
    let release             ;
    try {
      release = await this.queue.acquire(deviceId, signal);
    } catch (error) {
      await this.releaseLate({ deviceId, keyboardId, events: events.filter(isUp) }, send);
      throw error;
    }
    const hold       = { keyboardId, send, release, down: new Set() };
    this.active.set(deviceId, hold);
    return this.update(deviceId, hold, events);
  }

  /** Leaves alone the keys that another keyboard holds now. */
          async releaseLate({ deviceId, events }          , send          )                   {
    const held = this.active.get(deviceId)?.down;
    const releases = events.filter(({ usage }) => !held?.has(usage));
    return releases.length === 0 || send(releases);
  }

          async update(deviceId        , hold      , events                     )                   {
    clearTimeout(hold.timer);
    const before = hold.down;
    const { down, changes } = applyEvents(before, events);
    hold.down = down;
    let sent         ;
    try {
      sent = changes.length === 0 || (await hold.send(changes));
    } catch (error) {
      // Nobody knows how many of the events arrived.
      await this.end(deviceId, hold, new Set([...before, ...changes.map(({ usage }) => usage)]));
      throw error;
    }
    if (!sent) await this.end(deviceId, hold, before);
    // Another request of this keyboard may have changed the keys in the meantime.
    else if (hold.down.size === 0) await this.end(deviceId, hold, hold.down);
    else this.endWhenIdle(deviceId, hold);
    return sent;
  }

  /** Lifts the keys that may be down, and gives up the turn. */
          async end(deviceId        , hold      , down                     )                {
    clearTimeout(hold.timer);
    if (this.active.get(deviceId) !== hold) return;
    this.active.delete(deviceId);
    try {
      if (down.size > 0) await hold.send([...down].map((usage) => ({ usage, down: false })));
    } catch {
      // The device cannot be reached, so there is nothing left to lift.
    } finally {
      hold.release();
    }
  }

          endWhenIdle(deviceId        , hold      )       {
    clearTimeout(hold.timer);
    if (this.active.get(deviceId) !== hold) return;
    // The page is gone or stuck.
    hold.timer = setTimeout(() => void this.end(deviceId, hold, hold.down), IDLE_MS);
    hold.timer.unref();
  }
}
