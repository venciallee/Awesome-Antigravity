import { execFileSync } from 'node:child_process';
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
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  ApplyOp,
  ApplyOpsResult,
  AssetChunkResult,
  BoardEntry,
  BoardMetaSidecar,
  BoardPlatform,
  BoardRenderMode,
  BoardStatus,
  CameraState,
  CanvasManifest,
  CommentsFile,
  DiffPairResult,
  FlowEdge,
  ProjectManifestV2,
  ProjectSummary,
  SessionState,
  StructuralDiffEntry,
  TweaksConfig,
  WorkspaceIndex,
} from '../types.ts';

export const DESIGN_DIR_NAME = '.design';
export const DEFAULT_ASSET_CHUNK_BYTES = 512 * 1024; // 512 KiB raw (~682 KiB base64)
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
  const hash = seed ? sha256Hex(`${seed}:${Date.now()}:${randomBytes(4).toString('hex')}`) : randomBytes(4).toString('hex');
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
  if (board.status === 'approved' && !opts?.forceReopen) {
    const err = new Error(
      `Board "${board.id}" is approved and frozen. Branch it via design_branch_board or reopen explicitly with forceReopen: true.`,
    ) as Error & { code?: string; boardId?: string };
    err.code = 'ERR_BOARD_FROZEN';
    err.boardId = board.id;
    throw err;
  }
}

function defaultTokensJson(): Record<string, unknown> {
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

function boardMetaPathV2(workspaceRoot: string, boardId: string): string {
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'boards', `${safeId}.meta.json`);
}

function boardCommentsPathV2(workspaceRoot: string, boardId: string): string {
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'boards', `${safeId}.comments.json`);
}

function flowShardPathV2(workspaceRoot: string, sourceBoardId: string): string {
  const safeId = sourceBoardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return join(getDesignDir(workspaceRoot), 'flows', `${safeId}.edges.json`);
}

