                                                               

                                                                    

                                
                              
                
                   
                  
                                                 
               
                                                     
                              
                                                                 
                        
 

                                      
                              
                
                   
                     
                        
              
                             
 

                            
                                                         
     
                    
                                     
                                   
                          
                     
     
                                                                    
                                                   
                                                 
                                      

                                  
          
                
             
            
               
            

                               
                         
                     
                     
                          
                           
                          
                            
                           
                       
                           
 

                                         
                           
                               
                            
                          
               
                              
                
                             
                           
                      
                               
 

                          
     
                      
                 
                                   
                   
                                  
                    
                     
     
     
                    
                 
                  
                        
                    
                           
     
     
                    
                 
                    
                      
                                 
     
     
                   
                 
                              
                  
                        
                          
                     
     
     
                    
                 
                   
     
     
                  
                 
                                       
                      
      

                                
              
                
                                       
                       
                      
                    
 

export const SKYDIVE_DEFAULT_MODELS                                    = {
  'gemini-live': 'gemini-live-1',
  'openai-compatible': 'deepseek-flash',
};

export function getDefaultBaseUrl(provider                   )         {
  if (provider === 'gemini-live') {
    return ['wss:', '', 'generativelanguage.googleapis.com'].join('/');
  }
  return ['https:', '', 'api.deepseek.com', 'v1'].join('/');
}

export function maskApiKey(key         )                     {
  if (!key || key.trim().length === 0) return undefined;
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function sanitizeSkyDiveConfig(raw                         )                {
  const provider                    =
    raw?.provider === 'gemini-live' ? 'gemini-live' : 'openai-compatible';
  const fps = typeof raw?.fps === 'number' && Number.isFinite(raw.fps)
    ? Math.max(1, Math.min(5, Math.round(raw.fps)))
    : 2;
  const maxActionsPerBatch =
    typeof raw?.maxActionsPerBatch === 'number' && Number.isFinite(raw.maxActionsPerBatch)
      ? Math.max(1, Math.min(4, Math.round(raw.maxActionsPerBatch)))
      : 2;
  return {
    provider,
    model: raw?.model?.trim() || SKYDIVE_DEFAULT_MODELS[provider],
    baseUrl: raw?.baseUrl?.trim() || getDefaultBaseUrl(provider),
    apiKey: raw?.apiKey?.trim() || undefined,
    fps,
    maxActionsPerBatch,
    systemPrompt: raw?.systemPrompt?.trim() || undefined,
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
    baseUrl: config.baseUrl,
    hasApiKey: Boolean(config.apiKey),
    apiKeyMasked: maskApiKey(config.apiKey),
    fps: config.fps ?? 2,
    maxActionsPerBatch: config.maxActionsPerBatch ?? 2,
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
