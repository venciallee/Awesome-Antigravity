import { buildWebglStage } from './webgl-stage.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChromiumBinary, RawCdpClient } from './cdp.js';

                                  
                  
                                                   
                   
                      
 

                                 
                                                  
                   
                    
                     
 

                                     
             
                                                                          
                                      
                                      
                                   
                 
                     
                     
 

                            
                         
             
                 
                   
                      
                                  
                                                         
                                                                                                    
                                    
 

function isFile(p        )          {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

/**
 * Discovers a local Blender executable across macOS, Linux, and Windows.
 */
export function findBlenderBinary()                {
  const envOverride = process.env['AGY_BLENDER_PATH'] ?? process.env['BLENDER_PATH'] ?? process.env['BLENDER'];
  if (envOverride !== undefined) {
    const trimmed = envOverride.trim();
    if (!trimmed) return null; // Explicit empty string disables Blender (for offline fallback testing)
    return isFile(trimmed) ? trimmed : null;
  }

  if (process.platform === 'darwin') {
    const macApp = '/Applications/Blender.app/Contents/MacOS/Blender';
    if (isFile(macApp)) return macApp;
  }

  if (process.platform === 'win32') {
    const base = join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Blender Foundation');
    if (existsSync(base)) {
      try {
        const dirs = readdirSync(base)
          .filter((d) => d.toLowerCase().startsWith('blender'))
          .sort()
          .reverse();
        for (const d of dirs) {
          const exe = join(base, d, 'blender.exe');
          if (isFile(exe)) return exe;
        }
      } catch {
        // Ignore
      }
    }
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(whichCmd, ['blender'], { encoding: 'utf8', timeout: 2000 });
  if (res.status === 0 && res.stdout) {
    const first = res.stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first && isFile(first)) return first;
  }

  if (process.platform === 'linux' && isFile('/snap/bin/blender')) {
    return '/snap/bin/blender';
  }
  return null;
}

function defaultPluginRoot()         {
  // runtime/src/export/three-blender.ts -> plugin root is ../../../..
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..');
}

function loadOrCreateSceneSpec(workspaceRoot        , boardId        )                                        {
  const specPath = join(workspaceRoot, '.design', 'boards', `${boardId}.scene.json`);
  if (existsSync(specPath)) {
    const parsed = JSON.parse(readFileSync(specPath, 'utf8'))             ;
    return { specPath, spec: { ...parsed, id: parsed.id || boardId } };
  }

  const fallbackSpec            = {
    schemaVersion: '1.0',
    id: boardId,
    title: boardId,
    glbPath: `.design/assets/3d/${boardId}.glb`,
    background: '#FAF9F5',
    transparentBackground: true,
    lightingPreset: 'studio-3pt',
    camera: { position: [2.8, 2.0, 3.6], target: [0, 0.5, 0], fov: 40 },
    primitives: [
      {
        id: 'hero-body',
        kind: 'rounded-box',
        position: [0, 0.65, 0],
        scale: [1.1, 1.3, 0.6],
        color: '#D97757',
        metalness: 0.15,
        roughness: 0.35,
      },
      {
        id: 'accent-ring',
        kind: 'torus',
        position: [0, 1.4, 0],
        scale: [0.35, 0.35, 0.35],
        color: '#141413',
        metalness: 0.85,
        roughness: 0.2,
      },
    ],
  };
  mkdirSync(dirname(specPath), { recursive: true });
  writeFileSync(specPath, JSON.stringify(fallbackSpec, null, 2), 'utf8');
  return { specPath, spec: fallbackSpec };
}

export async function render3dScene(
  workspaceRoot        ,
  opts                 ,
)                          {
  const views = opts.views && opts.views.length > 0 ? opts.views : ['hero'];
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(opts.boardId) ||
      views.length>12 || views.some(v=>!['hero','front','side','top','turntable'].includes(v))) {
    throw Error('Expected a local scene board ID and supported camera views');
  }
  const enginePref = opts.engine ?? 'auto';
  const pluginRoot = opts.pluginRoot ?? defaultPluginRoot();
  const warnings           = [];

  const { specPath, spec } = loadOrCreateSceneSpec(workspaceRoot, opts.boardId);
  const assets3dDir = join(workspaceRoot, '.design', 'assets', '3d');
  mkdirSync(assets3dDir, { recursive: true });
  const glbPath = join(assets3dDir, `${opts.boardId}.glb`);

  const blenderPath = enginePref === 'three' || enginePref === 'webgl2' ? null : findBlenderBinary();
  const runnerScript = join(pluginRoot, 'scripts', 'blender_runner.py');

  if (blenderPath && existsSync(runnerScript)) {
    const proc = spawnSync(
      blenderPath,
      [
        '--background',
        '--factory-startup',
        '--python-exit-code',
        '1',
        '--python',
        runnerScript,
        '--',
        '--spec',
        specPath,
        '--out-dir',
        assets3dDir,
        '--out-glb',
        glbPath,
        '--views',
        views.join(','),
      ],
      { encoding: 'utf8', timeout: 120000 },
    );

    if (proc.status === 0) {
      const renders           = [];
      let reportedGlb                     = existsSync(glbPath) ? glbPath : undefined;

      for (const line of (proc.stdout ?? '').split(/\r?\n/)) {
        const idx = line.indexOf('__AGY_EVENT__:');
        if (idx < 0) continue;
        try {
          const ev = JSON.parse(line.slice(idx + '__AGY_EVENT__:'.length))                           ;
          if (typeof ev['glbPath'] === 'string') reportedGlb = ev['glbPath'];
          if (Array.isArray(ev['renders'])) {
            for (const r of ev['renders']) {
              if (typeof r === 'string') renders.push(r);
            }
          }
          if (Array.isArray(ev['warnings'])) {
            for (const w of ev['warnings']) {
              if (typeof w === 'string') warnings.push(w);
            }
          }
        } catch {
          // Ignore malformed event line
        }
      }

      return {
        engineUsed: 'blender',
        glbPath: reportedGlb,
        renders,
        warnings,
      };
    }

    warnings.push(
      `Blender headless execution failed (exit ${proc.status ?? -1}); trying WebGL2: ${(proc.stderr || proc.stdout || '').slice(0, 240)}`,
    );
  } else if (enginePref === 'blender') {
    warnings.push('Blender was requested but not found on this machine; trying WebGL2.');
  } else if (enginePref === 'auto') {
    warnings.push(
      'Blender not installed. Using the local WebGL2 preview of declarative primitives.',
    );
  }

  const renders           = [];
  const chromePath = findChromiumBinary();
  if (views.includes('turntable')) throw Error('Turntable rendering requires Blender. Choose a fixed view for WebGL2.');
  warnings.push('Primitive preview with approximate lighting and one reflection bounce. No GLB import, transmission or Cycles reference.');
  if (chromePath) {
    const cdp = new RawCdpClient({ chromePath, width: 1280, height: 720, enableWebGL:true, timeoutMs:45000 });
    try {
      await cdp.launch();
      for (const view of views) {
        await cdp.navigate('about:blank');
        await cdp.setContent(buildWebglStage(spec,view));
        if (!await cdp.evaluate("document.body.dataset.renderer === 'webgl2'"))
          throw Error('WebGL2 draw was not confirmed');
        const png = await cdp.screenshot({format:'png', omitBackground: Boolean(spec.transparentBackground)});
        const out = join(assets3dDir, opts.boardId+'-'+view+'.png');
        writeFileSync(out,png);
        renders.push(out);
      }
      return {engineUsed:'webgl2',renders,warnings};
    } catch (err) {
      warnings.push('Chromium preview failed: '+String(err).slice(0,180));
    } finally {
      await cdp.close();
    }
  }
  warnings.push('No verified render. Open the saved WebGL2 preview files in a compatible browser.');
  const pages=views.map(view=>{
    const dest = join(assets3dDir,opts.boardId+'-'+view+'-stage.html');
    writeFileSync(dest,buildWebglStage(spec,view),'utf8');
    return dest;
  });
  return {engineUsed:'unverified',renders:pages,warnings};
}
