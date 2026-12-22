import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

                                    
                    
                       
                          
                         
                        
                               
 

                                    
                        
                     
                      
                                  
                             
                              
                              
 

                                  
             
               
                                                    
                       
                    
                        
                               
                          
                                     
 

                                         
                         
                       
                                                  
          
                            
                                
                                
    
                                 
                                
 

export const DEFAULT_THRESHOLDS                              = {
  jankyPercent: 5.0,
  p95Ms60Hz: 16.67,
  p95Ms120Hz: 8.33,
  hitchTimeRatioMsPerSec: 5.0,
  minPixelDiffRatio: 0.02,
  blankFrameMaxRatio: 0.94,
  minLuminanceStdDev: 4.0,
};

export function findProjectConfigPath(startDir         )                {
  let dir = resolve(startDir ?? process.cwd());
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(dir, '.agents', 'mobile-use.json');
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadProjectConfig(startDir         )   
                      
                                 
  {
  const configPath = findProjectConfigPath(startDir);
  if (!configPath) {
    return { path: null, config: {} };
  }
  const raw = readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw)           ;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid .agents/mobile-use.json at ${configPath}: expected a JSON object`);
  }
  return {
    path: configPath,
    config: parsed                          ,
  };
}

export function resolveThresholds(
  project                    ,
  override                    ,
)                              {
  return {
    ...DEFAULT_THRESHOLDS,
    ...(project ?? {}),
    ...(override ?? {}),
  };
}
