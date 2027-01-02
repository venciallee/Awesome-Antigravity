import { readingReferences, rowActionReferences, sourceStyles } from './reading-reference.js';
import { recentChecks } from './plan-history.js';
import { carryTargets,                      } from './revision-scope.js';
import { compareStudies, compareDirectionLayouts, compositionFindings,                  } from './composition.js';
import { automaticCoverage, plannedClicks, selectedPairs, compareThemes, missingActionFindings, pairedChecks,                                     } from './action-coverage.js';
import { compareRuns, readRun, unresolvedCoverage, verifiedShots, saveDraftSources, replayInputs } from './revisions.js';
import { compareFlowColors,compareRelationships,uncoveredDirections,validateJourneys,validateNavigation,                             } from './continuity.js';
import { buildIdentity,                        } from './proof.js';
import { approvedRoot, readDependency } from '../storage/build-inputs.js';
import { readDirections } from '../storage/direction.js';
import { controllerImages } from './preview-assets.js';
import { createHash, randomBytes } from 'node:crypto';
import { boardControllerScript, collectReferencedStarterScripts } from '../compiler/preview.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileStandaloneBoardPreviewHtml } from '../export/board-preview.js';
import { validatePlayback } from './playback.js';
import { scenePairs } from './game-cg.js';
                                                                   
import { inspectRun, compareFrames } from './review.js';
import { mobileReflow, previewLayout } from '../export/preview-layout.js';
import { viewportPlan,                     } from './viewport-probes.js';
import { validateChecks } from './action-probes.js';
import { MAX_INLINE_IMAGES } from './image-budget.js';
                                                                              
import { compileBoard, compileBoardSource } from '../compiler/index.js';
import { sanitizeLogicJsForClassicScript } from '../export/standalone-html.js';
import { resolveActivePacks } from '../packs/index.js';
                                                                                                               
import { isWebFocus02Applicable, runCdpProbes } from './cdp-probes.js';
                                                     
import { checkController, isPackRuleApplicableToPlatform, runStaticProbesForBoard } from './static-probes.js';
                                                                  

export { sanitizeLogicJsForClassicScript };

const PROBE_MAX_INLINE_ASSET_BYTES = 4 * 1024 * 1024; // 4 MiB local image inlining for about:blank CDP probes

