import { themeDestinations } from './theme-links.ts';
import { syncBoardLinks } from './links.ts';
import { updateSystem } from './design-system.ts';
import { freezeBoard } from './build-inputs.ts';
import { editSource, layerHashes, layerSource, type SourceEdit } from './source-edit.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { deviceFrame } from '../../../starters/src/device-frame.js';
import type {
  ApplyOp, ApplyOpsResult, BoardEntry, BoardPlatform,
  BoardRenderMode, BoardStatus, BulkBoardAction, BulkBoardTarget,
  BulkUpdateBoardsResult, CameraState, CanvasManifest,
} from '../types.ts';
import {
  applyBoardOrElementOp, createBoardHtmlReader, themeMarkup,
  patchElementStylesInHtml, patchElementTextInHtml,
} from './html-patcher.ts';
import {
  assertBoardMutable, atomicWriteFile, atomicWriteJson, boardCommentsPathV2, compileTokensToCss,
  defaultTokensJson, detectTopologyFormat, ensureDesignWorkspace, getDesignDir,
  isWorkspaceInitialized, makeBoardUid, persistBoardSidecarV2, readBoardMetaV2,
  readBoardSource, readComments, readManifest, readProjectV2Header, readSessionState, readTweaks,
  recordRecentProject, resolveDesignPath, separateSharedBoardFiles, shortHash, withBoardLock, writeComments,
  writeManifestBack, writeSessionState,
} from './topology.ts';
import {
  boardStem,
  chooseNewBoardStem,
  findSharedBoardFiles,
  isPathRecordedByOtherBoard,
  legacyBoardFileStem,
  type SeparatedBoardFiles,
  type SharedBoardFile,
} from './board-files.ts';

// Re-export all extracted storage & escaping APIs so callers stay 100% backward compatible.
export { escapeHtmlText } from '../shared/escape.ts';
export { findSharedBoardFiles };
export type { SeparatedBoardFiles, SharedBoardFile };
export {
  DESIGN_DIR_NAME, DEFAULT_DESIGN_GITIGNORE, boardFileStem, sha256Hex, shortHash, makeBoardUid,
  getDesignDir, resolveDesignPath, recursiveSortKeys, atomicWriteFile, atomicWriteJson,
  ensureDesignGitignore, detectTopologyFormat, isWorkspaceInitialized, readSessionState, writeSessionState,
  acquireBoardLock, withBoardLock, assertBoardMutable, compileTokensToCss, compileTweaksToCss,
  ensureDesignWorkspace, readManifest, readTweaks, readComments, readTokensCss,
  readBoardSource, migrateTopologyToV2, listProjects, recordRecentProject, relativeFromDesign,
  isEphemeralTempPath, hasExplicitRegistryOverride, getStandaloneProjectsDir, detectProjectSource,
  readActiveProjectRoot, createDesignProject, setActiveProject, manageDesignProject, listAllDrafts,
  readCurrentAntigravityWorkspace, registerAntigravityProject, resolveDesignProjectForWorkspace,
  resolveCodeWorkspaceRoot, resolveLinkedAntigravityProjectId, listAntigravityProjects,
  linkDesignProject, unlinkDesignProject, setProjectDefaultDesign, listLinkedDesignProjectsForWorkspace,
} from './topology.ts';
export {
  computeStructuralDiff, getDiffPair, patchElementStylesInHtml, patchElementTextInHtml,
  insertElementInHtml, deleteElementInHtml, toggleElementLockInHtml,
} from './html-patcher.ts';
export {
  DEFAULT_ASSET_CHUNK_BYTES, DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES, inferMimeType,
  generateBoardPreviewSvgDataUri, listSnapshots, listSnapshotsPaged, readAssetChunk,
} from './preview-svg.ts';
export type { SnapshotPageResult } from './preview-svg.ts';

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
    case 'game':
    case '3d':
      return { w: 800, h: 600 };
  }
}

function resolveBoardPageId(manifest: CanvasManifest, pageId?: string): string {
  const defaultPageId = manifest.pages?.[0]?.id ?? 'page-1';
  return pageId?.trim() || defaultPageId;
}

