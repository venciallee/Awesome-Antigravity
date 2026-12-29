import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
                                                              

                             
                 
                
                
                  
                 

                                
                        
                           
                             
                                  
                                   
                                      
                            
 

                                         
                           
                        
                           
                             
                              
 

                                        
                           
                                 
                            
 

                                   
                           
                         
                        
                        
 

                                  
                                   
                            
                         
                           
 

                                        
                             
                                                   
                                             
                                    
                                     
 

                             
                   
                 
           
     
                               
                                
                           
     
    
 

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.design',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'coverage',
  'DerivedData',
  '.gradle',
  '.dart_tool',
  'Pods',
  'target',
  'vendor',
  '.cache',
]);

const SCANNABLE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.scss',
  '.less',
  '.html',
  '.vue',
  '.svelte',
  '.swift',
  '.kt',
  '.java',
  '.dart',
  '.py',
  '.wxml',
  '.wxss',
  '.acss',
]);

const MAX_FILES_SCAN = 2500;
const MAX_FILE_BYTES = 512 * 1024;

function sha256(content        )         {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function sortKeysDeep(value         )          {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const obj = value                           ;
    const out                          = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = sortKeysDeep(obj[key]);
    }
    return out;
  }
  return value;
}

function atomicWriteJsonSorted(targetPath        , data         )       {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(sortKeysDeep(data), null, 2)}\n`, 'utf8');
  renameSync(tmpPath, targetPath);
}

function tryReadGitShortHead(workspaceRoot        )                     {
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

                          
                      
                        
                             
                             
                                    
                                              
                                         
 

function readSidecarMeta(metaPath        )                                 {
  if (!existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8'))           ;
    return parsed && typeof parsed === 'object' ? (parsed                           ) : null;
  } catch {
    return null;
  }
}

function findSidecarPathForBoard(designDir        , boardId        , boardFile         )                {
  const boardsDir = join(designDir, 'boards');
  if (!existsSync(boardsDir)) return null;

  // 1. Direct match by boardFile basename (e.g. boards/01-home.html -> boards/01-home.meta.json)
  if (boardFile) {
    const absBoard = resolve(designDir, boardFile);
    const stem = absBoard.replace(/\.(?:html|scene\.json)$/i, '');
    const candidate = `${stem}.meta.json`;
    if (existsSync(candidate)) return candidate;
  }

  // 2. Direct match by boardId
  const byId = join(boardsDir, `${boardId}.meta.json`);
  if (existsSync(byId)) return byId;

  // 3. Scan boards/*.meta.json for matching id or uid
  try {
    for (const entry of readdirSync(boardsDir)) {
      if (!entry.endsWith('.meta.json')) continue;
      const full = join(boardsDir, entry);
      const parsed = readSidecarMeta(full);
      if (!parsed) continue;
      if (parsed['id'] === boardId || parsed['uid'] === boardId) {
        return full;
      }
    }
  } catch {
    // Ignore
  }

  return null;
}

function loadTraceabilityFallback(designDir        )                    {
  const path = join(designDir, 'traceability.json');
  if (!existsSync(path)) return { schemaVersion: 1, boards: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))                     ;
    if (parsed && typeof parsed === 'object' && parsed.boards && typeof parsed.boards === 'object') {
      return parsed;
    }
  } catch {
    // Ignore corrupt file
  }
  return { schemaVersion: 1, boards: {} };
}

function discoverKnownBoards(workspaceRoot        )                              {
  const designDir = join(workspaceRoot, '.design');
  const map = new Map                        ();
  const fallback = loadTraceabilityFallback(designDir);

  // Format v1: canvas.json
  const canvasPath = join(designDir, 'canvas.json');
  if (existsSync(canvasPath)) {
    try {
      const manifest = JSON.parse(readFileSync(canvasPath, 'utf8'))                  ;
      for (const board of Object.values(manifest.boards ?? {})                ) {
        const absFile = resolve(designDir, board.file);
        const htmlHash = existsSync(absFile) ? sha256(readFileSync(absFile, 'utf8')) : undefined;
        const sidecarPath = findSidecarPathForBoard(designDir, board.id, board.file);
        const sidecar = sidecarPath ? readSidecarMeta(sidecarPath) : null;
        const fb = fallback.boards[board.id];

        const sidecarCodeRefs = Array.isArray(sidecar?.['codeRefs'])
          ? (sidecar['codeRefs']                   )
          : [];
        const sidecarTickets = Array.isArray(sidecar?.['ticketRefs'])
          ? (sidecar['ticketRefs']            )
          : [];
        const specVersionHash =
          typeof sidecar?.['specVersionHash'] === 'string'
            ? sidecar['specVersionHash']
            : fb?.specVersionHash;

        map.set(board.id, {
          id: board.id,
          file: board.file,
          htmlHash,
          metaPath: sidecarPath ?? undefined,
          specVersionHash,
          codeRefs: sidecarCodeRefs.length > 0 ? sidecarCodeRefs : (fb?.codeRefs ?? []),
          ticketRefs: sidecarTickets.length > 0 ? sidecarTickets : (fb?.ticketRefs ?? []),
        });
      }
    } catch {
      // Fall through to v2 sidecar scan
    }
  }

  // Format v2: boards/*.meta.json
  const boardsDir = join(designDir, 'boards');
  if (existsSync(boardsDir)) {
    try {
      for (const entry of readdirSync(boardsDir).sort()) {
        if (!entry.endsWith('.meta.json')) continue;
        const metaPath = join(boardsDir, entry);
        const meta = readSidecarMeta(metaPath);
        if (!meta) continue;
        const id = typeof meta['id'] === 'string' ? meta['id'] : entry.replace(/\.meta\.json$/, '');
        const file =
          typeof meta['file'] === 'string'
            ? meta['file']
            : `boards/${entry.replace(/\.meta\.json$/, '.html')}`;
        const absFile = resolve(designDir, file);
        const htmlHash = existsSync(absFile) ? sha256(readFileSync(absFile, 'utf8')) : undefined;
        const fb = fallback.boards[id];

        const sidecarCodeRefs = Array.isArray(meta['codeRefs']) ? (meta['codeRefs']                   ) : [];
        const sidecarTickets = Array.isArray(meta['ticketRefs']) ? (meta['ticketRefs']            ) : [];
        const specVersionHash =
          typeof meta['specVersionHash'] === 'string' ? meta['specVersionHash'] : fb?.specVersionHash;

        map.set(id, {
          id,
          file,
          htmlHash,
          metaPath,
          specVersionHash,
          codeRefs: sidecarCodeRefs.length > 0 ? sidecarCodeRefs : (fb?.codeRefs ?? []),
          ticketRefs: sidecarTickets.length > 0 ? sidecarTickets : (fb?.ticketRefs ?? []),
        });
      }
    } catch {
      // Ignore unreadable boardsDir
    }
  }

  // Include any board entries only tracked in traceability.json
  for (const [id, entry] of Object.entries(fallback.boards)) {
    if (!map.has(id)) {
      const candidateHtml = join(designDir, 'boards', `${id}.html`);
      const htmlHash = existsSync(candidateHtml) ? sha256(readFileSync(candidateHtml, 'utf8')) : undefined;
      map.set(id, {
        id,
        file: `boards/${id}.html`,
        htmlHash,
        specVersionHash: entry.specVersionHash,
        codeRefs: entry.codeRefs ?? [],
        ticketRefs: entry.ticketRefs ?? [],
      });
    }
  }

  return map;
}

export async function linkBoardToCode(
  workspaceRoot        ,
  opts                                                ,
)                                 {
  const sourceRoot = opts.codeRoot ? resolve(opts.codeRoot) : workspaceRoot;
  const designDir = join(workspaceRoot, '.design');
  mkdirSync(designDir, { recursive: true });

  const absCodePath = isAbsolute(opts.path) ? opts.path : resolve(sourceRoot, opts.path);
  const relCodePath = relative(sourceRoot, absCodePath).replace(/\\/g, '/');
  const contentSha256 = existsSync(absCodePath) ? sha256(readFileSync(absCodePath, 'utf8')) : undefined;
  const verifiedCommit = tryReadGitShortHead(sourceRoot);

  const known = discoverKnownBoards(workspaceRoot);
  const boardInfo = known.get(opts.boardId);
  const verifiedBoardHash = boardInfo?.htmlHash;

  const ueSpecPath = join(designDir, 'ue-spec.json');
  const currentSpecHash = existsSync(ueSpecPath) ? sha256(readFileSync(ueSpecPath, 'utf8')) : undefined;

  const newRef                = {
    path: relCodePath,
    ...(opts.symbol ? { symbol: opts.symbol } : {}),
    ...(opts.platform ? { platform: opts.platform } : {}),
    ...(contentSha256 ? { contentSha256 } : {}),
    ...(verifiedCommit ? { verifiedCommit } : {}),
    ...(verifiedBoardHash ? { verifiedBoardHash } : {}),
    linkedAt: new Date().toISOString(),
  };

  // Prefer v2 sidecar boards/<slug>.meta.json when it exists or when project.json exists
  const existingSidecar = boardInfo?.metaPath ?? findSidecarPathForBoard(designDir, opts.boardId, boardInfo?.file);
  const isV2 = existsSync(join(designDir, 'project.json')) || existingSidecar !== null;

  if (isV2) {
    const metaPath = existingSidecar ?? join(designDir, 'boards', `${opts.boardId}.meta.json`);
    const meta                          = readSidecarMeta(metaPath) ?? {
      schemaVersion: 2,
      id: opts.boardId,
      file: boardInfo?.file ?? `boards/${opts.boardId}.html`,
    };

    const existingRefs = Array.isArray(meta['codeRefs']) ? [...(meta['codeRefs']                   )] : [];
    const matchIdx = existingRefs.findIndex(
      (r) => r.path === newRef.path && (r.symbol ?? '') === (newRef.symbol ?? ''),
    );
    if (matchIdx >= 0) existingRefs[matchIdx] = newRef;
    else existingRefs.push(newRef);
    meta['codeRefs'] = existingRefs;

    const existingTickets = Array.isArray(meta['ticketRefs']) ? [...(meta['ticketRefs']            )] : [];
    if (opts.ticketRef && !existingTickets.includes(opts.ticketRef)) {
      existingTickets.push(opts.ticketRef);
    }
    if (existingTickets.length > 0) meta['ticketRefs'] = existingTickets;

    if (currentSpecHash && meta['specVersionHash'] === undefined) {
      meta['specVersionHash'] = currentSpecHash;
    }

    atomicWriteJsonSorted(metaPath, meta);
    return {
      boardId: opts.boardId,
      codeRefsCount: existingRefs.length,
      metaPath,
    };
  }

  // Format v1 fallback: .design/traceability.json
  const tracePath = join(designDir, 'traceability.json');
  const store = loadTraceabilityFallback(designDir);
  const entry = (store.boards[opts.boardId] ??= { codeRefs: [], ticketRefs: [] });

  const matchIdx = entry.codeRefs.findIndex(
    (r) => r.path === newRef.path && (r.symbol ?? '') === (newRef.symbol ?? ''),
  );
  if (matchIdx >= 0) entry.codeRefs[matchIdx] = newRef;
  else entry.codeRefs.push(newRef);

  if (opts.ticketRef && !entry.ticketRefs.includes(opts.ticketRef)) {
    entry.ticketRefs.push(opts.ticketRef);
  }
  if (currentSpecHash && entry.specVersionHash === undefined) {
    entry.specVersionHash = currentSpecHash;
  }

  atomicWriteJsonSorted(tracePath, store);
  return {
    boardId: opts.boardId,
    codeRefsCount: entry.codeRefs.length,
    metaPath: tracePath,
  };
}

export async function scanCodeDesignRefs(workspaceRoot        )                              {
  const refs                     = [];
  const queue           = [workspaceRoot];
  let filesVisited = 0;

  // Matches: // @design-ref board=<id> [ue=<ueId>]  or  /* @design-ref ... */  or  # @design-ref ...
  const refLineRegex = /(?:\/\/|\/\*|#|<!--)\s*@design-ref\b([^\n*]*)/;

  while (queue.length > 0 && filesVisited < MAX_FILES_SCAN) {
    const dir = queue.shift();
    if (dir === undefined) break;

    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (filesVisited >= MAX_FILES_SCAN) break;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        queue.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SCANNABLE_EXTS.has(extname(entry.name).toLowerCase())) continue;

      filesVisited += 1;
      let content        ;
      try {
        const st = statSync(fullPath);
        if (st.size > MAX_FILE_BYTES) continue;
        content = readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }

      if (!content.includes('@design-ref')) continue;
      const relPath = relative(workspaceRoot, fullPath).replace(/\\/g, '/');
      const lines = content.split(/\r?\n/);

      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? '';
        const match = refLineRegex.exec(lineText);
        if (!match) continue;
        const body = (match[1] ?? '').replace(/-->|\*\//g, '').trim();
        const boardMatch = /\bboard\s*=\s*["']?([a-zA-Z0-9_.:-]+)["']?/.exec(body);
        const ueMatch = /\bue\s*=\s*["']?([a-zA-Z0-9_.:-]+)["']?/.exec(body);
        const bareBoard = !boardMatch ? /^([a-zA-Z0-9_.:-]+)/.exec(body) : null;
        const boardId = boardMatch?.[1] ?? bareBoard?.[1];
        if (!boardId) continue;

        refs.push({
          boardId,
          ...(ueMatch?.[1] ? { ueId: ueMatch[1] } : {}),
          path: relPath,
          line: i + 1,
        });
      }
    }
  }

  return refs.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
}

export async function computeFiveVectorDrift(
  workspaceRoot        ,
  opts                                                                              ,
)                                 {
  const sourceRoot = opts?.codeRoot ? resolve(opts.codeRoot) : workspaceRoot;
  const designDir = join(workspaceRoot, '.design');
  const items                    = [];
  const counts                                  = {
    TOKEN_DRIFT: 0,
    SPEC_STALE: 0,
    CODE_DRIFT: 0,
    DESIGN_AHEAD: 0,
    BROKEN_REF: 0,
  };

  // Vector 1: TOKEN_DRIFT
  const tokenDriftCount = opts?.tokenDriftCount ?? 0;
  if (tokenDriftCount > 0) {
    counts.TOKEN_DRIFT = tokenDriftCount;
    items.push({
      vector: 'TOKEN_DRIFT',
      message: opts?.tokenDriftSummary ?? `${tokenDriftCount} design token(s) drifted between codebase and .design/tokens.json.`,
    });
  }

  const knownBoards = discoverKnownBoards(workspaceRoot);
  const ueSpecPath = join(designDir, 'ue-spec.json');
  const currentSpecHash = existsSync(ueSpecPath) ? sha256(readFileSync(ueSpecPath, 'utf8')) : null;

  let linkedBoardsCount = 0;

  for (const board of knownBoards.values()) {
    // Vector 2: SPEC_STALE
    if (currentSpecHash && board.specVersionHash && board.specVersionHash !== currentSpecHash) {
      counts.SPEC_STALE += 1;
      items.push({
        vector: 'SPEC_STALE',
        boardId: board.id,
        message: `Board '${board.id}' was built against an older ue-spec.json (${board.specVersionHash.slice(0, 8)} vs ${currentSpecHash.slice(0, 8)}).`,
      });
    }

    if (board.codeRefs.length > 0) linkedBoardsCount += 1;

    for (const ref of board.codeRefs) {
      const absCode = resolve(sourceRoot, ref.path);

      // Vector 5a: BROKEN_REF (linked source file removed)
      if (!existsSync(absCode)) {
        counts.BROKEN_REF += 1;
        items.push({
          vector: 'BROKEN_REF',
          boardId: board.id,
          path: ref.path,
          message: `Linked code file '${ref.path}' for board '${board.id}' no longer exists.`,
        });
        continue;
      }

      // Vector 3: CODE_DRIFT (linked source file SHA-256 changed since link/verification)
      if (ref.contentSha256) {
        const currCodeHash = sha256(readFileSync(absCode, 'utf8'));
        if (currCodeHash !== ref.contentSha256) {
          counts.CODE_DRIFT += 1;
          items.push({
            vector: 'CODE_DRIFT',
            boardId: board.id,
            path: ref.path,
            message: `Linked code '${ref.path}'${ref.symbol ? ` (${ref.symbol})` : ''} changed since board '${board.id}' was verified.`,
          });
        }
      }

      // Vector 4: DESIGN_AHEAD (board HTML edited after linked code was verified)
      if (ref.verifiedBoardHash && board.htmlHash && board.htmlHash !== ref.verifiedBoardHash) {
        counts.DESIGN_AHEAD += 1;
        items.push({
          vector: 'DESIGN_AHEAD',
          boardId: board.id,
          path: ref.path,
          message: `Design board '${board.id}' was modified after linked code '${ref.path}' was last verified.`,
        });
      }
    }
  }

  // Vector 5b: BROKEN_REF from passive @design-ref comments pointing to unknown boards
  const passiveRefs = await scanCodeDesignRefs(sourceRoot);
  for (const pref of passiveRefs) {
    if (!knownBoards.has(pref.boardId)) {
      counts.BROKEN_REF += 1;
      items.push({
        vector: 'BROKEN_REF',
        boardId: pref.boardId,
        path: `${pref.path}:${pref.line}`,
        message: `Passive @design-ref at ${pref.path}:${pref.line} references unknown board '${pref.boardId}'.`,
      });
    }
  }

  const totalDrift =
    counts.TOKEN_DRIFT +
    counts.SPEC_STALE +
    counts.CODE_DRIFT +
    counts.DESIGN_AHEAD +
    counts.BROKEN_REF;

  return {
    hasDrift: totalDrift > 0,
    counts,
    items,
    passiveRefsCount: passiveRefs.length,
    linkedBoardsCount,
  };
}