function persistBoardSidecarV2(workspaceRoot: string, board: BoardEntry): BoardMetaSidecar {
  const sidecar: BoardMetaSidecar = {
    ...board,
    schemaVersion: 2,
    uid: board.uid ?? makeBoardUid(board.id),
    status: board.status ?? 'draft',
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(boardMetaPathV2(workspaceRoot, board.id), sidecar);
  return sidecar;
}

function persistEdgesV2(workspaceRoot: string, edges: Record<string, FlowEdge>): void {
  const flowsDir = join(getDesignDir(workspaceRoot), 'flows');
  mkdirSync(flowsDir, { recursive: true });
  const grouped = new Map<string, Record<string, FlowEdge>>();
  for (const edge of Object.values(edges)) {
    const bucket = grouped.get(edge.sourceBoardId) ?? {};
    bucket[edge.id] = edge;
    grouped.set(edge.sourceBoardId, bucket);
  }
  const activeFiles = new Set<string>();
  for (const [sourceBoardId, bucket] of grouped.entries()) {
    const outPath = flowShardPathV2(workspaceRoot, sourceBoardId);
    activeFiles.add(outPath);
    atomicWriteJson(outPath, { schemaVersion: 2, sourceBoardId, edges: bucket });
  }
  // Remove obsolete flow shards whose edges were all deleted
  for (const name of readdirSync(flowsDir)) {
    if (!name.endsWith('.edges.json')) continue;
    const full = join(flowsDir, name);
    if (!activeFiles.has(full)) unlinkSync(full);
  }
}

function writeManifestBack(workspaceRoot: string, manifest: CanvasManifest, opts?: { touchedBoardIds?: string[]; edgesDirty?: boolean }): void {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const projectV2: ProjectManifestV2 = {
      formatVersion: 2,
      projectId: manifest.projectId,
      title: manifest.title,
      tokensHash: manifest.tokensHash,
      tweaksHash: manifest.tweaksHash,
      activePacks: manifest.activePacks,
      sections: manifest.sections,
    };
    atomicWriteJson(join(designDir, 'project.json'), projectV2);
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
    // Also merge legacy root comments.json if present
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

function writeComments(workspaceRoot: string, comments: CommentsFile): void {
  const designDir = getDesignDir(workspaceRoot);
  if (detectTopologyFormat(workspaceRoot) === 2) {
    const byBoard = new Map<string, CommentsFile['threads']>();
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

function defaultDimensionsForPlatform(platform: BoardPlatform): { w: number; h: number } {
  switch (platform) {
    case 'ios':
      return { w: 393, h: 852 };
    case 'android':
      return { w: 412, h: 915 };
    case 'miniprogram':
      return { w: 375, h: 812 };
    case 'web':
      return { w: 1440, h: 900 };
    case 'deck':
      return { w: 1280, h: 720 };
    case 'doc':
      return { w: 794, h: 1123 };
    case 'motion':
      return { w: 1280, h: 720 };
    case '3d':
      return { w: 800, h: 600 };
  }
}

function nextAutoBoardPosition(manifest: CanvasManifest): { x: number; y: number } {
  const existing = Object.values(manifest.boards);
  if (existing.length === 0) return { x: 0, y: 0 };
  let maxRight = -Infinity;
  for (const b of existing) {
    const rightEdge = b.x + b.w;
    if (rightEdge > maxRight) maxRight = rightEdge;
  }
  return { x: maxRight + 80, y: 0 };
}

export function upsertBoard(
  workspaceRoot: string,
  input: {
    id: string;
    label?: string;
    platform?: BoardPlatform;
    renderMode?: BoardRenderMode;
    html?: string;
    sceneJson?: Record<string, unknown>;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    sectionId?: string;
    frameChrome?: string;
    dominantBg?: string;
    tags?: string[];
    forceReopen?: boolean;
  },
): { manifest: CanvasManifest; board: BoardEntry } {
  const manifest = ensureDesignWorkspace(workspaceRoot);
  const existing = manifest.boards[input.id];
  assertBoardMutable(existing, { forceReopen: input.forceReopen });

  return withBoardLock(workspaceRoot, existing?.uid ?? input.id, () => {
    const platform: BoardPlatform = input.platform ?? existing?.platform ?? 'ios';
    const renderMode: BoardRenderMode =
      input.renderMode ?? existing?.renderMode ?? (platform === '3d' ? 'webgl-3d' : 'shadow-static');
    const dims = defaultDimensionsForPlatform(platform);
    const pos = existing ? { x: existing.x, y: existing.y } : nextAutoBoardPosition(manifest);

    const ext = renderMode === 'webgl-3d' ? '.scene.json' : '.html';
    const safeId = input.id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const relFile = existing?.file ?? `boards/${safeId}${ext}`;
    const fullPath = resolveDesignPath(workspaceRoot, relFile);

    const fileContent =
      renderMode === 'webgl-3d'
        ? `${JSON.stringify(input.sceneJson ?? { primitives: [], camera: { position: [0, 1.4, 3.2] } }, null, 2)}\n`
        : (input.html ??
          `<div data-ue-id="root-${safeId}" data-screen-label="${input.label ?? safeId}"></div>\n`);

    atomicWriteFile(fullPath, fileContent);
    const contentHash = shortHash(fileContent);

    const boardIndex = Object.keys(manifest.boards).length + (existing ? 0 : 1);
    const defaultLabel = `${String(boardIndex).padStart(2, '0')} ${safeId}`;

    const ueSpecPath = join(getDesignDir(workspaceRoot), 'ue-spec.json');
    const specVersionHash = existsSync(ueSpecPath) ? shortHash(readFileSync(ueSpecPath)) : existing?.specVersionHash;

    const board: BoardEntry = {
      ...existing,
      id: input.id,
      uid: existing?.uid ?? makeBoardUid(input.id),
      label: input.label ?? existing?.label ?? defaultLabel,
      file: relFile,
      platform,
      renderMode,
      x: input.x ?? pos.x,
      y: input.y ?? pos.y,
      w: input.w ?? existing?.w ?? dims.w,
      h: input.h ?? existing?.h ?? dims.h,
      contentHash,
      sectionId: input.sectionId ?? existing?.sectionId,
      frameChrome: input.frameChrome ?? existing?.frameChrome,
      dominantBg: input.dominantBg ?? existing?.dominantBg ?? '#FAF9F5',
      status: existing?.status ?? 'draft',
      zone: existing?.zone ?? 'canonical',
      tags: input.tags ?? existing?.tags,
      ...(specVersionHash ? { specVersionHash } : {}),
    };

    manifest.boards[input.id] = board;
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [input.id] });
    return { manifest, board };
  });
}

export function copyBoard(
  workspaceRoot: string,
  sourceBoardId: string,
  newBoardId: string,
  opts?: { label?: string; offsetX?: number; offsetY?: number; x?: number; y?: number },
): { manifest: CanvasManifest; board: BoardEntry } {
  const manifest = readManifest(workspaceRoot);
  const src = manifest.boards[sourceBoardId];
  if (!src) throw new Error(`Source board not found: ${sourceBoardId}`);
  const srcFull = resolveDesignPath(workspaceRoot, src.file);
  const sourceContent = readFileSync(srcFull, 'utf8');
  const safeNewId = newBoardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  const suffix = src.file.endsWith('.scene.json') ? '.scene.json' : extname(src.file) || '.html';
  const relFile = `boards/${safeNewId}${suffix}`;
  atomicWriteFile(resolveDesignPath(workspaceRoot, relFile), sourceContent);

  const copied: BoardEntry = {
    ...src,
    id: newBoardId,
    uid: makeBoardUid(newBoardId),
    label: opts?.label ?? `${src.label} Copy`,
    file: relFile,
    x: opts?.x ?? src.x + (opts?.offsetX ?? src.w + 64),
    y: opts?.y ?? src.y + (opts?.offsetY ?? 0),
    contentHash: shortHash(sourceContent),
    status: 'draft',
    approvedContentHash: undefined,
    approvedAt: undefined,
    approvedBy: undefined,
    branchedFrom: {
      boardId: src.id,
      ...(src.uid ? { uid: src.uid } : {}),
      contentHash: src.contentHash,
      branchedAt: new Date().toISOString(),
    },
  };
  manifest.boards[newBoardId] = copied;
  manifest.rev += 1;
  writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [newBoardId] });
  return { manifest, board: copied };
}