// Only a root device determines the board size. Embedded demos inside a web
// page keep their own layout, and explicit board dimensions always win.
function rootDevice(html: string | undefined) {
  const match = html?.match(/^\s*(?:<!--[\s\S]*?-->\s*)*<ag-(ios|android)-frame(?=\s|>)([^>]*)>/i);
  if (!match) return;
  const platform = match[1]!.toLowerCase() as 'ios' | 'android';
  const attrs = new Map<string, string>();
  for (const m of match[2]!.matchAll(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  }
  const key = attrs.get('preset') || attrs.get('device') || (platform === 'ios' ? 'iphone-16' : 'compact');
  const f = deviceFrame(platform, key, attrs.get('orientation'), attrs.get('posture'));
  const insets = attrs.get('bezel') === 'false' ? { x: 0, y: 0 } : {
    x: Math.max(f.left, f.right) + (f.watch ? 16 : 8),
    y: Math.max(f.top, f.bottom) + (f.watch ? 58 : 8),
  };
  return { platform, w: f.width, h: f.height, insets };
}

function frameSpace(board: Pick<BoardEntry, 'frameInsets' | 'platform'>) {
  // Older iPhone boards predate the per-device insets.
  const fallback = board.platform === 'ios' ? 24 : 0;
  return board.frameInsets ?? { x: fallback, y: fallback };
}

function nextAutoBoardPosition(existing: BoardEntry[], inset: number): { x: number; y: number } {
  if (existing.length === 0) return { x: 0, y: 0 };
  let maxRight = -Infinity;
  for (const b of existing) {
    const rightEdge = b.x + b.w + Math.max(80, frameSpace(b).x + inset + 24);
    if (rightEdge > maxRight) maxRight = rightEdge;
  }
  return { x: maxRight, y: 0 };
}

function hasBoardOverlap(
  neighbors: BoardEntry[],
  rect: Pick<BoardEntry, 'x' | 'y' | 'w' | 'h' | 'platform' | 'frameInsets'>,
): boolean {
  const space = frameSpace(rect);
  for (const b of neighbors) {
    const other = frameSpace(b);
    const overlapX = Math.min(rect.x + rect.w, b.x + b.w) - Math.max(rect.x, b.x);
    const overlapY = Math.min(rect.y + rect.h, b.y + b.h) - Math.max(rect.y, b.y);
    if (overlapX + space.x + other.x > 0 && overlapY + space.y + other.y > 0) return true;
  }
  return false;
}

export type ModularBoardEntry = BoardEntry & {
  cssFile?: string;
  logicFile?: string;
};

export interface BoardBundleComponent {
  name: string;
  htmlFile: string;
  cssFile?: string;
  html: string;
  css: string;
}

export interface BoardBundle {
  board: ModularBoardEntry;
  html: string;
  css: string;
  logicJs: string;
  cssFile?: string;
  logicFile?: string;
  components: BoardBundleComponent[];
}

/** File names are built from board ids. Boards that already have such an id keep it. */
function assertNewBoardId(boardId: string): void {
  if (/[/\\\0]/.test(boardId) || boardId === '.' || boardId === '..') {
    throw new Error(`Board id ${JSON.stringify(boardId)} must not contain "/", "\\" or NUL, or be "." or "..".`);
  }
}

export function collectReferencedComponentNames(workspaceRoot: string, html: string): string[] {
  const seen = new Set<string>();
  const queue: string[] = [];
  const compDir = join(getDesignDir(workspaceRoot), 'components');

  const scan = (markup: string): void => {
    for (const m of markup.matchAll(/<ag-part\b[^>]*\b(?:src|name)\s*=\s*["']([^"']+)["']/gi)) {
      const clean = (m[1] ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        queue.push(clean);
      }
    }
    for (const m of markup.matchAll(/\bdata-component\s*=\s*["']([^"']+)["']/gi)) {
      const clean = (m[1] ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        queue.push(clean);
      }
    }
  };

  scan(html);
  while (queue.length > 0) {
    const name = queue.shift()!;
    const compHtmlPath = join(compDir, `${name}.html`);
    if (existsSync(compHtmlPath)) {
      scan(readFileSync(compHtmlPath, 'utf8'));
    }
  }
  return [...seen].sort();
}

/**
 * Read a board's full 4-layer bundle: pure HTML view (`boards/<id>.html`),
 * optional separated CSS (`boards/<id>.css`), optional separated controller JS (`logic/<id>.js`),
 * and all referenced reusable UI components (`.design/components/<name>.{html,css}`).
 */
export function readBoardBundle(workspaceRoot: string, boardId: string): BoardBundle {
  const { board, source } = readBoardSource(workspaceRoot, boardId);
  const modBoard = board as ModularBoardEntry;
  const stem = boardStem(board);
  let manifest: CanvasManifest | undefined;
  const getManifest = (): CanvasManifest => (manifest ??= readManifest(workspaceRoot));

  const candidateCssRel = modBoard.cssFile ?? `boards/${stem}.css`;
  let css = '';
  let cssFile: string | undefined;
  try {
    const cssFull = resolveDesignPath(workspaceRoot, candidateCssRel);
    if (
      existsSync(cssFull) &&
      (modBoard.cssFile || !isPathRecordedByOtherBoard(getManifest(), candidateCssRel, board.id))
    ) {
      css = readFileSync(cssFull, 'utf8');
      cssFile = candidateCssRel;
    }
  } catch {
    // Ignore invalid cssFile path
  }

  const candidateLogicRel = modBoard.logicFile ?? `logic/${stem}.js`;
  let logicJs = '';
  let logicFile: string | undefined;
  try {
    const logicFull = resolveDesignPath(workspaceRoot, candidateLogicRel);
    if (
      existsSync(logicFull) &&
      (modBoard.logicFile || !isPathRecordedByOtherBoard(getManifest(), candidateLogicRel, board.id))
    ) {
      logicJs = readFileSync(logicFull, 'utf8');
      logicFile = candidateLogicRel;
    }
  } catch {
    // Ignore invalid logicFile path
  }

  const compDir = join(getDesignDir(workspaceRoot), 'components');
  const referencedNames = collectReferencedComponentNames(workspaceRoot, source);
  // Also include standalone component definitions when none explicitly referenced but present on disk
  const nameSet = new Set(referencedNames);
  if (existsSync(compDir)) {
    for (const fileName of readdirSync(compDir).sort()) {
      if (fileName.endsWith('.css')) {
        const base = fileName.slice(0, -'.css'.length);
        if (nameSet.has(base)) continue;
      }
    }
  }

  const components: BoardBundleComponent[] = [];
  for (const name of [...nameSet].sort()) {
    const htmlRel = `components/${name}.html`;
    const cssRel = `components/${name}.css`;
    const htmlAbs = join(compDir, `${name}.html`);
    const cssAbs = join(compDir, `${name}.css`);
    if (!existsSync(htmlAbs) && !existsSync(cssAbs)) continue;

    const rawCompHtml = existsSync(htmlAbs) ? readFileSync(htmlAbs, 'utf8') : '';
    const extractedStyles: string[] = [];
    const cleanCompHtml = rawCompHtml
      .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, styleBody: string) => {
        const trimmed = styleBody.trim();
        if (trimmed) extractedStyles.push(trimmed);
        return '';
      })
      .trim();
    const externalCompCss = existsSync(cssAbs) ? readFileSync(cssAbs, 'utf8').trim() : '';
    const mergedCompCss = [externalCompCss, ...extractedStyles].filter(Boolean).join('\n\n');

    components.push({
      name,
      htmlFile: htmlRel,
      ...(existsSync(cssAbs) ? { cssFile: cssRel } : {}),
      html: cleanCompHtml,
      css: mergedCompCss,
    });
  }

  return {
    board: {
      ...modBoard,
      ...(cssFile ? { cssFile } : {}),
      ...(logicFile ? { logicFile } : {}),
    },
    html: source,
    css,
    logicJs,
    ...(cssFile ? { cssFile } : {}),
    ...(logicFile ? { logicFile } : {}),
    components,
  };
}

export function editBoardLayer(
  root: string,
  id: string,
  edit: SourceEdit,
): {
  manifest: CanvasManifest;
  board: ModularBoardEntry;
  cssFile?: string;
  logicFile?: string;
  separatedFrom?: SeparatedBoardFiles;
} {
  if (!edit || !['html', 'css', 'logicJs'].includes(edit.layer)) throw new Error('Invalid source layer');
  const prior = readManifest(root).boards[id];
  if (!prior || prior.id !== id) throw new Error('Board not found: ' + id);
  return withBoardLock(root, prior.uid ?? id, () => {
    const manifest = readManifest(root);
    const board = manifest.boards[id] as ModularBoardEntry | undefined;
    if (!board || board.uid !== prior.uid || board.renderMode === 'webgl-3d' || !board.file.endsWith('.html')) {
      throw new Error('Expected the same HTML board');
    }
    assertBoardMutable(board);
    const source = layerSource(root, board, edit.layer);
    if (!source) throw new Error('Missing source layer: ' + edit.layer);
    const next = editSource(source.text, edit);
    let separatedFrom: SeparatedBoardFiles | undefined;
    if (next !== source.text) {
      separatedFrom = separateSharedBoardFiles(root, manifest, board);
      const target = layerSource(root, board, edit.layer);
      if (!target) throw new Error('Missing source layer: ' + edit.layer);
      atomicWriteFile(target.file, next);
      if (edit.layer === 'html') board.contentHash = shortHash(next);
      manifest.rev++;
      writeManifestBack(root, manifest, { touchedBoardIds: [id],edgesDirty:edit.layer==='html' && syncBoardLinks(manifest,id,next) });
    }
    return {
      manifest,
      board,
      cssFile: board.cssFile,
      logicFile: board.logicFile,
      ...(separatedFrom ? { separatedFrom } : {}),
    };
  });
}

