                                                    

/** What an agent is doing on a device. Never carries typed text or screen content. */
export const AGENT_ACTIONS = [
  'read', 'screenshot', 'tap', 'press', 'swipe', 'type', 'key', 'app', 'logs', 'fault', 'think', 'done',
]         ;
                                                         

                                     
                     
                   
                                                   
             
                      
                         
             
             
               
               
                      
                                                             
                  
               
 

                                                           
              
             
 

const HISTORY_LIMIT = 64;
const PLATFORMS                    = ['ios', 'watchos', 'android'];

function optionalNumber(value         , max        )                     {
  return typeof value === 'number' && value >= 0 && value <= max ? value : undefined;
}

/** Keeps only known fields with valid values. Null when the event is not usable. */
export function parseAgentActivity(raw         )                            {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw                           ;
  const { platform, deviceId, id, action, state, detail, ok } = value;
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) return null;
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 128) return null;
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  if (!AGENT_ACTIONS.includes(action               ) || (state !== 'start' && state !== 'end')) return null;
  const optional = {
    x: optionalNumber(value.x, 1),
    y: optionalNumber(value.y, 1),
    toX: optionalNumber(value.toX, 1),
    toY: optionalNumber(value.toY, 1),
    durationMs: optionalNumber(value.durationMs, 60_000),
    detail: typeof detail === 'string' && /^[a-z_]{1,24}$/.test(detail) ? detail : undefined,
    ok: typeof ok === 'boolean' ? ok : undefined,
  };
  return {
    platform: platform            ,
    deviceId,
    id,
    action: action               ,
    state,
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined)),
  };
}

                                                  

/** Recent agent actions, fanned out to every open preview of the same device. */
export class AgentActivityFeed {
          seq = 0;
          history                           = [];
                   listeners = new Set          ();

  get lastSeq()         {
    return this.seq;
  }

  publish(input                    )                {
    const activity                = { ...input, seq: ++this.seq, at: Date.now() };
    this.history = [...this.history, activity].slice(-HISTORY_LIMIT);
    for (const listener of [...this.listeners]) {
      try {
        listener(activity);
      } catch {
        // One broken preview must not hide activity from the others.
      }
    }
    return activity;
  }

  since(seq        , platform          , deviceId        )                  {
    return this.history.filter((a) => a.seq > seq && a.platform === platform && a.deviceId === deviceId);
  }

  subscribe(listener          )             {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