export async function setBoardStatus(
  workspaceRoot: string,
  boardId: string,
  status: BoardStatus,
  opts?: { by?: string; note?: string; forceReopen?: boolean; reason?: string },
): Promise<Record<string, unknown>> {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) throw new Error(`Board not found: ${boardId}`);

  const prevStatus: BoardStatus = board.status ?? 'draft';
  if (prevStatus === 'approved' && (status === 'draft' || status === 'in-review') && !opts?.forceReopen) {
    const err = new Error(
      `Board "${boardId}" is approved and frozen. Pass forceReopen: true (with reason) or call design_branch_board to create an editable draft copy.`,
    ) as Error & { code?: string };
    err.code = 'ERR_BOARD_FROZEN';
    throw err;
  }

  return withBoardLock(workspaceRoot, board.uid ?? boardId, () => {
    board.status = status;
    board.statusNote = opts?.note ?? opts?.reason ?? board.statusNote;
    if (status === 'approved') {
      board.approvedContentHash = board.contentHash;
      board.approvedAt = new Date().toISOString();
      board.approvedBy = opts?.by ?? 'user';
      board.locked = true;
    } else if (status === 'draft') {
      board.locked = false;
    } else if (status === 'archived') {
      board.zone = 'archive';
      board.hidden = true;
    }
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [boardId] });
    return {
      ok: true,
      boardId,
      previousStatus: prevStatus,
      status: board.status,
      approvedContentHash: board.approvedContentHash,
      rev: manifest.rev,
    };
  });
}

export async function branchBoard(
  workspaceRoot: string,
  sourceBoardId: string,
  opts?: { newId?: string; label?: string; x?: number; y?: number },
): Promise<Record<string, unknown>> {
  const manifest = readManifest(workspaceRoot);
  const src = manifest.boards[sourceBoardId];
  if (!src) throw new Error(`Source board not found: ${sourceBoardId}`);

  let targetId = opts?.newId?.trim();
  if (!targetId) {
    let ver = 2;
    while (manifest.boards[`${sourceBoardId}-v${ver}`]) ver += 1;
    targetId = `${sourceBoardId}-v${ver}`;
  }

  const { manifest: updated, board } = copyBoard(workspaceRoot, sourceBoardId, targetId, {
    label: opts?.label ?? `${src.label} (Branch)`,
    x: opts?.x,
    y: opts?.y,
  });

  return {
    ok: true,
    rev: updated.rev,
    sourceBoardId,
    board,
    branchedFrom: board.branchedFrom,
  };
}

export async function promoteExploration(
  workspaceRoot: string,
  explorationSlug: string,
  boardId: string,
): Promise<Record<string, unknown>> {
  const manifest = ensureDesignWorkspace(workspaceRoot);
  const designDir = getDesignDir(workspaceRoot);
  const safeExp = explorationSlug.replace(/[^a-zA-Z0-9_-]/g, '-');
  const safeBoard = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');

  // Option A: File lives in .design/explorations/<explorationSlug>/<boardId>.html
  const expFilePath = join(designDir, 'explorations', safeExp, `${safeBoard}.html`);
  let html: string | null = null;
  let platform: BoardPlatform = 'ios';
  let label = `${safeBoard}`;

  if (existsSync(expFilePath)) {
    html = readFileSync(expFilePath, 'utf8');
  } else if (manifest.boards[boardId]) {
    // Option B: Existing board tagged as exploration zone
    const existing = manifest.boards[boardId]!;
    html = readFileSync(resolveDesignPath(workspaceRoot, existing.file), 'utf8');
    platform = existing.platform;
    label = existing.label;
  }

  if (html === null) {
    throw new Error(`Exploration board not found: explorations/${safeExp}/${safeBoard}.html or board "${boardId}"`);
  }

  const { manifest: updated, board } = upsertBoard(workspaceRoot, {
    id: safeBoard,
    label,
    platform,
    html,
  });
  board.zone = 'canonical';
  board.status = 'draft';
  writeManifestBack(workspaceRoot, updated, { touchedBoardIds: [board.id] });

  return {
    ok: true,
    promotedFrom: explorationSlug,
    board,
    rev: updated.rev,
  };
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

  let targetRoot = workspaceRoot;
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
    // Keep root Format v2 too if migrating in place
    warnings.push(`Registered multi-project entry "${slug}" in .design/workspace.json.`);
    targetRoot = workspaceRoot;
  }

  const targetDesignDir = getDesignDir(targetRoot);
  mkdirSync(join(targetDesignDir, 'boards'), { recursive: true });
  mkdirSync(join(targetDesignDir, 'flows'), { recursive: true });
  mkdirSync(join(targetDesignDir, '.local', 'locks'), { recursive: true });
  ensureDesignGitignore(targetRoot);

  // Write Format v2 project.json
  const projectV2: ProjectManifestV2 = {
    formatVersion: 2,
    projectId: manifest.projectId,
    title: manifest.title,
    tokensHash: manifest.tokensHash,
    tweaksHash: manifest.tweaksHash,
    activePacks: manifest.activePacks,
    sections: manifest.sections,
  };
  atomicWriteJson(join(targetDesignDir, 'project.json'), projectV2);

  // Shard each board into boards/<slug>.meta.json with immutable uid
  let boardsMigrated = 0;
  for (const board of Object.values(manifest.boards)) {
    persistBoardSidecarV2(targetRoot, board);
    boardsMigrated += 1;
  }

  // Shard flows into flows/<sourceBoardId>.edges.json
  persistEdgesV2(targetRoot, manifest.edges);

  // Shard comments into boards/<slug>.comments.json
  if (Object.keys(comments.threads).length > 0) {
    writeComments(targetRoot, comments);
  }

  // Move volatile camera + rev into gitignored .local/session.json
  writeSessionState(targetRoot, {
    rev: manifest.rev,
    camera: manifest.defaultCamera,
    ...(opts?.projectSlug ? { activeProject: opts.projectSlug } : {}),
  });

  // Archive legacy monolithic canvas.json into .local/backup-canvas-v1.json so v2 is unambiguous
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