export function upsertBoard(
  workspaceRoot: string,
  input: {
    createOnly?: boolean;
    exploration?: boolean;
    refreshedFrom?:BoardEntry;
    checkpoint?: { uid: string; hashes: ReturnType<typeof layerHashes> };
    id: string;
    label?: string;
    platform?: BoardPlatform;
    renderMode?: BoardRenderMode;
    html?: string;
    css?: string;
    logicJs?: string;
    sceneJson?: Record<string, unknown>;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    pageId?: string;
    sectionId?: string;
    frameChrome?: string;
    dominantBg?: string;
    tags?: string[];
    forceReopen?: boolean;
    allowOverlap?: boolean;
  },
): {
  manifest: CanvasManifest;
  board: ModularBoardEntry;
  cssFile?: string;
  logicFile?: string;
  separatedFrom?: SeparatedBoardFiles;
} {
  const manifest = ensureDesignWorkspace(workspaceRoot);
  const existing = manifest.boards[input.id] as ModularBoardEntry | undefined;
  if (!existing) assertNewBoardId(input.id);
  if(input.exploration && existing && existing.zone!=='exploration')throw Error('Use a new board ID for an exploration');
  assertBoardMutable(existing, { forceReopen: input.forceReopen });

  return withBoardLock(workspaceRoot, existing?.uid ?? input.id, () => {
    if (input.createOnly && Object.hasOwn(readManifest(workspaceRoot).boards, input.id)) {
      throw new Error('Board already exists. Use edit mode.');
    }
    if (input.checkpoint) {
      const current = readManifest(workspaceRoot).boards[input.id];
      if (!current || current.uid !== input.checkpoint.uid ||
          JSON.stringify(layerHashes(workspaceRoot, current)) !== JSON.stringify(input.checkpoint.hashes)) {
        throw new Error('Checkpoint changed. Reload before continuing.');
      }
      assertBoardMutable(current);
    }
    const device = rootDevice(input.html);
    const platform: BoardPlatform = input.platform ?? device?.platform ?? existing?.platform ?? 'ios';
    const renderMode: BoardRenderMode =
      input.renderMode ?? existing?.renderMode ?? (platform === '3d' ? 'webgl-3d' : 'shadow-static');
    const dims = defaultDimensionsForPlatform(platform);
    const frameInsets = input.html === undefined ? existing?.frameInsets : device?.insets;
    const changedFrame = device && (frameInsets?.x !== existing?.frameInsets?.x || frameInsets?.y !== existing?.frameInsets?.y);
    // Preserve a custom board size on content edits. Follow the device when
    // switching models or unfolding a Duo that was at its native dimensions.
    const oldFile = existing && device ? resolveDesignPath(workspaceRoot, existing.file) : undefined;
    const prior = oldFile && existsSync(oldFile) ? rootDevice(readFileSync(oldFile, 'utf8')) : undefined;
    const nativeSize = !existing || !prior || (existing.w === prior.w && existing.h === prior.h);
    const w = input.w ?? (nativeSize ? device?.w : undefined) ?? existing?.w ?? dims.w;
    const h = input.h ?? (nativeSize ? device?.h : undefined) ?? existing?.h ?? dims.h;
    const targetPageId = resolveBoardPageId(manifest, input.pageId ?? existing?.pageId);
    const neighbors = Object.values(manifest.boards).filter(
      b => b.id !== input.id && !b.hidden && resolveBoardPageId(manifest, b.pageId) === targetPageId,
    );
    const rect = { w, h, platform, frameInsets };
    const autoPos = nextAutoBoardPosition(neighbors, frameSpace(rect).x);
    let x = input.x ?? (existing ? existing.x : autoPos.x);
    let y = input.y ?? (existing ? existing.y : autoPos.y);
    // A generator can replay the original coordinates after we moved a new board.
    // Prefer its current slot over sending it to the end on every revision.
    const checkPlacement = !existing || changedFrame || input.x !== undefined || input.y !== undefined ||
      w !== existing.w || h !== existing.h || targetPageId !== resolveBoardPageId(manifest, existing.pageId);
    if (checkPlacement && !existing?.hidden && !input.allowOverlap && hasBoardOverlap(neighbors, { x, y, ...rect })) {
      const keepSlot = existing && !hasBoardOverlap(neighbors, { x: existing.x, y: existing.y, ...rect });
      x = keepSlot ? existing.x : autoPos.x;
      y = keepSlot ? existing.y : autoPos.y;
    }

    const ext = renderMode === 'webgl-3d' ? '.scene.json' : '.html';
    const plainId = legacyBoardFileStem(input.id);
    const separatedFrom = existing
      ? separateSharedBoardFiles(workspaceRoot, manifest, existing)
      : undefined;
    const stem = existing ? boardStem(existing) : chooseNewBoardStem(manifest, input.id);
    const relFile = existing?.file ?? `boards/${stem}${ext}`;
    const fullPath = resolveDesignPath(workspaceRoot, relFile);

    const fileContent =
      renderMode === 'webgl-3d'
        ? `${JSON.stringify(input.sceneJson ?? { primitives: [], camera: { position: [0, 1.4, 3.2] } }, null, 2)}\n`
        : (input.html ??
          (existing && existsSync(fullPath)
            ? readFileSync(fullPath, 'utf8')
            : `<div data-ue-id="root-${plainId}" data-screen-label="${input.label ?? plainId}"></div>\n`));

    atomicWriteFile(fullPath, fileContent);
    const contentHash = shortHash(fileContent);

    // Optional separated board stylesheet (.design/boards/<stem>.css)
    let cssFile: string | undefined = existing?.cssFile;
    if (typeof input.css === 'string') {
      const relCss = cssFile ?? `boards/${stem}.css`;
      const cssBody = input.css.endsWith('\n') || input.css.length === 0 ? input.css : `${input.css}\n`;
      atomicWriteFile(resolveDesignPath(workspaceRoot, relCss), cssBody);
      cssFile = relCss;
    } else if (!cssFile) {
      const candidateCss = `boards/${stem}.css`;
      if (
        existsSync(resolveDesignPath(workspaceRoot, candidateCss)) &&
        !isPathRecordedByOtherBoard(manifest, candidateCss, input.id)
      ) {
        cssFile = candidateCss;
      }
    }

    // Optional separated controller JS (.design/logic/<stem>.js)
    let logicFile: string | undefined = existing?.logicFile;
    if (typeof input.logicJs === 'string') {
      const relLogic = logicFile ?? `logic/${stem}.js`;
      const logicBody =
        input.logicJs.endsWith('\n') || input.logicJs.length === 0
          ? input.logicJs
          : `${input.logicJs}\n`;
      atomicWriteFile(resolveDesignPath(workspaceRoot, relLogic), logicBody);
      logicFile = relLogic;
    } else if (!logicFile) {
      const candidateLogic = `logic/${stem}.js`;
      if (
        existsSync(resolveDesignPath(workspaceRoot, candidateLogic)) &&
        !isPathRecordedByOtherBoard(manifest, candidateLogic, input.id)
      ) {
        logicFile = candidateLogic;
      }
    }

    const boardIndex = Object.keys(manifest.boards).length + (existing ? 0 : 1);
    const defaultLabel = `${String(boardIndex).padStart(2, '0')} ${plainId}`;

    const ueSpecPath = join(getDesignDir(workspaceRoot), 'ue-spec.json');
    const specVersionHash = existsSync(ueSpecPath) ? shortHash(readFileSync(ueSpecPath)) : existing?.specVersionHash;

    const board: ModularBoardEntry = {
      ...existing,
      id: input.id,
      uid: existing?.uid ?? makeBoardUid(input.id),
      label: input.label ?? existing?.label ?? defaultLabel,
      file: relFile,
      ...(cssFile ? { cssFile } : {}),
      ...(logicFile ? { logicFile } : {}),
      platform,
      renderMode,
      x,
      y,
      w,
      h,
      contentHash,
      pageId: input.pageId ?? existing?.pageId,
      sectionId: input.sectionId ?? existing?.sectionId,
      frameChrome: input.frameChrome ?? existing?.frameChrome,
      frameInsets,
      dominantBg: input.dominantBg ?? existing?.dominantBg ?? '#FAF9F5',
      status: existing?.status ?? 'draft',
      zone: existing?.zone ?? (input.exploration?'exploration':'canonical'),
      tags: input.tags ?? existing?.tags,
      ...(specVersionHash ? { specVersionHash } : {}),
    };

    if(input.refreshedFrom&&board.themePair&&input.checkpoint){
      board.themePair.copiedLayers=layerHashes(workspaceRoot,board);
      board.themePair.sourceLayers=layerHashes(workspaceRoot,input.refreshedFrom);
    }
    manifest.boards[input.id] = board;
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [input.id],edgesDirty:syncBoardLinks(manifest,input.id,fileContent) });
    return {
      manifest,
      board,
      ...(cssFile ? { cssFile } : {}),
      ...(logicFile ? { logicFile } : {}),
      ...(separatedFrom ? { separatedFrom } : {}),
    };
  });
}

