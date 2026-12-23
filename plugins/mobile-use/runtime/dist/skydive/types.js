                                                               

                                                                                   

                                                                             

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const GOOGLE_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

                                
                              
                
                   
                  
                                                 
               
                                                     
                              
                                                                 
                        
                                                                                              
                               
                                                                                                        
                            
                                                                                                               
                             
                                                                                              
                              
                                                                                 
                            
                                                                                                   
                                        
 

export const LIVE_BACKEND_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']         ;
                                                                      

const LIVE_BACKEND_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function normalizeLiveBackendModel(raw         )                     {
  if (typeof raw !== 'string') return undefined;
  const model = raw.trim().replace(/^openai\//i, '');
  return LIVE_BACKEND_MODEL_RE.test(model) ? model : undefined;
}

function normalizeLiveBackendEffort(raw         )                                {
  return LIVE_BACKEND_EFFORTS.find((effort) => effort === raw);
}

                                      
                              
                
                                      
                   
                     
                 
                      
                      
              
                             
 

                            
                                                                            
     
                    
                                     
                                   
                          
                     
     
                                                                    
                                                   
                                                 
                                      

                                  
          
                
             
            
               
            

                               
                         
                     
                     
                          
                           
                          
                                                                                       
                               
                              
                            
                           
                        
                               
                       
                           
                       
                       
                      
                  
 

                                       
                      
             
       
               
                    
                      
                 
                  
                 
             
            
                    
                 
                    
                  
                   
                             
                    
                     
                 
                     
                       
                     
                      
                         
                  
                    
                      
               
                     
                     
                  
                         
                         
                         
                          
                         
                          
                         
                          
                        
                        
                               
                     
                   
                     
                  
 

                                         
                           
                               
                            
                          
               
                              
                
                                      
                             
                           
                      
                               
                                           
 

                          
     
                      
                 
                                   
                   
                                  
                    
                     
     
     
                    
                 
                  
                        
                    
                           
     
     
                    
                 
                    
                      
                                 
     
     
                   
                 
                              
                  
                        
                          
                     
     
     
                    
                 
                   
     
     
                  
                 
                                       
                      
      

                                
              
                                                                                                 
                     
                
                                       
                       
                      
                    
 

export const SKYDIVE_DEFAULT_MODELS                                    = {
  'gemini-live': 'gemini-live-1',
  'openai-compatible': 'deepseek-flash',
  openrouter: 'openai/gpt-6.1-terra',
};

// Realtime WebSockets and batch jobs cannot execute a synchronous vision turn.
export function isOpenRouterChatModel(model        )          {
  return /^[^/\s]+\/[^/\s]+$/.test(model) &&
    !/^(?:google\/gemini-(?:live|[\d.]+-live)|openai\/gpt-(?:live|realtime)|fish-audio\/realtime)|:batch$/i.test(model);
}

/**
 * Matches OpenAI GPT-Live full-duplex WebRTC models (e.g. gpt-live-1.2, gpt-live-1.1).
 */
export function isOpenAiLiveModel(model         )          {
  if (!model) return false;
  const trimmed = model.trim().replace(/^openai\//i, '');
  return /^gpt-live(?:$|-)/i.test(trimmed);
}

/**
 * Matches Google Gemini Flash HTTP models (e.g. gemini-3.1-flash-lite, gemini-3.5-flash-lite,
 * gemini-2.5-flash) while excluding Gemini Live WebSocket/WebRTC/native-audio models.
 */
export function isGoogleFlashHttpModel(model         )          {
  if (!model) return false;
  const trimmed = model.trim().replace(/^models\//i, '');
  if (/(?:^|-)live(?:$|-)|native-audio|realtime/i.test(trimmed)) return false;
  return /^gemini-[\w.-]*flash[\w.-]*$/i.test(trimmed);
}

/**
 * Automatically selects the optimal SkyDive transport mode based on provider + model name:
 * - gemini-live-1 / gemini-live-duplex-1 -> 'live-webrtc'
 * - gemini-*-flash* HTTP models (even under provider 'gemini-live'), deepseek-flash,
 *   OpenAI-compatible vision models, and OpenRouter chat models -> 'fast-stream'
 * - Legacy non-Interactions gemini-live models -> 'live-ws'
 */
export function resolveSkyDiveTransportMode(
  config                                           ,
)                       {
  const model = (config.model ?? '').trim().replace(/^models\//i, '');
  if (/^gemini-live-(?:duplex|1)(?:$|-)/i.test(model)) {
    return 'live-webrtc';
  }
  if (config.provider !== 'openrouter' && isOpenAiLiveModel(model)) {
    return 'live-webrtc';
  }
  if (isGoogleFlashHttpModel(model)) {
    return 'fast-stream';
  }
  if (config.provider === 'gemini-live') {
    return 'live-ws';
  }
  return 'fast-stream';
}

export function getDefaultBaseUrl(provider                   )         {
  if (provider === 'openrouter') return OPENROUTER_BASE_URL;
  if (provider === 'gemini-live') {
    return ['wss:', '', 'generativelanguage.googleapis.com'].join('/');
  }
  return ['https:', '', 'api.deepseek.com', 'v1'].join('/');
}

export function sanitizeSkyDiveConfig(raw                         )                {
  const provider                    =
    raw?.provider === 'gemini-live' || raw?.provider === 'openrouter' ? raw.provider : 'openai-compatible';
  const fps = typeof raw?.fps === 'number' && Number.isFinite(raw.fps)
    ? Math.max(1, Math.min(5, Math.round(raw.fps)))
    : 2;
  const maxActionsPerBatch =
    typeof raw?.maxActionsPerBatch === 'number' && Number.isFinite(raw.maxActionsPerBatch)
      ? Math.max(1, Math.min(6, Math.round(raw.maxActionsPerBatch)))
      : 3;
  const liveBackendModel = normalizeLiveBackendModel(raw?.liveBackendModel);
  const liveBackendEffort = normalizeLiveBackendEffort(raw?.liveBackendEffort);
  return {
    provider,
    model: raw?.model?.trim() || SKYDIVE_DEFAULT_MODELS[provider],
    baseUrl: provider === 'openrouter' ? OPENROUTER_BASE_URL : raw?.baseUrl?.trim() || getDefaultBaseUrl(provider),
    apiKey: raw?.apiKey?.trim() || undefined,
    fps,
    maxActionsPerBatch,
    systemPrompt: raw?.systemPrompt?.trim() || undefined,
    ...(raw?.verifyScreenChange !== undefined ? { verifyScreenChange: Boolean(raw.verifyScreenChange) } : {}),
    ...(raw?.keepWarmSession !== undefined ? { keepWarmSession: Boolean(raw.keepWarmSession) } : {}),
    ...(typeof raw?.warmSessionIdleMs === 'number' && Number.isFinite(raw.warmSessionIdleMs)
      ? { warmSessionIdleMs: Math.max(0, Math.min(600_000, Math.round(raw.warmSessionIdleMs))) }
      : {}),
    ...(raw?.duplexAxPiggyback !== undefined ? { duplexAxPiggyback: Boolean(raw.duplexAxPiggyback) } : {}),
    ...(liveBackendModel ? { liveBackendModel } : {}),
    ...(liveBackendEffort ? { liveBackendEffort } : {}),
  };
}

// Credentials belong to one protocol and endpoint. An empty key explicitly clears it.
export function mergeSkyDiveConfig(previous                           , patch                        )                {
  const changed = patch.provider !== undefined && patch.provider !== previous?.provider;
  const next = sanitizeSkyDiveConfig({ ...(changed ? {} : previous), ...patch });
  if (changed || next.baseUrl !== previous?.baseUrl || patch.apiKey !== undefined) {
    next.apiKey = patch.apiKey?.trim() || undefined;
  }
  return next;
}

export function toPublicSkyDiveConfig(config                = sanitizeSkyDiveConfig())                      {
  return {
    provider: config.provider,
    model: config.model,
    transportMode: resolveSkyDiveTransportMode(config),
    baseUrl: config.baseUrl,
    hasApiKey: Boolean(config.apiKey),
    fps: config.fps ?? 2,
    maxActionsPerBatch: config.maxActionsPerBatch ?? 3,
  };
}

                                  
                   
                         
                        
                      
                      
 

export function formatSkyDiveGoalWithPlan(goal        , plan                  )         {
  const cleanGoal = goal.trim();
  const lines           = [`Goal: ${cleanGoal}`];
  const steps = (plan?.steps ?? []).map((s) => s.trim()).filter(Boolean);
  if (steps.length > 0) {
    lines.push("Ordered Steps:");
    steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`));
  }
  if (plan?.stopCondition?.trim()) {
    lines.push(`Stop Condition (emit {"type":"done"} immediately once satisfied): ${plan.stopCondition.trim()}`);
  }
  const guardrails = (plan?.guardrails ?? []).map((g) => g.trim()).filter(Boolean);
  if (guardrails.length > 0) {
    lines.push("Guardrails (NEVER violate):");
    guardrails.forEach((g) => lines.push(`- ${g}`));
  }
  return lines.join("\n");
}
