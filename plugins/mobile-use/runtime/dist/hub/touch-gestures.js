                                                           
                                                                

export const TOUCH_PHASES = ['down', 'move', 'up', 'cancel']         ;
                                                       

                             
                   
                                                                              
                    
                    
                         
 

/** Resolves to false when the device has no live touch and nothing was sent. */
                                                                                        

                   
                      
                           
                                
                         
                         
 

/** The drivers use the same limit for a drag that stops moving. */
const IDLE_MS = 3000;

/** A drag on the preview page is many requests but one input, so it keeps its turn from down to up. */
export class TouchGestures {
                   queue            ;
                   idleMs        ;
                   active = new Map                 ();

  constructor(queue            , options                      = {}) {
    this.queue = queue;
    this.idleMs = options.idleMs ?? IDLE_MS;
  }

  async handle(touch            , send           , signal              )                   {
    if (touch.phase === 'down') return this.begin(touch, send, signal);
    const gesture = this.active.get(touch.deviceId);
    if (!gesture || gesture.id !== touch.gestureId) return false;
    return touch.phase === 'move' ? this.move(touch, gesture) : this.end(touch.deviceId, gesture, touch.phase, touch.point);
  }

          async begin(touch            , send           , signal              )                   {
    const release = await this.queue.acquire(touch.deviceId, signal);
    let sent = false;
    try {
      sent = await send('down', touch.point);
    } finally {
      if (!sent) release();
    }
    if (!sent) return false;
    const gesture          = { id: touch.gestureId, send, release, point: touch.point };
    this.active.set(touch.deviceId, gesture);
    this.cancelWhenIdle(touch.deviceId, gesture);
    return true;
  }

          async move(touch            , gesture         )                   {
    clearTimeout(gesture.timer);
    gesture.point = touch.point;
    try {
      return await gesture.send('move', touch.point);
    } finally {
      this.cancelWhenIdle(touch.deviceId, gesture);
    }
  }

          async end(
    deviceId        ,
    gesture         ,
    phase                 ,
    point                 ,
  )                   {
    clearTimeout(gesture.timer);
    this.active.delete(deviceId);
    try {
      return await gesture.send(phase, point);
    } finally {
      gesture.release();
    }
  }

          cancelWhenIdle(deviceId        , gesture         )       {
    clearTimeout(gesture.timer);
    if (this.active.get(deviceId) !== gesture) return;
    gesture.timer = setTimeout(() => {
      // The page is gone or stuck. The driver may already have ended the touch itself.
      void this.end(deviceId, gesture, 'cancel', gesture.point).catch(() => {});
    }, this.idleMs);
    gesture.timer.unref();
  }
}
