                                                                    
                                                                         
                                                      
                                                                      
                                                                  
                                                                
                                                                     
import { CredentialError,                     } from '../../skydive/credentials.js';
                                                             
                                                                  
                                                              
                                                    
                                                   
                                                 
                                                  
                                                        
                                                
                                                          
                                                      
                                                       

                                         
                             
                            
                                 
 

                                    
                                                                    
                                                               
                                                         
                                                         
                                                               
                               
 

                                  
               
               
                   
                     
                 
                
                     
                 
                                                                    
                           
                                 
                         
                       
                         
                           
                             
                           
                                  
                                    
                               
                              
                                                                       
                                          
                          
                       
                                                                                                   
                                                                        
                                                                      
                                                                                                                       
                                                                                                  
                                                                                       
                            
                                                                                       
                           
                   
                                 
                        
                        
                                                                                         
                                                              
                            
                                
                                
                            
                                
                                
 

                               
                       
                      
           
                       
                                

export function maskLocalConfigForClient(
  cfg                      ,
  skydive                     ,
)                    {
  return {
    executionMode: cfg.executionMode ?? 'auto',
    preferredPlatform: cfg.preferredPlatform,
    androidSdkRoot: cfg.androidSdkRoot,
    androidAvdHome: cfg.androidAvdHome,
    xcodeDeveloperDir: cfg.xcodeDeveloperDir,
    skydive,
  };
}

export function sendJson(res                , status        , body         )       {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/** Aborts when the caller goes away, so that its waiting input is dropped. */
export function closedSignal(res                )              {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('The caller closed the connection.'));
  if (res.destroyed) abort();
  else res.once('close', abort);
  return controller.signal;
}

/** Input from a page that closes while it waits is dropped. */
export function inputDriver(drivers                , platform          , res                )               {
  const driver = drivers.get(platform);
  return driver.withSignal?.(closedSignal(res)) ?? driver;
}

/** Far above any real request. The largest ones are typed text and WebRTC offers. */
export const MAX_BODY_BYTES = 1024 * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super('The request is too large.');
  }
}

function readBody(req                 )                  {
  return new Promise((resolve, reject) => {
    if (req.destroyed) throw new Error('The caller closed the connection.');
    const chunks           = [];
    let size = 0;
    req.on('data', (chunk        ) => {
      size += chunk.length;
      // The rest is read but not kept, so that the caller can finish sending and see the answer.
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        reject(new BodyTooLargeError());
      } else {
        chunks.push(chunk);
      }
    });
    req.once('end', () => resolve(Buffer.concat(chunks)));
    req.once('error', reject);
    req.once('close', () => reject(new Error('The caller closed the connection.')));
  });
}

export async function readJsonBody   (req                 )             {
  const raw = (await readBody(req)).toString('utf8');
  return (raw ? JSON.parse(raw) : {})     ;
}

export function openSseStream(res                )       {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
}

export function writeSseEvent(res                , event        , data         )       {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

export function sendHubError(req                 , res                , error         )       {
  if (error instanceof BodyTooLargeError) {
    sendJson(res, 413, { ok: false, code: 'BODY_TOO_LARGE', error: error.message });
    return;
  }
  const sensitive = req.url?.startsWith('/api/skydive') || req.url?.startsWith('/api/config');
  sendJson(res, error instanceof CredentialError ? 400 : 500, {
    ok: false,
    error:
      error instanceof CredentialError
        ? error.message
        : sensitive
          ? 'Unable to process settings. Check the model and Keychain.'
          : error instanceof Error
            ? error.message
            : String(error),
  });
}
