                                                      
import {themeDestinations} from '../storage/theme-links.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compileBoard, compileBoardSource, COMPILER_VERSION } from '../compiler/index.js';
import { findChromiumBinary, RawCdpClient } from './cdp.js';
import {
  buildPptxFromSlides,
  buildScreenshotPptx,
  CANONICAL_SLIDE_HEIGHT_PX,
  CANONICAL_SLIDE_WIDTH_PX,
  extractFallbackSlideIRFromHtml,
  extractSlideIRWithCdp,
} from './pptx-ooxml.js';
                                                                           
import { exportPrintVectorPdf } from './pdf.js';
import { buildStandaloneOfflineHtml } from './standalone-html.js';
                                                                    
import {
  buildFigmaIrJson,
  buildFigmaLayeredSvg,
  exportHandoffBundle,
  readJsonSafe,
  readSyncMap,
  writeSyncMap,
} from './handoff.js';
                                                                                    
                                                           
import { findBlenderBinary, render3dScene } from './three-blender.js';
import { loadCustomPrivacyTerms, scanAndRedactText, scanDesignPrivacy } from './privacy.js';
                                                
import {
  checkDeliverableStaleness,
  computeSourceHashes,
  createDesignRelease,
  writeExportsManifest,
} from './release.js';
import {
  exportToClaudeDesign,
  flattenAgyStartersForClaude,
  stampClaudeRoundTripHeader,
  transpileTweaksToClaudeEditMode,
} from './claude-design.js';
                                                             

                          
                   
                      
         
                     
                   
             
               
              
                       

                                      
                       
                      
                      
                            
                      
                            
 

                                     
                     
                 
                     
                                         
 

                                                    
                  
                                                            
             
             
               
                  
                 
 

                           
                      
                                                              
                                
                                    
                           
                                      
                    
                                 
                        
                                      
 