function summarizeDesignRoot(slug: string, designDir: string): ProjectSummary | null {
  if (!existsSync(join(designDir, 'project.json')) && !existsSync(join(designDir, 'canvas.json'))) {
    return null;
  }
  const fakeWorkspaceRoot = dirname(designDir);
  const manifest = existsSync(join(designDir, 'project.json'))
    ? readManifestV2(fakeWorkspaceRoot)
    : (JSON.parse(readFileSync(join(designDir, 'canvas.json'), 'utf8')) as CanvasManifest);
  const boards = Object.values(manifest.boards ?? {});
  const platforms = [...new Set(boards.map((b) => b.platform))].sort();
  return {
    slug,
    title: manifest.title ?? slug,
    designDir,
    formatVersion: existsSync(join(designDir, 'project.json')) ? 2 : 1,
    boardCount: boards.length,
    approvedCount: boards.filter((b) => b.status === 'approved').length,
    draftCount: boards.filter((b) => !b.status || b.status === 'draft').length,
    platforms,
    activePacks: manifest.activePacks ?? [],
  };
}

export async function listProjects(
  workspaceRoot: string,
): Promise<{ projects: Array<Record<string, unknown>>; activeProject?: string }> {
  const designDir = getDesignDir(workspaceRoot);
  const projects: ProjectSummary[] = [];
  let activeProject: string | undefined;

  const rootSummary = summarizeDesignRoot('default', designDir);
  if (rootSummary) {
    projects.push(rootSummary);
    activeProject = 'default';
  }

  // Tier 2: .design/projects/<slug>/
  const projectsDir = join(designDir, 'projects');
  if (existsSync(projectsDir)) {
    for (const slug of readdirSync(projectsDir).sort()) {
      const subDir = join(projectsDir, slug);
      try {
        if (!statSync(subDir).isDirectory()) continue;
        const summary = summarizeDesignRoot(slug, subDir);
        if (summary) projects.push(summary);
      } catch {
        // Skip unreadable entry
      }
    }
  }

  // Tier 3: .design/workspace.json federated index
  const wsIndexPath = join(designDir, 'workspace.json');
  if (existsSync(wsIndexPath)) {
    try {
      const wsIndex = JSON.parse(readFileSync(wsIndexPath, 'utf8')) as WorkspaceIndex;
      if (wsIndex.activeProject) activeProject = wsIndex.activeProject;
      for (const ref of wsIndex.projects ?? []) {
        if (projects.some((p) => p.slug === ref.slug)) continue;
        const abs = resolve(designDir, ref.relDesignDir);
        const summary = summarizeDesignRoot(ref.slug, abs);
        if (summary) projects.push(summary);
      }
    } catch {
      // Ignore malformed workspace.json
    }
  }

  const session = readSessionState(workspaceRoot);
  if (session.activeProject) activeProject = session.activeProject;

  return {
    projects: projects as unknown as Array<Record<string, unknown>>,
    ...(activeProject ? { activeProject } : {}),
  };
}

function extractUeNodeMap(html: string): Map<string, { tag: string; text: string; style: string }> {
  const map = new Map<string, { tag: string; text: string; style: string }>();
  const re = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*\bdata-ue-id\s*=\s*["']([^"']+)["'][^>]*)>([^<]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const tag = (m[1] ?? '').toLowerCase();
    const attrs = m[2] ?? '';
    const ueId = m[3] ?? '';
    const text = (m[4] ?? '').trim();
    const styleMatch = attrs.match(/\bstyle\s*=\s*["']([^"']*)["']/i);
    if (ueId) {
      map.set(ueId, { tag, text, style: styleMatch?.[1] ?? '' });
    }
  }
  return map;
}

