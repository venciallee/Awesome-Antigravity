import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  boardFileStem,
  boardStem,
  candidateBoardFileStems,
  findBoardUsingStem,
  hashedBoardFileStem,
  isPathRecordedByOtherBoard,
  legacyBoardFileStem,
  recordedBoardPaths,
  type BoardFileRecord,
  type SeparatedBoardFiles,
} from './board-files.ts';
export { boardFileStem };
import type {
  AntigravityProjectEntry,
  AntigravityProjectSummary,
  BoardEntry,
  BoardMetaSidecar,
  BoardPlatform,
  BoardStatus,
  CanvasManifest,
  CommentsFile,
  CrossProjectDraftItem,
  DraftStatusCounts,
  FlowEdge,
  ListAllDraftsResult,
  ProjectManageAction,
  ProjectManifestV2,
  ProjectPreviewBoard,
  ProjectRegistryFile,
  ProjectRegistryRecord,
  ProjectSource,
  ProjectSummary,
  SessionState,
  TweaksConfig,
  WorkspaceIndex,
} from '../types.ts';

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

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function shortHash(input: string | Buffer): string {
  return sha256Hex(input).slice(0, 12);
}

export function makeBoardUid(seed?: string): string {
  const hash = seed
    ? sha256Hex(`${seed}:${Date.now()}:${randomBytes(4).toString('hex')}`)
    : randomBytes(4).toString('hex');
  return `brd_${hash.slice(0, 8)}`;
}

export function getDesignDir(workspaceRoot: string): string {
  return resolve(workspaceRoot, DESIGN_DIR_NAME);
}

export function resolveDesignPath(workspaceRoot: string, relPath: string): string {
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

export function recursiveSortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(recursiveSortKeys);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = recursiveSortKeys(v);
      }
    }
    return out;
  }
  return value;
}