function sha256FileOrDir(targetPath        )                                    {
  if (!existsSync(targetPath)) return { sha256: '', bytes: 0 };
  const st = statSync(targetPath);
  if (st.isFile()) {
    const buf = readFileSync(targetPath);
    return { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  }
  // Directory (e.g., handoff/): hash MANIFEST.json if present
  const manifestPath = join(targetPath, 'MANIFEST.json');
  if (existsSync(manifestPath)) {
    const buf = readFileSync(manifestPath);
    return { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  }
  return { sha256: '', bytes: 0 };
}

function normalizeFlowEdge(raw                         , fallbackId        )                         {
  const fromBoard = String(raw['sourceBoardId'] ?? raw['fromBoard'] ?? '');
  if (!fromBoard) return null;
  const triggerUeId =
    typeof raw['sourceUeId'] === 'string'
      ? raw['sourceUeId']
      : typeof raw['triggerUeId'] === 'string'
        ? raw['triggerUeId']
        : undefined;
  const rawBranches = Array.isArray(raw['branches']) ? (raw['branches']                                  ) : undefined;
  const branches = rawBranches
    ?.map((b) => ({
      condition: typeof b['condition'] === 'string' ? b['condition'] : undefined,
      toBoard: String(b['targetBoardId'] ?? b['toBoard'] ?? ''),
      transition: typeof b['transition'] === 'string' ? b['transition'] : undefined,
    }))
    .filter((b) => b.toBoard.length > 0);
  const directTo = typeof raw['toBoard'] === 'string'
    ? raw['toBoard']
    : typeof raw['targetBoardId'] === 'string'
      ? raw['targetBoardId']
      : branches?.[0]?.toBoard;

  return {
    id: String(raw['id'] ?? fallbackId),
    fromBoard,
    triggerUeId,
    event: typeof raw['trigger'] === 'string' ? raw['trigger'] : typeof raw['event'] === 'string' ? raw['event'] : undefined,
    toBoard: directTo,
    transition: typeof raw['transition'] === 'string' ? raw['transition'] : branches?.[0]?.transition,
    condition: typeof raw['condition'] === 'string' ? raw['condition'] : branches?.[0]?.condition,
    branches: branches && branches.length > 0 ? branches : undefined,
  };
}

function extractLocalHeadLinks(rawHtml        )         {
  const links           = [];
  const re = /<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi;
  let m                        ;
  while ((m = re.exec(rawHtml)) !== null) {
    const href = m[1]?.trim() ?? '';
    if (href && !/^https?:\/\//i.test(href) && !href.startsWith('//')) {
      links.push(m[0]);
    }
  }
  return links.join('\n');
}

function compileBoardForExport(
  workspaceRoot        ,
  board                     ,
  warnings          ,
)                                                   {
  try {
    let compiled;
    try {
      compiled = compileBoard(workspaceRoot, board.id, { bypassCache: true });
    } catch {
      compiled = compileBoardSource(board.html, {
        boardId: board.id,
        renderMode: board.renderMode,
        workspaceRoot,
        boardRelFile: board.relFile,
      });
    }

    for (const d of compiled.diagnostics ?? []) {
      if (d.level === 'error' || d.level === 'warning') {
        warnings.push(`[${board.id}] ${d.code}: ${d.message}`);
      }
    }

    const localLinks = extractLocalHeadLinks(board.html);
    const bgMatch = /<body\b[^>]*style=["']([^"']*)["']/i.exec(board.html);
    const bodyStyleAttr = bgMatch?.[1] ? ` style="${bgMatch[1]}"` : '';
    const compiledRecord = compiled                                                 ;
    const mergedCss = [board.css?.trim(), compiledRecord.css?.trim()]
      .filter((part, idx, arr)                 => Boolean(part) && arr.indexOf(part) === idx)
      .join('\n\n');
    const mergedLogic = compiledRecord.logicJs?.trim() || board.logicJs?.trim() || undefined;

    return {
      html:
        `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8"/>\n` +
        `${localLinks ? `${localLinks}\n` : ''}` +
        `${mergedCss ? `<style>${mergedCss}</style>\n` : ''}` +
        `</head>\n<body${bodyStyleAttr}>\n${compiled.html}\n</body>\n</html>`,
      css: mergedCss || undefined,
      logicJs: mergedLogic,
    };
  } catch (err) {
    warnings.push(`[${board.id}] compileBoard fallback (${String(err)}); exporting raw HTML.`);
    return { html: board.html, css: board.css, logicJs: board.logicJs };
  }
}

/**
 * Loads both Format v1 (`canvas.json` with Record<string, BoardEntry> OR legacy Array)
 * and Format v2 sharded workspaces (`project.json` + `boards/*.meta.json` + `flows/*.edges.json`).
 * Skips `archive/` / `explorations/` and `status === 'archived'` boards unless explicitly requested in filterBoardIds.
 */
function loadDesignWorkspace(workspaceRoot        , filterBoardIds                    )                  {
  const designDir = join(workspaceRoot, '.design');
  const projectJsonPath = join(designDir, 'project.json');
  const canvasJsonPath = join(designDir, 'canvas.json');
  const manifest = existsSync(projectJsonPath)
    ? readJsonSafe(projectJsonPath)
    : readJsonSafe(canvasJsonPath);

  const tokensJson = readJsonSafe(join(designDir, 'tokens.json'));
  const tokensCssPath = join(designDir, 'tokens.css');
  const tokensCss = existsSync(tokensCssPath) ? readFileSync(tokensCssPath, 'utf8') : '';

  const projectObj = (manifest['project']                                       ) ?? {};
  const projectName = String(
    manifest['title'] ?? projectObj['name'] ?? manifest['name'] ?? 'AGY Design',
  );
  const rawPages = manifest['pages'];
  const pages                                                                  = Array.isArray(rawPages)
    ? rawPages
        .map((p, idx) => {
          if (!p || typeof p !== 'object') return null;
          const rec = p                           ;
          const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
          const name = typeof rec['name'] === 'string' ? rec['name'].trim() : id;
          if (!id) return null;
          return {
            id,
            name: name || id,
            order: typeof rec['order'] === 'number' ? rec['order'] : idx,
          };
        })
        .filter((x)                                                   => Boolean(x))
    : undefined;

  // 1. Collect Flows (v2 flows/*.edges.json + v1 canvas.json edges Record/Array or flows Array)
  const flows                    = [];
  const seenFlowIds = new Set        ();
  const graph           =[];
  const pushEdge = (raw                         , fallbackId        )       => {
    const norm = normalizeFlowEdge(raw, fallbackId);
    if (norm && !seenFlowIds.has(norm.id)) {
      seenFlowIds.add(norm.id);
      flows.push(norm);
      if (typeof raw.sourceBoardId === 'string' && Array.isArray(raw.branches))
        graph.push({...raw,id:norm.id}                       );
    }
  };

  const flowsDir = join(designDir, 'flows');
  if (existsSync(flowsDir)) {
    for (const file of readdirSync(flowsDir).filter((f) => f.endsWith('.edges.json')).sort()) {
      const parsed = readJsonSafe(join(flowsDir, file));
      const edgesField = parsed['edges'];
      const list                                 = Array.isArray(edgesField)
        ? (edgesField                                  )
        : edgesField && typeof edgesField === 'object'
          ? Object.values(edgesField                                           )
          : Array.isArray(parsed)
            ? (parsed                                             )
            : Object.values(parsed                                           );
      list.forEach((e, i) => {
        if (e && typeof e === 'object') pushEdge(e, `${file}-${i}`);
      });
    }
  }

  const rawEdges = manifest['edges'] ?? manifest['flows'];
  if (Array.isArray(rawEdges)) {
    (rawEdges                                  ).forEach((e, i) => pushEdge(e, `edge-${i}`));
  } else if (rawEdges && typeof rawEdges === 'object') {
    for (const [k, v] of Object.entries(rawEdges                                           )) {
      if (v && typeof v === 'object') pushEdge(v, k);
    }
  }

  // 2. Collect Boards (v1 Record<string, BoardEntry> | legacy Array | v2 boards/*.meta.json | fallback dir scan)
  const boardsDir = join(designDir, 'boards');
  const boardRecords = new Map                                 ();

  const rawBoards = manifest['boards'];
  if (Array.isArray(rawBoards)) {
    for (const entry of rawBoards                                  ) {
      const id = String(entry['id'] ?? '');
      if (id) boardRecords.set(id, entry);
    }
  } else if (rawBoards && typeof rawBoards === 'object') {
    for (const [k, entry] of Object.entries(rawBoards                                           )) {
      if (entry && typeof entry === 'object') {
        const id = String(entry['id'] ?? k);
        boardRecords.set(id, { ...entry, id });
      }
    }
  }

  // Merge Format v2 sidecars boards/*.meta.json (takes precedence for status/uid/codeRefs)
  if (existsSync(boardsDir)) {
    for (const file of readdirSync(boardsDir).filter((f) => f.endsWith('.meta.json')).sort()) {
      const meta = readJsonSafe(join(boardsDir, file));
      const id = String(meta['id'] ?? file.replace(/\.meta\.json$/, ''));
      if (id) {
        boardRecords.set(id, { ...(boardRecords.get(id) ?? {}), ...meta, id });
      }
    }

    // Fallback scan if manifest had zero boards
    if (boardRecords.size === 0) {
      for (const file of readdirSync(boardsDir).sort()) {
        if (!file.endsWith('.html') && !file.endsWith('.scene.json')) continue;
        const id = file.replace(/\.(?:html|scene\.json)$/, '');
        if (!boardRecords.has(id)) {
          boardRecords.set(id, { id, file: `boards/${file}` });
        }
      }
    }
  }

  const themed=themeDestinations([...boardRecords.values()]                           ,graph);
  for(const flow of flows){
    const target=themed.get(flow.id);
    if(target && flow.branches?.length===1){
      flow.toBoard=target;
      flow.branches[0] .toBoard=target;
    }
  }
  const explicitFilter = filterBoardIds && filterBoardIds.length > 0 ? new Set(filterBoardIds) : null;
  const boards                        = [];
  const retiredBoards                     = [];
  let skippedConcepts = false;

  for (const [id, entry] of boardRecords.entries()) {
    const status = String(entry['status'] ?? 'draft');
    const relFile = String(entry['file'] ?? `boards/${id}.html`);

    // Capture archived boards as retired tombstones for handoff before skipping them from active export
    if (status === 'archived') {
      retiredBoards.push({
        id,
        title: String(entry['label'] ?? entry['title'] ?? id),
        platform: String(entry['platform'] ?? 'web'),
        supersededBy: typeof entry['supersededBy'] === 'string' ? entry['supersededBy'] : undefined,
        retiredAt: typeof entry['retiredAt'] === 'string' ? entry['retiredAt'] : undefined,
        note: typeof entry['statusNote'] === 'string' ? entry['statusNote'] : undefined,
      });
    }

    if (explicitFilter && !explicitFilter.has(id)) continue;

    // Skip archived/exploration boards by default unless explicitly requested
    const isArchivedOrExploration =
      status === 'archived' || entry['zone']==='exploration' || entry['zone']==='archive' ||
      relFile.startsWith('archive/') ||
      relFile.startsWith('explorations/') ||
      Boolean(entry['hidden']);
    if (isArchivedOrExploration && !explicitFilter?.has(id)) continue;

    const fullPath = join(designDir, relFile);
    const scenePath = relFile.endsWith('.scene.json')
      ? fullPath
      : join(boardsDir, `${id}.scene.json`);
    const sceneJson = existsSync(scenePath) ? readJsonSafe(scenePath) : undefined;
    const html =
      existsSync(fullPath) && !relFile.endsWith('.scene.json')
        ? readFileSync(fullPath, 'utf8')
        : `<!DOCTYPE html><html><body><h1 data-ue-id="ue-title-${id}">${String(entry['label'] ?? entry['title'] ?? id)}</h1></body></html>`;

    // Concept images stay visible on the canvas but require explicit selection for export.
    if (!explicitFilter && id.startsWith('banana-concept-') && /<img\b[^>]*\sdata-banana-concept\s*=/i.test(html)) {
      skippedConcepts = true;
      continue;
    }

    const cssRel = typeof entry['cssFile'] === 'string' ? entry['cssFile'] : `boards/${id}.css`;
    const cssPath = join(designDir, cssRel);
    const css = existsSync(cssPath) ? readFileSync(cssPath, 'utf8') : undefined;

    const logicRel = typeof entry['logicFile'] === 'string' ? entry['logicFile'] : `logic/${id}.js`;
    const logicPath = join(designDir, logicRel);
    const logicJs = existsSync(logicPath) ? readFileSync(logicPath, 'utf8') : undefined;

    const vp = (entry['viewport']                                       ) ?? {};
    const platform = String(entry['platform'] ?? 'web');
    const widthPx = Number(entry['w'] ?? entry['width'] ?? vp['width'] ?? CANONICAL_SLIDE_WIDTH_PX);
    const heightPx = Number(entry['h'] ?? entry['height'] ?? vp['height'] ?? CANONICAL_SLIDE_HEIGHT_PX);
    const renderModeRaw = String(entry['renderMode'] ?? (sceneJson ? 'webgl-3d' : 'shadow-static'));
    const renderMode                                    =
      renderModeRaw === 'shadow-react' || renderModeRaw === 'webgl-3d' ? renderModeRaw : 'shadow-static';

    boards.push({
      id,
      uid: typeof entry['uid'] === 'string' ? entry['uid'] : undefined,
      title: String(entry['label'] ?? entry['title'] ?? id),
      platform,
      status,
      widthPx,
      heightPx,
      x: typeof entry['x'] === 'number' ? entry['x'] : undefined,
      y: typeof entry['y'] === 'number' ? entry['y'] : undefined,
      rev: typeof entry['rev'] === 'number' ? entry['rev'] : undefined,
      pageId: typeof entry['pageId'] === 'string' ? entry['pageId'] : undefined,
      safeAreaTop: Number(vp['safeAreaTop'] ?? 0),
      safeAreaBottom: Number(vp['safeAreaBottom'] ?? 0),
      html,
      css,
      logicJs,
      sceneJson,
      relFile,
      renderMode,
    });
  }

  if (skippedConcepts && boards.length === 0) {
    throw new Error('Only Banana concepts are available. Build an editable board or select concept boardIds explicitly.');
  }

  // 2.5. Load reusable UI components from `.design/components/` (`*.html` + optional `*.css`)
  const components                     = [];
  const componentsCssChunks           = [];
  const componentsDir = join(designDir, 'components');
  if (existsSync(componentsDir)) {
    const names = new Set        ();
    for (const file of readdirSync(componentsDir).sort()) {
      if (file.endsWith('.html')) names.add(file.slice(0, -5));
      else if (file.endsWith('.css')) names.add(file.slice(0, -4));
    }
    for (const name of Array.from(names).sort()) {
      const compHtmlPath = join(componentsDir, `${name}.html`);
      const compCssPath = join(componentsDir, `${name}.css`);
      const compCss = existsSync(compCssPath) ? readFileSync(compCssPath, 'utf8') : undefined;
      if (compCss?.trim()) {
        componentsCssChunks.push(`/* Component: ${name} */\n${compCss.trim()}`);
      }
      if (existsSync(compHtmlPath)) {
        components.push({
          name,
          html: readFileSync(compHtmlPath, 'utf8'),
          css: compCss,
        });
      }
    }
  }

  // 3. Load existing comments for review-bundle display
  const comments                            = [];
  const commentsFile = readJsonSafe(join(designDir, 'comments.json'));
  const threadsObj = commentsFile['threads'];
  if (threadsObj && typeof threadsObj === 'object') {
    for (const t of Object.values(threadsObj                                           )) {
      if (!t || t['resolved']) continue;
      const anchor = (t['anchor']                                       ) ?? {};
      const bid = String(anchor['boardId'] ?? '');
      if (!bid) continue;
      comments.push({
        boardId: bid,
        ueId: typeof anchor['ueId'] === 'string' ? anchor['ueId'] : undefined,
        relX: Number(t['relX'] ?? 0.5),
        relY: Number(t['relY'] ?? 0.5),
        author: 'Team',
        text: String(t['text'] ?? ''),
        createdAt: String(t['createdAt'] ?? new Date().toISOString()),
      });
    }
  }

  return {
    projectName,
    ...(pages && pages.length > 0 ? { pages } : {}),
    boards,
    retiredBoards,
    flows,
    tokensJson,
    tokensCss,
    components,
    componentsCss: componentsCssChunks.join('\n\n'),
    comments,
  };
}

/**
 * Ingests stakeholder `review-feedback.json` exported from a zero-server Review Bundle
 * into `.design/comments.json` (and Format v2 `boards/<id>.comments.json` when present).
 */
export async function importReviewFeedback(
  workspaceRoot        ,
  feedbackJsonPathOrContent        ,
)                                                              {
  const raw = existsSync(feedbackJsonPathOrContent)
    ? readFileSync(feedbackJsonPathOrContent, 'utf8')
    : feedbackJsonPathOrContent;
  const parsed = JSON.parse(raw)     
                      
                       
                    
                    
                    
                      
                    
                         
       
   ;
  const incoming = Array.isArray(parsed.comments) ? parsed.comments : [];
  const designDir = join(workspaceRoot, '.design');
  mkdirSync(designDir, { recursive: true });

  const commentsPath = join(designDir, 'comments.json');
  const existingFile = existsSync(commentsPath)
    ? (readJsonSafe(commentsPath)                                                                                               )
    : { schemaVersion: 1, rev: 1, threads: {} };
  const threads                                          = { ...(existingFile.threads ?? {}) };

  const dedupKeys = new Set        ();
  for (const t of Object.values(threads)) {
    const anchor = (t['anchor']                                       ) ?? {};
    const k = `${String(anchor['boardId'] ?? '')}::${String(anchor['ueId'] ?? '')}::${String(t['text'] ?? '').trim()}`;
    dedupKeys.add(k);
  }

  let importedCount = 0;
  const boardsUpdatedSet = new Set        ();

  for (const c of incoming) {
    const boardId = (c.boardId ?? '').trim();
    const text = (c.text ?? '').trim();
    if (!boardId || !text) continue;
    const ueId = c.ueId?.trim() || 'board-root';
    const authorPrefix = c.author && c.author !== 'Reviewer' ? `[${c.author}] ` : '';
    const storedText = `${authorPrefix}${text}`;
    const dedupKey = `${boardId}::${ueId}::${storedText}`;
    if (dedupKeys.has(dedupKey)) continue;
    dedupKeys.add(dedupKey);

    const threadId = `rev-${createHash('sha256').update(`${dedupKey}:${c.createdAt ?? ''}`).digest('hex').slice(0, 10)}`;
    const nowIso = c.createdAt ?? new Date().toISOString();

    const thread = {
      id: threadId,
      anchor: {
        boardId,
        screenLabel: boardId,
        ueId,
        astPath: `${ueId}[0]`,
        fingerprint: { tag: 'div', relRect: [0, 0, 1, 1] },
      },
      relX: typeof c.relX === 'number' ? c.relX : 0.5,
      relY: typeof c.relY === 'number' ? c.relY : 0.5,
      text: storedText,
      resolved: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      replies: [],
    };
    threads[threadId] = thread;
    importedCount++;
    boardsUpdatedSet.add(boardId);

    // If Format v2 board sidecar exists, mirror into boards/<boardId>.comments.json as well
    const metaPath = join(designDir, 'boards', `${boardId}.meta.json`);
    if (existsSync(metaPath)) {
      const sidecarCommentsPath = join(designDir, 'boards', `${boardId}.comments.json`);
      const sidecar = existsSync(sidecarCommentsPath)
        ? (readJsonSafe(sidecarCommentsPath)                                                                 )
        : { schemaVersion: 1, threads: {} };
      const mergedSidecar = {
        schemaVersion: 1,
        threads: { ...(sidecar.threads ?? {}), [threadId]: thread },
      };
      const tmp = `${sidecarCommentsPath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, `${JSON.stringify(mergedSidecar, null, 2)}\n`, 'utf8');
      renameSync(tmp, sidecarCommentsPath);
    }
  }

  if (importedCount > 0) {
    const nextComments = {
      schemaVersion: 1,
      rev: (existingFile.rev ?? 1) + 1,
      threads,
    };
    const tmp = `${commentsPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(nextComments, null, 2)}\n`, 'utf8');
    renameSync(tmp, commentsPath);
  }

  return {
    importedCount,
    boardsUpdated: Array.from(boardsUpdatedSet).sort(),
  };
}

/**
 * Unified Deterministic Format Compiler & Exporter matching the AGY Design contract.
 */
export async function exportDesign(
  workspaceRoot        ,
  opts                     ,
)                              {
  const ws = loadDesignWorkspace(workspaceRoot, opts.boardIds);
  if (ws.boards.length === 0) {
    throw new Error(`No boards found in ${join(workspaceRoot, '.design', 'boards')}`);
  }

  const warnings           = [];

  const isClaudeFormat =
    opts.format === 'claude-design' ||
    opts.format === 'claude-bundle' ||
    opts.format === 'claude-canvas-html' ||
    opts.format === 'claude-design-system';

  // 1. Pre-Export Privacy Gate (Claude cloud uploads ALWAYS default to 'block'!)
  const effectivePrivacyMode              =
    opts.privacyMode ?? (isClaudeFormat || opts.format === 'review-bundle' ? 'block' : 'warn');
  const privacyScan = await scanDesignPrivacy(workspaceRoot, {
    boardIds: ws.boards.map((b) => b.id),
    mode: effectivePrivacyMode,
  });

  const claudeBlocked = isClaudeFormat && effectivePrivacyMode === 'block' && privacyScan.findings.length > 0;
  if (!privacyScan.passed || claudeBlocked) {
    const relevant = claudeBlocked
      ? privacyScan.findings
      : privacyScan.findings.filter((f) => f.severity === 'block');
    const summary = relevant
      .slice(0, 5)
      .map((f) => `${f.ruleId} in ${f.file} (${f.snippet})`)
      .join('; ');
    const err = new Error(
      `ERR_PRIVACY_BLOCKED: Export blocked by privacy gate (${privacyScan.findings.length} finding(s)): ${summary}. Fix source or pass privacyMode: "redact".`,
    )                             ;
    err.code = 'ERR_PRIVACY_BLOCKED';
    throw err;
  }
  if (privacyScan.findings.length > 0) {
    warnings.push(
      `Privacy gate (${effectivePrivacyMode}): ${privacyScan.findings.length} finding(s), ${privacyScan.redactedCount} redacted.`,
    );
  }

  // 2. Mandatory U5 Invariant: compile every board through compileBoard() so <ag-part> and <ag-icon> expand
  const customTerms = effectivePrivacyMode === 'redact' ? loadCustomPrivacyTerms(workspaceRoot) : [];
  const compiledBoards                        = ws.boards.map((b) => {
    let { html, css, logicJs } = compileBoardForExport(workspaceRoot, b, warnings);
    if (effectivePrivacyMode === 'redact') {
      html = scanAndRedactText(html, b.relFile, customTerms, true).text;
      if (css) css = scanAndRedactText(css, `boards/${b.id}.css`, customTerms, true).text;
      if (logicJs) logicJs = scanAndRedactText(logicJs, `logic/${b.id}.js`, customTerms, true).text;
    }
    return { ...b, html, css, logicJs };
  });

  const exportsDir = join(workspaceRoot, '.design', 'exports');
  mkdirSync(exportsDir, { recursive: true });
  const sourceHashes = computeSourceHashes(workspaceRoot, { boardIds: opts.boardIds });
  const chromeAvailable = Boolean(findChromiumBinary());
  const blenderAvailable = Boolean(findBlenderBinary());

  const finalizeExport = (
    outputPath        ,
    modeUsed                     ,
    stats                                 ,
  )                     => {
    const outHash = sha256FileOrDir(outputPath);
    writeExportsManifest(workspaceRoot, {
      format: opts.format,
      outputPath,
      outputSha256: outHash.sha256,
      outputBytes: outHash.bytes,
      exportedAt: new Date().toISOString(),
      compilerVersion: COMPILER_VERSION,
      boardIds: opts.boardIds,
      engineMeta: {
        chromiumAvailable: chromeAvailable,
        blenderAvailable: blenderAvailable,
        mode: modeUsed,
      },
      privacyAudit: {
        mode: effectivePrivacyMode,
        findings: privacyScan.findings.length,
        redactions: privacyScan.redactedCount,
      },
      inputFingerprint: sourceHashes.inputFingerprint,
      sourceHashes,
    });
    return {
      outputPath,
      format: opts.format,
      warnings: Array.from(new Set(warnings)),
      stats,
    };
  };

  if (opts.format === 'pptx-editable') {
    const outPath = opts.outputPath ?? join(exportsDir, 'deck-editable.pptx');
    mkdirSync(dirname(outPath), { recursive: true });
    const chromePath = findChromiumBinary();
    const slides                  = [];
    let modeUsed                      = 'degraded';

    if (chromePath) {
      const cdp = new RawCdpClient({ chromePath, width: CANONICAL_SLIDE_WIDTH_PX, height: CANONICAL_SLIDE_HEIGHT_PX });
      try {
        await cdp.launch();
        modeUsed = 'full';
        for (const b of compiledBoards) {
          const ir = await extractSlideIRWithCdp(cdp, b.id, b.title, b.html);
          slides.push(ir);
          if (ir.warnings) warnings.push(...ir.warnings);
        }
      } catch (err) {
        modeUsed = 'degraded';
        warnings.push(`Chromium layout extraction failed (${String(err)}); fell back to static HTML PPTX parser.`);
        for (const b of compiledBoards) {
          const ir = extractFallbackSlideIRFromHtml(b.id, b.title, b.html);
          slides.push(ir);
          if (ir.warnings) warnings.push(...ir.warnings);
        }
      } finally {
        await cdp.close();
      }
    } else {
      for (const b of compiledBoards) {
        const ir = extractFallbackSlideIRFromHtml(b.id, b.title, b.html);
        slides.push(ir);
        if (ir.warnings) warnings.push(...ir.warnings);
      }
    }

    const pptxBuf = buildPptxFromSlides(slides);
    writeFileSync(outPath, pptxBuf);
    const totalNodes = slides.reduce((sum, s) => sum + s.nodes.length, 0);
    return finalizeExport(outPath, modeUsed, { slides: slides.length, nodes: totalNodes, bytes: pptxBuf.length });
  }

  if (opts.format === 'pptx-screenshots') {
    const outPath = opts.outputPath ?? join(exportsDir, 'deck-screenshots.pptx');
    mkdirSync(dirname(outPath), { recursive: true });
    const chromePath = findChromiumBinary();
    if (!chromePath) {
      throw new Error(
        'pptx-screenshots requires a local Chromium/Chrome binary (not found). Run design_doctor or use pptx-editable / standalone-html.',
      );
    }

    const cdp = new RawCdpClient({
      chromePath,
      width: CANONICAL_SLIDE_WIDTH_PX,
      height: CANONICAL_SLIDE_HEIGHT_PX,
      deviceScaleFactor: 2,
    });
    const shots                         = [];
    try {
      await cdp.launch();
      for (const b of compiledBoards) {
        await cdp.setViewport(CANONICAL_SLIDE_WIDTH_PX, CANONICAL_SLIDE_HEIGHT_PX, 2, false);
        await cdp.setContent(b.html);
        const png = await cdp.screenshot({ format: 'png' });
        const visibleText =
          (await cdp.evaluate        (`(document.body && document.body.innerText || '').trim()`)) ?? '';
        shots.push({ id: b.id, title: b.title, pngBuffer: png, notes: visibleText });
      }
    } finally {
      await cdp.close();
    }

    const pptxBuf = buildScreenshotPptx(shots);
    writeFileSync(outPath, pptxBuf);
    return finalizeExport(outPath, 'full', { slides: shots.length, dpr: 2, bytes: pptxBuf.length });
  }

  if (opts.format === 'pdf') {
    const outPath = opts.outputPath ?? join(exportsDir, 'design-print.pdf');
    const pdfRes = await exportPrintVectorPdf(
      compiledBoards.map((b) => ({
        id: b.id,
        title: b.title,
        html: b.html,
        widthPx: b.widthPx,
        heightPx: b.heightPx,
      })),
      outPath,
      ws.tokensCss,
    );
    warnings.push(...pdfRes.warnings);
    return finalizeExport(pdfRes.outputPath, pdfRes.degradedToHtml ? 'degraded' : 'full', {
      pages: pdfRes.pageCount,
      rasterizedLayers: pdfRes.vectorAudit.length,
      degradedToHtml: pdfRes.degradedToHtml ? 'yes' : 'no',
    });
  }

  if (opts.format === 'standalone-html' || opts.format === 'review-bundle') {
    const isReview = opts.format === 'review-bundle';
    const outPath = opts.outputPath ?? join(exportsDir, isReview ? 'review-bundle.html' : 'standalone.html');
    const { result } = buildStandaloneOfflineHtml({
      title: ws.projectName,
      rootDir: workspaceRoot,
      boards: compiledBoards,
      flows: ws.flows,
      tokensCss: ws.tokensCss,
      componentsCss: ws.componentsCss,
      outputPath: outPath,
      mode: isReview ? 'review-bundle' : 'standalone',
      releaseTag: opts.releaseTag,
      privacyScrubbed: true,
      existingComments: isReview ? ws.comments : undefined,
    });
    warnings.push(...result.warnings);
    return finalizeExport(result.outputPath, 'full', {
      boards: compiledBoards.length,
      bytes: result.bytes,
      inlinedAssets: result.inlinedAssets,
      deduplicatedAssets: result.deduplicatedAssets,
      strippedExternalUrls: result.strippedExternalUrls.length,
    });
  }

  if (opts.format === 'handoff') {
    const outDir = opts.outputPath ?? join(workspaceRoot, '.design', 'handoff');
    const res = await exportHandoffBundle({
      projectName: ws.projectName,
      boards: compiledBoards,
      retiredBoards: ws.retiredBoards,
      flows: ws.flows,
      tokensJson: ws.tokensJson,
      tokensCss: ws.tokensCss,
      components: ws.components,
      outputDir: outDir,
    });
    warnings.push(...res.warnings);
    return finalizeExport(res.outputPath, chromeAvailable ? 'full' : 'degraded', res.stats);
  }

  if (opts.format === 'figma-svg') {
    const outPath = opts.outputPath ?? join(exportsDir, 'figma-layers.svg');
    const res = buildFigmaLayeredSvg(compiledBoards, ws.tokensCss, outPath);
    warnings.push(...res.warnings);
    return finalizeExport(res.outputPath, 'full', res.stats);
  }

  if (opts.format === 'figma-ir') {
    const outPath = opts.outputPath ?? join(exportsDir, 'figma-ir.json');
    const res = await buildFigmaIrJson({
      workspaceRoot,
      boards: compiledBoards,
      tokensJson: ws.tokensJson,
      tokensCss: ws.tokensCss,
      outputPath: outPath,
    });
    warnings.push(...res.warnings);
    return finalizeExport(res.outputPath, 'full', res.stats);
  }

  if (isClaudeFormat) {
    const res = await exportToClaudeDesign(
      {
        workspaceRoot,
        projectName: ws.projectName,
        ...(ws.pages ? { pages: ws.pages } : {}),
        boards: compiledBoards,
        flows: ws.flows,
        tokensJson: ws.tokensJson,
        tokensCss: ws.tokensCss,
      },
      {
        format: opts.format                      ,
        outputPath: opts.outputPath,
        privacyMode: effectivePrivacyMode,
        includePreviews: opts.includePreviews,
      },
    );
    warnings.push(...res.warnings);
    return finalizeExport(res.outputPath, res.modeUsed, res.stats);
  }

  throw new Error(`Unsupported export format: ${String(opts.format)}`);
}

export { render3dScene };
export { findChromiumBinary, RawCdpClient } from './cdp.js';
export { findBlenderBinary } from './three-blender.js';
export { createZipBuffer, parseZipBuffer } from './zip.js';
export { buildPptxFromSlides, buildScreenshotPptx } from './pptx-ooxml.js';
export { scanDesignPrivacy, scanAndRedactText } from './privacy.js';
export {
  computeSourceHashes,
  writeExportsManifest,
  checkDeliverableStaleness,
  createDesignRelease,
} from './release.js';
export {
  exportToClaudeDesign,
  flattenAgyStartersForClaude,
  transpileTweaksToClaudeEditMode,
  stampClaudeRoundTripHeader,
};
export { readSyncMap, writeSyncMap };