export function computeStructuralDiff(beforeHtml: string, afterHtml: string): StructuralDiffEntry[] {
  const beforeMap = extractUeNodeMap(beforeHtml);
  const afterMap = extractUeNodeMap(afterHtml);
  const diffs: StructuralDiffEntry[] = [];
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort();

  for (const ueId of allIds) {
    const b = beforeMap.get(ueId);
    const a = afterMap.get(ueId);
    if (!b && a) {
      diffs.push({ ueId, kind: 'added', tagAfter: a.tag, textAfter: a.text, styleAfter: a.style });
    } else if (b && !a) {
      diffs.push({ ueId, kind: 'removed', tagBefore: b.tag, textBefore: b.text, styleBefore: b.style });
    } else if (b && a && (b.tag !== a.tag || b.text !== a.text || b.style !== a.style)) {
      diffs.push({
        ueId,
        kind: 'changed',
        tagBefore: b.tag,
        tagAfter: a.tag,
        textBefore: b.text,
        textAfter: a.text,
        styleBefore: b.style,
        styleAfter: a.style,
      });
    }
  }
  return diffs;
}

export async function getDiffPair(
  workspaceRoot: string,
  opts: {
    mode: 'git' | 'boards' | 'live';
    boardId: string;
    compareBoardId?: string;
    gitRef?: string;
    liveScreenshotPath?: string;
  },
): Promise<Record<string, unknown>> {
  const current = readBoardSource(workspaceRoot, opts.boardId);
  let beforeHtml = '';
  let beforeLabel = '';
  let beforeHash: string | undefined;
  let afterImageDataUri: string | undefined;

  if (opts.mode === 'boards') {
    if (!opts.compareBoardId) throw new Error('compareBoardId is required for mode="boards"');
    const other = readBoardSource(workspaceRoot, opts.compareBoardId);
    beforeHtml = other.source;
    beforeLabel = other.board.label;
    beforeHash = other.contentHash;
  } else if (opts.mode === 'git') {
    const ref = opts.gitRef?.trim() || 'HEAD';
    const relFromWorkspace = relative(resolve(workspaceRoot), resolveDesignPath(workspaceRoot, current.board.file))
      .split('\\')
      .join('/');
    try {
      beforeHtml = execFileSync('git', ['show', `${ref}:${relFromWorkspace}`], {
        cwd: workspaceRoot,
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      beforeLabel = `${current.board.label} (${ref})`;
      beforeHash = shortHash(beforeHtml);
    } catch {
      beforeHtml = '';
      beforeLabel = `${current.board.label} (${ref} — not found in git)`;
    }
  } else {
    beforeHtml = current.source;
    beforeLabel = `${current.board.label} (Design)`;
    beforeHash = current.contentHash;
    if (opts.liveScreenshotPath && existsSync(opts.liveScreenshotPath)) {
      const mime = inferMimeType(opts.liveScreenshotPath);
      afterImageDataUri = `data:${mime};base64,${readFileSync(opts.liveScreenshotPath).toString('base64')}`;
    }
  }

  const structuralDiff = opts.mode === 'live' ? [] : computeStructuralDiff(beforeHtml, current.source);
  const result: DiffPairResult = {
    mode: opts.mode,
    boardId: opts.boardId,
    before: {
      label: beforeLabel,
      ...(beforeHash ? { contentHash: beforeHash } : {}),
      html: beforeHtml,
    },
    after: {
      label: opts.mode === 'live' ? 'Live App Screenshot' : current.board.label,
      contentHash: current.contentHash,
      html: current.source,
      ...(afterImageDataUri ? { imageDataUri: afterImageDataUri } : {}),
    },
    structuralDiff,
    summary: {
      added: structuralDiff.filter((d) => d.kind === 'added').length,
      removed: structuralDiff.filter((d) => d.kind === 'removed').length,
      changed: structuralDiff.filter((d) => d.kind === 'changed').length,
    },
  };
  return result as unknown as Record<string, unknown>;
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function patchElementStylesInHtml(
  html: string,
  ueId: string,
  styles: Record<string, string | null>,
): string {
  const styleBlockRe = /<style\b[^>]*\bid\s*=\s*["']ue-overrides["'][^>]*>([\s\S]*?)<\/style>/i;
  const selector = `[data-ue-id="${ueId}"]`;
  const selectorRuleRe = new RegExp(`(${escapeRegExp(selector)}\\s*\\{)([\\s\\S]*?)(\\})`, 'm');

  const existingMatch = html.match(styleBlockRe);
  let cssBody = existingMatch?.[1] ?? '';

  const declMap = new Map<string, string>();
  const existingRule = cssBody.match(selectorRuleRe);
  if (existingRule?.[2]) {
    for (const part of existingRule[2].split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) continue;
      const prop = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();
      declMap.set(prop, val);
    }
  }

  for (const [prop, val] of Object.entries(styles)) {
    const cleanProp = prop.trim();
    if (!cleanProp) continue;
    if (val === null || val === '') {
      declMap.delete(cleanProp);
    } else {
      declMap.set(cleanProp, val.trim());
    }
  }

  const serializedDecls = [...declMap.entries()].map(([k, v]) => `  ${k}: ${v};`).join('\n');
  const newRule = serializedDecls.length > 0 ? `${selector} {\n${serializedDecls}\n}` : '';

  if (existingRule) {
    cssBody = cssBody.replace(selectorRuleRe, newRule).trim();
  } else if (newRule) {
    cssBody = cssBody.trim() ? `${cssBody.trim()}\n${newRule}` : newRule;
  }

  const newStyleTag = `<style id="ue-overrides">\n${cssBody}\n</style>`;
  if (existingMatch) {
    return html.replace(styleBlockRe, () => newStyleTag);
  }
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, () => `${newStyleTag}\n</head>`);
  }
  return `${html.trimEnd()}\n${newStyleTag}\n`;
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

export function patchElementTextInHtml(html: string, ueId: string, newText: string): string {
  const openTagRe = new RegExp(
    `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bdata-ue-id\\s*=\\s*["']${escapeRegExp(ueId)}["'][^>]*>`,
    'i',
  );
  const match = openTagRe.exec(html);
  if (!match || match.index === undefined) {
    throw new Error(`Element with data-ue-id="${ueId}" not found in board HTML`);
  }
  const tagName = (match[1] ?? '').toLowerCase();
  if (VOID_TAGS.has(tagName) || match[0].endsWith('/>')) {
    throw new Error(`Cannot patch text on void element <${tagName} data-ue-id="${ueId}">`);
  }

  const contentStart = match.index + match[0].length;
  const tagScanRe = new RegExp(`<(\\/)?${escapeRegExp(tagName)}\\b[^>]*>`, 'gi');
  tagScanRe.lastIndex = contentStart;
  let depth = 1;
  let closeStart = -1;
  let scan: RegExpExecArray | null;
  while ((scan = tagScanRe.exec(html)) !== null) {
    const isClosing = Boolean(scan[1]);
    const isSelfClosing = scan[0].endsWith('/>');
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        closeStart = scan.index;
        break;
      }
    } else if (!isSelfClosing) {
      depth += 1;
    }
  }

  if (closeStart === -1) {
    throw new Error(`Unclosed <${tagName} data-ue-id="${ueId}"> element`);
  }

  return `${html.slice(0, contentStart)}${escapeHtmlText(newText)}${html.slice(closeStart)}`;
}

