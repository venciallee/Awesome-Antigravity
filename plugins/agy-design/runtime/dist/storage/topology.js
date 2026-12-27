import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
             
             
                   
                 
               
           
                    
                 
               
               
                 
                     

export const DESIGN_DIR_NAME = '.design';
const LOCK_STALE_TTL_MS = 15_000;

export const DEFAULT_DESIGN_GITIGNORE = [
  '# AGY Design — Local ephemeral & regenerable caches (NEVER commit)',
  '.local/',
  '.cache/',
  '.eval/',
  'snapshots/',
  'exports/',
  '.trash/',
  'releases/*/artifacts/',
  '',
].join('\n');

export function sha256Hex(input                 )         {
  return createHash('sha256').update(input).digest('hex');
}

export function shortHash(input                 )         {
  return sha256Hex(input).slice(0, 12);
}

export function makeBoardUid(seed         )         {
  const hash = seed
    ? sha256Hex(`${seed}:${Date.now()}:${randomBytes(4).toString('hex')}`)
    : randomBytes(4).toString('hex');
  return `brd_${hash.slice(0, 8)}`;
}

export function getDesignDir(workspaceRoot        )         {
  return resolve(workspaceRoot, DESIGN_DIR_NAME);
}

export function resolveDesignPath(workspaceRoot        , relPath        )         {
  if (!relPath || isAbsolute(relPath)) {
    throw new Error(`Invalid relative .design path: ${relPath}`);
  }
  const designDir = getDesignDir(workspaceRoot);
  const full = resolve(designDir, relPath);
  const prefix = designDir.endsWith(sep) ? designDir : `${designDir}${sep}`;
  if (full !== designDir && !full.startsWith(prefix)) {
    throw new Error(`Path escapes .design workspace boundary: ${relPath}`);
  }
  return full;
}

export function recursiveSortKeys(value         )          {
  if (Array.isArray(value)) {
    return value.map(recursiveSortKeys);
  }
  if (value && typeof value === 'object') {
    const out                          = {};
    for (const key of Object.keys(value                           ).sort()) {
      const v = (value                           )[key];
      if (v !== undefined) {
        out[key] = recursiveSortKeys(v);
      }
    }
    return out;
  }
  return value;
}

