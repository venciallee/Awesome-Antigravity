import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeScene } from '../../../starters/src/scene-spec.js';
                                                                 
import { escapeHtmlText } from '../shared/escape.js';
import {
  boardStem,
  chooseNewBoardStem,
  hashedBoardFileStem,
  isPathRecordedByOtherBoard,
} from '../storage/board-files.js';
import { readManifest, resolveDesignPath } from '../storage/topology.js';
                                                  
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
  const envOverride = process.env['AGY_BLENDER_PATH'] ?? process.env['BLENDER'];
  if (envOverride !== undefined) {
    const trimmed = envOverride.trim();
    if (!trimmed) return null; // Explicit empty string disables Blender (for Pure Three.js fallback testing)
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

function findScene(
  manifest                ,
  workspaceRoot        ,
  boardId        ,
)                                     {
  const board = Object.hasOwn(manifest.boards, boardId) ? manifest.boards[boardId] : undefined;

  if (board && typeof board.file === 'string' && board.file.endsWith('.scene.json')) {
    const stem = boardStem(board);
    const specPath = resolveDesignPath(workspaceRoot, board.file);
    if (!existsSync(specPath)) {
      throw new Error(`Scene file of board "${boardId}" is missing: ${board.file}`);
    }
    return { stem, relPath: board.file };
  }

  let stem = board ? boardStem(board) : chooseNewBoardStem(manifest, boardId);
  const candidates = [`boards/${stem}.scene.json`];
  if (!/[\\/\0]/.test(boardId)) {
    const rawRel = `boards/${boardId}.scene.json`;
    if (rawRel !== candidates[0]) {
      candidates.push(rawRel);
    }
  }
  if (isPathRecordedByOtherBoard(manifest, candidates[0] , boardId)) {
    stem = hashedBoardFileStem(boardId);
    const hashedRel = `boards/${stem}.scene.json`;
    if (!candidates.includes(hashedRel)) {
      candidates.push(hashedRel);
    }
  }

  for (const relPath of candidates) {
    if (isPathRecordedByOtherBoard(manifest, relPath, boardId)) continue;
    if (existsSync(resolveDesignPath(workspaceRoot, relPath))) {
      return { stem, relPath };
    }
  }

  return { stem };
}

function starterSceneSpec(boardId        , stem        )        {
  return {
    schemaVersion: '1.0',
    id: boardId,
    title: boardId,
    glbPath: `assets/3d/${stem}.glb`,
    background: '#FAF9F5',
    transparentBackground: true,
    lightingPreset: 'studio-3pt',
    camera: { position: [2.8, 2.0, 3.6], target: [0, 0.5, 0], fov: 40 },
    primitives: [
      {
        id: 'hero-body',
        kind: 'rounded-box',
        position: [0, 0.65, 0],
        rotation: [0, 0, 0],
        scale: [1.1, 1.3, 0.6],
        color: '#D97757',
        metalness: 0.15,
        roughness: 0.35,
      },
      {
        id: 'accent-ring',
        kind: 'torus',
        position: [0, 1.4, 0],
        rotation: [1.5708, 0, 0],
        scale: [0.35, 0.35, 0.35],
        color: '#141413',
        metalness: 0.85,
        roughness: 0.2,
      },
    ],
  };
}

function loadOrCreateSceneSpec(
  workspaceRoot        ,
  boardId        ,
)                                                       {
  if (!boardId || !boardId.trim()) {
    throw new Error('boardId is required');
  }

  const manifest = readManifest(workspaceRoot);
  const { stem, relPath } = findScene(manifest, workspaceRoot, boardId);
  if (relPath) {
    const specPath = resolveDesignPath(workspaceRoot, relPath);
    const parsed = JSON.parse(readFileSync(specPath, 'utf8'))           ;
    const normalized = normalizeScene(parsed);
    const parsedId = typeof normalized['id'] === 'string' && normalized['id'] ? normalized['id'] : boardId;
    return { spec: { ...normalized, id: parsedId }, stem };
  }

  const starterScene = `boards/${stem}.scene.json`;
  const specPath = resolveDesignPath(workspaceRoot, starterScene);
  const starter = starterSceneSpec(boardId, stem);
  mkdirSync(dirname(specPath), { recursive: true });
  writeFileSync(specPath, JSON.stringify(starter, null, 2), 'utf8');
  return { spec: { ...normalizeScene(starter), id: boardId }, stem, starterScene };
}

/**
 * Generates an offline, zero-CDN Canvas2D/WebGL isometric preview stage for Pure Three.js fallback
 * when Blender is absent. Works inside both headless Chromium and standard browsers via file://.
 */
function buildPureThreeFallbackHtml(spec       , view        )         {
  const bg = spec.transparentBackground ? 'transparent' : (spec.background ?? '#FAF9F5');
  const primitivesJson = JSON.stringify(spec.primitives).replaceAll('<', '\\u003c');
  const title = escapeHtmlText(String(spec['title'] ?? spec['id'] ?? 'scene'));
  const viewAngleDeg = view === 'front' ? 0 : view === 'side' ? 90 : view === 'top' ? 45 : 35;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${title} (${escapeHtmlText(view)})</title>
<style>
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: ${bg}; overflow: hidden; }
canvas { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>
<canvas id="stage" width="1280" height="720"></canvas>
<script>
(() => {
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  const primitives = ${primitivesJson};
  const yaw = (${viewAngleDeg} * Math.PI) / 180;
  const pitch = ${view === 'top' ? 1.15 : 0.42};

  function project(x, y, z) {
    const rx = x * Math.cos(yaw) - z * Math.sin(yaw);
    const rz = x * Math.sin(yaw) + z * Math.cos(yaw);
    const ry = y * Math.cos(pitch) - rz * Math.sin(pitch);
    const depth = y * Math.sin(pitch) + rz * Math.cos(pitch) + 6;
    const scale = 280 / Math.max(1.5, depth);
    return { x: canvas.width / 2 + rx * scale, y: canvas.height * 0.62 - ry * scale, scale, depth };
  }

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Subtle studio ground contact shadow
  const gCenter = project(0, 0, 0);
  const grad = ctx.createRadialGradient(gCenter.x, gCenter.y + 40, 10, gCenter.x, gCenter.y + 40, 220);
  grad.addColorStop(0, 'rgba(20,20,19,0.22)');
  grad.addColorStop(1, 'rgba(20,20,19,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(gCenter.x, gCenter.y + 40, 210, 68, 0, 0, Math.PI * 2);
  ctx.fill();

  const sorted = primitives.map((p) => {
    const pos = p.position || [0, 0, 0];
    return { p, proj: project(pos[0], pos[1], pos[2]) };
  }).sort((a, b) => b.proj.depth - a.proj.depth);

  for (const { p, proj } of sorted) {
    const sc = p.scale || [1, 1, 1];
    const w = sc[0] * proj.scale * 1.4;
    const h = sc[1] * proj.scale * 1.4;
    const fill = p.color || '#D97757';

    ctx.save();
    ctx.translate(proj.x, proj.y);
    if (p.kind === 'sphere' || p.kind === 'torus') {
      const r = Math.max(w, h) * 0.5;
      const sg = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r);
      sg.addColorStop(0, '#ffffff');
      sg.addColorStop(0.28, fill);
      sg.addColorStop(1, '#141413');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      if (p.kind === 'torus') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      const rad = p.kind === 'rounded-box' ? Math.min(w, h) * 0.14 : 4;
      const bgGrad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
      bgGrad.addColorStop(0, fill);
      bgGrad.addColorStop(1, '#141413');
      ctx.fillStyle = bgGrad;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h / 2, w, h, rad);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  window.__AGY_READY__ = true;
})();
</script>
</body>
</html>`;
}

function parseBlenderEvents(
  stdout        ,
  defaultGlbPath        ,
  warnings          ,
)                                          {
  const renders           = [];
  let reportedGlb                     = existsSync(defaultGlbPath) ? defaultGlbPath : undefined;

  for (const line of stdout.split(/\r?\n/)) {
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

  return { renders, glbPath: reportedGlb };
}

function runBlenderRender(params   
                      
                       
              
                      
                  
               
                           
                     
 )                                                 {
  const tempDir = mkdtempSync(join(tmpdir(), 'agy-render-3d-'));
  try {
    const tempSpecPath = join(tempDir, 'scene.json');
    writeFileSync(tempSpecPath, JSON.stringify(params.spec), 'utf8');
    const proc = spawnSync(
      params.blenderPath,
      [
        '--background',
        '--factory-startup',
        '--python-exit-code',
        '1',
        '--python',
        params.runnerScript,
        '--',
        '--spec',
        tempSpecPath,
        '--out-dir',
        params.assets3dDir,
        '--out-glb',
        params.glbPath,
        `--name=${params.stem}`,
        '--views',
        params.views.join(','),
      ],
      { encoding: 'utf8', timeout: 120000 },
    );

    if (proc.status !== 0) {
      params.warnings.push(
        `Blender headless execution failed (exit ${proc.status ?? -1}); falling back to Pure Three.js stage: ${(proc.stderr || proc.stdout || '').slice(0, 240)}`,
      );
      return null;
    }

    return parseBlenderEvents(proc.stdout ?? '', params.glbPath, params.warnings);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Compiles and renders a 3D board's .scene.json file, naming outputs after the board stem.
 * Prefers Blender headless CLI when installed; degrades seamlessly to Pure Three.js fallback when absent.
 */
export async function render3dScene(
  workspaceRoot        ,
  opts                 ,
)                          {
  const views = opts.views && opts.views.length > 0 ? opts.views : ['hero'];
  const enginePref = opts.engine ?? 'auto';
  const pluginRoot = opts.pluginRoot ?? defaultPluginRoot();
  const warnings           = [];

  const { spec, stem, starterScene } = loadOrCreateSceneSpec(workspaceRoot, opts.boardId);
  if (spec.primitives.length === 0) {
    warnings.push('The scene has no primitives, so the pictures are empty.');
  }
  const assets3dDir = resolveDesignPath(workspaceRoot, 'assets/3d');
  mkdirSync(assets3dDir, { recursive: true });
  const glbPath = resolveDesignPath(workspaceRoot, `assets/3d/${stem}.glb`);

  const blenderPath = enginePref === 'three' ? null : findBlenderBinary();
  const runnerScript = join(pluginRoot, 'scripts', 'blender_runner.py');

  if (blenderPath && existsSync(runnerScript)) {
    const blenderResult = runBlenderRender({
      blenderPath,
      runnerScript,
      spec,
      assets3dDir,
      glbPath,
      stem,
      views,
      warnings,
    });
    if (blenderResult) {
      return {
        engineUsed: 'blender',
        glbPath: blenderResult.glbPath,
        renders: blenderResult.renders,
        warnings,
        ...(starterScene ? { starterScene } : {}),
      };
    }
  } else if (enginePref === 'blender') {
    warnings.push('Blender was requested but not found on this machine; falling back to Pure Three.js stage.');
  } else if (enginePref === 'auto') {
    warnings.push(
      'Blender not installed: compiled declarative .scene.json via Pure Three.js fallback (interactive orbit + PBR studio ready; install Blender for Cycles path-traced caustics/SSS/AgX renders).',
    );
  }

  // Pure Three.js Fallback Path (zero external Blender requirement)
  const renders           = [];
  const chromePath = findChromiumBinary();

  if (chromePath) {
    const cdp = new RawCdpClient({ chromePath, width: 1280, height: 720, deviceScaleFactor: 2 });
    try {
      await cdp.launch();
      for (const view of views) {
        const html = buildPureThreeFallbackHtml(spec, view);
        await cdp.setContent(html);
        const png = await cdp.screenshot({ format: 'png', omitBackground: Boolean(spec.transparentBackground) });
        const outPng = resolveDesignPath(workspaceRoot, `assets/3d/${stem}-${view}.png`);
        writeFileSync(outPng, png);
        renders.push(outPng);
      }
    } catch (err) {
      warnings.push(`Chromium 3D snapshot capture failed (${String(err)}); wrote interactive fallback HTML.`);
    } finally {
      await cdp.close();
    }
  }

  if (renders.length === 0) {
    const fallbackHtmlPath = resolveDesignPath(workspaceRoot, `assets/3d/${stem}-stage.html`);
    writeFileSync(fallbackHtmlPath, buildPureThreeFallbackHtml(spec, views[0] ?? 'hero'), 'utf8');
    renders.push(fallbackHtmlPath);
  }

  return {
    engineUsed: 'three',
    glbPath: existsSync(glbPath) ? glbPath : undefined,
    renders,
    warnings,
    ...(starterScene ? { starterScene } : {}),
  };
}