export function patchBoard(
  workspaceRoot: string,
  input: {
    boardId: string;
    expectedContentHash?: string;
    html?: string;
    textPatch?: { ueId: string; text: string };
    stylePatch?: { ueId: string; styles: Record<string, string | null> };
    meta?: Partial<Pick<BoardEntry, 'label' | 'x' | 'y' | 'w' | 'h' | 'locked' | 'hidden' | 'frameChrome' | 'dominantBg'>>;
    forceReopen?: boolean;
  },
): { manifest: CanvasManifest; board: BoardEntry } {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[input.boardId];
  if (!board) throw new Error(`Board not found: ${input.boardId}`);
  assertBoardMutable(board, { forceReopen: input.forceReopen });

  return withBoardLock(workspaceRoot, board.uid ?? board.id, () => {
    const fullPath = resolveDesignPath(workspaceRoot, board.file);
    let source = existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : '';
    const currentHash = shortHash(source);

    if (input.expectedContentHash && input.expectedContentHash !== currentHash) {
      const err = new Error(
        `OCC contentHash conflict for board ${input.boardId}: expected ${input.expectedContentHash}, actual ${currentHash}`,
      ) as Error & { code?: string };
      err.code = 'OCC_CONFLICT';
      throw err;
    }

    let contentChanged = false;
    if (typeof input.html === 'string') {
      source = input.html;
      contentChanged = true;
    }
    if (input.textPatch) {
      source = patchElementTextInHtml(source, input.textPatch.ueId, input.textPatch.text);
      contentChanged = true;
    }
    if (input.stylePatch) {
      source = patchElementStylesInHtml(source, input.stylePatch.ueId, input.stylePatch.styles);
      contentChanged = true;
    }

    if (contentChanged) {
      atomicWriteFile(fullPath, source);
      board.contentHash = shortHash(source);
    }
    if (input.meta) {
      Object.assign(board, input.meta);
    }

    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [board.id] });
    return { manifest, board };
  });
}

function setNestedToken(obj: Record<string, unknown>, pathSegments: string[], value: string): void {
  let cursor = obj;
  for (let i = 0; i < pathSegments.length - 1; i += 1) {
    const seg = pathSegments[i]!;
    if (!cursor[seg] || typeof cursor[seg] !== 'object' || Array.isArray(cursor[seg])) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leafKey = pathSegments[pathSegments.length - 1]!;
  const existing = cursor[leafKey];
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    (existing as Record<string, unknown>).$value = value;
  } else {
    cursor[leafKey] = { $value: value };
  }
}