// A theme update is explicit and guarded. A divergent, locked or historical twin is never overwritten.
function refreshThemeBoard(root:string,source:BoardEntry,target:BoardEntry|undefined,mode:'light'|'dark'|undefined){
  const pair=target?.themePair;
  if(!target?.uid || !pair?.copiedLayers || mode!==pair.mode || source.id!==pair.sourceId ||
     source.uid!==pair.sourceUid || source.themePair) throw Error('Expected a recorded theme pair from this source.');
  if(target.status!=='draft'||target.locked||target.hidden||source.status==='archived'||source.hidden)
    throw Error('Review the board status first. Only a visible, unlocked draft can be refreshed.');
  if(source.w!==target.w||source.h!==target.h||source.platform!==target.platform)
    throw Error('Theme pair dimensions or platform changed. Reconcile the layouts first.');
  const hashes=layerHashes(root,target);
  for(const layer of ['html','css','logicJs'] as const)if(hashes[layer]!==pair.copiedLayers[layer]){
    throw Error('Theme copy has independent edits. Inspect the diff before changing either board.');
  }
  const bundle=readBoardBundle(root,source.id);
  return upsertBoard(root,{id:target.id,html:themeMarkup(bundle.html,mode),css:bundle.css,logicJs:bundle.logicJs,
    checkpoint:{uid:target.uid,hashes},refreshedFrom:source});
}

export function copyBoard(
  workspaceRoot: string,
  sourceBoardId: string,
  newBoardId: string,
  opts?: { label?: string; offsetX?: number; offsetY?: number; x?: number; y?: number; targetTheme?:'light'|'dark';refreshTheme?:boolean; exploration?: boolean },
): { manifest: CanvasManifest; board: BoardEntry } {
  assertNewBoardId(newBoardId);
  const manifest = readManifest(workspaceRoot);
  const src = manifest.boards[sourceBoardId];
  if (!src) throw new Error(`Source board not found: ${sourceBoardId}`);
  if (opts?.refreshTheme) return refreshThemeBoard(workspaceRoot,src,manifest.boards[newBoardId],opts.targetTheme);
  if (!newBoardId || Object.hasOwn(Object.prototype,newBoardId) || Object.hasOwn(manifest.boards, newBoardId)) throw new Error('Board ID already in use');
  const srcFull = resolveDesignPath(workspaceRoot, src.file);
  const mode=opts?.targetTheme;
  if(mode && (src.themePair || Object.values(manifest.boards).some(b=> b.themePair?.sourceId===src.id && b.status!=='archived'))) throw Error('This board already has a theme pair. Use an ordinary copy for a new direction.');
  if(mode && !src.file.endsWith('.html')) throw Error('Only HTML boards support a theme pair.');
  const original=readFileSync(srcFull, 'utf8');
  const sourceContent = mode?themeMarkup(original,mode):original;
  const newStem = chooseNewBoardStem(manifest, newBoardId);
  const suffix = src.file.endsWith('.scene.json') ? '.scene.json' : extname(src.file) || '.html';
  const relFile = `boards/${newStem}${suffix}`;
  atomicWriteFile(resolveDesignPath(workspaceRoot, relFile), sourceContent);

  const srcMod = src as ModularBoardEntry;
  const srcStem = boardStem(src);
  const srcCssRel = srcMod.cssFile ?? `boards/${srcStem}.css`;
  let copiedCssFile: string | undefined;
  if (srcMod.cssFile || !isPathRecordedByOtherBoard(manifest, srcCssRel, src.id)) {
    const srcCssFull = resolveDesignPath(workspaceRoot, srcCssRel);
    if (existsSync(srcCssFull)) {
      copiedCssFile = `boards/${newStem}.css`;
      atomicWriteFile(resolveDesignPath(workspaceRoot, copiedCssFile), readFileSync(srcCssFull, 'utf8'));
    }
  }

  const srcLogicRel = srcMod.logicFile ?? `logic/${srcStem}.js`;
  let copiedLogicFile: string | undefined;
  if (srcMod.logicFile || !isPathRecordedByOtherBoard(manifest, srcLogicRel, src.id)) {
    const srcLogicFull = resolveDesignPath(workspaceRoot, srcLogicRel);
    if (existsSync(srcLogicFull)) {
      copiedLogicFile = `logic/${newStem}.js`;
      atomicWriteFile(resolveDesignPath(workspaceRoot, copiedLogicFile), readFileSync(srcLogicFull, 'utf8'));
    }
  }

  const copied: ModularBoardEntry = {
    ...src,
    locked: false,
    hidden: false,
    themePair:mode?{sourceId:src.id,sourceUid:src.uid,mode}:undefined,
    zone: opts?.exploration || src.zone === 'exploration' ? 'exploration' : 'canonical',
    id: newBoardId,
    uid: makeBoardUid(newBoardId),
    label: opts?.label ?? (mode ? `${src.label} · ${mode}` : `${src.label} Copy`),
    file: relFile,
    ...(copiedCssFile ? { cssFile: copiedCssFile } : { cssFile: undefined }),
    ...(copiedLogicFile ? { logicFile: copiedLogicFile } : { logicFile: undefined }),
    x: opts?.x ?? src.x + (opts?.offsetX ?? src.w + 64),
    y: opts?.y ?? src.y + (opts?.offsetY ?? 0),
    contentHash: shortHash(sourceContent),
    status: 'draft',
    approvedBuild: undefined,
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
  if(copied.themePair){
    copied.themePair.copiedLayers=layerHashes(workspaceRoot,copied);
    copied.themePair.sourceLayers=layerHashes(workspaceRoot,src);
  }
  manifest.boards[newBoardId] = copied;
  manifest.rev += 1;
  writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [newBoardId],edgesDirty:suffix==='.html'&&syncBoardLinks(manifest,newBoardId,sourceContent) });
  return { manifest, board: copied };
}

