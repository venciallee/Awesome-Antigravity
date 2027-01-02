import { buildWebglStage } from './webgl-stage.ts';
import { buildThreeStage, loadGlb } from './three-stage.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  boardStem,
  chooseNewBoardStem,
  hashedBoardFileStem,
  isPathRecordedByOtherBoard,
} from '../storage/board-files.ts';
import { readManifest, resolveDesignPath } from '../storage/topology.ts';
import type { CanvasManifest } from '../types.ts';
import { findChromiumBinary, RawCdpClient } from './cdp.ts';

export interface Render3dOptions {
  modelPath?: string;
  boardId: string;
  engine?: 'auto' | 'blender' | 'three' | 'webgl2';
  views?: string[];
  pluginRoot?: string;
}

export interface Render3dResult {
  engineUsed: 'blender' | 'webgl2' | 'three' | 'unverified';
  renderer?: string;
  device?: string;
  glbPath?: string;
  renders: string[];
  warnings: string[];
  starterScene?: string;
}

export interface ScenePrimitiveSpec {
  id: string;
  kind: 'box' | 'rounded-box' | 'sphere' | 'cylinder' | 'torus' | 'plane';
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
  color?: string;
  metalness?: number;
  roughness?: number;
}

export interface SceneSpec {
  schemaVersion?: string;
  id: string;
  title?: string;
  glbPath?: string;
  background?: string;
  transparentBackground?: boolean;
  lightingPreset?: 'studio-3pt' | 'softbox' | 'dramatic';
  camera?: { position?: [number, number, number]; target?: [number, number, number]; fov?: number };
  primitives?: ScenePrimitiveSpec[];
}