export function applyOps(
  workspaceRoot: string,
  ops: ApplyOp[],
  opts?: { expectedRev?: number },
): ApplyOpsResult {
  const manifest = ensureDesignWorkspace(workspaceRoot);
  if (opts?.expectedRev !== undefined && opts.expectedRev !== manifest.rev) {
    return {
      ok: false,
      rev: manifest.rev,
      appliedCount: 0,
      changedBoardIds: [],
      boardHashes: Object.fromEntries(Object.values(manifest.boards).map((b) => [b.id, b.contentHash])),
      tokensHash: manifest.tokensHash,
      tweaksHash: manifest.tweaksHash,
      conflict: {
        expectedRev: opts.expectedRev,
        actualRev: manifest.rev,
        reason: `Manifest revision mismatch: expected ${opts.expectedRev}, actual ${manifest.rev}`,
      },
    };
  }

  const designDir = getDesignDir(workspaceRoot);
  const changedBoardIds = new Set<string>();
  let manifestDirty = false;
  let edgesDirty = false;
  let tweaksDirty = false;
  let commentsDirty = false;
  let tokensDirty = false;
  let cameraUpdated: CameraState | null = null;

  const tweaks = readTweaks(workspaceRoot);
  const comments = readComments(workspaceRoot);
  const tokensPath = join(designDir, 'tokens.json');
  const tokens = existsSync(tokensPath)
    ? (JSON.parse(readFileSync(tokensPath, 'utf8')) as Record<string, unknown>)
    : defaultTokensJson();

  const boardContentCache = new Map<string, string>();
  const dirtyBoardIds = new Set<string>();

  function getBoardHtml(boardId: string, expectedContentHash?: string): string {
    const board = manifest.boards[boardId];
    if (!board) throw new Error(`Board not found: ${boardId}`);
    assertBoardMutable(board);
    if (!boardContentCache.has(boardId)) {
      const fullPath = resolveDesignPath(workspaceRoot, board.file);
      const raw = readFileSync(fullPath, 'utf8');
      const actualHash = shortHash(raw);
      if (expectedContentHash && expectedContentHash !== actualHash) {
        const err = new Error(
          `Stale board contentHash for ${boardId}: expected ${expectedContentHash}, actual ${actualHash}`,
        ) as Error & { code?: string };
        err.code = 'OCC_CONFLICT';
        throw err;
      }
      boardContentCache.set(boardId, raw);
    }
    return boardContentCache.get(boardId)!;
  }

  for (const op of ops) {
    switch (op.type) {
      case 'board.move': {
        const b = manifest.boards[op.boardId];
        if (!b) throw new Error(`Board not found: ${op.boardId}`);
        b.x = op.x;
        b.y = op.y;
        manifestDirty = true;
        changedBoardIds.add(op.boardId);
        break;
      }
      case 'board.resize': {
        const b = manifest.boards[op.boardId];
        if (!b) throw new Error(`Board not found: ${op.boardId}`);
        assertBoardMutable(b);
        b.w = Math.max(120, Math.round(op.w));
        b.h = Math.max(120, Math.round(op.h));
        manifestDirty = true;
        changedBoardIds.add(op.boardId);
        break;
      }
      case 'board.lock': {
        const b = manifest.boards[op.boardId];
        if (!b) throw new Error(`Board not found: ${op.boardId}`);
        b.locked = op.locked;
        manifestDirty = true;
        changedBoardIds.add(op.boardId);
        break;
      }
      case 'board.hide': {
        const b = manifest.boards[op.boardId];
        if (!b) throw new Error(`Board not found: ${op.boardId}`);
        b.hidden = op.hidden;
        manifestDirty = true;
        changedBoardIds.add(op.boardId);
        break;
      }
      case 'board.delete': {
        const b = manifest.boards[op.boardId];
        if (b) {
          assertBoardMutable(b);
          const fullPath = resolveDesignPath(workspaceRoot, b.file);
          if (existsSync(fullPath)) unlinkSync(fullPath);
          delete manifest.boards[op.boardId];
          for (const [edgeId, edge] of Object.entries(manifest.edges)) {
            if (edge.sourceBoardId === op.boardId) {
              delete manifest.edges[edgeId];
              edgesDirty = true;
            } else {
              edge.branches = edge.branches.filter((br) => br.targetBoardId !== op.boardId);
              if (edge.branches.length === 0) {
                delete manifest.edges[edgeId];
                edgesDirty = true;
              }
            }
          }
          manifestDirty = true;
          changedBoardIds.add(op.boardId);
        }
        break;
      }
      case 'edge.upsert': {
        manifest.edges[op.edge.id] = op.edge;
        manifestDirty = true;
        edgesDirty = true;
        break;
      }
      case 'edge.delete': {
        delete manifest.edges[op.edgeId];
        manifestDirty = true;
        edgesDirty = true;
        break;
      }
      case 'el.setText': {
        const current = getBoardHtml(op.boardId, op.expectedContentHash);
        const updated = patchElementTextInHtml(current, op.ueId, op.text);
        boardContentCache.set(op.boardId, updated);
        dirtyBoardIds.add(op.boardId);
        changedBoardIds.add(op.boardId);
        manifestDirty = true;
        break;
      }
      case 'el.setStyle': {
        const current = getBoardHtml(op.boardId, op.expectedContentHash);
        const updated = patchElementStylesInHtml(current, op.ueId, op.styles);
        boardContentCache.set(op.boardId, updated);
        dirtyBoardIds.add(op.boardId);
        changedBoardIds.add(op.boardId);
        manifestDirty = true;
        break;
      }
      case 'tweak.set': {
        const existing = tweaks.controls.find((c) => c.key === op.key);
        if (existing) {
          existing.value = op.value;
        } else {
          tweaks.controls.push({
            key: op.key,
            label: op.key,
            cssVar: `--ag-tweak-${op.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`,
            type: typeof op.value === 'boolean' ? 'boolean' : typeof op.value === 'number' ? 'range' : 'text',
            value: op.value,
            defaultValue: op.value,
          });
        }
        tweaksDirty = true;
        manifestDirty = true;
        break;
      }
      case 'token.set': {
        const segs = op.tokenPath.split('.').filter(Boolean);
        if (segs.length > 0) {
          setNestedToken(tokens, segs, op.value);
          tokensDirty = true;
          manifestDirty = true;
        }
        break;
      }
      case 'comment.upsert': {
        comments.threads[op.thread.id] = op.thread;
        commentsDirty = true;
        break;
      }
      case 'comment.resolve': {
        const thread = comments.threads[op.threadId];
        if (thread) {
          thread.resolved = op.resolved;
          thread.updatedAt = new Date().toISOString();
          commentsDirty = true;
        }
        break;
      }
      case 'packs.set': {
        manifest.activePacks = [...op.activePacks];
        manifestDirty = true;
        break;
      }
      case 'camera.set': {
        // Persist camera ONLY to gitignored `.design/.local/session.json` so pan/zoom NEVER dirties Git!
        cameraUpdated = { ...op.camera };
        break;
      }
    }
  }

  for (const boardId of dirtyBoardIds) {
    const board = manifest.boards[boardId]!;
    const content = boardContentCache.get(boardId)!;
    atomicWriteFile(resolveDesignPath(workspaceRoot, board.file), content);
    board.contentHash = shortHash(content);
  }

  if (tokensDirty) {
    atomicWriteJson(tokensPath, tokens);
    atomicWriteFile(join(designDir, 'tokens.css'), compileTokensToCss(tokens));
    manifest.tokensHash = shortHash(readFileSync(tokensPath));
  }

  if (tweaksDirty) {
    tweaks.rev += 1;
    const tweaksPath = join(designDir, 'tweaks.json');
    atomicWriteJson(tweaksPath, tweaks);
    manifest.tweaksHash = shortHash(readFileSync(tweaksPath));
  }

  if (commentsDirty) {
    comments.rev += 1;
    writeComments(workspaceRoot, comments);
  }

  if (cameraUpdated) {
    writeSessionState(workspaceRoot, { camera: cameraUpdated });
  }

  if (manifestDirty) {
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, {
      touchedBoardIds: [...changedBoardIds],
      edgesDirty,
    });
  }

  return {
    ok: true,
    rev: manifest.rev,
    appliedCount: ops.length,
    changedBoardIds: [...changedBoardIds],
    boardHashes: Object.fromEntries(Object.values(manifest.boards).map((b) => [b.id, b.contentHash])),
    tokensHash: manifest.tokensHash,
    tweaksHash: manifest.tweaksHash,
  };
}