export async function setBoardStatus(
  workspaceRoot: string,
  boardId: string,
  status: BoardStatus,
  opts?: { by?: string; note?: string; forceReopen?: boolean; reason?: string; supersededBy?: string; expectedRev?:number },
): Promise<Record<string, unknown>> {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) throw new Error(`Board not found: ${boardId}`);

  if (opts?.expectedRev !== undefined && opts.expectedRev !== manifest.rev) throw Error('Project changed. Review the current board before changing its status.');
  if (!['draft','in-review','approved','implemented','archived'].includes(status)) throw Error('Invalid board status');
  if (board.zone==='exploration' && (status==='approved'||status==='implemented')) throw Error('Promote the exploration to a draft before approval.');
  const prevStatus: BoardStatus = board.status ?? 'draft';
  if ((prevStatus === 'approved' || prevStatus === 'implemented') && (status === 'draft' || status === 'in-review') && !opts?.forceReopen) {
    const err = new Error(
      `Board "${boardId}" is approved and frozen. Pass forceReopen: true (with reason) or call design_branch_board to create an editable draft copy.`,
    ) as Error & { code?: string };
    err.code = 'ERR_BOARD_FROZEN';
    throw err;
  }

  return withBoardLock(workspaceRoot, board.uid ?? boardId, () => {
    if(board.themePair && (status==='approved'||status==='implemented') && !board.approvedBuild){
      const routes=themeDestinations(Object.values(manifest.boards),Object.values(manifest.edges));
      const targets: NonNullable<typeof board.themePair.approvedTargets>={};
      for(const edge of Object.values(manifest.edges)){
        const id=routes.get(edge.id),uid=id && manifest.boards[id]?.uid;
        if(edge.sourceBoardId===board.id && id && uid)targets[edge.id]={id,uid};
      }
      board.themePair.approvedTargets=targets;
    }
    if(board.themePair && (status==='draft'||status==='in-review'))delete board.themePair.approvedTargets;
    board.status = status;
    board.statusNote = opts?.note ?? opts?.reason ?? board.statusNote;
    if (status === 'approved') {
      if (!board.approvedBuild) board.approvedBuild = freezeBoard(workspaceRoot, manifest, board);
      board.approvedContentHash = board.contentHash;
      board.approvedAt = new Date().toISOString();
      board.approvedBy = opts?.by ?? 'user';
      board.locked = true;
    } else if (status === 'implemented') {
      if (!board.approvedBuild) board.approvedBuild = freezeBoard(workspaceRoot, manifest, board);
      board.locked = true;
    } else if (status === 'draft' || status === 'in-review') {
      delete board.approvedBuild;
      if(board.zone==='archive'){ board.zone='canonical';board.hidden=false; }
      board.locked = false;
      delete board.supersededBy;
      delete board.retiredAt;
    } else if (status === 'archived') {
      board.zone = 'archive';
      board.hidden = true;
      board.retiredAt = new Date().toISOString();
      if (opts?.supersededBy?.trim()) {
        board.supersededBy = opts.supersededBy.trim();
      }
    }
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [boardId] });
    return {
      ok: true,
      boardId,
      previousStatus: prevStatus,
      status: board.status,
      approvedContentHash: board.approvedContentHash,
      ...(board.supersededBy ? { supersededBy: board.supersededBy } : {}),
      ...(board.retiredAt ? { retiredAt: board.retiredAt } : {}),
      rev: manifest.rev,
    };
  });
}