export function atomicWriteFile(filePath        , content                 )       {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`);
  writeFileSync(tmpPath, content);
  renameSync(tmpPath, filePath);
}

export function atomicWriteJson(filePath        , data         )       {
  const sorted = recursiveSortKeys(data);
  atomicWriteFile(filePath, `${JSON.stringify(sorted, null, 2)}\n`);
}

export function ensureDesignGitignore(workspaceRoot        )         {
  const giPath = join(getDesignDir(workspaceRoot), '.gitignore');
  if (!existsSync(giPath)) {
    atomicWriteFile(giPath, DEFAULT_DESIGN_GITIGNORE);
  }
  return giPath;
}

export function detectTopologyFormat(workspaceRoot        )        {
  const designDir = getDesignDir(workspaceRoot);
  if (existsSync(join(designDir, 'project.json'))) return 2;
  return 1;
}

export function isWorkspaceInitialized(workspaceRoot        )          {
  const designDir = getDesignDir(workspaceRoot);
  return existsSync(join(designDir, 'project.json')) || existsSync(join(designDir, 'canvas.json'));
}

export function readProjectV2Header(workspaceRoot        )                           {
  const p = join(getDesignDir(workspaceRoot), 'project.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'))                     ;
  } catch {
    return null;
  }
}

export function readBoardMetaV2(workspaceRoot        , boardId        )                    {
  const p = boardMetaPathV2(workspaceRoot, boardId);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'))                    ;
    return parsed && parsed.id === boardId ? parsed : null;
  } catch {
    return null;
  }
}

function getSessionPath(workspaceRoot        )         {
  return join(getDesignDir(workspaceRoot), '.local', 'session.json');
}

export function readSessionState(workspaceRoot        )               {
  const p = getSessionPath(workspaceRoot);
  if (existsSync(p)) {
    try {
      return JSON.parse(readFileSync(p, 'utf8'))                ;
    } catch {
      // Fall through to default
    }
  }
  return {
    schemaVersion: 1,
    rev: 1,
    camera: { tx: 64, ty: 64, z: 0.75 },
    updatedAt: new Date().toISOString(),
  };
}

export function writeSessionState(workspaceRoot        , patch                       )               {
  const current = readSessionState(workspaceRoot);
  const next               = {
    ...current,
    ...patch,
    camera: patch.camera ? { ...patch.camera } : current.camera,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(getSessionPath(workspaceRoot), next);
  return next;
}

/**
 * POSIX O_CREAT | O_EXCL per-board lock under `.design/.local/locks/<uid>.lock`
 * with stale-TTL recovery so crashed workers never deadlock swarm editing.
 */
export function acquireBoardLock(workspaceRoot        , boardKey        )             {
  const locksDir = join(getDesignDir(workspaceRoot), '.local', 'locks');
  mkdirSync(locksDir, { recursive: true });
  const safeKey = boardKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const lockPath = join(locksDir, `${safeKey}.lock`);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(
        lockPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o644,
      );
      writeFileSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: Date.now(), key: safeKey }));
      closeSync(fd);
      return () => {
        try {
          if (existsSync(lockPath)) unlinkSync(lockPath);
        } catch {
          // Ignore unlock race
        }
      };
    } catch (err) {
      const code = (err                         ).code;
      if (code === 'EEXIST' && attempt === 0) {
        try {
          const st = statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_TTL_MS) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
      }
      const lockErr = new Error(`Board lock busy for ${boardKey}`)                             ;
      lockErr.code = 'ERR_BOARD_LOCKED';
      throw lockErr;
    }
  }
  return () => {};
}

export function withBoardLock   (workspaceRoot        , boardKey        , fn         )    {
  const release = acquireBoardLock(workspaceRoot, boardKey);
  try {
    return fn();
  } finally {
    release();
  }
}

export function assertBoardMutable(
  board                        ,
  opts                            ,
)       {
  if (!board) return;
  if (board.status === 'approved' && !opts?.forceReopen) {
    const err = new Error(
      `Board "${board.id}" is approved and frozen. Branch it via design_branch_board or reopen explicitly with forceReopen: true.`,
    )                                               ;
    err.code = 'ERR_BOARD_FROZEN';
    err.boardId = board.id;
    throw err;
  }
}

export function defaultTokensJson()                          {
  return {
    $schema: 'https://tr.designtokens.org/format/',
    color: {
      surface: { $type: 'color', $value: '#FAF9F5' },
      surfaceElevated: { $type: 'color', $value: '#FFFFFF' },
      ink: { $type: 'color', $value: '#141413' },
      muted: { $type: 'color', $value: '#6B6A66' },
      accent: { $type: 'color', $value: '#D97757' },
      border: { $type: 'color', $value: '#E6E4DD' },
    },
    radius: {
      sm: { $type: 'dimension', $value: '8px' },
      md: { $type: 'dimension', $value: '14px' },
      lg: { $type: 'dimension', $value: '22px' },
    },
    spacing: {
      1: { $type: 'dimension', $value: '4px' },
      2: { $type: 'dimension', $value: '8px' },
      3: { $type: 'dimension', $value: '12px' },
      4: { $type: 'dimension', $value: '16px' },
      6: { $type: 'dimension', $value: '24px' },
    },
  };
}

export function compileTokensToCss(tokens                         )         {
  const lines           = [];
  function walkTokens(node         , prefix          )       {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const rec = node                           ;
    if ('$value' in rec && (typeof rec.$value === 'string' || typeof rec.$value === 'number')) {
      const varName = `--ag-${prefix.join('-').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()}`;
      lines.push(`  ${varName}: ${String(rec.$value)};`);
      return;
    }
    for (const [key, value] of Object.entries(rec)) {
      if (key.startsWith('$')) continue;
      walkTokens(value, [...prefix, key]);
    }
  }
  walkTokens(tokens, []);
  return `@layer tokens {\n  :host, :root {\n${lines.join('\n')}\n  }\n}\n`;
}

export function compileTweaksToCss(tweaks              )         {
  const globalLines           = [];
  const scoped = new Map                  ();
  for (const ctrl of tweaks.controls) {
    if (!ctrl.cssVar) continue;
    const rawVal =
      typeof ctrl.value === 'number' && ctrl.unit ? `${ctrl.value}${ctrl.unit}` : String(ctrl.value);
    const decl = `  ${ctrl.cssVar}: ${rawVal};`;
    if (ctrl.boardScope) {
      const arr = scoped.get(ctrl.boardScope) ?? [];
      arr.push(decl);
      scoped.set(ctrl.boardScope, arr);
    } else {
      globalLines.push(decl);
    }
  }
  const chunks           = [];
  if (globalLines.length > 0) {
    chunks.push(`  :host, :root {\n${globalLines.join('\n')}\n  }`);
  }
  for (const [boardId, decls] of scoped.entries()) {
    chunks.push(`  :host([data-board-id="${boardId}"]) {\n${decls.join('\n')}\n  }`);
  }
  return `@layer tweaks {\n${chunks.join('\n')}\n}\n`;
}

function boardMetaPathV2(workspaceRoot        , boardId        )         {
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'boards', `${safeId}.meta.json`);
}

function boardCommentsPathV2(workspaceRoot        , boardId        )         {
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'boards', `${safeId}.comments.json`);
}

function flowShardPathV2(workspaceRoot        , sourceBoardId        )         {
  const safeId = sourceBoardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'flows', `${safeId}.edges.json`);
}

export function persistBoardSidecarV2(workspaceRoot        , board            )                   {
  const sidecar                   = {
    ...board,
    schemaVersion: 2,
    uid: board.uid ?? makeBoardUid(board.id),
    status: board.status ?? 'draft',
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(boardMetaPathV2(workspaceRoot, board.id), sidecar);
  return sidecar;
}

export function persistEdgesV2(workspaceRoot        , edges                          )       {
  const flowsDir = join(getDesignDir(workspaceRoot), 'flows');
  mkdirSync(flowsDir, { recursive: true });
  const grouped = new Map                                  ();
  for (const edge of Object.values(edges)) {
    const bucket = grouped.get(edge.sourceBoardId) ?? {};
    bucket[edge.id] = edge;
    grouped.set(edge.sourceBoardId, bucket);
  }
  const activeFiles = new Set        ();
  for (const [sourceBoardId, bucket] of grouped.entries()) {
    const outPath = flowShardPathV2(workspaceRoot, sourceBoardId);
    activeFiles.add(outPath);
    atomicWriteJson(outPath, { schemaVersion: 2, sourceBoardId, edges: bucket });
  }
  for (const name of readdirSync(flowsDir)) {
    if (!name.endsWith('.edges.json')) continue;
    const full = join(flowsDir, name);
    if (!activeFiles.has(full)) unlinkSync(full);
  }
}

export function writeManifestBack(
  workspaceRoot        ,
  manifest                ,
  opts                                                                               ,
)       {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    if (opts?.projectDirty !== false) {
      const projectV2                    = {
        formatVersion: 2,
        projectId: manifest.projectId,
        title: manifest.title,
        tokensHash: manifest.tokensHash,
        tweaksHash: manifest.tweaksHash,
        activePacks: manifest.activePacks,
        ...(manifest.pages ? { pages: manifest.pages } : {}),
        sections: manifest.sections,
      };
      atomicWriteJson(join(designDir, 'project.json'), projectV2);
    }
    const boardIds = opts?.touchedBoardIds ?? Object.keys(manifest.boards);
    for (const boardId of boardIds) {
      const b = manifest.boards[boardId];
      if (b) {
        persistBoardSidecarV2(workspaceRoot, b);
      } else {
        const metaP = boardMetaPathV2(workspaceRoot, boardId);
        if (existsSync(metaP)) unlinkSync(metaP);
      }
    }
    if (opts?.edgesDirty) {
      persistEdgesV2(workspaceRoot, manifest.edges);
    }
    writeSessionState(workspaceRoot, { rev: manifest.rev });
    return;
  }

  atomicWriteJson(join(designDir, 'canvas.json'), manifest);
}

export function ensureDesignWorkspace(
  workspaceRoot        ,
  opts                                             ,
)                 {
  const designDir = getDesignDir(workspaceRoot);
  mkdirSync(join(designDir, 'boards'), { recursive: true });
  mkdirSync(join(designDir, 'assets', '3d'), { recursive: true });
  mkdirSync(join(designDir, 'assets', 'blobs'), { recursive: true });
  mkdirSync(join(designDir, 'assets', 'icons'), { recursive: true });
  mkdirSync(join(designDir, 'components'), { recursive: true });
  mkdirSync(join(designDir, 'snapshots'), { recursive: true });
  mkdirSync(join(designDir, '.cache', 'boards'), { recursive: true });
  mkdirSync(join(designDir, '.local', 'locks'), { recursive: true });

  ensureDesignGitignore(workspaceRoot);

  const tokensPath = join(designDir, 'tokens.json');
  const tokensCssPath = join(designDir, 'tokens.css');
  if (!existsSync(tokensPath)) {
    const initialTokens = defaultTokensJson();
    atomicWriteJson(tokensPath, initialTokens);
    atomicWriteFile(tokensCssPath, compileTokensToCss(initialTokens));
  } else if (!existsSync(tokensCssPath)) {
    const parsed = JSON.parse(readFileSync(tokensPath, 'utf8'))                           ;
    atomicWriteFile(tokensCssPath, compileTokensToCss(parsed));
  }

  const tweaksPath = join(designDir, 'tweaks.json');
  if (!existsSync(tweaksPath)) {
    const initialTweaks               = { schemaVersion: 1, rev: 1, controls: [] };
    atomicWriteJson(tweaksPath, initialTweaks);
  }

  const commentsPath = join(designDir, 'comments.json');
  if (!existsSync(commentsPath) && detectTopologyFormat(workspaceRoot) === 1) {
    const initialComments               = { schemaVersion: 1, rev: 1, threads: {} };
    atomicWriteJson(commentsPath, initialComments);
  }

  if (detectTopologyFormat(workspaceRoot) === 2) {
    return readManifest(workspaceRoot);
  }

  const manifestPath = join(designDir, 'canvas.json');
  if (!existsSync(manifestPath)) {
    const tokensHash = shortHash(readFileSync(tokensPath));
    const tweaksHash = shortHash(readFileSync(tweaksPath));
    const manifest                 = {
      schemaVersion: 1,
      formatVersion: 1,
      projectId: shortHash(resolve(workspaceRoot)),
      title: opts?.title ?? 'Untitled Design',
      rev: 1,
      tokensHash,
      tweaksHash,
      activePacks: opts?.activePacks ?? ['apple-ios@26-liquid-glass'],
      defaultCamera: { tx: 64, ty: 64, z: 0.75 },
      sections: {},
      boards: {},
      edges: {},
    };
    atomicWriteJson(manifestPath, manifest);
    return manifest;
  }

  return readManifest(workspaceRoot);
}

function readManifestV2(workspaceRoot        )                 {
  const designDir = getDesignDir(workspaceRoot);
  const proj = JSON.parse(readFileSync(join(designDir, 'project.json'), 'utf8'))                     ;
  const session = readSessionState(workspaceRoot);
  const boards                             = {};
  const boardsDir = join(designDir, 'boards');
  if (existsSync(boardsDir)) {
    for (const file of readdirSync(boardsDir).sort()) {
      if (!file.endsWith('.meta.json')) continue;
      try {
        const meta = JSON.parse(readFileSync(join(boardsDir, file), 'utf8'))                    ;
        if (meta && meta.id) {
          boards[meta.id] = meta;
        }
      } catch {
        // Ignore malformed sidecar
      }
    }
  }

  const edges                           = {};
  const flowsDir = join(designDir, 'flows');
  if (existsSync(flowsDir)) {
    for (const file of readdirSync(flowsDir).sort()) {
      if (!file.endsWith('.edges.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(flowsDir, file), 'utf8'))     
                                           
         ;
        if (parsed.edges) {
          for (const [edgeId, edge] of Object.entries(parsed.edges)) {
            edges[edgeId] = edge;
          }
        }
      } catch {
        // Ignore malformed flow shard
      }
    }
  }

  return {
    schemaVersion: 1,
    formatVersion: 2,
    projectId: proj.projectId,
    title: proj.title,
    rev: session.rev,
    tokensHash: proj.tokensHash,
    tweaksHash: proj.tweaksHash,
    activePacks: proj.activePacks ?? [],
    defaultCamera: session.camera,
    ...(Array.isArray(proj.pages) && proj.pages.length > 0 ? { pages: proj.pages } : {}),
    sections: proj.sections ?? {},
    boards,
    edges,
  };
}

export function readManifest(workspaceRoot        )                 {
  const designDir = getDesignDir(workspaceRoot);
  if (existsSync(join(designDir, 'project.json'))) {
    return readManifestV2(workspaceRoot);
  }
  const manifestPath = join(designDir, 'canvas.json');
  if (!existsSync(manifestPath)) {
    return ensureDesignWorkspace(workspaceRoot);
  }
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))                  ;
  if (!parsed.activePacks) parsed.activePacks = [];
  if (!parsed.sections) parsed.sections = {};
  if (!parsed.boards) parsed.boards = {};
  if (!parsed.edges) parsed.edges = {};
  const sessionPath = getSessionPath(workspaceRoot);
  if (existsSync(sessionPath)) {
    const session = readSessionState(workspaceRoot);
    parsed.defaultCamera = session.camera;
  } else if (!parsed.defaultCamera) {
    parsed.defaultCamera = { tx: 64, ty: 64, z: 0.75 };
  }
  parsed.formatVersion = 1;
  return parsed;
}

export function readTweaks(workspaceRoot        )               {
  const path = join(getDesignDir(workspaceRoot), 'tweaks.json');
  if (!existsSync(path)) return { schemaVersion: 1, rev: 1, controls: [] };
  return JSON.parse(readFileSync(path, 'utf8'))                ;
}

export function readComments(workspaceRoot        )               {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const threads                          = {};
    const boardsDir = join(designDir, 'boards');
    let rev = 1;
    if (existsSync(boardsDir)) {
      for (const file of readdirSync(boardsDir).sort()) {
        if (!file.endsWith('.comments.json')) continue;
        try {
          const shard = JSON.parse(readFileSync(join(boardsDir, file), 'utf8'))                ;
          rev = Math.max(rev, shard.rev ?? 1);
          Object.assign(threads, shard.threads ?? {});
        } catch {
          // Skip malformed shard
        }
      }
    }
    const legacyPath = join(designDir, 'comments.json');
    if (existsSync(legacyPath)) {
      try {
        const legacy = JSON.parse(readFileSync(legacyPath, 'utf8'))                ;
        for (const [id, th] of Object.entries(legacy.threads ?? {})) {
          if (!threads[id]) threads[id] = th;
        }
      } catch {
        // Ignore
      }
    }
    return { schemaVersion: 1, rev, threads };
  }
  const path = join(designDir, 'comments.json');
  if (!existsSync(path)) return { schemaVersion: 1, rev: 1, threads: {} };
  return JSON.parse(readFileSync(path, 'utf8'))                ;
}

export function writeComments(workspaceRoot        , comments              )       {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const byBoard = new Map                                 ();
    for (const [id, thread] of Object.entries(comments.threads)) {
      const bId = thread.anchor.boardId || '_general';
      const bucket = byBoard.get(bId) ?? {};
      bucket[id] = thread;
      byBoard.set(bId, bucket);
    }
    for (const [boardId, threads] of byBoard.entries()) {
      atomicWriteJson(boardCommentsPathV2(workspaceRoot, boardId), {
        schemaVersion: 1,
        rev: comments.rev,
        threads,
      });
    }
    return;
  }
  atomicWriteJson(join(designDir, 'comments.json'), comments);
}

export function readTokensCss(workspaceRoot        )         {
  const designDir = getDesignDir(workspaceRoot);
  const cssPath = join(designDir, 'tokens.css');
  if (existsSync(cssPath)) return readFileSync(cssPath, 'utf8');
  const jsonPath = join(designDir, 'tokens.json');
  if (existsSync(jsonPath)) {
    const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'))                           ;
    return compileTokensToCss(parsed);
  }
  return '';
}

export function readBoardSource(workspaceRoot        , boardId        )   
                    
                 
                      
  {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) {
    throw new Error(`Board not found: ${boardId}`);
  }
  const fullPath = resolveDesignPath(workspaceRoot, board.file);
  if (!existsSync(fullPath)) {
    throw new Error(`Board source file missing: ${board.file}`);
  }
  const source = readFileSync(fullPath, 'utf8');
  const contentHash = shortHash(source);
  return { board, source, contentHash };
}

export async function migrateTopologyToV2(
  workspaceRoot        ,
  opts                           ,
)                                                                                                    {
  const warnings           = [];
  const baseDesignDir = getDesignDir(workspaceRoot);
  ensureDesignWorkspace(workspaceRoot);

  if (detectTopologyFormat(workspaceRoot) === 2 && !opts?.projectSlug) {
    const manifest = readManifest(workspaceRoot);
    return {
      migrated: false,
      formatVersion: 2,
      boardsMigrated: Object.keys(manifest.boards).length,
      warnings: ['Workspace is already Format v2.'],
    };
  }

  const manifest = readManifest(workspaceRoot);
  const comments = readComments(workspaceRoot);

  const targetRoot = workspaceRoot;
  if (opts?.projectSlug) {
    const slug = opts.projectSlug.replace(/[^a-zA-Z0-9_-]/g, '-');
    const projDesignDir = join(baseDesignDir, 'projects', slug);
    mkdirSync(join(projDesignDir, 'boards'), { recursive: true });
    mkdirSync(join(projDesignDir, 'flows'), { recursive: true });
    const wsIndexPath = join(baseDesignDir, 'workspace.json');
    const wsIndex                 = existsSync(wsIndexPath)
      ? (JSON.parse(readFileSync(wsIndexPath, 'utf8'))                  )
      : { schemaVersion: 1, projects: [] };
    if (!wsIndex.projects.some((p) => p.slug === slug)) {
      wsIndex.projects.push({
        slug,
        title: manifest.title,
        relDesignDir: `projects/${slug}`,
        boardCount: Object.keys(manifest.boards).length,
      });
    }
    wsIndex.activeProject = slug;
    atomicWriteJson(wsIndexPath, wsIndex);
    warnings.push(`Registered multi-project entry "${slug}" in .design/workspace.json.`);
  }

  const targetDesignDir = getDesignDir(targetRoot);
  mkdirSync(join(targetDesignDir, 'boards'), { recursive: true });
  mkdirSync(join(targetDesignDir, 'flows'), { recursive: true });
  mkdirSync(join(targetDesignDir, '.local', 'locks'), { recursive: true });
  ensureDesignGitignore(targetRoot);

  const projectV2                    = {
    formatVersion: 2,
    projectId: manifest.projectId,
    title: manifest.title,
    tokensHash: manifest.tokensHash,
    tweaksHash: manifest.tweaksHash,
    activePacks: manifest.activePacks,
    ...(manifest.pages ? { pages: manifest.pages } : {}),
    sections: manifest.sections,
  };
  atomicWriteJson(join(targetDesignDir, 'project.json'), projectV2);

  let boardsMigrated = 0;
  for (const board of Object.values(manifest.boards)) {
    persistBoardSidecarV2(targetRoot, board);
    boardsMigrated += 1;
  }

  persistEdgesV2(targetRoot, manifest.edges);

  if (Object.keys(comments.threads).length > 0) {
    writeComments(targetRoot, comments);
  }

  writeSessionState(targetRoot, {
    rev: manifest.rev,
    camera: manifest.defaultCamera,
    ...(opts?.projectSlug ? { activeProject: opts.projectSlug } : {}),
  });

  const legacyCanvas = join(targetDesignDir, 'canvas.json');
  if (existsSync(legacyCanvas)) {
    atomicWriteFile(join(targetDesignDir, '.local', 'backup-canvas-v1.json'), readFileSync(legacyCanvas));
    unlinkSync(legacyCanvas);
  }

  return {
    migrated: true,
    formatVersion: 2,
    boardsMigrated,
    warnings,
  };
}

function isEphemeralTempPath(targetPath        )          {
  const abs = resolve(targetPath);
  const sysTmp = resolve(tmpdir());
  return (
    abs === sysTmp ||
    abs.startsWith(`${sysTmp}${sep}`) ||
    abs.startsWith('/tmp/') ||
    abs.startsWith('/private/tmp/') ||
    abs.startsWith('/var/folders/') ||
    abs.startsWith('/private/var/folders/')
  );
}

function getRecentProjectsRegistryPath()                {
  const override = process.env.AGY_DESIGN_REGISTRY_PATH;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  return join(homedir(), '.gemini', 'antigravity', 'agy-design-projects.json');
}

function getScratchProjectsDir()                {
  const override = process.env.AGY_DESIGN_SCRATCH_DIR;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  if (process.env.AGY_DESIGN_REGISTRY_PATH) return null;
  return join(homedir(), '.gemini', 'antigravity', 'scratch');
}

                               
                   
                    
 

export function recordRecentProject(workspaceRoot        )       {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath) return;
  const absRoot = resolve(workspaceRoot);
  if (!process.env.AGY_DESIGN_REGISTRY_PATH && isEphemeralTempPath(absRoot)) return;
  const designDir = getDesignDir(absRoot);
  if (!existsSync(join(designDir, 'canvas.json')) && !existsSync(join(designDir, 'project.json'))) {
    return;
  }
  try {
    let entries                        = [];
    if (existsSync(registryPath)) {
      const raw = JSON.parse(readFileSync(registryPath, 'utf8'))                                        ;
      if (Array.isArray(raw?.projects)) {
        entries = raw.projects.filter(
          (item)                              =>
            Boolean(item && typeof item.rootPath === 'string' && item.rootPath.trim().length > 0),
        );
      }
    }
    const now = new Date().toISOString();
    const next                        = [
      { rootPath: absRoot, updatedAt: now },
      ...entries.filter((e) => resolve(e.rootPath) !== absRoot),
    ].slice(0, 30);
    atomicWriteJson(registryPath, { schemaVersion: 1, projects: next });
  } catch {
    // Non-fatal: registry persistence must never break design tools
  }
}

function summarizeDesignRoot(slug        , designDir        )                        {
  const projectJson = join(designDir, 'project.json');
  const canvasJson = join(designDir, 'canvas.json');
  const isV2 = existsSync(projectJson);
  if (!isV2 && !existsSync(canvasJson)) {
    return null;
  }
  const fakeWorkspaceRoot = dirname(designDir);
  const manifest = isV2
    ? readManifestV2(fakeWorkspaceRoot)
    : (JSON.parse(readFileSync(canvasJson, 'utf8'))                  );
  const boards = Object.values(manifest.boards ?? {});
  const platforms = [...new Set(boards.map((b) => b.platform))].sort();
  let updatedAt                    ;
  try {
    updatedAt = statSync(isV2 ? projectJson : canvasJson).mtime.toISOString();
  } catch {
    updatedAt = undefined;
  }
  return {
    slug,
    title: manifest.title ?? slug,
    designDir,
    rootPath: fakeWorkspaceRoot,
    formatVersion: isV2 ? 2 : 1,
    boardCount: boards.length,
    approvedCount: boards.filter((b) => b.status === 'approved').length,
    draftCount: boards.filter((b) => !b.status || b.status === 'draft').length,
    platforms,
    activePacks: manifest.activePacks ?? [],
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export async function listProjects(
  workspaceRoot        ,
)                                                                                {
  const absWorkspaceRoot = resolve(workspaceRoot);
  const designDir = getDesignDir(absWorkspaceRoot);
  const projects                   = [];
  const seenDesignDirs = new Set        ();
  let activeProject                    ;

  const pushUnique = (summary                       )          => {
    if (!summary) return false;
    const key = resolve(summary.designDir);
    if (seenDesignDirs.has(key)) return false;
    seenDesignDirs.add(key);
    projects.push(summary);
    return true;
  };

  const rootSummary = summarizeDesignRoot('default', designDir);
  if (pushUnique(rootSummary)) {
    activeProject = rootSummary .slug;
  }

  const projectsDir = join(designDir, 'projects');
  if (existsSync(projectsDir)) {
    for (const slug of readdirSync(projectsDir).sort()) {
      const subDir = join(projectsDir, slug);
      try {
        if (!statSync(subDir).isDirectory()) continue;
        pushUnique(summarizeDesignRoot(slug, subDir));
      } catch {
        // Skip unreadable entry
      }
    }
  }

  const wsIndexPath = join(designDir, 'workspace.json');
  if (existsSync(wsIndexPath)) {
    try {
      const wsIndex = JSON.parse(readFileSync(wsIndexPath, 'utf8'))                  ;
      if (wsIndex.activeProject) activeProject = wsIndex.activeProject;
      for (const ref of wsIndex.projects ?? []) {
        if (projects.some((p) => p.slug === ref.slug)) continue;
        const abs = resolve(designDir, ref.relDesignDir);
        pushUnique(summarizeDesignRoot(ref.slug, abs));
      }
    } catch {
      // Ignore malformed workspace.json
    }
  }

  const session = readSessionState(absWorkspaceRoot);
  if (session.activeProject) activeProject = session.activeProject;

  // Discover cross-conversation projects from local recent registry & scratch/ directory.
  // Skip global host discovery when inspecting isolated ephemeral temp workspaces in unit tests
  // unless an explicit registry/scratch override is configured.
  const allowGlobalDiscovery =
    !isEphemeralTempPath(absWorkspaceRoot) ||
    Boolean(process.env.AGY_DESIGN_REGISTRY_PATH) ||
    Boolean(process.env.AGY_DESIGN_SCRATCH_DIR);

  const externalProjects                   = [];
  const collectExternalRoot = (rootCandidate        )       => {
    try {
      const absCandidate = resolve(rootCandidate);
      const candDesignDir = getDesignDir(absCandidate);
      if (seenDesignDirs.has(resolve(candDesignDir))) return;
      const slug = basename(absCandidate) || 'project';
      const summary = summarizeDesignRoot(slug, candDesignDir);
      if (summary) {
        seenDesignDirs.add(resolve(summary.designDir));
        externalProjects.push(summary);
      }
    } catch {
      // Skip invalid or inaccessible entries
    }
  };

  if (allowGlobalDiscovery) {
    const registryPath = getRecentProjectsRegistryPath();
    if (registryPath && existsSync(registryPath)) {
      try {
        const raw = JSON.parse(readFileSync(registryPath, 'utf8'))                                        ;
        if (Array.isArray(raw?.projects)) {
          for (const rec of raw.projects) {
            if (rec && typeof rec.rootPath === 'string') {
              collectExternalRoot(rec.rootPath);
            }
          }
        }
      } catch {
        // Ignore malformed registry
      }
    }

    const scratchDir = getScratchProjectsDir();
    if (scratchDir && existsSync(scratchDir)) {
      try {
        const entries = readdirSync(scratchDir).slice(0, 40);
        for (const name of entries) {
          const sub = join(scratchDir, name);
          try {
            if (!statSync(sub).isDirectory()) continue;
            collectExternalRoot(sub);
          } catch {
            // Skip unreadable entry
          }
        }
      } catch {
        // Skip unreadable scratch dir
      }
    }
  }

  externalProjects.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  projects.push(...externalProjects);

  return {
    projects: projects                                             ,
    ...(activeProject ? { activeProject } : {}),
  };
}

export function relativeFromDesign(workspaceRoot        , absPath        )         {
  return relative(getDesignDir(workspaceRoot), absPath).split('\\').join('/');
}