const MIME_MAP: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.blend': 'application/x-blender',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
};

export function inferMimeType(filePath: string): string {
  return MIME_MAP[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export function readAssetChunk(
  workspaceRoot: string,
  relPath: string,
  offset = 0,
  length = DEFAULT_ASSET_CHUNK_BYTES,
): AssetChunkResult {
  const fullPath = resolveDesignPath(workspaceRoot, relPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Asset not found: ${relPath}`);
  }
  const buf = readFileSync(fullPath);
  const safeOffset = Math.max(0, Math.min(offset, buf.length));
  const safeLen = Math.max(1, Math.min(length, DEFAULT_ASSET_CHUNK_BYTES));
  const slice = buf.subarray(safeOffset, Math.min(buf.length, safeOffset + safeLen));
  return {
    assetId: shortHash(relPath),
    relPath,
    offset: safeOffset,
    length: slice.length,
    totalBytes: buf.length,
    mimeType: inferMimeType(fullPath),
    base64Chunk: slice.toString('base64'),
    sha256: sha256Hex(buf),
    done: safeOffset + slice.length >= buf.length,
  };
}

export function listSnapshots(
  workspaceRoot: string,
  boardIds?: string[],
): Array<{ boardId: string; hash: string; mimeType: string; dataUri: string }> {
  const manifest = readManifest(workspaceRoot);
  const targetIds = boardIds ?? Object.keys(manifest.boards);
  const results: Array<{ boardId: string; hash: string; mimeType: string; dataUri: string }> = [];
  const snapDir = join(getDesignDir(workspaceRoot), 'snapshots');
  if (!existsSync(snapDir)) return results;

  const files = readdirSync(snapDir);
  for (const boardId of targetIds) {
    const board = manifest.boards[boardId];
    if (!board) continue;
    const match = files.find((f) => f.startsWith(`${boardId}.`) && /\.(webp|png|svg)$/i.test(f));
    if (!match) continue;
    const full = join(snapDir, match);
    const stat = statSync(full);
    if (stat.size > 512 * 1024) continue;
    const mime = inferMimeType(full);
    const dataUri = `data:${mime};base64,${readFileSync(full).toString('base64')}`;
    results.push({ boardId, hash: board.contentHash, mimeType: mime, dataUri });
  }
  return results;
}

export function relativeFromDesign(workspaceRoot: string, absPath: string): string {
  return relative(getDesignDir(workspaceRoot), absPath).split('\\').join('/');
}
