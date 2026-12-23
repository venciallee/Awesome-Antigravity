                                                                         
                                                      
                                                                      
                                                                  
                                                                
                                                                               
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

export async function readJsonBody   (req                 )             {
  const chunks           = [];
  for await (const chunk of req) chunks.push(chunk          );
  const raw = Buffer.concat(chunks).toString('utf8');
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