// Offscreen probes render on about:blank, including the fresh documents used
// for clicks. Only literal local raster assignments can be resolved here.
// Keep the saved source, exported preview and dynamic expressions untouched.
export function inlineControllerArtForProbe(designDir        , source        )         {
  if (!source.includes('.src')) return source;
  const assignment = /^([ \t]*[\w$]+\.src\s*=\s*)(["'])(?:\.\.\/|\.\/|\.design\/)?(assets\/[\p{L}\p{N} _./-]+\.(?:png|jpe?g|webp|gif|avif))\2(?=[ \t]*;)/gmu;
  let remaining = 24 * 1024 * 1024;
  return source.replace(assignment, (match, prefix        , quote        , path        ) => {
    if (path.split('/').includes('..')) return match;
    try {
      const root = realpathSync(designDir);
      const file = realpathSync(join(root, path));
      if (!file.startsWith(join(root, 'assets') + sep) || extname(path) !== extname(file)) return match;
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > Math.min(remaining, PROBE_MAX_INLINE_ASSET_BYTES)) return match;
      remaining -= stat.size;
      return prefix + quote + 'data:' + inferProbeAssetMime(file) + ';base64,' +
        readFileSync(file).toString('base64') + quote;
    } catch {
      return match;
    }
  });
}

function inferProbeAssetMime(filePath        )         {
  switch (extname(filePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.avif':
      return 'image/avif';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Resolves chunked `data-ag-asset` attributes (>128 KiB images deferred by compileBoard)
 * plus relative `assets/`, `./assets/`, `../assets/`, `.design/assets/` paths in both
 * HTML `src=""` and CSS `url(...)` into data URIs so `about:blank` CDP probes render
 * full-resolution generated game/hero art without false `L1-IMG-BROKEN` defects.
 */
export function inlineLocalAssetsForCdpProbe(designDir        , html        )         {
  const resolveToDataUri = (rawRef        )                => {
    const trimmed = rawRef.trim();
    if (!trimmed || /^(?:data:|blob:|https?:|#|javascript:)/i.test(trimmed)) return null;
    const normalized = trimmed
      .replace(/^(?:\.design\/)+/, '')
      .replace(/^(?:\.\.\/)+/, '')
      .replace(/^\.\//, '');
    if (!/^assets\//.test(normalized)) return null;
    const abs = resolve(designDir, normalized);
    if (!abs.startsWith(resolve(designDir))) return null;
    try {
      if (!existsSync(abs)) return null;
      const st = statSync(abs);
      if (!st.isFile() || st.size > PROBE_MAX_INLINE_ASSET_BYTES) return null;
      const mime = inferProbeAssetMime(abs);
      const b64 = readFileSync(abs).toString('base64');
      return `data:${mime};base64,${b64}`;
    } catch {
      return null;
    }
  };

  let out = html.replace(
    /(<(?:img|source|video|audio)\b[^>]*?)\bsrc\s*=\s*(["'])\2([^>]*?)\bdata-ag-asset\s*=\s*(["'])([^"']+)\4/gi,
    (full, pre        , q        , mid        , _q2        , relPath        ) => {
      const uri = resolveToDataUri(relPath);
      if (!uri) return full;
      return `${pre}src=${q}${uri}${q}${mid}data-ag-asset=${q}${relPath}${q}`;
    },
  );

  out = out.replace(
    /(<(?:img|source|video|audio)\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
    (full, pre        , q        , ref        ) => {
      const uri = resolveToDataUri(ref);
      return uri ? `${pre}${q}${uri}${q}` : full;
    },
  );

  out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q        , ref        ) => {
    const uri = resolveToDataUri(ref);
    return uri ? `url("${uri}")` : full;
  });

  return out;
}

/**
 * Filter workspace active Design Packs for a specific board platform so platform-specific
 * packs (iOS / Android / MiniProgram) never false-positive on boards of other platforms
 * while aesthetic packs and web/universal WCAG packs continue applying cleanly.
 */
export function filterPackIdsForBoardPlatform(
  packIds                   ,
  platform               ,
)           {
  const p = String(platform).toLowerCase();
  return packIds.filter((rawId) => {
    const id = rawId.trim().toLowerCase();
    if (/^apple-ios(?:@|-|$)/.test(id)) return p === 'ios';
    if (/^android(?:-m3)?(?:@|-|$)/.test(id)) return p === 'android';
    if (/^miniprogram(?:@|-|$)/.test(id)) return p === 'miniprogram';
    return true;
  });
}

                                        
                                 
                                   
                                   
                              
                                
                                     
                                
                                 
                                                  
                                            
                               
                                 
                                  
                               
                                                                         
                              
 

                                     
                      
                                        
                           
                         
                           
                            
                                                              
 

// Keep the main list in severity order. Surface only a bounded number of
// frame observations that would otherwise be lost to the response limit.
export function reviewHighlights(findings                               ) {
  const pick = (id        , limit        ) => {
    const matches = findings.filter(f => f.id === id);
    const byBoard = new Map                            ();
    for (const finding of matches) {
      if (!byBoard.has(finding.boardId)) byBoard.set(finding.boardId, finding);
    }
    const selected = new Set(byBoard.values());
    return [...selected, ...matches.filter(f => !selected.has(f))].slice(0, limit);
  };
  return [
    ...pick('STATE-HIDDEN-TEXT',1),
    ...pick('STATE-LABEL-WRAP',2),
    ...pick('STATE-ROW-OVERLAP',2),
    ...pick('SYSTEM-EMPHASIS',4),
    ...pick('ROW-STATE-CHANGE',4),
  ];
}

                                       
                                                      
                                         
                                                    
                                                                                                                     
                                 
                                                      
                                          
                                                
                                                                    
                                                                
                                                       
                        
                                
                                        
                                              
                                       
                              
                                     
                                                           
                                                                           
                           
                           
                           
                           
                                          
                                                  
 

function defaultPluginRoot()         {
  const here = dirname(fileURLToPath(import.meta.url));
  // runtime/src/eval -> plugin root is ../../..
  return resolve(here, '..', '..', '..');
}

function atomicWriteJson(targetPath        , data         )       {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, targetPath);
}

function extractTokenValues(tokensJsonPath        )              {
  const values = new Set        ();
  if (!existsSync(tokensJsonPath)) return values;
  try {
    const raw = JSON.parse(readFileSync(tokensJsonPath, 'utf8'))           ;
    const visit = (node         )       => {
      if (!node || typeof node !== 'object') return;
      const obj = node                           ;
      if (typeof obj['$value'] === 'string') {
        values.add(obj['$value'].trim().toLowerCase());
      }
      for (const [k, v] of Object.entries(obj)) {
        if (k.startsWith('$')) continue;
        visit(v);
      }
    };
    visit(raw);
  } catch {
    // Ignore malformed tokens.json
  }
  return values;
}

function validate3dSceneBoard(board            , rawJson        , designDir        )                {
  const findings                = [];
  let parsed                         ;
  try {
    parsed = JSON.parse(rawJson)                           ;
  } catch (err) {
    findings.push({
      id: 'L1-3D-SCENE-JSON',
      severity: 'P0',
      boardId: board.id,
      layer: 0,
      category: '3d',
      message: `Invalid 3D scene JSON: ${err instanceof Error ? err.message : String(err)}`,
      fixHint: 'Fix JSON syntax in .design/boards/<id>.scene.json.',
    });
    return findings;
  }

  // Verify no external CDN URLs inside scene.json
  if (/https?:\/\//i.test(rawJson)) {
    findings.push({
      id: 'L1-CSP-EXT',
      severity: 'P0',
      boardId: board.id,
      layer: 0,
      category: 'csp',
      message: 'External HTTP(S) asset URL found in 3D .scene.json (blocked by MCP App default-src none).',
      fixHint: 'Store .glb / texture assets locally under .design/assets/3d/ and reference relative paths.',
    });
  }

  const glbRel = parsed['glb'] ?? parsed['modelPath'];
  if (typeof glbRel === 'string' && glbRel.trim()) {
    const resolvedGlb = resolve(designDir, glbRel);
    if (!existsSync(resolvedGlb)) {
      findings.push({
        id: 'L1-3D-GLB-MISSING',
        severity: 'P1',
        boardId: board.id,
        layer: 0,
        category: '3d',
        message: `Referenced 3D asset '${glbRel}' does not exist under .design/.`,
        fixHint: 'Run design_render_3d or embed procedural primitives in .scene.json.',
      });
    }
  }

  return findings;
}

                                
                                
                             
                                 
                                                 
 

function loadProbeWorkspace(designDir        )                              {
  const canvasPath = join(designDir, 'canvas.json');
  const projectPath = join(designDir, 'project.json');
  const boardsDir = join(designDir, 'boards');

  if (!existsSync(canvasPath) && !existsSync(projectPath)) {
    return null;
  }

  const boardMap = new Map                    ();
  const edgeMap = new Map                  ();
  const boardStatuses                         = {};
  let activePacks           = [];

  if (existsSync(canvasPath)) {
    const manifest = JSON.parse(readFileSync(canvasPath, 'utf8'))                  ;
    activePacks = manifest.activePacks ?? [];
    for (const board of Object.values(manifest.boards ?? {})) {
      boardMap.set(board.id, board);
      const status = (board                                      )['status'];
      if (typeof status === 'string') boardStatuses[board.id] = status;
    }
    for (const edge of Object.values(manifest.edges ?? {})) {
      edgeMap.set(edge.id, edge);
    }
  }

  if (existsSync(projectPath)) {
    try {
      const proj = JSON.parse(readFileSync(projectPath, 'utf8'))                           ;
      if (Array.isArray(proj['activePacks'])) {
        activePacks = proj['activePacks'].filter((p)              => typeof p === 'string');
      }
    } catch {
      // Ignore malformed project.json
    }
  }

  // Format v2 sharded sidecars: boards/*.meta.json + flows/*.edges.json
  if (existsSync(boardsDir)) {
    try {
      for (const entry of readdirSync(boardsDir).sort()) {
        if (!entry.endsWith('.meta.json')) continue;
        const meta = JSON.parse(readFileSync(join(boardsDir, entry), 'utf8'))                           ;
        const id = typeof meta['id'] === 'string' ? meta['id'] : entry.replace(/\.meta\.json$/, '');
        const file =
          typeof meta['file'] === 'string'
            ? meta['file']
            : `boards/${entry.replace(/\.meta\.json$/, '.html')}`;
        if (typeof meta['status'] === 'string') {
          boardStatuses[id] = meta['status'];
        }
        {
          boardMap.set(id, {
            ...(meta                       ),
            id,
            label: typeof meta['label'] === 'string' ? meta['label'] : id,
            file,
            platform: (meta['platform']                          ) ?? 'web',
            renderMode: (meta['renderMode']                            ) ?? 'shadow-static',
            x: typeof meta['x'] === 'number' ? meta['x'] : 0,
            y: typeof meta['y'] === 'number' ? meta['y'] : 0,
            w: typeof meta['w'] === 'number' ? meta['w'] : 1280,
            h: typeof meta['h'] === 'number' ? meta['h'] : 720,
            contentHash: typeof meta['contentHash'] === 'string' ? meta['contentHash'] : '',
          });
        }
      }
    } catch {
      // Ignore sidecar read error
    }
  }

  const flowsDir = join(designDir, 'flows');
  if (existsSync(flowsDir)) {
    try {
      for (const entry of readdirSync(flowsDir).sort()) {
        if (!entry.endsWith('.edges.json')) continue;
        const parsed = JSON.parse(readFileSync(join(flowsDir, entry), 'utf8'))           ;
        const list = Array.isArray(parsed)
          ? (parsed              )
          : parsed && typeof parsed === 'object' && Array.isArray((parsed                           )['edges'])
            ? ((parsed                           )['edges']              )
            : parsed && typeof parsed === 'object' && (parsed                           ).edges
              ? Object.values((parsed                                    ).edges) : [];
        for (const edge of list) {
          if (edge && typeof edge.id === 'string') edgeMap.set(edge.id, edge);
        }
      }
    } catch {
      // Ignore flows read error
    }
  }

  return {
    boards: Array.from(boardMap.values()),
    edges: Array.from(edgeMap.values()),
    activePacks,
    boardStatuses,
  };
}

function isExcludedByDefault(board            , status         )          {
  const normFile = board.file.replace(/\\/g, '/').replace(/^\.\//, '');
  if (board.zone==='exploration'||board.zone==='archive') return true;
  if (normFile.startsWith('archive/') || normFile.startsWith('explorations/')) return true;
  if (status === 'archived' || status === 'deprecated') return true;
  return false;
}

export async function runDesignProbe(
  workspaceRoot        ,
  opts                        ,
)                                {
  if (opts?.layers !== undefined && (!Array.isArray(opts.layers) || !opts.layers.every(n => n===1 || n===3)))
    throw Error('Unsupported probe layer. Use [1,3] for the complete probe, [1] for static checks or [3] for interactions.');
  const designDir = join(workspaceRoot, '.design');
  const evalRoot = join(designDir, '.eval');
  const runId = `run-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const runDir = join(evalRoot, runId);
  mkdirSync(runDir, { recursive: true });

  const baseline=opts?.baselineRunId?readRun(workspaceRoot,opts.baselineRunId):undefined;
  if(opts?.repeatBaseline){
    if(!baseline)throw Error('Supply baselineRunId for an exact replay.');
    if([opts.boardIds,opts.layers,opts.journeys,opts.interactionChecks,opts.playbackChecks,opts.activePacks,opts.evidenceProfile,opts.themePairs].some(v=>v!==undefined))
      throw Error('Repeat the saved plan without overrides, or supply your own plan without repeatBaseline.');
    opts={...opts,...replayInputs(baseline)};
  }
  const loaded = loadProbeWorkspace(designDir);
  if (!loaded) {
    const emptyReportPath = join(runDir, 'report.json');
    const summary = 'No .design/canvas.json or .design/project.json found in workspace.';
    atomicWriteJson(emptyReportPath, { runId, passed: false, summary, findings: [] });
    return {
      reportPath: emptyReportPath,
      passed: false,
      p0Count: 1,
      p1Count: 0,
      summary,
      findings: [
        {
          id: 'L0-NO-MANIFEST',
          severity: 'P0',
          boardId: '_workspace',
          message: summary,
          fixHint: 'Create a board with design_upsert_board or initialize .design/ first.',
        },
      ],
    };
  }

  const explicitBoardIds = opts?.boardIds && opts.boardIds.length > 0 ? new Set(opts.boardIds) : null;
  const targetBoards = explicitBoardIds
    ? loaded.boards.filter((b) => explicitBoardIds.has(b.id))
    : loaded.boards.filter((b) => !isExcludedByDefault(b, loaded.boardStatuses[b.id]));

  const requested = opts?.interactionChecks === undefined ? [] : opts.interactionChecks;
  const themePairs=selectedPairs(opts?.themePairs??[],targetBoards);
  const inspectThemes=new Set(themePairs.flatMap(p=>[p.light,p.dark]));
  const htmlIds = new Set(targetBoards.filter(b => b.renderMode !== 'webgl-3d' && !b.file.endsWith('.scene.json')).map(b => b.id));
  validateChecks(requested,htmlIds);
  const checks=pairedChecks(themePairs,requested,targetBoards.filter(b=>htmlIds.has(b.id)));
  validateChecks(checks, htmlIds);
  const journeys=opts?.journeys??[];
  validateJourneys(journeys,htmlIds);
  const groups=readDirections(workspaceRoot).items;
  const boardIds=targetBoards.map(b=>b.id);
  const build=buildIdentity(workspaceRoot,boardIds);
  const checkpoint=opts?.saveDraft?saveDraftSources(workspaceRoot,targetBoards,runId):undefined;
  const geometry=Object.fromEntries(targetBoards.map(b=>[b.id,[b.platform,b.w,b.h,b.frameChrome].join('/')]))
  const playbackChecks = opts?.playbackChecks === undefined ? [] : opts.playbackChecks;
  validatePlayback(playbackChecks, htmlIds);
  const packIds = opts?.activePacks ?? loaded.activePacks;
  const pluginRoot = opts?.pluginRoot ?? defaultPluginRoot();
  const resolvedPacks = resolveActivePacks(pluginRoot, workspaceRoot, packIds);
  const packRules = resolvedPacks.mergedRules                         ;

  const tokensCssPath = join(designDir, 'tokens.css');
  const tokensCss = existsSync(tokensCssPath) ? readFileSync(tokensCssPath, 'utf8') : '';
  const tokenValues = extractTokenValues(join(designDir, 'tokens.json'));

  const tweaksPath = join(designDir, 'tweaks.json');
  let tweaks                      = null;
  if (existsSync(tweaksPath)) {
    try {
      tweaks = JSON.parse(readFileSync(tweaksPath, 'utf8'))                ;
    } catch {
      tweaks = null;
    }
  }

  const ueSpecPath = join(designDir, 'ue-spec.json');
  let ueSpec                    = null;
  if (existsSync(ueSpecPath)) {
    try {
      ueSpec = JSON.parse(readFileSync(ueSpecPath, 'utf8'))              ;
    } catch {
      ueSpec = null;
    }
  }

  const allFindings                = [];
  const htmlBoardsForCdp                  = [];
  const controllerAssets = new Map                                             ();
  const perBoardMetrics                          = {};
  const perPlatformPackCache = new Map 
           
                                                
   ();

  const getScopedPacksForBoard = (platform               )                                               => {
    const cached = perPlatformPackCache.get(platform);
    if (cached) return cached;
    const scopedIds = filterPackIdsForBoardPlatform(packIds, platform);
    const scopedResolved = resolveActivePacks(pluginRoot, workspaceRoot, scopedIds);
    const rules = (scopedResolved.mergedRules                         ).filter(
      (r) =>
        isPackRuleApplicableToPlatform(r, platform) &&
        (r.id !== 'WEB-FOCUS-02' || isWebFocus02Applicable(platform)),
    );
    const entry = { rules, mergedPackCss: scopedResolved.mergedTokensCss };
    perPlatformPackCache.set(platform, entry);
    return entry;
  };

  for (const board of targetBoards) {
    const root = approvedRoot(workspaceRoot, board);
    const inputDir = join(root, '.design');
    const boardPath = resolve(inputDir, board.file);
    const snapshot = (rel        ) => JSON.parse(readDependency(root,rel)?.toString() ?? 'null');
    const pinned = root === workspaceRoot ? undefined : {
      tokensCss: readDependency(root,'tokens.css')?.toString() ?? '',
      tweaks: snapshot('tweaks.json')                       ,
      spec: snapshot('ue-spec.json')                     ,
    };
    if (!existsSync(boardPath)) {
      allFindings.push({
        id: 'L0-BOARD-MISSING',
        severity: 'P0',
        boardId: board.id,
        layer: 0,
        category: 'storage',
        message: `Board file '${board.file}' is missing on disk.`,
        fixHint: 'Recreate the board file or remove the stale board entry from canvas.json.',
      });
      continue;
    }

    const rawContent = readFileSync(boardPath, 'utf8');
    if (board.renderMode === 'webgl-3d' || board.file.endsWith('.scene.json')) {
      allFindings.push(...validate3dSceneBoard(board, rawContent, designDir));
      continue;
    }

    // U5 Invariant: Route board HTML through compileBoard() so <ag-part> partials & <ag-icon> SVGs
    // (and scoped instId::childId data-ue-id anchors) are expanded prior to static & CDP probes.
    let starterTag = '';
    let logic = '';
    let controllerTag = '';
    let compiledHtml = rawContent;
    let surfaceHtml = rawContent;
    let hasController = Boolean('logicFile' in board && board.logicFile);
    try {
      let compiled;
      try {
        compiled = compileBoard(workspaceRoot, board.id, { bypassCache: true });
      } catch {
        compiled = compileBoardSource(rawContent, {
          boardId: board.id,
          renderMode: board.renderMode,
          workspaceRoot,
          boardRelFile: board.file,
        });
      }
      // Exclude Layer 1 workspace tokensCss from inline board styleBlock because both
      // runStaticProbesForBoard and runCdpProbes already receive tokensCss separately.
      const boardCss = compiled.layers
        ? [compiled.layers.componentsCss, compiled.layers.boardCss].filter(Boolean).join('\n\n')
        : compiled.css;
      const styleBlock = boardCss.trim() ? `<style>\n${boardCss}\n</style>\n` : '';
      surfaceHtml = compiled.html;
      compiledHtml = styleBlock + compiled.html;
      logic = compiled.js;
      controllerTag = boardControllerScript(logic);
      const starterJs = collectReferencedStarterScripts(pluginRoot, compiled.html);
      starterTag = starterJs ? '<script>' + starterJs + '</script>' : '';
      hasController ||= Boolean(controllerTag);
    } catch {
      compiledHtml = rawContent;
    }

    const pack = pinned && snapshot('approved-pack.json');
    const scopedPacks = pack ? {
      mergedPackCss: pack.css          ,
      rules: (pack.rules              ).filter(r => isPackRuleApplicableToPlatform(r, board.platform)),
    } : getScopedPacksForBoard(board.platform);

    const staticRes = runStaticProbesForBoard({
      board,
      html: compiledHtml + controllerTag,
      rawSource: rawContent,
      tokensCss: pinned?.tokensCss ?? tokensCss,
      tokenValues: pinned ? extractTokenValues(join(inputDir,'tokens.json')) : tokenValues,
      activeRules: scopedPacks.rules,
      ueSpec: pinned ? pinned.spec : ueSpec,
    });
    const controllerIssues = checkController(board.id, logic, surfaceHtml);
    allFindings.push(...staticRes.findings, ...controllerIssues);
    perBoardMetrics[board.id] = staticRes.metrics;
    const boardChecks = checks.filter(c => c.boardId === board.id);
    const narrowWeb = !!boardChecks[0]?.narrowReplay && board.platform === 'web' &&
      !previewLayout(board, surfaceHtml).fit;
    const reflow = mobileReflow(board, surfaceHtml) || narrowWeb;
    if (boardChecks[0]?.narrowReplay && !reflow)
      throw Error('narrowReplay requires a reflowing iOS, Android or web board: ' + board.id);
    const timeline = playbackChecks.filter(step => step.boardId === board.id);
    const testClicks = timeline.length > 0 || boardChecks.length > 0 || (inspectThemes.has(board.id) && opts?.evidenceProfile !== undefined && opts.evidenceProfile!=='draft') ||
      (hasController && (board.platform === 'game' || board.platform === 'motion' || compiledHtml.includes('<canvas'))) ||
      (hasController && /\bdata-action\s*=|<button\b|\brole=["'](?:button|radio|tab)["']/i.test(compiledHtml));
    controllerAssets.set(board.id, controllerImages(inputDir, logic));
    htmlBoardsForCdp.push({
      priorAutomatic:new Set(baseline?.automaticTargets?.filter(t=>t.boardId===board.id).map(t=>t.click)),
      mobileReflow:reflow,
      longForm:(board.platform==='web'||board.platform==='doc') && board.h>=2*844 && !previewLayout(board,surfaceHtml).fit,
      ...(testClicks ? { checks: boardChecks, playbackChecks: timeline } : {}),
      preview: () => compileStandaloneBoardPreviewHtml(workspaceRoot, board.id, {
        pluginRoot,
        transformController: js => inlineControllerArtForProbe(inputDir, js),
      }).html,
      board,
      pinned,
      html: inlineLocalAssetsForCdpProbe(inputDir, compiledHtml) + starterTag + controllerTag,
      activeRules: scopedPacks.rules,
      mergedPackCss: scopedPacks.mergedPackCss,
    });
  }

  const layers = opts?.layers ?? [1, 3];
  const staticOnlyRequested = !layers.includes(3);
  const edges             = loaded.edges;
  const pictureBoardIds = opts?.pictures
    ? [...(explicitBoardIds ?? targetBoards.map(b => b.id))]
        .filter(id => htmlBoardsForCdp.some(item => item.board.id === id)).slice(0, MAX_INLINE_IMAGES)
    : [];
  allFindings.push(...validateNavigation(htmlBoardsForCdp,edges,new Set(loaded.boards.map(b=>b.id))));
  const cdpRes                                           =
    htmlBoardsForCdp.length > 0 && !staticOnlyRequested
      ? await runCdpProbes({
          signal: opts?.signal,
          reflowStudy: opts?.reflowStudy,
          boards: htmlBoardsForCdp,
          liveRoles: new Map(htmlBoardsForCdp.map(({board}) => [board.id,
            [...new Set(groups.filter(g => !g.boardIds.length || g.boardIds.includes(board.id)).flatMap(g=>g.roles))],
          ])),
          journeys,collectRoles:groups.length>0 || (edges.length>0 && htmlBoardsForCdp.some(b=>b.html.includes('data-design-role'))),
          inspectThemes,
          edges,
          tokensCss,
          mergedPackCss: resolvedPacks.mergedTokensCss,
          tweaks,
          ueSpec,
          activeRules: packRules,
          layers,
          outputDir: runDir,
          snapshotsDir: join(workspaceRoot, '.design', 'snapshots'),
          pictureBoardIds,
        }, controllerAssets)
      : {
          chromiumAvailable: false,
          degradedReason: staticOnlyRequested ? undefined : 'no-html-boards',
          findings: [],
          screenshots: {},
          durationMs: 0,
        };

  opts?.signal?.throwIfAborted();
  allFindings.push(...cdpRes.findings);
  const referenceStyles=sourceStyles(workspaceRoot);
  const readingReview=readingReferences(workspaceRoot,loaded.boards,groups,cdpRes.observed,referenceStyles);
  const rowActionReview=rowActionReferences(loaded.boards,groups,referenceStyles,cdpRes.compositions);
  const compositions=Object.fromEntries(cdpRes.compositions??[]);
  allFindings.push(...compositionFindings(targetBoards,cdpRes.compositions??new Map(),baseline?.compositions));
  const layoutReview=compareDirectionLayouts(groups,targetBoards,cdpRes.compositions??new Map());
  allFindings.push(...layoutReview.findings);
  if (cdpRes.frames) allFindings.push(...uncoveredDirections(groups, loaded.boards, targetBoards, cdpRes.frames));
  const relations=compareRelationships(groups,cdpRes.frames??new Map(),htmlBoardsForCdp,
    [...(cdpRes.interactions??[]), ...(cdpRes.playback??[])]);
  allFindings.push(...relations.findings);
  if(cdpRes.frames)allFindings.push(...compareFlowColors(cdpRes.frames,htmlBoardsForCdp,edges));
  for(const {light,dark} of themePairs){
    if(cdpRes.screenshots[light]&&cdpRes.screenshots[dark]&&readFileSync(cdpRes.screenshots[light] ).equals(readFileSync(cdpRes.screenshots[dark] ))){
      allFindings.push({boardId:light,id:'THEME-IDENTICAL-01',severity:'P1',layer:3,category:'continuity',message:'Both theme variants render identically: '+light+' / '+dark,fixHint:'Check the CSS color roles on the two outer surfaces.'});
    }
  }
  const routes=cdpRes.routes??[];
  for (const failure of routes.filter(r=>!r.passed))allFindings.push({boardId:failure.from,ueId:failure.click,id:'FLOW-DESTINATION-01',layer:3,severity:'P0',message:failure.reason+' → '+failure.to});
  const viewports = cdpRes.viewports ?? [];
  const interactions = cdpRes.interactions ?? [];
  const playback = cdpRes.playback ?? [];
  for (const step of playbackChecks) {
    const ref = step.scene?.conceptBoardId;
    if (!ref) continue;
    if (!cdpRes.screenshots[ref]) {
      allFindings.push({id:'CG-CONCEPT-MISSING',severity:'P0',layer:3,category:'assets',boardId:step.boardId,
        message:'Missing captured concept image on the requested reference board: '+ref});
    }
  }
  const themes=compareThemes(themePairs,cdpRes.surfaces??new Map());
  allFindings.push(...themes.findings);
  const profile=opts?.evidenceProfile??'draft';
  const planHash=createHash('sha256').update(JSON.stringify([checks,journeys,playbackChecks,packIds,layers,profile,...(themePairs.length?[themePairs]:[])])).digest('hex');
  const carried = baseline ? undefined : unresolvedCoverage(workspaceRoot, build, planHash, boardIds);
  const {summary:actionCoverage,targets:automaticTargets}=automaticCoverage(baseline??carried,interactions);
  allFindings.push(...missingActionFindings(actionCoverage.lost));
  const identities = new Map(targetBoards.map(b => [b.id, b.uid]));
  // A changed assertion is a separate test. Keep its result, but report the
  // earlier task and any controls now unaccounted for, even after an unrelated run.
  const history = !baseline && !carried && checks.length && cdpRes.chromiumAvailable && !staticOnlyRequested
    ? recentChecks(workspaceRoot, boardIds, boardIds, build, { boards: identities, checks, steps: interactions })
    : undefined;
  const scopeDifferences = history?.plans.flatMap(p => p.difference ?? []) ?? [];
  const omissions = scopeDifferences.filter(s => s.missing.length);
  const scrollChange = scopeDifferences.find(s=>s.changed.some(c=>c.nowAllowsScroll));
  const scope = scopeDifferences.length ? {scopeDifferences} : {};
  for (const id of new Set(playbackChecks.map(step => step.boardId))) {
    if (playback.filter(s => s.boardId === id).length !== playbackChecks.filter(s => s.boardId === id).length) {
      allFindings.push({
        id: 'PLAYBACK-UNVERIFIED', severity: 'P0', boardId: id, layer: 3, category: 'interaction',
        message: 'Incomplete frame checks. Run layer 3 with Chrome and inspect the preview.',
      });
    }
  }
  if (!cdpRes.chromiumAvailable) {
    for (const item of htmlBoardsForCdp) {
      if (!staticOnlyRequested) {
        allFindings.push({
          id: 'VIEWPORT-UNVERIFIED', severity: cdpRes.degradedReason === 'no-chromium' ? 'P2' : 'P1',
          boardId: item.board.id, layer: 3, category: 'layout',
          message: 'No multi-viewport evidence. Run design_probe with a working Chrome or Chromium.',
        });
      }
      if (!item.checks) continue;
      allFindings.push({
        id: 'ACTION-UNVERIFIED', severity: 'P0', boardId: item.board.id, layer: 3, category: 'interaction',
        message: 'Preview behavior was not verified. Run design_probe with layer 3 and Chrome or Chromium.',
      });
    }
  }

  for (const id of explicitBoardIds ?? []) {
    if (!targetBoards.some(b => b.id === id)) {
      allFindings.push({
        id: 'L0-BOARD-MISSING', severity: 'P0', boardId: id, layer: 0, category: 'storage',
        message: 'Requested board ID is missing from the manifest.',
      });
    }
  }
  const webFocus02ClearedSet = new Set(cdpRes.webFocus02ClearedBoardIds ?? []);

  // Deduplicate findings by (id + boardId + ueId), dropping WEB-FOCUS-02 when CDP confirmed no top-anchored sticky/fixed header
  const dedup = new Map                     ();
  for (const f of allFindings) {
    if (f.id === 'WEB-FOCUS-02' && webFocus02ClearedSet.has(f.boardId)) continue;
    const key = `${f.id}::${f.boardId}::${f.ueId ?? ''}`;
    // Keep distinct palette observations and frame-specific row changes.
    const identity = f.id === 'SYSTEM-PALETTE-01' || f.id === 'ROW-STATE-CHANGE'
      ? key + '::' + f.message : key;
    const previous = dedup.get(identity);
    if (!previous) dedup.set(identity, f);
    else if (f.textScaleCapture) {
      // Preserve both a static warning and the actual failed rendering.
      const strongest = previous.severity < f.severity ? previous : f;
      dedup.set(identity, {...strongest, message: previous.message+' '+f.message, textScaleCapture:f.textScaleCapture});
    }
  }
  const uniqueFindings = Array.from(dedup.values());

  const p0Count = uniqueFindings.filter((f) => f.severity === 'P0').length;
  const p1Count = uniqueFindings.filter((f) => f.severity === 'P1').length;
  const p2Count = uniqueFindings.filter((f) => f.severity === 'P2').length;
  const passed = p0Count === 0 && p1Count === 0;

  const priority = { P0: 0, P1: 1, P2: 2 };
  uniqueFindings.sort((a, b) => priority[a.severity] - priority[b.severity]);
  const findingTotals                         = Object.create(null);
  for (const finding of uniqueFindings) findingTotals[finding.id] = (findingTotals[finding.id] ?? 0) + 1;
  const compactFindings                       = uniqueFindings.slice(0, 40).map((f) => ({
    id: f.id,
    severity: f.severity,
    boardId: f.boardId,
    ...(f.ueId ? { ueId: f.ueId } : {}),
    message: f.message,
    ...(f.fixHint ? { fixHint: f.fixHint } : {}),
    ...(f.textScaleCapture ? {textScaleCapture:f.textScaleCapture} : {}),
  }));

  const modeTag = cdpRes.chromiumAvailable
    ? `CDP(${cdpRes.durationMs}ms)`
    : staticOnlyRequested
      ? 'static-only'
      : `static-only(${cdpRes.degradedReason ?? 'degraded'})`;
  const planned = plannedClicks(checks);
  const scripted = interactions.filter(i => i.mode === 'journey');
  const automatic = interactions.filter(i => i.mode === 'auto');
  const limitedClicks = interactions.filter(s => s.effect === 'feedback-only' || s.effect === 'control-only').length;
  const verifiedReturns = interactions.filter(s => s.effect === 'round-trip').length;
  const summary = `${passed ? 'PASS' : 'FAIL'} [${modeTag}] — ${targetBoards.length} board(s): ${p0Count} P0, ${p1Count} P1, ${p2Count} P2.` +
    (viewports.length ? ` Viewports: ${viewports.filter(v => v.passed).length}/${viewports.length} passed.` : ' No preview viewports verified.') +
    (planned ? ` Planned clicks: ${scripted.filter(i => i.passed).length}/${planned} passed.` : '') +
    (automatic.length ? ` Automatic clicks: ${automatic.filter(i => i.passed).length}/${automatic.length} passed.` : '') +
    (!interactions.length ? ' No clicks verified.' : '') +
    (limitedClicks ? ` Limited to feedback or a control change: ${limitedClicks}.` : '') +
    (verifiedReturns ? ` Verified detail round trips: ${verifiedReturns}.` : '') +
    (baseline ? ` Baseline: ${actionCoverage.retained}/${actionCoverage.expected} automatic targets retained, ${actionCoverage.added} new.` : '') +
    (scopeDifferences.length ? ' Earlier checks for the same actions differ. Compare the original plan before claiming a repair.' : '') +
    (carried ? ' Prior coverage retained from ' + carried.runId + ' for the same build and plan.' : '') +
    (playbackChecks.length ? ` Playback: ${playback.filter(s => s.passed).length}/${playbackChecks.length}.` : '');

  const relToWs = (p        )         => relative(workspaceRoot, p).replace(/\\/g, '/');
  const relScreenshots                         = {};
  for (const [k, v] of Object.entries(cdpRes.screenshots)) {
    relScreenshots[k] = relToWs(v);
  }

  const pictures                         = cdpRes.pictures ?? {};
  const renders = pictureBoardIds.flatMap(id => pictures[id] ? [{ boardId: id, path: relToWs(pictures[id]) }] : []);

  const reportPath = join(runDir, 'report.json');
  // Bind each shot to the input actually sent to the browser, not just the raw board fragment.
  const shots                         = cdpRes.screenshots;
  const evidence = Object.fromEntries(htmlBoardsForCdp.map(({ board, html, mergedPackCss, pinned }) => {
    const png = shots[board.id];
    const rasterDigests = Array.from(controllerAssets.get(board.id) ?? [], ([path, image]) => [path, image.digest]);
    const input = JSON.stringify([board.w, board.h, board.platform, pinned?.tokensCss ?? tokensCss, mergedPackCss, pinned ? pinned.tweaks : tweaks, html, rasterDigests]);
    return [board.id, {
      inputSha256: createHash('sha256').update(input).digest('hex'),
      screenshotSha256: png ? createHash('sha256').update(readFileSync(png)).digest('hex') : null,
    }];
  }));
  const missing=[...relations.missing,...themes.missing];
  if(buildIdentity(workspaceRoot,boardIds)!==build)missing.push('inputs changed during probe');
  if(!boardIds.length)missing.push('no boards');
  if(!cdpRes.chromiumAvailable || htmlBoardsForCdp.length!==htmlIds.size ||
    htmlBoardsForCdp.some(item=>viewportPlan(!!item.mobileReflow,item.longForm).some(plan=>
      !viewports.some(v=>v.boardId===item.board.id && v.width===plan.width && v.height===plan.height &&
        (v.textScale??1)===plan.textScale && (plan.textScale===1 || v.textSample))))) missing.push('browser views');
  for (const check of checks.filter(c => c.narrowReplay)) {
    const expected = checks.filter(c => c.boardId === check.boardId).map(c => c.click);
    for (const scale of [undefined, 1, 2]) {
      const actual = interactions.filter(s => s.mode === 'journey' && s.boardId === check.boardId && s.narrowScale === scale);
      if (actual.length !== expected.length || actual.some((s,i) => s.click !== expected[i] || !s.screenshot))
        missing.push('incomplete action replay ' + check.boardId + ' ' + (scale ? '320px @' + scale : 'authored'));
    }
  }
  if(routes.length!==journeys.reduce((n,j)=>n+j.steps.length,0))missing.push('journey steps');
  const declaredSteps=planned+journeys.reduce((n,j)=>n+j.steps.length,0)+playbackChecks.length;
  if (scripted.length !== planned) missing.push('incomplete planned clicks');
  if(profile!=='draft' && scripted.length+routes.length+playback.length===0)missing.push('no requested outcome replayed');
  if(profile==='formal'||profile==='handoff')missing.push('independent visual review');
  if(profile==='formal'&&targetBoards.some(b=>b.platform==='ios'||b.platform==='android'))missing.push('device replay');
  const proof      ={boardIds,profile,build,runId,missing,declaredSteps,
    planHash,
    autoClicks:interactions.filter(c=>c.mode==='auto').length,
    fit:viewports.filter(v=>v.mode==='fit').length,reflow:viewports.filter(v=>v.mode==='reflow').length,
    status:!passed?'failed':missing.length?'unverified':'passed',
    visual:profile==='formal'||profile==='handoff'?'required':'not-requested'};
  const pairs = scenePairs(playback, relScreenshots, evidence).filter(pair =>
    !allFindings.some(f=>f.boardId===pair.concept && f.id==='CG-CONCEPT-MISSING'));
  const comparisonData = pairs.length ? {scenePairs:pairs} : {};
  const fullReport = {
    ...comparisonData,
    proof,routes,geometry,checkpoint,actionCoverage,readingReview,rowActionReview,...scope,
    automaticTargets:carryTargets(automaticTargets, omissions),
    ...(targetBoards.every(b=>b.uid) ? {boardUids:Object.fromEntries(targetBoards.map(b=>[b.id,b.uid ]))} : {}),
    ...(carried ? {coverageFrom:carried.runId} : {}),
    themePairs,controls:Object.fromEntries(cdpRes.surfaces??[]),
    observations:Object.fromEntries(cdpRes.observations??[]),
    observed:Object.fromEntries(cdpRes.observed??[]),compositions,layoutReview:layoutReview.comparisons,
    replay:opts?.saveDraft||opts?.repeatBaseline?{interactionChecks:checks,journeys,playbackChecks,activePacks:packIds,layers,evidenceProfile:profile,themePairs}:undefined,
    evidence,
    runId,
    checkedAt: new Date().toISOString(),
    engine: {
      chromiumAvailable: cdpRes.chromiumAvailable,
      degradedReason: cdpRes.degradedReason ?? null,
      durationMs: cdpRes.durationMs,
    },
    activePacks: resolvedPacks.packs.map((p) => p.id),
    packWarnings: resolvedPacks.warnings,
    passed,
    p0Count,
    p1Count,
    p2Count,
    summary,
    viewports,
    interactions,
    playback,
    metrics: perBoardMetrics,
    screenshots: relScreenshots,
    contactSheetPath: cdpRes.contactSheetPath ? relToWs(cdpRes.contactSheetPath) : null,
    findings: uniqueFindings,
  };
  const packet=inspectRun(workspaceRoot,fullReport);
  proof.reviewHash=packet.digest;
  let frames                                           ;
  if (baseline) {
    try {
      frames=compareFrames(workspaceRoot,baseline.proof.runId,fullReport,packet);
    } catch (err) {
      frames={pairs:[],missing:[err instanceof Error ? err.message : 'unavailable review evidence']};
    }
  }
  const comparison=baseline?compareRuns(workspaceRoot,baseline,fullReport,frames):undefined;
  if(comparison && (comparison.status==='incomparable'||comparison.status==='regressed')){
    // A locally clean subset cannot certify the revision against the requested baseline.
    proof.missing.push('baseline comparison '+comparison.status);
    proof.status=comparison.status==='regressed'||proof.status==='failed'?'failed':'unverified';
    fullReport.passed=false;
    fullReport.summary=(passed?'UNVERIFIED revision. Current checks: ':'')+summary+' Revision: '+comparison.status+'.';
  }
  if (omissions.length || scrollChange) {
    if (omissions.length) proof.missing.push('prior controls unverified for the same task');
    if (scrollChange) proof.missing.push('previously required in-view outcomes now allow scrolling');
    if (proof.status === 'passed') proof.status='unverified';
    fullReport.passed=false;
    fullReport.summary=(passed?'UNVERIFIED revision. Current checks: ':'')+summary+
      (omissions.length?' Missing prior controls.':'')+
      (scrollChange?' Some outcomes now allow scrolling. Immediate visibility is unverified.':'')+
      ' Replay '+(scrollChange ?? omissions[0] ).runId+' or document the scope change.';
  }
  const review={images:packet.images.length,batches:packet.batches,digest:packet.digest,gaps:packet.gaps};
  if(packet.gaps.some(g=>g!=='No explicit journey') && cdpRes.chromiumAvailable && !staticOnlyRequested){
    proof.missing.push('incomplete review evidence');
    if(proof.status==='passed')proof.status='unverified';
  }
  const images=verifiedShots(workspaceRoot,fullReport);
  const studies=compareStudies(targetBoards,cdpRes.compositions??new Map(),images);
  const studyData=studies.length ? {studies} : {};
  atomicWriteJson(reportPath, {...fullReport,comparison,review,...studyData});
  atomicWriteJson(join(evalRoot, 'latest.json'), {...fullReport,comparison,review,...studyData});

  return {
    proof,routes,comparison,images,...comparisonData,...studyData,review:{...review,highlights:reviewHighlights(uniqueFindings)},
    compositions,readingReview,rowActionReview,actionCoverage,...scope,savedDrafts:Object.keys(checkpoint??{}),
    reportPath,
    ...(cdpRes.contactSheetPath ? { contactSheetPath: cdpRes.contactSheetPath } : {}),
    ...(renders.length ? { renders } : {}),
    passed:fullReport.passed,
    p0Count,
    p1Count,
    summary:fullReport.summary,
    viewports,
    interactions,
    playback,
    findings: compactFindings, findingTotals,
  };
}