export async function branchBoard(
  workspaceRoot: string,
  sourceBoardId: string,
  opts?: { newId?: string; label?: string; x?: number; y?: number; exploration?: boolean },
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
    exploration: opts?.exploration,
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
  expectedRev?:number,
): Promise<Record<string, unknown>> {
  const manifest = ensureDesignWorkspace(workspaceRoot);
  if(expectedRev!==undefined&&expectedRev!==manifest.rev)throw Error('Project changed. Review the latest candidate before promotion.');
  const candidate=manifest.boards[boardId];
  if(candidate?.zone==='exploration'){
    assertBoardMutable(candidate);
    return withBoardLock(workspaceRoot,candidate.uid??boardId,()=>{
      candidate.zone='canonical';
      candidate.status='draft';
      manifest.rev++;
      writeManifestBack(workspaceRoot,manifest,{touchedBoardIds:[boardId]});
      return {ok:true,promotedFrom:explorationSlug,board:candidate,rev:manifest.rev};
    });
  }
  const designDir = getDesignDir(workspaceRoot);
  const safeExp = explorationSlug.replace(/[^a-zA-Z0-9_-]/g, '-');
  const safeBoard = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');

  const expFilePath = join(designDir, 'explorations', safeExp, `${safeBoard}.html`);
  let html: string | null = null;
  let platform: BoardPlatform = 'ios';
  let label = `${safeBoard}`;

  if (existsSync(expFilePath)) {
    html = readFileSync(expFilePath, 'utf8');
  } else if (manifest.boards[boardId]) {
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

export function patchBoard(
  workspaceRoot: string,
  input: {
    lightingPatch?: { lighting?: string; lightingPreset?: string };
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
    if (input.lightingPatch !== undefined) {
      const patch = input.lightingPatch;
      if (!board.file.endsWith('.scene.json') || input.html !== undefined || input.textPatch ||
          input.stylePatch || input.meta || !patch || typeof patch !== 'object' ||
          !Object.keys(patch).length || Object.entries(patch).some(([key, value]) =>
            !['lighting', 'lightingPreset'].includes(key) ||
            typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value))) {
        throw new Error('lightingPatch requires only named lighting fields on a scene board');
      }
      const scene = JSON.parse(source);
      if (!scene || typeof scene !== 'object' || Array.isArray(scene)) throw new Error('Invalid scene');
      for (const key of Object.keys(patch)) {
        if (typeof scene[key] !== 'string') throw new Error('Missing or structured lighting field: ' + key);
      }
      source = JSON.stringify({ ...scene, ...patch }, null, 2) + '\n';
      contentChanged = true;
    }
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
      separateSharedBoardFiles(workspaceRoot, manifest, board as ModularBoardEntry);
      atomicWriteFile(resolveDesignPath(workspaceRoot, board.file), source);
      board.contentHash = shortHash(source);
    }
    if (input.meta) {
      Object.assign(board, input.meta);
    }

    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, { touchedBoardIds: [board.id],edgesDirty:contentChanged && syncBoardLinks(manifest,board.id,source) });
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

const SURGICAL_BOARD_OP_TYPES = new Set<ApplyOp['type']>([
  'camera.set', 'board.move', 'board.resize', 'board.lock', 'board.hide',
  'el.setText', 'el.setStyle', 'el.insert', 'el.delete', 'el.toggleLock',
]);

function tryFastPathV2SurgicalOps(
  workspaceRoot: string,
  ops: ApplyOp[],
  opts?: { expectedRev?: number },
): ApplyOpsResult | null {
  if (detectTopologyFormat(workspaceRoot) !== 2) return null;
  if (!ops.every((o) => SURGICAL_BOARD_OP_TYPES.has(o.type))) return null;

  const projectV2 = readProjectV2Header(workspaceRoot);
  if (!projectV2) return null;
  const session = readSessionState(workspaceRoot);

  if (opts?.expectedRev !== undefined && opts.expectedRev !== session.rev) {
    return {
      ok: false,
      rev: session.rev,
      appliedCount: 0,
      changedBoardIds: [],
      boardHashes: {},
      tokensHash: projectV2.tokensHash,
      tweaksHash: projectV2.tweaksHash,
      conflict: {
        expectedRev: opts.expectedRev,
        actualRev: session.rev,
        reason: `Manifest revision mismatch: expected ${opts.expectedRev}, actual ${session.rev}`,
      },
    };
  }

  // Load ONLY the targeted board sidecars referenced by ops (O(touched), never scanning all boards/flows)
  const boards = new Map<string, BoardEntry>();
  for (const op of ops) {
    if ('boardId' in op && !boards.has(op.boardId)) {
      const meta = readBoardMetaV2(workspaceRoot, op.boardId);
      if (!meta) return null;
      boards.set(op.boardId, meta);
    }
  }

  const boardContentCache = new Map<string, string>();
  const dirtyBoardIds = new Set<string>();
  const changedBoardIds = new Set<string>();
  const insertedUeIds: string[] = [];
  let revDirty = false;
  let cameraUpdated: CameraState | null = null;

  const getBoard = (id: string): BoardEntry => boards.get(id)!;
  const getBoardHtml = createBoardHtmlReader(workspaceRoot, getBoard, boardContentCache);

  for (const op of ops) {
    if (op.type === 'camera.set') {
      cameraUpdated = { ...op.camera };
    } else if (applyBoardOrElementOp(op, getBoard, getBoardHtml, boardContentCache, dirtyBoardIds, changedBoardIds, insertedUeIds)) {
      revDirty = true;
    }
  }

  for (const boardId of dirtyBoardIds) {
    const board = getBoard(boardId);
    const content = boardContentCache.get(boardId)!;
    atomicWriteFile(resolveDesignPath(workspaceRoot, board.file), content);
    board.contentHash = shortHash(content);
  }
  for (const boardId of changedBoardIds) {
    persistBoardSidecarV2(workspaceRoot, getBoard(boardId));
  }

  const nextRev = revDirty ? session.rev + 1 : session.rev;
  if (revDirty || cameraUpdated) {
    writeSessionState(workspaceRoot, {
      ...(revDirty ? { rev: nextRev } : {}),
      ...(cameraUpdated ? { camera: cameraUpdated } : {}),
    });
  }

  return {
    ok: true,
    rev: nextRev,
    appliedCount: ops.length,
    changedBoardIds: [...changedBoardIds],
    boardHashes: Object.fromEntries([...boards.entries()].map(([id, b]) => [id, b.contentHash])),
    tokensHash: projectV2.tokensHash,
    tweaksHash: projectV2.tweaksHash,
    ...(insertedUeIds.length > 0 ? { insertedUeIds } : {}),
  };
}

export function applyOps(
  workspaceRoot: string,
  ops: ApplyOp[],
  opts?: { expectedRev?: number },
): ApplyOpsResult {
  const initialized = isWorkspaceInitialized(workspaceRoot);

  // Ultra-fast path: camera.set-only batches skip manifest/tweaks/comments/tokens/mkdirSync completely
  if (initialized && ops.length > 0 && ops.every((o) => o.type === 'camera.set') && opts?.expectedRev === undefined) {
    const lastCam = (ops[ops.length - 1] as Extract<ApplyOp, { type: 'camera.set' }>).camera;
    const session = writeSessionState(workspaceRoot, { camera: lastCam });
    const projV2 = readProjectV2Header(workspaceRoot);
    if (projV2) {
      return {
        ok: true,
        rev: session.rev,
        appliedCount: ops.length,
        changedBoardIds: [],
        boardHashes: {},
        tokensHash: projV2.tokensHash,
        tweaksHash: projV2.tweaksHash,
      };
    }
    const manifestV1 = readManifest(workspaceRoot);
    return {
      ok: true,
      rev: manifestV1.rev,
      appliedCount: ops.length,
      changedBoardIds: [],
      boardHashes: {},
      tokensHash: manifestV1.tokensHash,
      tweaksHash: manifestV1.tweaksHash,
    };
  }

  // Targeted Format v2 surgical fast-path (reads/writes ONLY touched board sidecars & HTML files)
  if (initialized) {
    const fastRes = tryFastPathV2SurgicalOps(workspaceRoot, ops, opts);
    if (fastRes) return fastRes;
  }

  const manifest = initialized ? readManifest(workspaceRoot) : ensureDesignWorkspace(workspaceRoot);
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
  let projectDirty = false;
  let edgesDirty = false;
  let tweaksDirty = false;
  let commentsDirty = false;
  let tokensDirty = false;
  let cameraUpdated: CameraState | null = null;

  // Lazy domain loading: read tweaks/comments/tokens ONLY when ops actually touch them
  let tweaksCache: ReturnType<typeof readTweaks> | null = null;
  let commentsCache: ReturnType<typeof readComments> | null = null;
  let tokensCache: Record<string, unknown> | null = null;
  const tokensPath = join(designDir, 'tokens.json');
  const getTweaks = () => (tweaksCache ??= readTweaks(workspaceRoot));
  const getComments = () => (commentsCache ??= readComments(workspaceRoot));
  const getTokens = () =>
    (tokensCache ??= existsSync(tokensPath)
      ? (JSON.parse(readFileSync(tokensPath, 'utf8')) as Record<string, unknown>)
      : defaultTokensJson());

  const boardContentCache = new Map<string, string>();
  const dirtyBoardIds = new Set<string>();
  const insertedUeIds: string[] = [];

  const getBoard = (boardId: string): BoardEntry => {
    const b = manifest.boards[boardId];
    if (!b) throw new Error(`Board not found: ${boardId}`);
    return b;
  };
  const getBoardHtml = createBoardHtmlReader(workspaceRoot, getBoard, boardContentCache);

  for (const op of ops) {
    if (applyBoardOrElementOp(op, getBoard, getBoardHtml, boardContentCache, dirtyBoardIds, changedBoardIds, insertedUeIds)) {
      manifestDirty = true;
      continue;
    }
    switch (op.type) {
      case 'board.delete': {
        const b = manifest.boards[op.boardId] as ModularBoardEntry | undefined;
        if (b) {
          assertBoardMutable(b);
          const delStem = boardStem(b);
          const unlinkIfUnshared = (relPath: string): void => {
            if (isPathRecordedByOtherBoard(manifest, relPath, b.id)) return;
            const full = resolveDesignPath(workspaceRoot, relPath);
            if (existsSync(full)) unlinkSync(full);
          };
          unlinkIfUnshared(b.file);
          unlinkIfUnshared(b.cssFile ?? `boards/${delStem}.css`);
          unlinkIfUnshared(b.logicFile ?? `logic/${delStem}.js`);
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
      case 'tweak.set': {
        const tweaks = getTweaks();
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
        projectDirty = true;
        manifestDirty = true;
        break;
      }
      case 'token.set': {
        const segs = op.tokenPath.split('.').filter(Boolean);
        if (segs.length > 0) {
          if (segs.some(s=>['__proto__','constructor','prototype'].includes(s))) throw new Error('Invalid token path');
          setNestedToken(getTokens(), segs, op.value);
          tokensDirty = true;
          projectDirty = true;
          manifestDirty = true;
        }
        break;
      }
      case 'comment.upsert': {
        getComments().threads[op.thread.id] = op.thread;
        commentsDirty = true;
        break;
      }
      case 'comment.resolve': {
        const thread = getComments().threads[op.threadId];
        if (thread) {
          thread.resolved = op.resolved;
          thread.updatedAt = new Date().toISOString();
          commentsDirty = true;
        }
        break;
      }
      case 'page.upsert': {
        const pages = Array.isArray(manifest.pages) && manifest.pages.length > 0
          ? [...manifest.pages]
          : [{ id: 'page-1', name: 'Page 1', order: 0 }];
        const idx = pages.findIndex((p) => p.id === op.page.id);
        const nextPage = {
          id: op.page.id,
          name: op.page.name.trim() || 'Untitled Page',
          order: op.page.order ?? (idx >= 0 ? pages[idx]!.order : pages.length),
        };
        if (idx >= 0) pages[idx] = nextPage;
        else pages.push(nextPage);
        manifest.pages = pages;
        projectDirty = true;
        manifestDirty = true;
        break;
      }
      case 'page.delete': {
        if (Array.isArray(manifest.pages) && manifest.pages.length > 1) {
          const remaining = manifest.pages.filter((p) => p.id !== op.pageId);
          if (remaining.length > 0) {
            const fallbackPageId = remaining[0]!.id;
            for (const b of Object.values(manifest.boards)) {
              if (b.pageId === op.pageId) {
                b.pageId = fallbackPageId;
                changedBoardIds.add(b.id);
              }
            }
            manifest.pages = remaining;
            projectDirty = true;
            manifestDirty = true;
          }
        }
        break;
      }
      case 'packs.set': {
        manifest.activePacks = [...op.activePacks];
        projectDirty = true;
        manifestDirty = true;
        break;
      }
      case 'camera.set': {
        cameraUpdated = { ...op.camera };
        break;
      }
    }
  }

  for (const boardId of dirtyBoardIds) {
    const board = manifest.boards[boardId]!;
    const content = boardContentCache.get(boardId)!;
    separateSharedBoardFiles(workspaceRoot, manifest, board as ModularBoardEntry);
    atomicWriteFile(resolveDesignPath(workspaceRoot, board.file), content);
    board.contentHash = shortHash(content);
    if(syncBoardLinks(manifest,board.id,content))edgesDirty=true;
  }

  if (tokensDirty && tokensCache) {
    if(existsSync(join(designDir,'system-sources.json'))){
      const overrides:Record<string,unknown>={};
      for(const op of ops) if(op.type==='token.set' && op.tokenPath.split('.').some(Boolean))setNestedToken(overrides,op.tokenPath.split('.').filter(Boolean),op.value);
      updateSystem(workspaceRoot,{overrides});
    }else{
      atomicWriteJson(tokensPath,tokensCache);
      atomicWriteFile(join(designDir,'tokens.css'),compileTokensToCss(tokensCache));
    }
    manifest.tokensHash = shortHash(readFileSync(tokensPath));
  }

  if (tweaksDirty) {
    const tweaksCache = getTweaks();
    tweaksCache.rev += 1;
    const tweaksPath = join(designDir, 'tweaks.json');
    atomicWriteJson(tweaksPath, tweaksCache);
    manifest.tweaksHash = shortHash(readFileSync(tweaksPath));
  }

  if (commentsDirty) {
    const commentsCache = getComments();
    commentsCache.rev += 1;
    writeComments(workspaceRoot, commentsCache);
  }

  if (cameraUpdated) {
    writeSessionState(workspaceRoot, { camera: cameraUpdated });
  }

  if (manifestDirty) {
    manifest.rev += 1;
    writeManifestBack(workspaceRoot, manifest, {
      touchedBoardIds: [...changedBoardIds],
      edgesDirty,
      projectDirty,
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
    ...(insertedUeIds.length > 0 ? { insertedUeIds } : {}),
  };
}

function removeBoardFilesAndManifestEntry(
  workspaceRoot: string,
  boardId: string,
  opts?: { allowFrozen?: boolean },
): void {
  const manifest = readManifest(workspaceRoot);
  const b = manifest.boards[boardId] as ModularBoardEntry | undefined;
  if (!b) {
    throw new Error(`Board not found: ${boardId}`);
  }
  if (!opts?.allowFrozen) {
    assertBoardMutable(b);
  }
  const stem = boardStem(b);
  const unlinkIfUnshared = (relPath: string): void => {
    if (isPathRecordedByOtherBoard(manifest, relPath, b.id)) return;
    const full = resolveDesignPath(workspaceRoot, relPath);
    if (existsSync(full)) unlinkSync(full);
  };
  unlinkIfUnshared(b.file);
  unlinkIfUnshared(b.cssFile ?? `boards/${stem}.css`);
  unlinkIfUnshared(b.logicFile ?? `logic/${stem}.js`);
  const commentsShard = boardCommentsPathV2(workspaceRoot, b.id);
  if (existsSync(commentsShard)) unlinkSync(commentsShard);

  delete manifest.boards[boardId];
  let edgesDirty = false;
  for (const [edgeId, edge] of Object.entries(manifest.edges)) {
    if (edge.sourceBoardId === boardId) {
      delete manifest.edges[edgeId];
      edgesDirty = true;
    } else {
      const filtered = edge.branches.filter((br) => br.targetBoardId !== boardId);
      if (filtered.length !== edge.branches.length) {
        edgesDirty = true;
        if (filtered.length === 0) {
          delete manifest.edges[edgeId];
        } else {
          edge.branches = filtered;
        }
      }
    }
  }
  manifest.rev += 1;
  writeManifestBack(workspaceRoot, manifest, {
    touchedBoardIds: [boardId],
    edgesDirty,
  });
}

export async function bulkUpdateBoards(input: {
  action: BulkBoardAction;
  items: BulkBoardTarget[];
  targetProjectRoot?: string;
}): Promise<BulkUpdateBoardsResult> {
  const action = input.action;
  const items = Array.isArray(input.items) ? input.items : [];
  const errors: Array<{ projectRoot: string; boardId: string; error: string }> = [];
  let updatedCount = 0;

  let resolvedTarget: string | undefined;
  if (action === 'move') {
    if (!input.targetProjectRoot || !input.targetProjectRoot.trim()) {
      throw new Error('targetProjectRoot is required for move action');
    }
    resolvedTarget = resolve(input.targetProjectRoot.trim());
    if (!isWorkspaceInitialized(resolvedTarget)) {
      throw new Error(`Target design project not found at ${resolvedTarget}`);
    }
  }

  for (const item of items) {
    const projectRoot = typeof item?.projectRoot === 'string' ? resolve(item.projectRoot) : '';
    const boardId = typeof item?.boardId === 'string' ? item.boardId.trim() : '';
    if (!projectRoot || !boardId) {
      errors.push({
        projectRoot: String(item?.projectRoot ?? ''),
        boardId: String(item?.boardId ?? ''),
        error: 'Both projectRoot and boardId are required',
      });
      continue;
    }

    try {
      if (!isWorkspaceInitialized(projectRoot)) {
        throw new Error(`Design project not found at ${projectRoot}`);
      }

      if (action === 'approve') {
        await setBoardStatus(projectRoot, boardId, 'approved', { by: 'user' });
        recordRecentProject(projectRoot);
        updatedCount += 1;
      } else if (action === 'archive') {
        await setBoardStatus(projectRoot, boardId, 'archived', { by: 'user' });
        recordRecentProject(projectRoot);
        updatedCount += 1;
      } else if (action === 'delete') {
        removeBoardFilesAndManifestEntry(projectRoot, boardId, { allowFrozen: false });
        recordRecentProject(projectRoot);
        updatedCount += 1;
      } else if (action === 'move') {
        const dstRoot = resolvedTarget!;
        if (dstRoot === projectRoot) {
          throw new Error('Source and target project are identical');
        }
        const bundle = readBoardBundle(projectRoot, boardId);
        const srcBoard = bundle.board;
        const dstManifestBefore = readManifest(dstRoot);

        let targetBoardId = boardId;
        if (dstManifestBefore.boards[targetBoardId]) {
          let suffix = 2;
          while (dstManifestBefore.boards[`${boardId}-${suffix}`]) {
            suffix += 1;
          }
          targetBoardId = `${boardId}-${suffix}`;
        }

        // Copy referenced components if missing in target project
        if (bundle.components.length > 0) {
          const dstCompDir = join(getDesignDir(dstRoot), 'components');
          mkdirSync(dstCompDir, { recursive: true });
          for (const comp of bundle.components) {
            const dstHtml = join(dstCompDir, `${comp.name}.html`);
            const srcHtml = join(getDesignDir(projectRoot), 'components', `${comp.name}.html`);
            if (!existsSync(dstHtml) && existsSync(srcHtml)) {
              atomicWriteFile(dstHtml, readFileSync(srcHtml));
            }
            const dstCss = join(dstCompDir, `${comp.name}.css`);
            const srcCss = join(getDesignDir(projectRoot), 'components', `${comp.name}.css`);
            if (!existsSync(dstCss) && existsSync(srcCss)) {
              atomicWriteFile(dstCss, readFileSync(srcCss));
            }
          }
        }

        // Persist copied board into destination FIRST (copy-before-delete safety)
        const sceneJson =
          srcBoard.renderMode === 'webgl-3d'
            ? (JSON.parse(bundle.html) as Record<string, unknown>)
            : undefined;
        const { manifest: dstManifest, board: created } = upsertBoard(dstRoot, {
          id: targetBoardId,
          label: srcBoard.label,
          platform: srcBoard.platform,
          renderMode: srcBoard.renderMode,
          ...(sceneJson ? { sceneJson } : { html: bundle.html }),
          ...(bundle.cssFile ? { css: bundle.css } : {}),
          ...(bundle.logicFile ? { logicJs: bundle.logicJs } : {}),
          w: srcBoard.w,
          h: srcBoard.h,
          frameChrome: srcBoard.frameChrome,
          dominantBg: srcBoard.dominantBg,
          tags: srcBoard.tags,
        });

        // Preserve board lifecycle & traceability metadata on destination board
        created.status = srcBoard.status ?? 'draft';
        created.zone = srcBoard.zone ?? 'canonical';
        if (srcBoard.approvedContentHash) created.approvedContentHash = srcBoard.approvedContentHash;
        if (srcBoard.approvedAt) created.approvedAt = srcBoard.approvedAt;
        if (srcBoard.approvedBy) created.approvedBy = srcBoard.approvedBy;
        if (srcBoard.statusNote) created.statusNote = srcBoard.statusNote;
        if (srcBoard.locked !== undefined) created.locked = srcBoard.locked;
        if (srcBoard.hidden !== undefined) created.hidden = srcBoard.hidden;
        if (srcBoard.branchedFrom) created.branchedFrom = srcBoard.branchedFrom;
        if (srcBoard.codeRefs) created.codeRefs = srcBoard.codeRefs;
        if (srcBoard.ticketRefs) created.ticketRefs = srcBoard.ticketRefs;
        dstManifest.boards[targetBoardId] = created;
        writeManifestBack(dstRoot, dstManifest, { touchedBoardIds: [targetBoardId] });

        // Migrate comments anchored to moved board
        const srcComments = readComments(projectRoot);
        const movedThreadIds: string[] = [];
        const dstComments = readComments(dstRoot);
        for (const [tid, th] of Object.entries(srcComments.threads)) {
          if (th.anchor?.boardId === boardId) {
            dstComments.threads[tid] = {
              ...th,
              anchor: { ...th.anchor, boardId: targetBoardId },
            };
            movedThreadIds.push(tid);
          }
        }
        if (movedThreadIds.length > 0) {
          dstComments.rev += 1;
          writeComments(dstRoot, dstComments);
          for (const tid of movedThreadIds) {
            delete srcComments.threads[tid];
          }
          srcComments.rev += 1;
          writeComments(projectRoot, srcComments);
        }

        // Now safely remove source board files & manifest entry
        removeBoardFilesAndManifestEntry(projectRoot, boardId, { allowFrozen: true });
        recordRecentProject(dstRoot);
        recordRecentProject(projectRoot);
        updatedCount += 1;
      } else {
        throw new Error(`Unsupported bulk action: ${String(action)}`);
      }
    } catch (err) {
      errors.push({
        projectRoot,
        boardId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: errors.length === 0,
    action,
    updatedCount,
    errors,
  };
}