function isFile(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

/**
 * Discovers a local Blender executable across macOS, Linux, and Windows.
 */
export function findBlenderBinary(): string | null {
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

function defaultPluginRoot(): string {
  // runtime/src/export/three-blender.ts -> plugin root is ../../../..
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..');
}

function findScene(
  manifest: CanvasManifest,
  workspaceRoot: string,
  boardId: string,
): { stem: string; relPath?: string } {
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
  if (isPathRecordedByOtherBoard(manifest, candidates[0]!, boardId)) {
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

function starterSceneSpec(boardId: string, stem: string): SceneSpec {
  return {
    schemaVersion: '1.0',
    id: boardId,
    title: boardId,
    glbPath: `.design/assets/3d/${stem}.glb`,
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
}

function loadOrCreateSceneSpec(
  workspaceRoot: string,
  boardId: string,
): { specPath: string; spec: SceneSpec; stem: string; starterScene?: string } {
  if (!boardId || !boardId.trim()) {
    throw new Error('boardId is required');
  }

  const manifest = readManifest(workspaceRoot);
  const { stem, relPath } = findScene(manifest, workspaceRoot, boardId);
  if (relPath) {
    const specPath = resolveDesignPath(workspaceRoot, relPath);
    const parsed = JSON.parse(readFileSync(specPath, 'utf8')) as SceneSpec;
    return { specPath, spec: { ...parsed, id: parsed.id || boardId }, stem };
  }

  const starterScene = `boards/${stem}.scene.json`;
  const specPath = resolveDesignPath(workspaceRoot, starterScene);
  const spec = starterSceneSpec(boardId, stem);
  mkdirSync(dirname(specPath), { recursive: true });
  writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');
  return { specPath, spec, stem, starterScene };
}

export async function render3dScene(
  workspaceRoot: string,
  opts: Render3dOptions,
): Promise<Render3dResult> {
  const views = opts.views && opts.views.length > 0 ? opts.views : ['hero'];
  if (views.length>12 || views.some(v=>!['hero','front','side','top','turntable'].includes(v))) {
    throw Error('Expected a local scene board ID and supported camera views');
  }
  const enginePref = opts.engine ?? 'auto';
  if (opts.modelPath && enginePref !== 'three') throw Error('Use engine three to inspect an existing GLB');
  const pluginRoot = opts.pluginRoot ?? defaultPluginRoot();
  const warnings: string[] = [];

  const { specPath, spec, stem, starterScene } = loadOrCreateSceneSpec(workspaceRoot, opts.boardId);
  const useThree = enginePref === 'three' || (enginePref==='auto' && !spec.primitives?.length && !!spec.glbPath);
  const model = opts.modelPath ?? (useThree && !spec.primitives?.length ? spec.glbPath : undefined);
  const glb = model ? loadGlb(workspaceRoot,model) : undefined;
  const assets3dDir = resolveDesignPath(workspaceRoot, 'assets/3d');
  mkdirSync(assets3dDir, { recursive: true });
  const glbPath = resolveDesignPath(workspaceRoot, `assets/3d/${stem}.glb`);

  const blenderPath = useThree || enginePref === 'webgl2' ? null : findBlenderBinary();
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
        `--name=${stem}`,
        '--views',
        views.join(','),
      ],
      { encoding: 'utf8', timeout: 120000 + 45000 * (views.includes('turntable') ? 12 : views.length) },
    );

    if (proc.status === 0) {
      const renders: string[] = [];
      let reportedGlb: string | undefined;
      let renderer: string | undefined, device: string | undefined;

      for (const line of (proc.stdout ?? '').split(/\r?\n/)) {
        const idx = line.indexOf('__AGY_EVENT__:');
        if (idx < 0) continue;
        try {
          const ev = JSON.parse(line.slice(idx + '__AGY_EVENT__:'.length)) as Record<string, unknown>;
          if (ev.status !== 'ok') continue;
          if (typeof ev.engineUsed==='string') renderer=ev.engineUsed;
          if (typeof ev.deviceUsed==='string') device=ev.deviceUsed;
          if (ev.glbPath === glbPath && isFile(glbPath)) reportedGlb = glbPath;
          if (Array.isArray(ev['renders'])) {
            for (const r of ev['renders']) {
              if (typeof r === 'string' && dirname(r) === assets3dDir && r.endsWith('.png') && isFile(r)) renders.push(r);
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

      if (renderer && renders.length === views.reduce((n,v)=>n+(v==='turntable'?12:1),0)) return {
        engineUsed: 'blender', renderer, device,
        glbPath: reportedGlb,
        renders,
        warnings,
        ...(starterScene ? { starterScene } : {}),
      };
    }

    warnings.push(
      `Blender did not confirm every view (${proc.error?.message ?? proc.signal ?? proc.status}); trying WebGL2. ${(proc.stderr || proc.stdout || '').slice(-240)}`,
    );
  } else if (enginePref === 'blender') {
    warnings.push('Blender was requested but not found on this machine; trying WebGL2.');
  } else if (enginePref === 'auto' && !useThree) {
    warnings.push(
      'Blender not installed. Using the local WebGL2 preview of declarative primitives.',
    );
  }

  const renders: string[] = [];
  const chromePath = findChromiumBinary();
  if (views.includes('turntable')) throw Error('Turntable rendering requires Blender. Choose a fixed view for WebGL2.');
  const build = (view:string) => useThree ? buildThreeStage(pluginRoot,spec,view,glb?.bytes) : buildWebglStage(spec,view);
  if (!useThree) warnings.push('Primitive preview with approximate lighting and one reflection bounce. No GLB import, transmission or Cycles reference.');
  else warnings.push('Three.js studio lighting uses a room environment. Inspect object reflections and transmission separately.');
  if (chromePath) {
    const cdp = new RawCdpClient({ chromePath, width: 1280, height: 720, enableWebGL:true, timeoutMs:45000 });
    try {
      await cdp.launch();
      for (const view of views) {
        await cdp.navigate('about:blank');
        await cdp.setContent(build(view));
        if (useThree && !await cdp.evaluate('globalThis.__drawing')) throw Error('Three.js mesh draw failed');
        if (!await cdp.evaluate("document.body.dataset.renderer === "+JSON.stringify(useThree?'three':'webgl2')))
          throw Error('Browser draw was not confirmed');
        const png = await cdp.screenshot({format:'png', omitBackground: Boolean(spec.transparentBackground)});
        const out = resolveDesignPath(workspaceRoot, `assets/3d/${stem}-${useThree ? 'three' : 'webgl2'}-${view}.png`);
        writeFileSync(out,png);
        renders.push(out);
      }
      return {engineUsed:useThree?'three':'webgl2', glbPath:glb?.path,renders,warnings,starterScene};
    } catch (err) {
      warnings.push('Chromium preview failed: '+String(err).slice(0,180));
    } finally {
      await cdp.close();
    }
  }
  warnings.push('No verified render. Open the saved preview files in a compatible browser.');
  const pages=views.map(view=>{
    // A dot separates the camera from the sanitized stem, so a board
    // named "lamp-front" cannot overwrite the front view of "lamp".
    const suffix = view === 'hero' ? '' : '.' + view;
    const dest = resolveDesignPath(workspaceRoot, `assets/3d/${stem}${suffix}-stage.html`);
    writeFileSync(dest,build(view),'utf8');
    return dest;
  });
  return {engineUsed:'unverified',renders:pages,warnings,starterScene};
}