export function atomicWriteFile(filePath: string, content: string | Buffer): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`);
  writeFileSync(tmpPath, content);
  renameSync(tmpPath, filePath);
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  const sorted = recursiveSortKeys(data);
  atomicWriteFile(filePath, `${JSON.stringify(sorted, null, 2)}\n`);
}

export function ensureDesignGitignore(workspaceRoot: string): string {
  const giPath = join(getDesignDir(workspaceRoot), '.gitignore');
  if (!existsSync(giPath)) {
    atomicWriteFile(giPath, DEFAULT_DESIGN_GITIGNORE);
  }
  return giPath;
}

export function detectTopologyFormat(workspaceRoot: string): 1 | 2 {
  const designDir = getDesignDir(workspaceRoot);
  if (existsSync(join(designDir, 'project.json'))) return 2;
  return 1;
}

export function isWorkspaceInitialized(workspaceRoot: string): boolean {
  const designDir = getDesignDir(workspaceRoot);
  return existsSync(join(designDir, 'project.json')) || existsSync(join(designDir, 'canvas.json'));
}

export function readProjectV2Header(workspaceRoot: string): ProjectManifestV2 | null {
  const p = join(getDesignDir(workspaceRoot), 'project.json');
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as ProjectManifestV2;
  } catch {
    return null;
  }
}

function sidecarOwnerId(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<BoardMetaSidecar>;
    return typeof parsed?.id === 'string' ? parsed.id : null;
  } catch {
    return null;
  }
}

function findBoardMetaSidecarV2(
  workspaceRoot: string,
  boardId: string,
): { path: string; stem: string; meta: BoardMetaSidecar } | null {
  const boardsDir = join(getDesignDir(workspaceRoot), 'boards');
  for (const stem of candidateBoardFileStems(boardId)) {
    const p = join(boardsDir, `${stem}.meta.json`);
    if (!existsSync(p)) continue;
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8')) as BoardMetaSidecar;
      if (parsed && parsed.id === boardId) {
        return { path: p, stem, meta: parsed };
      }
    } catch {
      // Ignore unreadable sidecar
    }
  }
  return null;
}

export function readBoardMetaV2(workspaceRoot: string, boardId: string): BoardEntry | null {
  return findBoardMetaSidecarV2(workspaceRoot, boardId)?.meta ?? null;
}

function getSessionPath(workspaceRoot: string): string {
  return join(getDesignDir(workspaceRoot), '.local', 'session.json');
}

export function readSessionState(workspaceRoot: string): SessionState {
  const p = getSessionPath(workspaceRoot);
  if (existsSync(p)) {
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as SessionState;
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

export function writeSessionState(workspaceRoot: string, patch: Partial<SessionState>): SessionState {
  const current = readSessionState(workspaceRoot);
  const next: SessionState = {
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
export function acquireBoardLock(workspaceRoot: string, boardKey: string): () => void {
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
      const code = (err as NodeJS.ErrnoException).code;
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
      const lockErr = new Error(`Board lock busy for ${boardKey}`) as Error & { code?: string };
      lockErr.code = 'ERR_BOARD_LOCKED';
      throw lockErr;
    }
  }
  return () => {};
}

export function withBoardLock<T>(workspaceRoot: string, boardKey: string, fn: () => T): T {
  const release = acquireBoardLock(workspaceRoot, boardKey);
  try {
    return fn();
  } finally {
    release();
  }
}

export function assertBoardMutable(
  board: BoardEntry | undefined,
  opts?: { forceReopen?: boolean },
): void {
  if (!board) return;
  if ((board.status === 'approved' || board.status === 'implemented') && !opts?.forceReopen) {
    const err = new Error(
      `Board "${board.id}" is approved and frozen. Branch it via design_branch_board or reopen explicitly with forceReopen: true.`,
    ) as Error & { code?: string; boardId?: string };
    err.code = 'ERR_BOARD_FROZEN';
    err.boardId = board.id;
    throw err;
  }
}

export function defaultTokensJson(): Record<string, unknown> {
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

export function compileTokensToCss(tokens: Record<string, unknown>): string {
  const lines: string[] = [];
  function walkTokens(node: unknown, prefix: string[]): void {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const rec = node as Record<string, unknown>;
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

export function compileTweaksToCss(tweaks: TweaksConfig): string {
  const globalLines: string[] = [];
  const scoped = new Map<string, string[]>();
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
  const chunks: string[] = [];
  if (globalLines.length > 0) {
    chunks.push(`  :host, :root {\n${globalLines.join('\n')}\n  }`);
  }
  for (const [boardId, decls] of scoped.entries()) {
    chunks.push(`  :host([data-board-id="${boardId}"]) {\n${decls.join('\n')}\n  }`);
  }
  return `@layer tweaks {\n${chunks.join('\n')}\n}\n`;
}

export function boardCommentsPathV2(workspaceRoot: string, boardId: string): string {
  const boardsDir = join(getDesignDir(workspaceRoot), 'boards');
  const existing = findBoardMetaSidecarV2(workspaceRoot, boardId);
  if (existing) {
    return join(boardsDir, `${existing.stem}.comments.json`);
  }
  const plain = legacyBoardFileStem(boardId);
  const hashed = hashedBoardFileStem(boardId);
  const hashedPath = join(boardsDir, `${hashed}.comments.json`);
  if (existsSync(hashedPath)) {
    return hashedPath;
  }
  const plainMetaOwner = sidecarOwnerId(join(boardsDir, `${plain}.meta.json`));
  const plainFree = plainMetaOwner === null || plainMetaOwner === boardId;
  const plainPath = join(boardsDir, `${plain}.comments.json`);
  if (plain === boardId) {
    return plainFree ? plainPath : hashedPath;
  }
  if (plainFree && existsSync(plainPath)) {
    try {
      const parsed = JSON.parse(readFileSync(plainPath, 'utf8')) as Partial<CommentsFile>;
      const threads =
        parsed?.threads && typeof parsed.threads === 'object' && !Array.isArray(parsed.threads)
          ? Object.values(parsed.threads)
          : [];
      if (threads.length > 0 && threads.every((t) => t?.anchor?.boardId === boardId)) {
        return plainPath;
      }
    } catch {
      // Ignore unreadable or malformed comment shard
    }
  }
  return hashedPath;
}

function flowShardPathV2(workspaceRoot: string, sourceBoardId: string): string {
  return join(getDesignDir(workspaceRoot), 'flows', `${boardFileStem(sourceBoardId)}.edges.json`);
}

// Picks the first shard path not yet written in this call (case-insensitive).
function pickFreeShardPath(
  dir: string,
  firstChoice: string,
  boardId: string,
  suffix: string,
  isTakenLower: (lowerPath: string) => boolean,
): string {
  if (!isTakenLower(firstChoice.toLowerCase())) {
    return firstChoice;
  }
  const baseStem = hashedBoardFileStem(boardId);
  let candidate = join(dir, `${baseStem}${suffix}`);
  for (let n = 2; isTakenLower(candidate.toLowerCase()); n += 1) {
    candidate = join(dir, `${baseStem}-${n}${suffix}`);
  }
  return candidate;
}

export function persistBoardSidecarV2(workspaceRoot: string, board: BoardEntry): BoardMetaSidecar {
  const boardsDir = join(getDesignDir(workspaceRoot), 'boards');
  const existing = findBoardMetaSidecarV2(workspaceRoot, board.id);
  let outPath: string;
  if (existing) {
    outPath = existing.path;
  } else {
    const primary = join(boardsDir, `${boardStem(board)}.meta.json`);
    const owner = sidecarOwnerId(primary);
    if (owner !== null && owner !== board.id) {
      const fallback = join(boardsDir, `${hashedBoardFileStem(board.id)}.meta.json`);
      const fallbackOwner = sidecarOwnerId(fallback);
      if (fallbackOwner !== null && fallbackOwner !== board.id) {
        throw new Error(`Board "${board.id}" sidecar collides with existing board "${fallbackOwner}"`);
      }
      outPath = fallback;
    } else {
      outPath = primary;
    }
  }
  const sidecar: BoardMetaSidecar = {
    ...board,
    schemaVersion: 2,
    uid: board.uid ?? makeBoardUid(board.id),
    status: board.status ?? 'draft',
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(outPath, sidecar);
  return sidecar;
}

export function persistEdgesV2(workspaceRoot: string, edges: Record<string, FlowEdge>): void {
  const flowsDir = join(getDesignDir(workspaceRoot), 'flows');
  mkdirSync(flowsDir, { recursive: true });
  const grouped = new Map<string, Record<string, FlowEdge>>();
  for (const edge of Object.values(edges)) {
    const bucket = grouped.get(edge.sourceBoardId) ?? {};
    bucket[edge.id] = edge;
    grouped.set(edge.sourceBoardId, bucket);
  }
  const writtenOwners = new Map<string, string>();
  for (const [sourceBoardId, bucket] of grouped.entries()) {
    const outPath = pickFreeShardPath(
      flowsDir,
      flowShardPathV2(workspaceRoot, sourceBoardId),
      sourceBoardId,
      '.edges.json',
      (lower) => writtenOwners.has(lower),
    );
    writtenOwners.set(outPath.toLowerCase(), sourceBoardId);
    atomicWriteJson(outPath, { schemaVersion: 2, sourceBoardId, edges: bucket });
  }
  for (const name of readdirSync(flowsDir)) {
    if (!name.endsWith('.edges.json')) continue;
    const full = join(flowsDir, name);
    const owner = writtenOwners.get(full.toLowerCase());
    if (owner === undefined) {
      unlinkSync(full);
      continue;
    }
    // On case-sensitive file systems, a stale shard can differ only in letter case.
    let shardOwner: unknown;
    try {
      const parsed = JSON.parse(readFileSync(full, 'utf8')) as { sourceBoardId?: unknown } | null;
      shardOwner =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed.sourceBoardId
          : undefined;
    } catch {
      continue;
    }
    if (shardOwner !== owner) unlinkSync(full);
  }
}

export function separateSharedBoardFiles(
  workspaceRoot: string,
  manifest: Pick<CanvasManifest, 'boards'>,
  board: BoardFileRecord,
): SeparatedBoardFiles | undefined {
  const ownPaths = recordedBoardPaths(board);
  if (ownPaths.length === 0) return undefined;

  const sharedWith = new Set<string>();
  const sharedPathsLower = new Set<string>();
  const sharedFiles: string[] = [];

  for (const relPath of ownPaths) {
    const lower = relPath.toLowerCase();
    let isShared = false;
    for (const other of Object.values(manifest.boards)) {
      if (other.id === board.id) continue;
      for (const otherPath of recordedBoardPaths(other as BoardFileRecord)) {
        if (otherPath.toLowerCase() === lower) {
          sharedWith.add(other.id);
          isShared = true;
        }
      }
    }
    if (isShared && !sharedPathsLower.has(lower)) {
      sharedPathsLower.add(lower);
      sharedFiles.push(relPath);
    }
  }

  if (sharedWith.size === 0) return undefined;

  const targetStem = hashedBoardFileStem(board.id);
  const collision = findBoardUsingStem(manifest, targetStem, board.id);
  if (collision) {
    throw new Error(`Board "${board.id}" file stem "${targetStem}" collides with existing board "${collision}"`);
  }

  const relocate = (oldRel: string, newRel: string): void => {
    if (oldRel.toLowerCase() === newRel.toLowerCase()) return;
    const oldAbs = resolveDesignPath(workspaceRoot, oldRel);
    const newAbs = resolveDesignPath(workspaceRoot, newRel);
    if (existsSync(oldAbs)) {
      atomicWriteFile(newAbs, readFileSync(oldAbs));
      if (!sharedPathsLower.has(oldRel.toLowerCase())) {
        unlinkSync(oldAbs);
      }
    }
  };

  // Copy unrecorded stylesheet/controller layers before changing `board.file`.
  const priorStem = boardStem(board);
  const copyUnrecorded = (oldRel: string, newRel: string): string | undefined => {
    if (isPathRecordedByOtherBoard(manifest, oldRel, board.id)) return undefined;
    const oldAbs = resolveDesignPath(workspaceRoot, oldRel);
    if (!existsSync(oldAbs)) return undefined;
    if (oldRel.toLowerCase() !== newRel.toLowerCase()) {
      atomicWriteFile(resolveDesignPath(workspaceRoot, newRel), readFileSync(oldAbs));
    }
    const lower = oldRel.toLowerCase();
    if (!sharedPathsLower.has(lower)) {
      sharedPathsLower.add(lower);
      sharedFiles.push(oldRel);
    }
    return newRel;
  };

  if (!board.cssFile) {
    const nextCss = copyUnrecorded(`boards/${priorStem}.css`, `boards/${targetStem}.css`);
    if (nextCss) board.cssFile = nextCss;
  } else {
    const nextCss = `boards/${targetStem}.css`;
    relocate(board.cssFile, nextCss);
    board.cssFile = nextCss;
  }

  if (!board.logicFile) {
    const nextLogic = copyUnrecorded(`logic/${priorStem}.js`, `logic/${targetStem}.js`);
    if (nextLogic) board.logicFile = nextLogic;
  } else {
    const nextLogic = `logic/${targetStem}.js`;
    relocate(board.logicFile, nextLogic);
    board.logicFile = nextLogic;
  }

  const ext = board.file.endsWith('.scene.json') ? '.scene.json' : extname(board.file) || '.html';
  const nextFile = `boards/${targetStem}${ext}`;
  relocate(board.file, nextFile);
  board.file = nextFile;

  return {
    sharedWith: [...sharedWith].sort(),
    files: sharedFiles,
  };
}

export function writeManifestBack(
  workspaceRoot: string,
  manifest: CanvasManifest,
  opts?: { touchedBoardIds?: string[]; edgesDirty?: boolean; projectDirty?: boolean },
): void {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    if (opts?.projectDirty !== false) {
      const projectV2: ProjectManifestV2 = {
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
        const found = findBoardMetaSidecarV2(workspaceRoot, boardId);
        if (found) unlinkSync(found.path);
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
  workspaceRoot: string,
  opts?: { title?: string; activePacks?: string[] },
): CanvasManifest {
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
    const parsed = JSON.parse(readFileSync(tokensPath, 'utf8')) as Record<string, unknown>;
    atomicWriteFile(tokensCssPath, compileTokensToCss(parsed));
  }

  const tweaksPath = join(designDir, 'tweaks.json');
  if (!existsSync(tweaksPath)) {
    const initialTweaks: TweaksConfig = { schemaVersion: 1, rev: 1, controls: [] };
    atomicWriteJson(tweaksPath, initialTweaks);
  }

  const commentsPath = join(designDir, 'comments.json');
  if (!existsSync(commentsPath) && detectTopologyFormat(workspaceRoot) === 1) {
    const initialComments: CommentsFile = { schemaVersion: 1, rev: 1, threads: {} };
    atomicWriteJson(commentsPath, initialComments);
  }

  if (detectTopologyFormat(workspaceRoot) === 2) {
    return readManifest(workspaceRoot);
  }

  const manifestPath = join(designDir, 'canvas.json');
  if (!existsSync(manifestPath)) {
    const tokensHash = shortHash(readFileSync(tokensPath));
    const tweaksHash = shortHash(readFileSync(tweaksPath));
    const manifest: CanvasManifest = {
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

function readManifestV2(workspaceRoot: string): CanvasManifest {
  const designDir = getDesignDir(workspaceRoot);
  const proj = JSON.parse(readFileSync(join(designDir, 'project.json'), 'utf8')) as ProjectManifestV2;
  const session = readSessionState(workspaceRoot);
  const boards: Record<string, BoardEntry> = {};
  const boardsDir = join(designDir, 'boards');
  if (existsSync(boardsDir)) {
    for (const file of readdirSync(boardsDir).sort()) {
      if (!file.endsWith('.meta.json')) continue;
      try {
        const meta = JSON.parse(readFileSync(join(boardsDir, file), 'utf8')) as BoardMetaSidecar;
        if (meta && meta.id) {
          boards[meta.id] = meta;
        }
      } catch {
        // Ignore malformed sidecar
      }
    }
  }

  const edges: Record<string, FlowEdge> = {};
  const flowsDir = join(designDir, 'flows');
  if (existsSync(flowsDir)) {
    for (const file of readdirSync(flowsDir).sort()) {
      if (!file.endsWith('.edges.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(flowsDir, file), 'utf8')) as {
          edges?: Record<string, FlowEdge>;
        };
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

export function readManifest(workspaceRoot: string): CanvasManifest {
  const designDir = getDesignDir(workspaceRoot);
  if (existsSync(join(designDir, 'project.json'))) {
    return readManifestV2(workspaceRoot);
  }
  const manifestPath = join(designDir, 'canvas.json');
  if (!existsSync(manifestPath)) {
    return ensureDesignWorkspace(workspaceRoot);
  }
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as CanvasManifest;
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

export function readTweaks(workspaceRoot: string): TweaksConfig {
  const path = join(getDesignDir(workspaceRoot), 'tweaks.json');
  if (!existsSync(path)) return { schemaVersion: 1, rev: 1, controls: [] };
  return JSON.parse(readFileSync(path, 'utf8')) as TweaksConfig;
}

export function readComments(workspaceRoot: string): CommentsFile {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const threads: CommentsFile['threads'] = {};
    const boardsDir = join(designDir, 'boards');
    let rev = 1;
    if (existsSync(boardsDir)) {
      for (const file of readdirSync(boardsDir).sort()) {
        if (!file.endsWith('.comments.json')) continue;
        try {
          const shard = JSON.parse(readFileSync(join(boardsDir, file), 'utf8')) as CommentsFile;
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
        const legacy = JSON.parse(readFileSync(legacyPath, 'utf8')) as CommentsFile;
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
  return JSON.parse(readFileSync(path, 'utf8')) as CommentsFile;
}

// Remove older copies of written threads from shards this call did not write.
function dropStaleThreadCopies(boardsDir: string, writtenLower: Set<string>, writtenIds: Set<string>): void {
  if (writtenIds.size === 0 || !existsSync(boardsDir)) return;
  for (const file of readdirSync(boardsDir)) {
    if (!file.endsWith('.comments.json')) continue;
    const fullPath = join(boardsDir, file);
    if (writtenLower.has(fullPath.toLowerCase())) continue;
    let shard: Record<string, unknown>;
    try {
      const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      shard = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!shard.threads || typeof shard.threads !== 'object' || Array.isArray(shard.threads)) {
      continue;
    }
    const remaining: Record<string, unknown> = {};
    let dropped = false;
    for (const [id, thread] of Object.entries(shard.threads as Record<string, unknown>)) {
      if (writtenIds.has(id)) {
        dropped = true;
      } else {
        remaining[id] = thread;
      }
    }
    if (!dropped) continue;
    if (Object.keys(remaining).length === 0) {
      unlinkSync(fullPath);
    } else {
      atomicWriteJson(fullPath, { ...shard, threads: remaining });
    }
  }
}

export function writeComments(workspaceRoot: string, comments: CommentsFile): void {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const byBoard = new Map<string, CommentsFile['threads']>();
    for (const [id, thread] of Object.entries(comments.threads)) {
      const bId = thread.anchor.boardId || '_general';
      const bucket = byBoard.get(bId) ?? {};
      bucket[id] = thread;
      byBoard.set(bId, bucket);
    }
    const boardsDir = join(designDir, 'boards');
    const writtenLower = new Set<string>();
    for (const [boardId, threads] of byBoard.entries()) {
      const outPath = pickFreeShardPath(
        boardsDir,
        boardCommentsPathV2(workspaceRoot, boardId),
        boardId,
        '.comments.json',
        (lower) => writtenLower.has(lower),
      );
      writtenLower.add(outPath.toLowerCase());
      atomicWriteJson(outPath, {
        schemaVersion: 1,
        rev: comments.rev,
        threads,
      });
    }
    dropStaleThreadCopies(boardsDir, writtenLower, new Set(Object.keys(comments.threads)));
    return;
  }
  atomicWriteJson(join(designDir, 'comments.json'), comments);
}

export function readTokensCss(workspaceRoot: string): string {
  const designDir = getDesignDir(workspaceRoot);
  const cssPath = join(designDir, 'tokens.css');
  if (existsSync(cssPath)) return readFileSync(cssPath, 'utf8');
  const jsonPath = join(designDir, 'tokens.json');
  if (existsSync(jsonPath)) {
    const parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>;
    return compileTokensToCss(parsed);
  }
  return '';
}

export function readBoardSource(workspaceRoot: string, boardId: string): {
  board: BoardEntry;
  source: string;
  contentHash: string;
} {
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
  workspaceRoot: string,
  opts?: { projectSlug?: string },
): Promise<{ migrated: boolean; formatVersion: number; boardsMigrated: number; warnings: string[] }> {
  const warnings: string[] = [];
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

  // Separate boards that share files before writing any v2 layout files.
  const orderedBoards = Object.values(manifest.boards).sort((a, b) => {
    const aPlain = legacyBoardFileStem(a.id) === a.id ? 1 : 0;
    const bPlain = legacyBoardFileStem(b.id) === b.id ? 1 : 0;
    if (aPlain !== bPlain) return aPlain - bPlain;
    return a.id.localeCompare(b.id);
  });
  for (const board of orderedBoards) {
    const separated = separateSharedBoardFiles(targetRoot, manifest, board as BoardFileRecord);
    if (separated) {
      const quoted = [board.id, ...separated.sharedWith].map((id) => `"${id}"`);
      const boardList =
        quoted.length === 2
          ? `${quoted[0]} and ${quoted[1]}`
          : `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}`;
      const checkTarget = quoted.length === 2 ? 'both' : 'them';
      warnings.push(
        `Boards ${boardList} shared files. "${board.id}" now has its own copies; check ${checkTarget}, because the shared files held only the board saved last.`,
      );
    }
  }

  if (opts?.projectSlug) {
    const slug = opts.projectSlug.replace(/[^a-zA-Z0-9_-]/g, '-');
    const projDesignDir = join(baseDesignDir, 'projects', slug);
    mkdirSync(join(projDesignDir, 'boards'), { recursive: true });
    mkdirSync(join(projDesignDir, 'flows'), { recursive: true });
    const wsIndexPath = join(baseDesignDir, 'workspace.json');
    const wsIndex: WorkspaceIndex = existsSync(wsIndexPath)
      ? (JSON.parse(readFileSync(wsIndexPath, 'utf8')) as WorkspaceIndex)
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

  const projectV2: ProjectManifestV2 = {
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

export function isEphemeralTempPath(targetPath: string): boolean {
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

export function hasExplicitRegistryOverride(): boolean {
  return (
    Boolean(process.env.AGY_DESIGN_REGISTRY_PATH) ||
    Boolean(process.env.AGY_DESIGN_PROJECTS_DIR) ||
    Boolean(process.env.AGY_DESIGN_SCRATCH_DIR)
  );
}

function getRecentProjectsRegistryPath(): string | null {
  const override = process.env.AGY_DESIGN_REGISTRY_PATH;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  return join(homedir(), '.gemini', 'antigravity', 'agy-design-projects.json');
}

export function getStandaloneProjectsDir(): string | null {
  const override = process.env.AGY_DESIGN_PROJECTS_DIR;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  const regOverride = process.env.AGY_DESIGN_REGISTRY_PATH;
  if (regOverride === 'none' || regOverride === 'off') return null;
  if (regOverride && regOverride.trim()) {
    return join(dirname(resolve(regOverride.trim())), 'design-projects');
  }
  return join(homedir(), '.gemini', 'antigravity', 'design-projects');
}

function getScratchProjectsDir(): string | null {
  const override = process.env.AGY_DESIGN_SCRATCH_DIR;
  if (override === 'none' || override === 'off') return null;
  if (override && override.trim()) return resolve(override.trim());
  if (process.env.AGY_DESIGN_REGISTRY_PATH) return null;
  return join(homedir(), '.gemini', 'antigravity', 'scratch');
}

function isStrictDescendantPath(childPath: string, parentPath: string | null): boolean {
  if (!parentPath) return false;
  const absChild = resolve(childPath);
  const absParent = resolve(parentPath);
  if (absChild === absParent) return false;
  const prefix = absParent.endsWith(sep) ? absParent : `${absParent}${sep}`;
  if (!absChild.startsWith(prefix)) return false;
  // Verify real paths too when both exist on disk to prevent symlink escapes
  if (existsSync(absChild) && existsSync(absParent)) {
    try {
      const realChild = realpathSync(absChild);
      const realParent = realpathSync(absParent);
      if (realChild === realParent) return false;
      const realPrefix = realParent.endsWith(sep) ? realParent : `${realParent}${sep}`;
      if (!realChild.startsWith(realPrefix)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function detectProjectSource(rootPath: string): ProjectSource {
  const absRoot = resolve(rootPath);
  const standaloneDir = getStandaloneProjectsDir();
  const scratchDir = getScratchProjectsDir();

  // If strictly inside a managed standalone/scratch folder and not itself a git repo, treat as standalone
  if (
    (isStrictDescendantPath(absRoot, standaloneDir) || isStrictDescendantPath(absRoot, scratchDir)) &&
    !existsSync(join(absRoot, '.git'))
  ) {
    return 'standalone';
  }

  const home = resolve(homedir());
  let cursor = absRoot;
  for (let depth = 0; depth < 20; depth += 1) {
    if (cursor === home && absRoot !== home) break;
    if (existsSync(join(cursor, '.git'))) {
      return 'repo';
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return 'standalone';
}

function readProjectRegistry(): ProjectRegistryFile {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath || !existsSync(registryPath)) {
    return { schemaVersion: 3, antigravityProjects: [], projects: [] };
  }
  try {
    const raw = JSON.parse(readFileSync(registryPath, 'utf8')) as Partial<ProjectRegistryFile>;
    const seen = new Set<string>();
    const projects: ProjectRegistryRecord[] = [];
    if (Array.isArray(raw?.projects)) {
      for (const item of raw.projects) {
        if (!item || typeof item.rootPath !== 'string' || !item.rootPath.trim()) continue;
        const abs = resolve(item.rootPath);
        if (seen.has(abs)) continue;
        seen.add(abs);
        const linkedWorkspacePath =
          typeof item.linkedWorkspacePath === 'string' && item.linkedWorkspacePath.trim()
            ? resolve(item.linkedWorkspacePath.trim())
            : undefined;
        const linkedProjectId =
          typeof item.linkedProjectId === 'string' && item.linkedProjectId.trim()
            ? item.linkedProjectId.trim()
            : undefined;
        projects.push({
          rootPath: abs,
          ...(typeof item.title === 'string' && item.title.trim() ? { title: item.title.trim() } : {}),
          ...(item.source === 'repo' || item.source === 'standalone' ? { source: item.source } : {}),
          ...(typeof item.archived === 'boolean' ? { archived: item.archived } : {}),
          ...(linkedWorkspacePath ? { linkedWorkspacePath } : {}),
          ...(linkedProjectId ? { linkedProjectId } : {}),
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date(0).toISOString(),
        });
      }
    }

    const seenAg = new Set<string>();
    const antigravityProjects: AntigravityProjectEntry[] = [];
    if (Array.isArray(raw?.antigravityProjects)) {
      for (const entry of raw.antigravityProjects) {
        if (!entry || typeof entry.workspacePath !== 'string' || !entry.workspacePath.trim()) continue;
        const absWs = resolve(entry.workspacePath.trim());
        if (seenAg.has(absWs)) continue;
        seenAg.add(absWs);
        const name =
          typeof entry.name === 'string' && entry.name.trim()
            ? entry.name.trim()
            : basename(absWs) || absWs;
        const projectId =
          typeof entry.projectId === 'string' && entry.projectId.trim()
            ? entry.projectId.trim()
            : undefined;
        const defaultDesignProjectRoot =
          typeof entry.defaultDesignProjectRoot === 'string' && entry.defaultDesignProjectRoot.trim()
            ? resolve(entry.defaultDesignProjectRoot.trim())
            : undefined;
        antigravityProjects.push({
          workspacePath: absWs,
          name,
          ...(projectId ? { projectId } : {}),
          ...(defaultDesignProjectRoot ? { defaultDesignProjectRoot } : {}),
          lastSeenAt: typeof entry.lastSeenAt === 'string' ? entry.lastSeenAt : new Date(0).toISOString(),
        });
      }
    }

    const activeProjectRoot =
      typeof raw?.activeProjectRoot === 'string' && raw.activeProjectRoot.trim()
        ? resolve(raw.activeProjectRoot)
        : undefined;
    const currentAntigravityWorkspace =
      typeof raw?.currentAntigravityWorkspace === 'string' && raw.currentAntigravityWorkspace.trim()
        ? resolve(raw.currentAntigravityWorkspace.trim())
        : undefined;
    return {
      schemaVersion: 3,
      ...(activeProjectRoot ? { activeProjectRoot } : {}),
      ...(currentAntigravityWorkspace ? { currentAntigravityWorkspace } : {}),
      antigravityProjects,
      projects,
    };
  } catch {
    return { schemaVersion: 3, antigravityProjects: [], projects: [] };
  }
}

const MAX_REGISTRY_PROJECTS = 200;
const MAX_STANDALONE_SCAN = 200;
const MAX_SCRATCH_SCAN = 100;

function writeProjectRegistry(registry: ProjectRegistryFile): void {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath) return;
  const agProjects = (registry.antigravityProjects ?? []).slice(0, MAX_REGISTRY_PROJECTS).map((entry) => ({
    workspacePath: resolve(entry.workspacePath),
    name: entry.name.trim() || basename(resolve(entry.workspacePath)) || 'Project',
    ...(entry.projectId?.trim() ? { projectId: entry.projectId.trim() } : {}),
    ...(entry.defaultDesignProjectRoot?.trim()
      ? { defaultDesignProjectRoot: resolve(entry.defaultDesignProjectRoot.trim()) }
      : {}),
    lastSeenAt: entry.lastSeenAt || new Date().toISOString(),
  }));
  const payload: ProjectRegistryFile = {
    schemaVersion: 3,
    ...(registry.activeProjectRoot ? { activeProjectRoot: resolve(registry.activeProjectRoot) } : {}),
    ...(registry.currentAntigravityWorkspace
      ? { currentAntigravityWorkspace: resolve(registry.currentAntigravityWorkspace) }
      : {}),
    ...(agProjects.length > 0 ? { antigravityProjects: agProjects } : {}),
    projects: registry.projects.slice(0, MAX_REGISTRY_PROJECTS),
  };
  atomicWriteJson(registryPath, payload);
}

export function readCurrentAntigravityWorkspace(): string | undefined {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath) return undefined;
  const registry = readProjectRegistry();
  if (!registry.currentAntigravityWorkspace) return undefined;
  const abs = resolve(registry.currentAntigravityWorkspace);
  if (!hasExplicitRegistryOverride() && isEphemeralTempPath(abs)) return undefined;
  return abs;
}

export function registerAntigravityProject(input: {
  workspacePath: string;
  projectId?: string;
  name?: string;
  setCurrent?: boolean;
}): {
  ok: true;
  project: AntigravityProjectEntry;
  defaultDesignProjectRoot?: string;
  linkedDesignRoots: string[];
} {
  const absWs = resolve(String(input.workspacePath ?? '').trim());
  const now = new Date().toISOString();
  const cleanProjectId =
    typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : undefined;
  const cleanName =
    typeof input.name === 'string' && input.name.trim() ? input.name.trim() : basename(absWs) || absWs;

  const registry = readProjectRegistry();
  const agList = [...(registry.antigravityProjects ?? [])];
  const existingIdx = agList.findIndex((e) => resolve(e.workspacePath) === absWs);
  const existing = existingIdx >= 0 ? agList[existingIdx] : undefined;

  // Resolve any existing linked or repo-native default without creating files on disk
  let defaultRoot = existing?.defaultDesignProjectRoot
    ? resolve(existing.defaultDesignProjectRoot)
    : undefined;
  if (defaultRoot && !isWorkspaceInitialized(defaultRoot)) {
    defaultRoot = undefined;
  }

  const linkedRecs = registry.projects.filter(
    (p) => !p.archived && p.linkedWorkspacePath && resolve(p.linkedWorkspacePath) === absWs && isWorkspaceInitialized(p.rootPath),
  );
  if (!defaultRoot) {
    if (linkedRecs[0]) {
      defaultRoot = resolve(linkedRecs[0].rootPath);
    } else if (isWorkspaceInitialized(absWs)) {
      defaultRoot = absWs;
    }
  }

  const nextEntry: AntigravityProjectEntry = {
    workspacePath: absWs,
    name: existing?.name && !input.name?.trim() ? existing.name : cleanName,
    ...(cleanProjectId || existing?.projectId ? { projectId: cleanProjectId ?? existing?.projectId } : {}),
    ...(defaultRoot ? { defaultDesignProjectRoot: defaultRoot } : {}),
    lastSeenAt: now,
  };

  const nextAgList = [nextEntry, ...agList.filter((e) => resolve(e.workspacePath) !== absWs)].slice(0, 60);

  // Backfill linkedProjectId onto records already linked to this workspace
  const nextProjects = cleanProjectId
    ? registry.projects.map((p) => {
        const effLink = p.linkedWorkspacePath
          ? resolve(p.linkedWorkspacePath)
          : p.source === 'repo'
            ? resolve(p.rootPath)
            : undefined;
        if (effLink === absWs && p.linkedProjectId !== cleanProjectId) {
          return { ...p, linkedProjectId: cleanProjectId };
        }
        return p;
      })
    : registry.projects;

  const shouldPersist = hasExplicitRegistryOverride() || !isEphemeralTempPath(absWs);
  if (shouldPersist) {
    writeProjectRegistry({
      ...registry,
      ...(input.setCurrent ? { currentAntigravityWorkspace: absWs } : {}),
      // Sync activeProjectRoot ONLY when this Antigravity workspace already has a linked default design project
      ...(input.setCurrent && defaultRoot ? { activeProjectRoot: defaultRoot } : {}),
      antigravityProjects: nextAgList,
      projects: nextProjects,
    });
  }

  const linkedRootsSet = new Set<string>(linkedRecs.map((r) => resolve(r.rootPath)));
  if (isWorkspaceInitialized(absWs)) linkedRootsSet.add(absWs);
  if (defaultRoot) linkedRootsSet.add(defaultRoot);

  return {
    ok: true,
    project: nextEntry,
    ...(defaultRoot ? { defaultDesignProjectRoot: defaultRoot } : {}),
    linkedDesignRoots: [...linkedRootsSet],
  };
}

export function resolveDesignProjectForWorkspace(workspacePath: string): {
  designProjectRoot: string;
  matchedBy: 'binding-default' | 'linked-project' | 'repo-design-dir';
} | null {
  const absWs = resolve(workspacePath);
  const registry = readProjectRegistry();
  const agEntry = (registry.antigravityProjects ?? []).find((e) => resolve(e.workspacePath) === absWs);
  if (agEntry?.defaultDesignProjectRoot) {
    const defRoot = resolve(agEntry.defaultDesignProjectRoot);
    const defRec = registry.projects.find((p) => resolve(p.rootPath) === defRoot);
    if (!defRec?.archived && isWorkspaceInitialized(defRoot)) {
      return { designProjectRoot: defRoot, matchedBy: 'binding-default' };
    }
  }

  const linked = registry.projects
    .filter(
      (p) =>
        !p.archived &&
        p.linkedWorkspacePath &&
        resolve(p.linkedWorkspacePath) === absWs &&
        isWorkspaceInitialized(p.rootPath),
    )
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  if (linked[0]) {
    return { designProjectRoot: resolve(linked[0].rootPath), matchedBy: 'linked-project' };
  }

  if (isWorkspaceInitialized(absWs)) {
    const selfRec = registry.projects.find((p) => resolve(p.rootPath) === absWs);
    if (!selfRec?.archived) {
      return { designProjectRoot: absWs, matchedBy: 'repo-design-dir' };
    }
  }

  return null;
}

export function resolveCodeWorkspaceRoot(designProjectRoot: string, explicitCodeRoot?: string): string {
  if (explicitCodeRoot && explicitCodeRoot.trim()) {
    return resolve(explicitCodeRoot.trim());
  }
  const absDesign = resolve(designProjectRoot);
  const registry = readProjectRegistry();
  const rec = registry.projects.find((p) => resolve(p.rootPath) === absDesign);
  if (rec?.linkedWorkspacePath) {
    const linked = resolve(rec.linkedWorkspacePath);
    if (existsSync(linked)) return linked;
  }
  return absDesign;
}

export function resolveLinkedAntigravityProjectId(designProjectRoot: string): string | undefined {
  const absDesign = resolve(designProjectRoot);
  const registry = readProjectRegistry();
  const rec = registry.projects.find((p) => resolve(p.rootPath) === absDesign);
  if (rec?.linkedProjectId?.trim()) return rec.linkedProjectId.trim();
  const wsPath = rec?.linkedWorkspacePath
    ? resolve(rec.linkedWorkspacePath)
    : rec?.source === 'repo' || detectProjectSource(absDesign) === 'repo'
      ? absDesign
      : undefined;
  if (!wsPath) return undefined;
  const ag = (registry.antigravityProjects ?? []).find((e) => resolve(e.workspacePath) === wsPath);
  return ag?.projectId?.trim() || undefined;
}

export function listAntigravityProjects(): AntigravityProjectSummary[] {
  const registry = readProjectRegistry();
  const byWs = new Map<string, AntigravityProjectEntry>();

  for (const ag of registry.antigravityProjects ?? []) {
    byWs.set(resolve(ag.workspacePath), ag);
  }
  for (const rec of registry.projects) {
    if (rec.archived) continue;
    const effWs = rec.linkedWorkspacePath
      ? resolve(rec.linkedWorkspacePath)
      : rec.source === 'repo'
        ? resolve(rec.rootPath)
        : undefined;
    if (!effWs) continue;
    if (!byWs.has(effWs)) {
      byWs.set(effWs, {
        workspacePath: effWs,
        name: basename(effWs) || effWs,
        ...(rec.linkedProjectId ? { projectId: rec.linkedProjectId } : {}),
        ...(isWorkspaceInitialized(rec.rootPath) ? { defaultDesignProjectRoot: resolve(rec.rootPath) } : {}),
        lastSeenAt: rec.updatedAt || new Date(0).toISOString(),
      });
    }
  }

  const summaries: AntigravityProjectSummary[] = [];
  for (const [absWs, entry] of byWs.entries()) {
    const linkedRoots = new Set<string>();
    for (const rec of registry.projects) {
      if (rec.archived) continue;
      const effWs = rec.linkedWorkspacePath
        ? resolve(rec.linkedWorkspacePath)
        : rec.source === 'repo'
          ? resolve(rec.rootPath)
          : undefined;
      if (effWs === absWs && isWorkspaceInitialized(rec.rootPath)) {
        linkedRoots.add(resolve(rec.rootPath));
      }
    }
    const hasRepoDesignDir = isWorkspaceInitialized(absWs);
    if (hasRepoDesignDir) linkedRoots.add(absWs);
    const validDefault =
      entry.defaultDesignProjectRoot && isWorkspaceInitialized(entry.defaultDesignProjectRoot)
        ? resolve(entry.defaultDesignProjectRoot)
        : linkedRoots.size > 0
          ? [...linkedRoots][0]
          : undefined;
    summaries.push({
      workspacePath: absWs,
      name: entry.name,
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      ...(validDefault ? { defaultDesignProjectRoot: validDefault } : {}),
      lastSeenAt: entry.lastSeenAt,
      linkedDesignCount: linkedRoots.size,
      hasRepoDesignDir,
    });
  }

  summaries.sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
  return summaries;
}

export function linkDesignProject(input: {
  designProjectRoot: string;
  workspacePath: string;
  projectId?: string;
  projectName?: string;
  setAsDefault?: boolean;
}): {
  ok: true;
  designProjectRoot: string;
  linkedWorkspacePath: string;
  isProjectDefault: boolean;
  project: ProjectSummary;
} {
  const absDesign = resolve(String(input.designProjectRoot ?? '').trim());
  const absWs = resolve(String(input.workspacePath ?? '').trim());
  if (!isWorkspaceInitialized(absDesign)) {
    throw new Error(`Design project not found at ${absDesign}`);
  }
  const now = new Date().toISOString();
  const registry = readProjectRegistry();
  const manifest = readManifest(absDesign);
  const existingRec = registry.projects.find((p) => resolve(p.rootPath) === absDesign);
  const agList = [...(registry.antigravityProjects ?? [])];
  const existingAg = agList.find((e) => resolve(e.workspacePath) === absWs);

  const resolvedProjectId =
    (typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : undefined) ??
    existingAg?.projectId ??
    existingRec?.linkedProjectId;
  const resolvedName =
    (typeof input.projectName === 'string' && input.projectName.trim() ? input.projectName.trim() : undefined) ??
    existingAg?.name ??
    (basename(absWs) || absWs);

  const shouldBeDefault =
    input.setAsDefault === true ||
    !existingAg?.defaultDesignProjectRoot ||
    !isWorkspaceInitialized(existingAg.defaultDesignProjectRoot);

  // If moving link away from a previous workspace where this board was default, clear/reassign old default
  const prevLinkedWs = existingRec?.linkedWorkspacePath ? resolve(existingRec.linkedWorkspacePath) : undefined;

  const updatedRec: ProjectRegistryRecord = {
    rootPath: absDesign,
    title: existingRec?.title ?? manifest.title,
    source: existingRec?.source ?? detectProjectSource(absDesign),
    ...(existingRec?.archived !== undefined ? { archived: existingRec.archived } : {}),
    linkedWorkspacePath: absWs,
    ...(resolvedProjectId ? { linkedProjectId: resolvedProjectId } : {}),
    updatedAt: now,
  };
  const nextProjects = [
    updatedRec,
    ...registry.projects.filter((p) => resolve(p.rootPath) !== absDesign),
  ].slice(0, 60);

  const nextAgList: AntigravityProjectEntry[] = [];
  for (const ag of agList) {
    const wsKey = resolve(ag.workspacePath);
    if (wsKey === absWs) continue;
    if (prevLinkedWs && wsKey === prevLinkedWs && ag.defaultDesignProjectRoot && resolve(ag.defaultDesignProjectRoot) === absDesign) {
      const replacement = nextProjects.find(
        (p) => !p.archived && p.linkedWorkspacePath && resolve(p.linkedWorkspacePath) === prevLinkedWs && isWorkspaceInitialized(p.rootPath),
      );
      nextAgList.push({
        ...ag,
        ...(replacement ? { defaultDesignProjectRoot: resolve(replacement.rootPath) } : { defaultDesignProjectRoot: undefined }),
      });
    } else {
      nextAgList.push(ag);
    }
  }

  const nextAgEntry: AntigravityProjectEntry = {
    workspacePath: absWs,
    name: resolvedName,
    ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
    defaultDesignProjectRoot: shouldBeDefault ? absDesign : resolve(existingAg!.defaultDesignProjectRoot!),
    lastSeenAt: now,
  };
  nextAgList.unshift(nextAgEntry);

  writeProjectRegistry({
    ...registry,
    activeProjectRoot: registry.activeProjectRoot ?? absDesign,
    antigravityProjects: nextAgList,
    projects: nextProjects,
  });

  const project = summarizeDesignRoot(basename(absDesign) || 'project', getDesignDir(absDesign), {
    source: updatedRec.source,
    archived: Boolean(updatedRec.archived),
    linkedWorkspacePath: absWs,
    linkedProjectName: resolvedName,
    linkedProjectId: resolvedProjectId,
    isProjectDefault: resolve(nextAgEntry.defaultDesignProjectRoot!) === absDesign,
  });
  if (!project) {
    throw new Error(`Failed to summarize design project at ${absDesign}`);
  }
  return {
    ok: true,
    designProjectRoot: absDesign,
    linkedWorkspacePath: absWs,
    isProjectDefault: resolve(nextAgEntry.defaultDesignProjectRoot!) === absDesign,
    project,
  };
}

export function unlinkDesignProject(input: {
  designProjectRoot: string;
}): {
  ok: true;
  designProjectRoot: string;
  previousWorkspacePath?: string;
} {
  const absDesign = resolve(String(input.designProjectRoot ?? '').trim());
  const registry = readProjectRegistry();
  const existing = registry.projects.find((p) => resolve(p.rootPath) === absDesign);
  const prevWs = existing?.linkedWorkspacePath ? resolve(existing.linkedWorkspacePath) : undefined;

  const nextProjects = registry.projects.map((p) => {
    if (resolve(p.rootPath) !== absDesign) return p;
    const { linkedWorkspacePath: _w, linkedProjectId: _id, ...rest } = p;
    return { ...rest, updatedAt: new Date().toISOString() };
  });

  const nextAgList = (registry.antigravityProjects ?? []).map((ag) => {
    if (ag.defaultDesignProjectRoot && resolve(ag.defaultDesignProjectRoot) === absDesign) {
      const wsKey = resolve(ag.workspacePath);
      const fallback = nextProjects.find(
        (p) =>
          !p.archived &&
          resolve(p.rootPath) !== absDesign &&
          ((p.linkedWorkspacePath && resolve(p.linkedWorkspacePath) === wsKey) ||
            (p.source === 'repo' && resolve(p.rootPath) === wsKey)) &&
          isWorkspaceInitialized(p.rootPath),
      );
      const { defaultDesignProjectRoot: _d, ...restAg } = ag;
      return fallback
        ? { ...restAg, defaultDesignProjectRoot: resolve(fallback.rootPath) }
        : restAg;
    }
    return ag;
  });

  writeProjectRegistry({
    ...registry,
    antigravityProjects: nextAgList,
    projects: nextProjects,
  });

  return {
    ok: true,
    designProjectRoot: absDesign,
    ...(prevWs ? { previousWorkspacePath: prevWs } : {}),
  };
}

export function setProjectDefaultDesign(input: {
  workspacePath: string;
  designProjectRoot: string;
}): {
  ok: true;
  workspacePath: string;
  defaultDesignProjectRoot: string;
  project: ProjectSummary;
} {
  const linked = linkDesignProject({
    designProjectRoot: input.designProjectRoot,
    workspacePath: input.workspacePath,
    setAsDefault: true,
  });
  return {
    ok: true,
    workspacePath: linked.linkedWorkspacePath,
    defaultDesignProjectRoot: linked.designProjectRoot,
    project: linked.project,
  };
}

export function listLinkedDesignProjectsForWorkspace(workspacePath: string): {
  workspacePath: string;
  projectName: string;
  projectId?: string;
  defaultDesignProjectRoot?: string;
  linkedProjects: ProjectSummary[];
} {
  const absWs = resolve(workspacePath);
  const registry = readProjectRegistry();
  const ag = (registry.antigravityProjects ?? []).find((e) => resolve(e.workspacePath) === absWs);
  const projectName = ag?.name || basename(absWs) || absWs;
  const projectId = ag?.projectId;
  const defaultRoot =
    ag?.defaultDesignProjectRoot && isWorkspaceInitialized(ag.defaultDesignProjectRoot)
      ? resolve(ag.defaultDesignProjectRoot)
      : undefined;

  const seen = new Set<string>();
  const linkedProjects: ProjectSummary[] = [];

  const pushRoot = (root: string, rec?: ProjectRegistryRecord): void => {
    const abs = resolve(root);
    if (seen.has(abs) || !isWorkspaceInitialized(abs)) return;
    if (rec?.archived) return;
    seen.add(abs);
    const summary = summarizeDesignRoot(basename(abs) || 'project', getDesignDir(abs), {
      source: rec?.source ?? detectProjectSource(abs),
      archived: false,
      linkedWorkspacePath: absWs,
      linkedProjectName: projectName,
      linkedProjectId: rec?.linkedProjectId ?? projectId,
      isProjectDefault: Boolean(defaultRoot && abs === defaultRoot),
    });
    if (summary) linkedProjects.push(summary);
  };

  for (const rec of registry.projects) {
    if (rec.archived) continue;
    const effWs = rec.linkedWorkspacePath
      ? resolve(rec.linkedWorkspacePath)
      : rec.source === 'repo'
        ? resolve(rec.rootPath)
        : undefined;
    if (effWs === absWs) {
      pushRoot(rec.rootPath, rec);
    }
  }
  if (isWorkspaceInitialized(absWs)) {
    const selfRec = registry.projects.find((p) => resolve(p.rootPath) === absWs);
    pushRoot(absWs, selfRec);
  }

  // Ensure exactly one default if defaultRoot was unset and linked projects exist
  const effectiveDefault = defaultRoot ?? linkedProjects[0]?.rootPath;
  if (effectiveDefault) {
    for (const p of linkedProjects) {
      p.isProjectDefault = Boolean(p.rootPath && resolve(p.rootPath) === resolve(effectiveDefault));
    }
  }

  return {
    workspacePath: absWs,
    projectName,
    ...(projectId ? { projectId } : {}),
    ...(effectiveDefault ? { defaultDesignProjectRoot: effectiveDefault } : {}),
    linkedProjects,
  };
}

export function readActiveProjectRoot(): string | undefined {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath) return undefined;
  const registry = readProjectRegistry();
  if (!registry.activeProjectRoot) return undefined;
  const abs = resolve(registry.activeProjectRoot);
  if (!hasExplicitRegistryOverride() && isEphemeralTempPath(abs)) return undefined;
  if (!isWorkspaceInitialized(abs)) return undefined;
  return abs;
}

export function recordRecentProject(
  workspaceRoot: string,
  opts?: {
    title?: string;
    source?: ProjectSource;
    archived?: boolean;
    setActive?: boolean;
    linkedWorkspacePath?: string;
    linkedProjectId?: string;
  },
): void {
  const registryPath = getRecentProjectsRegistryPath();
  if (!registryPath) return;
  const absRoot = resolve(workspaceRoot);
  if (!hasExplicitRegistryOverride() && isEphemeralTempPath(absRoot)) return;
  const designDir = getDesignDir(absRoot);
  if (!existsSync(join(designDir, 'canvas.json')) && !existsSync(join(designDir, 'project.json'))) {
    return;
  }
  try {
    const registry = readProjectRegistry();
    const existing = registry.projects.find((e) => resolve(e.rootPath) === absRoot);
    let manifestTitle = opts?.title;
    if (!manifestTitle) {
      try {
        manifestTitle = readManifest(absRoot).title;
      } catch {
        manifestTitle = existing?.title;
      }
    }
    const now = new Date().toISOString();
    const linkedWorkspacePath =
      opts?.linkedWorkspacePath !== undefined
        ? opts.linkedWorkspacePath
          ? resolve(opts.linkedWorkspacePath)
          : undefined
        : existing?.linkedWorkspacePath;
    const linkedProjectId =
      opts?.linkedProjectId !== undefined
        ? opts.linkedProjectId || undefined
        : existing?.linkedProjectId;
    const nextRecord: ProjectRegistryRecord = {
      rootPath: absRoot,
      ...(manifestTitle ? { title: manifestTitle } : {}),
      source: opts?.source ?? existing?.source ?? detectProjectSource(absRoot),
      ...(opts?.archived !== undefined
        ? { archived: opts.archived }
        : existing?.archived !== undefined
          ? { archived: existing.archived }
          : {}),
      ...(linkedWorkspacePath ? { linkedWorkspacePath } : {}),
      ...(linkedProjectId ? { linkedProjectId } : {}),
      updatedAt: now,
    };
    const nextProjects: ProjectRegistryRecord[] = [
      nextRecord,
      ...registry.projects.filter((e) => resolve(e.rootPath) !== absRoot),
    ].slice(0, MAX_REGISTRY_PROJECTS);
    writeProjectRegistry({
      ...registry,
      ...(opts?.setActive
        ? { activeProjectRoot: absRoot }
        : registry.activeProjectRoot
          ? { activeProjectRoot: registry.activeProjectRoot }
          : {}),
      projects: nextProjects,
    });
  } catch {
    // Non-fatal: registry persistence must never break design tools
  }
}

function getLatestBoardMtimeIso(workspaceRoot: string, board: BoardEntry, fallbackIso?: string): string | undefined {
  let latestMs = 0;

  const candidates: string[] = [];
  try {
    candidates.push(resolveDesignPath(workspaceRoot, board.file));
  } catch {
    // Ignore invalid path
  }
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const sidecar = findBoardMetaSidecarV2(workspaceRoot, board.id);
    if (sidecar) candidates.push(sidecar.path);
  }
  for (const p of candidates) {
    try {
      if (existsSync(p)) {
        const ms = statSync(p).mtimeMs;
        if (ms > latestMs) latestMs = ms;
      }
    } catch {
      // Skip unreadable file
    }
  }
  return latestMs > 0 ? new Date(latestMs).toISOString() : fallbackIso;
}

const PLATFORM_DISPLAY_RANK: Record<string, number> = {
  ios: 0,
  android: 1,
  miniprogram: 2,
  web: 3,
  macos: 4,
  deck: 5,
  '3d': 6,
  motion: 7,
  doc: 90,
};

function isSpecDocumentBoard(board: Pick<BoardEntry, 'id' | 'label' | 'platform'>): boolean {
  const id = (board.id ?? '').toLowerCase();
  const label = (board.label ?? '').toLowerCase();
  return (
    /^(?:00-)?ue-spec\b|spec-sheet|design-rfc/.test(id) ||
    /ue specification|design rfc/.test(label)
  );
}

function getPreviewBoardPriority(board: Pick<BoardEntry, 'id' | 'label' | 'platform'>): number {
  if (isSpecDocumentBoard(board)) return 2;
  if ((board.platform ?? '').toLowerCase() === 'doc') return 1;
  return 0;
}

export function sortPlatformsForDisplay(platforms: readonly string[]): string[] {
  return [...new Set(platforms.filter(Boolean))].sort((a, b) => {
    const ra = PLATFORM_DISPLAY_RANK[a.toLowerCase()] ?? 20;
    const rb = PLATFORM_DISPLAY_RANK[b.toLowerCase()] ?? 20;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

export function selectPreviewBoards(boards: readonly BoardEntry[], limit = 2): ProjectPreviewBoard[] {
  const visibleBoards = boards.filter((b) => !b.hidden && b.status !== 'archived');
  const pool = visibleBoards.length > 0 ? visibleBoards : boards;
  const prioritized = pool
    .map((board, index) => ({ board, index, prio: getPreviewBoardPriority(board) }))
    .sort((a, b) => a.prio - b.prio || a.index - b.index)
    .slice(0, limit);
  return prioritized.map(({ board: b }) => ({
    id: b.id,
    label: b.label,
    platform: b.platform,
    w: b.w,
    h: b.h,
    ...(b.contentHash ? { contentHash: b.contentHash } : {}),
    ...(b.dominantBg ? { dominantBg: b.dominantBg } : {}),
    status: b.status ?? 'draft',
  }));
}

function summarizeDesignRoot(
  slug: string,
  designDir: string,
  meta?: {
    source?: ProjectSource;
    archived?: boolean;
    linkedWorkspacePath?: string;
    linkedProjectName?: string;
    linkedProjectId?: string;
    isProjectDefault?: boolean;
  },
): ProjectSummary | null {
  const projectJson = join(designDir, 'project.json');
  const canvasJson = join(designDir, 'canvas.json');
  const isV2 = existsSync(projectJson);
  if (!isV2 && !existsSync(canvasJson)) {
    return null;
  }
  const fakeWorkspaceRoot = dirname(designDir);
  const manifest = isV2
    ? readManifestV2(fakeWorkspaceRoot)
    : (JSON.parse(readFileSync(canvasJson, 'utf8')) as CanvasManifest);
  const boards = Object.values(manifest.boards ?? {});
  const platforms = sortPlatformsForDisplay(boards.map((b) => b.platform));
  let updatedAtMs = 0;
  try {
    updatedAtMs = Math.max(updatedAtMs, statSync(isV2 ? projectJson : canvasJson).mtimeMs);
  } catch {
    // Ignore
  }
  for (const b of boards) {
    const bIso = getLatestBoardMtimeIso(fakeWorkspaceRoot, b);
    if (bIso) {
      const ms = Date.parse(bIso);
      if (!Number.isNaN(ms) && ms > updatedAtMs) updatedAtMs = ms;
    }
  }
  const updatedAt = updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : undefined;

  const previewBoards = selectPreviewBoards(boards, 2);
  const boardLabels = boards
    .filter((b) => !b.hidden && b.status !== 'archived')
    .map((b) => b.label)
    .filter((l): l is string => typeof l === 'string' && l.length > 0)
    .slice(0, 40);

  const source: ProjectSource = meta?.source ?? detectProjectSource(fakeWorkspaceRoot);
  const archived = Boolean(meta?.archived);
  const effectiveLinkedWs =
    meta?.linkedWorkspacePath ?? (source === 'repo' ? resolve(fakeWorkspaceRoot) : undefined);
  const effectiveLinkedName =
    meta?.linkedProjectName ?? (effectiveLinkedWs ? basename(effectiveLinkedWs) || effectiveLinkedWs : undefined);

  return {
    slug,
    title: manifest.title ?? slug,
    designDir,
    rootPath: fakeWorkspaceRoot,
    source,
    archived,
    ...(effectiveLinkedWs ? { linkedWorkspacePath: effectiveLinkedWs } : {}),
    ...(effectiveLinkedName ? { linkedProjectName: effectiveLinkedName } : {}),
    ...(meta?.linkedProjectId ? { linkedProjectId: meta.linkedProjectId } : {}),
    ...(meta?.isProjectDefault ? { isProjectDefault: true } : {}),
    formatVersion: isV2 ? 2 : 1,
    boardCount: boards.length,
    approvedCount: boards.filter((b) => b.status === 'approved').length,
    inReviewCount: boards.filter((b) => b.status === 'in-review').length,
    draftCount: boards.filter((b) => !b.status || b.status === 'draft').length,
    platforms,
    activePacks: manifest.activePacks ?? [],
    ...(updatedAt ? { updatedAt } : {}),
    previewBoards,
    ...(boardLabels.length > 0 ? { boardLabels } : {}),
  };
}

function defaultPacksForPlatform(platform?: BoardPlatform): string[] {
  switch (platform) {
    case 'android':
      return ['android-m3@expressive'];
    case 'miniprogram':
      return ['miniprogram@wechat'];
    case 'web':
    case 'deck':
    case 'doc':
    case 'motion':
    case '3d':
      return ['web@wcag2.2'];
    case 'ios':
    default:
      return ['apple-ios@26-liquid-glass'];
  }
}

function slugifyProjectName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii.length > 0) return ascii;
  return `project-${shortHash(name).slice(0, 8)}`;
}

export function createDesignProject(input: {
  name: string;
  workspaceRoot?: string;
  storage?: ProjectSource;
  platform?: BoardPlatform;
  activePacks?: string[];
  defaultWorkspaceRoot?: string;
  linkedWorkspacePath?: string;
  linkedProjectId?: string;
  setAsDefault?: boolean;
}): {
  ok: true;
  workspaceRoot: string;
  activeProjectRoot: string;
  project: ProjectSummary;
  manifest: CanvasManifest;
} {
  const trimmedName = String(input.name ?? '').trim();
  if (!trimmedName) {
    throw new Error('Project name is required');
  }
  const slug = slugifyProjectName(trimmedName);
  const requestedStorage: ProjectSource =
    input.storage === 'repo'
      ? 'repo'
      : input.storage === 'standalone'
        ? 'standalone'
        : input.workspaceRoot
          ? detectProjectSource(input.workspaceRoot)
          : 'standalone';

  let targetRoot: string;
  if (requestedStorage === 'repo') {
    const candidate = input.workspaceRoot?.trim() || input.defaultWorkspaceRoot?.trim() || process.cwd();
    targetRoot = resolve(candidate);
  } else if (input.workspaceRoot && input.workspaceRoot.trim() && input.storage !== 'standalone') {
    targetRoot = resolve(input.workspaceRoot.trim());
  } else if (input.workspaceRoot && input.workspaceRoot.trim() && !getStandaloneProjectsDir()) {
    targetRoot = resolve(input.workspaceRoot.trim());
  } else {
    const baseDir = getStandaloneProjectsDir();
    if (!baseDir) {
      throw new Error('Standalone projects directory is disabled; pass an explicit workspaceRoot.');
    }
    mkdirSync(baseDir, { recursive: true });
    let candidate = join(baseDir, slug);
    let suffix = 2;
    while (existsSync(candidate) && isWorkspaceInitialized(candidate)) {
      candidate = join(baseDir, `${slug}-${suffix}`);
      suffix += 1;
    }
    targetRoot = resolve(candidate);
  }

  mkdirSync(targetRoot, { recursive: true });
  const packs =
    Array.isArray(input.activePacks) && input.activePacks.length > 0
      ? input.activePacks
      : defaultPacksForPlatform(input.platform);

  const alreadyInit = isWorkspaceInitialized(targetRoot);
  const manifest = ensureDesignWorkspace(targetRoot, {
    title: trimmedName,
    activePacks: packs,
  });

  if (alreadyInit) {
    let dirty = false;
    if (manifest.title !== trimmedName) {
      manifest.title = trimmedName;
      dirty = true;
    }
    if (Array.isArray(input.activePacks) && input.activePacks.length > 0) {
      manifest.activePacks = [...input.activePacks];
      dirty = true;
    }
    if (dirty) {
      manifest.rev += 1;
      writeManifestBack(targetRoot, manifest, { projectDirty: true, touchedBoardIds: [] });
    }
  }

  const finalSource: ProjectSource = requestedStorage === 'repo' ? 'repo' : detectProjectSource(targetRoot);
  const effectiveLinkWs =
    typeof input.linkedWorkspacePath === 'string' && input.linkedWorkspacePath.trim()
      ? resolve(input.linkedWorkspacePath.trim())
      : finalSource === 'repo'
        ? targetRoot
        : undefined;
  recordRecentProject(targetRoot, {
    title: trimmedName,
    source: finalSource,
    archived: false,
    setActive: true,
    ...(effectiveLinkWs ? { linkedWorkspacePath: effectiveLinkWs } : {}),
    ...(input.linkedProjectId?.trim() ? { linkedProjectId: input.linkedProjectId.trim() } : {}),
  });

  if (effectiveLinkWs) {
    linkDesignProject({
      designProjectRoot: targetRoot,
      workspacePath: effectiveLinkWs,
      projectId: input.linkedProjectId,
      setAsDefault: input.setAsDefault ?? true,
    });
  }

  const finalManifest = readManifest(targetRoot);
  const linkedList = effectiveLinkWs ? listLinkedDesignProjectsForWorkspace(effectiveLinkWs) : null;
  const project = summarizeDesignRoot(basename(targetRoot) || slug, getDesignDir(targetRoot), {
    source: finalSource,
    archived: false,
    ...(effectiveLinkWs ? { linkedWorkspacePath: effectiveLinkWs } : {}),
    ...(linkedList ? { linkedProjectName: linkedList.projectName, linkedProjectId: linkedList.projectId } : {}),
    ...(linkedList?.defaultDesignProjectRoot && resolve(linkedList.defaultDesignProjectRoot) === targetRoot
      ? { isProjectDefault: true }
      : {}),
  });
  if (!project) {
    throw new Error(`Failed to initialize design project at ${targetRoot}`);
  }

  return {
    ok: true,
    workspaceRoot: targetRoot,
    activeProjectRoot: targetRoot,
    project,
    manifest: finalManifest,
  };
}

export function setActiveProject(workspaceRoot: string): {
  ok: true;
  activeProjectRoot: string;
  project: ProjectSummary;
  manifest: CanvasManifest;
} {
  const absRoot = resolve(workspaceRoot);
  if (!isWorkspaceInitialized(absRoot)) {
    throw new Error(`Design project not found at ${absRoot}`);
  }
  const manifest = readManifest(absRoot);
  const registry = readProjectRegistry();
  const existing = registry.projects.find((p) => resolve(p.rootPath) === absRoot);
  const source: ProjectSource = existing?.source ?? detectProjectSource(absRoot);

  recordRecentProject(absRoot, {
    title: manifest.title,
    source,
    setActive: true,
  });

  const project = summarizeDesignRoot(basename(absRoot) || 'project', getDesignDir(absRoot), {
    source,
    archived: Boolean(existing?.archived),
  });
  if (!project) {
    throw new Error(`Failed to summarize design project at ${absRoot}`);
  }
  return {
    ok: true,
    activeProjectRoot: absRoot,
    project,
    manifest,
  };
}

function pickNextActiveProjectRoot(projects: ProjectRegistryRecord[], excludeRoot: string): string | undefined {
  const absExclude = resolve(excludeRoot);
  for (const rec of projects) {
    const abs = resolve(rec.rootPath);
    if (abs === absExclude) continue;
    if (rec.archived) continue;
    if (isWorkspaceInitialized(abs)) return abs;
  }
  return undefined;
}

export function manageDesignProject(input: {
  workspaceRoot: string;
  action: ProjectManageAction;
  title?: string;
}): {
  ok: true;
  action: ProjectManageAction;
  workspaceRoot: string;
  activeProjectRoot?: string;
  deletedFromDisk?: boolean;
} {
  const absRoot = resolve(input.workspaceRoot);
  const registry = readProjectRegistry();
  const now = new Date().toISOString();

  if (input.action === 'rename') {
    const nextTitle = String(input.title ?? '').trim();
    if (!nextTitle) {
      throw new Error('New project title is required for rename');
    }
    if (!isWorkspaceInitialized(absRoot)) {
      throw new Error(`Design project not found at ${absRoot}`);
    }
    const manifest = readManifest(absRoot);
    manifest.title = nextTitle;
    manifest.rev += 1;
    writeManifestBack(absRoot, manifest, { projectDirty: true, touchedBoardIds: [] });
    recordRecentProject(absRoot, { title: nextTitle });
    const active = readActiveProjectRoot();
    return {
      ok: true,
      action: 'rename',
      workspaceRoot: absRoot,
      ...(active ? { activeProjectRoot: active } : {}),
    };
  }

  if (input.action === 'archive' || input.action === 'unarchive') {
    const archived = input.action === 'archive';
    const existing = registry.projects.find((p) => resolve(p.rootPath) === absRoot);
    let title = existing?.title;
    if (!title && isWorkspaceInitialized(absRoot)) {
      try {
        title = readManifest(absRoot).title;
      } catch {
        // Ignore
      }
    }
    const updatedRecord: ProjectRegistryRecord = {
      rootPath: absRoot,
      ...(title ? { title } : {}),
      source: existing?.source ?? detectProjectSource(absRoot),
      ...(existing?.linkedWorkspacePath ? { linkedWorkspacePath: existing.linkedWorkspacePath } : {}),
      ...(existing?.linkedProjectId ? { linkedProjectId: existing.linkedProjectId } : {}),
      archived,
      updatedAt: now,
    };
    const nextProjects = [
      ...registry.projects.filter((p) => resolve(p.rootPath) !== absRoot),
      updatedRecord,
    ];
    let nextActive = registry.activeProjectRoot ? resolve(registry.activeProjectRoot) : undefined;
    if (archived && nextActive === absRoot) {
      nextActive = pickNextActiveProjectRoot(nextProjects, absRoot);
    }
    const nextAgList = (registry.antigravityProjects ?? []).map((ag) => {
      if (archived && ag.defaultDesignProjectRoot && resolve(ag.defaultDesignProjectRoot) === absRoot) {
        const wsKey = resolve(ag.workspacePath);
        const replacement = nextProjects.find(
          (p) =>
            !p.archived &&
            resolve(p.rootPath) !== absRoot &&
            ((p.linkedWorkspacePath && resolve(p.linkedWorkspacePath) === wsKey) ||
              (p.source === 'repo' && resolve(p.rootPath) === wsKey)) &&
            isWorkspaceInitialized(p.rootPath),
        );
        const { defaultDesignProjectRoot: _d, ...restAg } = ag;
        return replacement ? { ...restAg, defaultDesignProjectRoot: resolve(replacement.rootPath) } : restAg;
      }
      return ag;
    });
    writeProjectRegistry({
      ...registry,
      ...(nextActive ? { activeProjectRoot: nextActive } : {}),
      antigravityProjects: nextAgList,
      projects: nextProjects,
    });
    return {
      ok: true,
      action: input.action,
      workspaceRoot: absRoot,
      ...(nextActive ? { activeProjectRoot: nextActive } : {}),
    };
  }

  if (input.action === 'delete') {
    const remaining = registry.projects.filter((p) => resolve(p.rootPath) !== absRoot);
    let nextActive = registry.activeProjectRoot ? resolve(registry.activeProjectRoot) : undefined;
    if (nextActive === absRoot) {
      nextActive = pickNextActiveProjectRoot(remaining, absRoot);
    }
    const nextAgList = (registry.antigravityProjects ?? []).map((ag) => {
      if (ag.defaultDesignProjectRoot && resolve(ag.defaultDesignProjectRoot) === absRoot) {
        const wsKey = resolve(ag.workspacePath);
        const replacement = remaining.find(
          (p) =>
            !p.archived &&
            ((p.linkedWorkspacePath && resolve(p.linkedWorkspacePath) === wsKey) ||
              (p.source === 'repo' && resolve(p.rootPath) === wsKey)) &&
            isWorkspaceInitialized(p.rootPath),
        );
        const { defaultDesignProjectRoot: _d, ...restAg } = ag;
        return replacement ? { ...restAg, defaultDesignProjectRoot: resolve(replacement.rootPath) } : restAg;
      }
      return ag;
    });
    writeProjectRegistry({
      ...registry,
      ...(nextActive ? { activeProjectRoot: nextActive } : {}),
      antigravityProjects: nextAgList,
      projects: remaining,
    });

    // Safe deletion: ONLY delete on disk if strictly inside design-projects/ or scratch/ AND NOT a git repo!
    const standaloneDir = getStandaloneProjectsDir();
    const scratchDir = getScratchProjectsDir();
    const insideManagedDir =
      isStrictDescendantPath(absRoot, standaloneDir) || isStrictDescendantPath(absRoot, scratchDir);
    const hasOwnGit = existsSync(join(absRoot, '.git'));
    let deletedFromDisk = false;
    if (insideManagedDir && !hasOwnGit && existsSync(absRoot)) {
      rmSync(absRoot, { recursive: true, force: true });
      deletedFromDisk = true;
    }

    return {
      ok: true,
      action: 'delete',
      workspaceRoot: absRoot,
      deletedFromDisk,
      ...(nextActive ? { activeProjectRoot: nextActive } : {}),
    };
  }

  throw new Error(`Unsupported project management action: ${String(input.action)}`);
}

export async function listProjects(
  workspaceRoot: string,
  opts?: { includeArchived?: boolean },
): Promise<{
  projects: Array<Record<string, unknown>>;
  activeProject?: string;
  activeProjectRoot?: string;
  antigravityProjects?: AntigravityProjectSummary[];
  currentAntigravityWorkspace?: string;
}> {
  const absWorkspaceRoot = resolve(workspaceRoot);
  const designDir = getDesignDir(absWorkspaceRoot);
  const projects: ProjectSummary[] = [];
  const seenDesignDirs = new Set<string>();
  let activeProject: string | undefined;

  // Discover cross-conversation projects from local registry, standalone design-projects/, & scratch/.
  // Skip global host discovery when inspecting isolated ephemeral temp workspaces in unit tests
  // unless an explicit registry/projects/scratch override is configured.
  const allowGlobalDiscovery = !isEphemeralTempPath(absWorkspaceRoot) || hasExplicitRegistryOverride();
  const registry = allowGlobalDiscovery
    ? readProjectRegistry()
    : { schemaVersion: 3 as const, antigravityProjects: [], projects: [] };
  const registryByRoot = new Map<string, ProjectRegistryRecord>();
  for (const rec of registry.projects) {
    registryByRoot.set(resolve(rec.rootPath), rec);
  }
  const agByWs = new Map<string, AntigravityProjectEntry>();
  for (const ag of registry.antigravityProjects ?? []) {
    agByWs.set(resolve(ag.workspacePath), ag);
  }

  const enrichLinkMeta = (absRoot: string, rec?: ProjectRegistryRecord, forcedSource?: ProjectSource) => {
    const source: ProjectSource = rec?.source ?? forcedSource ?? detectProjectSource(absRoot);
    const linkedWs = rec?.linkedWorkspacePath
      ? resolve(rec.linkedWorkspacePath)
      : source === 'repo'
        ? absRoot
        : undefined;
    const agEntry = linkedWs ? agByWs.get(linkedWs) : undefined;
    const linkedProjectName = linkedWs ? agEntry?.name || basename(linkedWs) || linkedWs : undefined;
    const linkedProjectId = rec?.linkedProjectId ?? agEntry?.projectId;
    const isProjectDefault = Boolean(
      linkedWs &&
        agEntry?.defaultDesignProjectRoot &&
        resolve(agEntry.defaultDesignProjectRoot) === absRoot,
    );
    return {
      source,
      archived: rec?.archived,
      ...(linkedWs ? { linkedWorkspacePath: linkedWs } : {}),
      ...(linkedProjectName ? { linkedProjectName } : {}),
      ...(linkedProjectId ? { linkedProjectId } : {}),
      ...(isProjectDefault ? { isProjectDefault } : {}),
    };
  };

  const pushUnique = (summary: ProjectSummary | null): boolean => {
    if (!summary) return false;
    const key = resolve(summary.designDir);
    if (seenDesignDirs.has(key)) return false;
    seenDesignDirs.add(key);
    projects.push(summary);
    return true;
  };

  const rootMeta = registryByRoot.get(absWorkspaceRoot);
  const rootSummary = summarizeDesignRoot('default', designDir, enrichLinkMeta(absWorkspaceRoot, rootMeta));
  if (pushUnique(rootSummary)) {
    activeProject = rootSummary!.slug;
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
      const wsIndex = JSON.parse(readFileSync(wsIndexPath, 'utf8')) as WorkspaceIndex;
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

  const externalProjects: ProjectSummary[] = [];
  const collectExternalRoot = (rootCandidate: string, forcedSource?: ProjectSource): void => {
    try {
      const absCandidate = resolve(rootCandidate);
      const candDesignDir = getDesignDir(absCandidate);
      if (seenDesignDirs.has(resolve(candDesignDir))) return;
      const slug = basename(absCandidate) || 'project';
      const rec = registryByRoot.get(absCandidate);
      const summary = summarizeDesignRoot(slug, candDesignDir, enrichLinkMeta(absCandidate, rec, forcedSource));
      if (summary) {
        seenDesignDirs.add(resolve(summary.designDir));
        externalProjects.push(summary);
      }
    } catch {
      // Skip invalid or inaccessible entries
    }
  };

  if (allowGlobalDiscovery) {
    for (const rec of registry.projects) {
      collectExternalRoot(rec.rootPath, rec.source);
    }

    const standaloneDir = getStandaloneProjectsDir();
    if (standaloneDir && existsSync(standaloneDir)) {
      try {
        for (const name of readdirSync(standaloneDir).slice(0, MAX_STANDALONE_SCAN)) {
          const sub = join(standaloneDir, name);
          try {
            if (!statSync(sub).isDirectory()) continue;
            collectExternalRoot(sub, 'standalone');
          } catch {
            // Skip unreadable entry
          }
        }
      } catch {
        // Skip unreadable standalone dir
      }
    }

    const scratchDir = getScratchProjectsDir();
    if (scratchDir && existsSync(scratchDir)) {
      try {
        const entries = readdirSync(scratchDir).slice(0, MAX_SCRATCH_SCAN);
        for (const name of entries) {
          const sub = join(scratchDir, name);
          try {
            if (!statSync(sub).isDirectory()) continue;
            collectExternalRoot(sub, 'standalone');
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

  const visibleProjects = opts?.includeArchived ? projects : projects.filter((p) => !p.archived);
  // If a linked Antigravity workspace has linked projects but no explicit default recorded yet, mark the first linked project as default
  const defaultsSeen = new Set<string>();
  for (const p of visibleProjects) {
    if (p.linkedWorkspacePath && p.isProjectDefault) {
      defaultsSeen.add(resolve(p.linkedWorkspacePath));
    }
  }
  for (const p of visibleProjects) {
    if (p.linkedWorkspacePath && !p.archived && !defaultsSeen.has(resolve(p.linkedWorkspacePath))) {
      p.isProjectDefault = true;
      defaultsSeen.add(resolve(p.linkedWorkspacePath));
    }
  }

  const globalActive = allowGlobalDiscovery ? readActiveProjectRoot() : undefined;
  const activeProjectRoot =
    globalActive ??
    (rootSummary && !rootSummary.archived ? absWorkspaceRoot : visibleProjects[0]?.rootPath);
  const antigravityProjects = allowGlobalDiscovery ? listAntigravityProjects() : [];
  const currentAntigravityWorkspace = allowGlobalDiscovery ? readCurrentAntigravityWorkspace() : undefined;

  return {
    projects: visibleProjects as unknown as Array<Record<string, unknown>>,
    ...(activeProject ? { activeProject } : {}),
    ...(activeProjectRoot ? { activeProjectRoot } : {}),
    ...(allowGlobalDiscovery ? { antigravityProjects } : {}),
    ...(currentAntigravityWorkspace ? { currentAntigravityWorkspace } : {}),
  };
}

export async function listAllDrafts(
  workspaceRoot: string,
  opts?: {
    status?: string;
    platform?: string;
    projectRoot?: string;
    query?: string;
  },
): Promise<ListAllDraftsResult> {
  const listed = await listProjects(workspaceRoot, { includeArchived: false });
  const projects = listed.projects as unknown as ProjectSummary[];
  const filterProjectRoot = opts?.projectRoot?.trim() ? resolve(opts.projectRoot.trim()) : undefined;
  const filterPlatform = opts?.platform?.trim().toLowerCase() || undefined;
  const filterQuery = opts?.query?.trim().toLowerCase() || undefined;
  const filterStatus = opts?.status?.trim().toLowerCase() || undefined;

  const scopedItems: CrossProjectDraftItem[] = [];

  for (const proj of projects) {
    if (!proj.rootPath) continue;
    const absProjRoot = resolve(proj.rootPath);
    if (filterProjectRoot && absProjRoot !== filterProjectRoot) continue;
    try {
      const manifest = readManifest(absProjRoot);
      const comments = readComments(absProjRoot);
      const commentCounts = new Map<string, number>();
      for (const th of Object.values(comments.threads ?? {})) {
        if (th.resolved) continue;
        const bId = th.anchor?.boardId;
        if (!bId) continue;
        commentCounts.set(bId, (commentCounts.get(bId) ?? 0) + 1);
      }

      for (const board of Object.values(manifest.boards ?? {})) {
        if (filterPlatform && filterPlatform !== 'all' && board.platform.toLowerCase() !== filterPlatform) {
          continue;
        }
        const status: BoardStatus = board.status ?? 'draft';
        if (filterQuery) {
          const hay = `${board.label} ${board.id} ${proj.title} ${proj.slug} ${board.platform}`.toLowerCase();
          if (!hay.includes(filterQuery)) continue;
        }
        const updatedAt = getLatestBoardMtimeIso(absProjRoot, board, proj.updatedAt);
        scopedItems.push({
          boardId: board.id,
          label: board.label,
          platform: board.platform,
          status,
          w: board.w,
          h: board.h,
          ...(board.contentHash ? { contentHash: board.contentHash } : {}),
          ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
          ...(updatedAt ? { updatedAt } : {}),
          commentCount: commentCounts.get(board.id) ?? 0,
          projectRoot: absProjRoot,
          projectTitle: proj.title,
          projectSlug: proj.slug,
          projectSource: proj.source ?? 'standalone',
        });
      }
    } catch {
      // Skip unreadable project gracefully
    }
  }

  const statusCounts: DraftStatusCounts = {
    all: 0,
    draft: 0,
    'in-review': 0,
    approved: 0,
    implemented: 0,
    archived: 0,
  };
  for (const item of scopedItems) {
    statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
    if (item.status !== 'archived') {
      statusCounts.all += 1;
    }
  }

  const drafts = scopedItems.filter((item) => {
    if (!filterStatus || filterStatus === 'all') {
      return item.status !== 'archived';
    }
    return item.status === filterStatus;
  });

  drafts.sort((a, b) => {
    const cmp = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
    if (cmp !== 0) return cmp;
    return a.boardId.localeCompare(b.boardId);
  });

  return {
    totalCount: drafts.length,
    statusCounts,
    drafts,
  };
}

export function relativeFromDesign(workspaceRoot: string, absPath: string): string {
  return relative(getDesignDir(workspaceRoot), absPath).split('\\').join('/');
}
