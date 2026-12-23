import { request,                      } from 'node:http';
import { createInterface } from 'node:readline';
import { windowHeaders } from './access.js';
                                              

const JOIN_TIMEOUT_MS = 3000;

                                
                                                                    
                      
                   
 

                                  
                
 

/** Holds a lease for as long as the connection is open. It does not keep this process running. */
export function openLease(baseUrl        , info            , handlers               )                           {
  return new Promise((resolve, reject) => {
    // Its own connection, because closing it is what ends the lease.
    const req = request(`${baseUrl}/api/lease`, {
      method: 'POST',
      agent: false,
      headers: windowHeaders(baseUrl),
    });
    const timer = setTimeout(() => req.destroy(new Error('The Preview Hub did not answer.')), JOIN_TIMEOUT_MS);
    let joined = false;

    const onEvent = (line        ) => {
      let event                    ;
      try {
        ({ event } = JSON.parse(line)                      );
      } catch {
        req.destroy(new Error('The Preview Hub sent an unreadable reply.'));
        return;
      }
      if (event === 'replacing') handlers.onReplacing();
      if (event !== 'joined') return;
      joined = true;
      clearTimeout(timer);
      req.socket?.unref();
      resolve({ close: () => req.destroy() });
    };
    const onClosed = () => {
      clearTimeout(timer);
      if (joined) handlers.onClosed();
      else reject(new Error('The Preview Hub closed the connection.'));
    };

    req.once('response', (res                 ) => {
      res.on('error', () => {});
      res.once('close', onClosed);
      if (res.statusCode !== 200) {
        res.resume();
        return;
      }
      createInterface({ input: res }).on('line', onEvent).on('error', () => {});
    });
    req.on('error', (error) => {
      clearTimeout(timer);
      if (!joined) reject(error);
    });
    req.end(JSON.stringify(info));
  });
}
