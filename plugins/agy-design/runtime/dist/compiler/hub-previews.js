import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
             
             
                 
                       
                         
                        
                        
                     
import { boardStem, legacyBoardFileStem } from '../storage/board-files.js';
import {
  compileTweaksToCss,
  getDesignDir,
  inferMimeType,
  isWorkspaceInitialized,
  listSnapshots,
  readManifest,
  readTokensCss,
  readTweaks,
  resolveDesignPath,
                         
} from '../storage/workspace.js';
import { resolveActivePacks } from '../packs/index.js';
import { compileBoard } from './index.js';

export const DEFAULT_HUB_PREVIEW_BUDGET_BYTES = 680 * 1024; // Safe headroom under 1 MiB MCP cap
const MAX_HUB_RASTER_FILE_BYTES = 320 * 1024;
const MAX_HUB_ITEMS_PER_CALL = 24;
const RASTER_EXTS_RE = /\.(png|jpe?g|webp)$/i;

                             
                           
                    
                                 
                                 
                   
                                      
 

function buildRasterPrefixIndex(dir        )                      {
  const index = new Map                ();
  if (!existsSync(dir)) return index;
  try {
    for (const file of readdirSync(dir)) {
      if (!RASTER_EXTS_RE.test(file)) continue;
      const dotIdx = file.lastIndexOf('.');
      if (dotIdx <= 0) continue;
      const stem = file.slice(0, dotIdx);
      if (index.has(stem)) continue;
      const full = join(dir, file);
      try {
        const stat = statSync(full);
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_HUB_RASTER_FILE_BYTES) {
          index.set(stem, full);
        }
      } catch {
        // Ignore unreadable file
      }
    }
  } catch {
    // Ignore unreadable directory
  }
  return index;
}

function buildEvalRasterIndex(designDir        )                      {
  const index = buildRasterPrefixIndex(join(designDir, '.eval', 'latest', 'shots'));
  const evalRoot = join(designDir, '.eval');
  if (!existsSync(evalRoot)) return index;
  try {
    const runs = readdirSync(evalRoot)
      .filter((name) => name !== 'latest')
      .sort()
      .reverse();
    for (const run of runs) {
      const runMap = buildRasterPrefixIndex(join(evalRoot, run, 'shots'));
      for (const [stem, full] of runMap.entries()) {
        if (!index.has(stem)) index.set(stem, full);
      }
    }
  } catch {
    // Ignore unreadable eval dir
  }
  return index;
}

function lookupIndexedRaster(index                     , board                                 )                {
  const stem = boardStem(board);
  const byStem = index.get(stem);
  if (byStem) return byStem;
  if (legacyBoardFileStem(board.id) !== board.id) {
    return index.get(board.id) ?? null;
  }
  return null;
}

function getBoardSourceMtimeMs(workspaceRoot        , board            )         {
  let latest = 0;
  try {
    const htmlPath = resolveDesignPath(workspaceRoot, board.file);
    if (existsSync(htmlPath)) {
      latest = Math.max(latest, statSync(htmlPath).mtimeMs);
    }
  } catch {
    // Ignore invalid path
  }
  const cssRel = (board                     ).cssFile ?? `boards/${boardStem(board)}.css`;
  try {
    const cssCandidate = resolveDesignPath(workspaceRoot, cssRel);
    if (existsSync(cssCandidate)) {
      latest = Math.max(latest, statSync(cssCandidate).mtimeMs);
    }
  } catch {
    // Ignore
  }
  return latest;
}

function isRasterFreshForBoard(
  rasterPath        ,
  board            ,
  boardMtimeMs        ,
  checkHashSidecar         ,
)          {
  if (checkHashSidecar) {
    const dotIdx = rasterPath.lastIndexOf('.');
    if (dotIdx > 0) {
      const hashSidecar = `${rasterPath.slice(0, dotIdx)}.hash`;
      if (existsSync(hashSidecar)) {
        try {
          const recorded = readFileSync(hashSidecar, 'utf8').trim();
          if (recorded) return recorded === board.contentHash;
        } catch {
          // Fall through to mtime check
        }
      }
    }
  }
  if (boardMtimeMs <= 0) return true;
  try {
    // Allow 1s filesystem timestamp jitter tolerance
    return statSync(rasterPath).mtimeMs + 1000 >= boardMtimeMs;
  } catch {
    return false;
  }
}

function estimateStyleBytes(key        , bundle                       )         {
  return (
    key.length +
    bundle.tokensCss.length +
    bundle.packCss.length +
    bundle.tweaksCss.length +
    96
  );
}

function estimateEntryBytes(entry                      )         {
  return (
    entry.projectRoot.length +
    entry.boardId.length +
    entry.contentHash.length +
    (entry.dataUri?.length ?? 0) +
    (entry.html?.length ?? 0) +
    (entry.css?.length ?? 0) +
    (entry.styleKey?.length ?? 0) +
    192
  );
}

function stripLargeInlineDataUris(text        )         {
  // Replace inline data:image payloads > 32 KiB with a transparent 1x1 gif when a single board would breach MCP budget
  return text.replace(
    /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{32768,}/g,
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  );
}

/**
 * Fetches real UI cover previews for Projects Hub and Drafts Hub cards across multiple workspaces.
 *
 * Resolution order per `(projectRoot, boardId)`:
 * 1. Fresh raster PNG/JPEG/WebP from `.design/snapshots/` (matching `.hash` or mtime)
 * 2. Fresh raster PNG/JPEG/WebP from `.design/.eval/*\/shots/` (mtime >= board source mtime)
 * 3. Compiled offline HTML + CSS (`kind: 'dom'`) for inert scaled Open Shadow DOM rendering
 *    (with deduplicated per-project `tokensCss` + `packCss` + `tweaksCss` bundles)
 * 4. SVG preview fallback for `webgl-3d` boards or oversized single-board payloads
 */
export function getHubBoardPreviews(
  pluginRoot        ,
  rawItems                                  ,
  opts    
                                       
                              
   ,
)                         {
  const maxResponseBytes = Math.max(
    16 * 1024,
    opts?.maxResponseBytes ?? DEFAULT_HUB_PREVIEW_BUDGET_BYTES,
  );
  const knownStyles = new Set(opts?.knownStyleKeys ?? []);

  // Deduplicate requested items while preserving order
  const deduped                          = [];
  const seenKeys = new Set        ();
  for (const raw of rawItems) {
    const projectRoot = String(raw?.projectRoot ?? '').trim();
    const boardId = String(raw?.boardId ?? '').trim();
    if (!projectRoot || !boardId) continue;
    const absRoot = resolve(projectRoot);
    const key = `${absRoot}::${boardId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push({ projectRoot: absRoot, boardId });
    if (deduped.length >= MAX_HUB_ITEMS_PER_CALL) break;
  }

  const projectScans = new Map                                  ();
  const getProjectScan = (absRoot        )                           => {
    if (projectScans.has(absRoot)) return projectScans.get(absRoot) ?? null;
    if (!isWorkspaceInitialized(absRoot)) {
      projectScans.set(absRoot, null);
      return null;
    }
    try {
      const manifest = readManifest(absRoot);
      const designDir = getDesignDir(absRoot);
      const packsKey = (manifest.activePacks ?? []).join(',');
      const scan                    = {
        manifest,
        designDir,
        snapIndex: buildRasterPrefixIndex(join(designDir, 'snapshots')),
        evalIndex: buildEvalRasterIndex(designDir),
        styleKey: `${absRoot}::${manifest.tokensHash ?? ''}::${manifest.tweaksHash ?? ''}::${packsKey}`,
      };
      projectScans.set(absRoot, scan);
      return scan;
    } catch {
      projectScans.set(absRoot, null);
      return null;
    }
  };

  const ensureStyleBundle = (absRoot        , scan                   )                        => {
    if (scan.styleBundle) return scan.styleBundle;
    const tokensCss = readTokensCss(absRoot);
    const tweaksCss = compileTweaksToCss(readTweaks(absRoot));
    let packCss = '';
    try {
      const resolved = resolveActivePacks(pluginRoot, absRoot, scan.manifest.activePacks);
      packCss = (resolved.mergedTokensCss ?? '').trim();
    } catch {
      packCss = '';
    }
    scan.styleBundle = { tokensCss, packCss, tweaksCss };
    return scan.styleBundle;
  };

  const previews                         = [];
  const projectStyles                                        = {};
  let totalBytes = 128; // JSON envelope overhead
  let truncated = false;
  const remainingItems                          = [];

  for (let i = 0; i < deduped.length; i += 1) {
    const req = deduped[i] ;
    const scan = getProjectScan(req.projectRoot);
    if (!scan) continue;
    const board = scan.manifest.boards[req.boardId];
    if (!board) continue;

    let entry                              = null;
    let pendingStyleKey                = null;
    let pendingStyleBundle                               = null;

    // 1. Fresh raster snapshot in .design/snapshots/ or .design/.eval/*/shots/
    const boardMtimeMs = getBoardSourceMtimeMs(req.projectRoot, board);
    const snapFile = lookupIndexedRaster(scan.snapIndex, board);
    if (snapFile && isRasterFreshForBoard(snapFile, board, boardMtimeMs, true)) {
      try {
        const mime = inferMimeType(snapFile);
        const dataUri = `data:${mime};base64,${readFileSync(snapFile).toString('base64')}`;
        entry = {
          projectRoot: req.projectRoot,
          boardId: board.id,
          contentHash: board.contentHash,
          kind: 'image',
          w: board.w,
          h: board.h,
          platform: board.platform,
          ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
          mimeType: mime,
          dataUri,
          source: 'snapshot',
        };
      } catch {
        // Fall through to eval-shot / compiled DOM
      }
    }

    if (!entry) {
      // The current name first. Runs before it was introduced used the raw id.
      const evalFile = lookupIndexedRaster(scan.evalIndex, board);
      if (evalFile && isRasterFreshForBoard(evalFile, board, boardMtimeMs, false)) {
        try {
          const mime = inferMimeType(evalFile);
          const dataUri = `data:${mime};base64,${readFileSync(evalFile).toString('base64')}`;
          entry = {
            projectRoot: req.projectRoot,
            boardId: board.id,
            contentHash: board.contentHash,
            kind: 'image',
            w: board.w,
            h: board.h,
            platform: board.platform,
            ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
            mimeType: mime,
            dataUri,
            source: 'eval-shot',
          };
        } catch {
          // Fall through to compiled DOM
        }
      }
    }

    // 2. Compiled offline HTML + CSS for real UI scaled Shadow DOM miniature
    if (!entry && board.renderMode !== 'webgl-3d') {
      try {
        const compiled = compileBoard(req.projectRoot, board.id);
        const styleKey = scan.styleKey;
        if (!knownStyles.has(styleKey) && !projectStyles[styleKey]) {
          pendingStyleKey = styleKey;
          pendingStyleBundle = ensureStyleBundle(req.projectRoot, scan);
        }
        entry = {
          projectRoot: req.projectRoot,
          boardId: board.id,
          contentHash: board.contentHash,
          kind: 'dom',
          w: board.w,
          h: board.h,
          platform: board.platform,
          ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
          html: compiled.html,
          css: compiled.css,
          styleKey,
        };
      } catch {
        // Fall through to SVG fallback below
      }
    }

    // 3. Fallback for webgl-3d boards or compile error
    if (!entry) {
      try {
        const snap = listSnapshots(req.projectRoot, [board.id], { maxResponseBytes: 128 * 1024 })[0];
        if (snap) {
          entry = {
            projectRoot: req.projectRoot,
            boardId: board.id,
            contentHash: board.contentHash,
            kind: 'image',
            w: board.w,
            h: board.h,
            platform: board.platform,
            ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
            mimeType: snap.mimeType,
            dataUri: snap.dataUri,
            source: snap.source,
          };
        }
      } catch {
        // Skip unrenderable board
      }
    }

    if (!entry) continue;

    let styleBytes =
      pendingStyleKey && pendingStyleBundle
        ? estimateStyleBytes(pendingStyleKey, pendingStyleBundle)
        : 0;
    let entryBytes = estimateEntryBytes(entry);

    // If the very first entry alone exceeds budget, compact large inline images so the batch never stalls
    if (previews.length === 0 && totalBytes + styleBytes + entryBytes > maxResponseBytes) {
      if (entry.kind === 'dom' && entry.html) {
        entry = {
          ...entry,
          html: stripLargeInlineDataUris(entry.html),
          css: entry.css ? stripLargeInlineDataUris(entry.css) : entry.css,
        };
        entryBytes = estimateEntryBytes(entry);
      }
      if (totalBytes + styleBytes + entryBytes > maxResponseBytes) {
        try {
          const snap = listSnapshots(req.projectRoot, [board.id], { maxResponseBytes: 64 * 1024 })[0];
          if (snap) {
            pendingStyleKey = null;
            pendingStyleBundle = null;
            styleBytes = 0;
            entry = {
              projectRoot: req.projectRoot,
              boardId: board.id,
              contentHash: board.contentHash,
              kind: 'image',
              w: board.w,
              h: board.h,
              platform: board.platform,
              ...(board.dominantBg ? { dominantBg: board.dominantBg } : {}),
              mimeType: snap.mimeType,
              dataUri: snap.dataUri,
              source: snap.source,
            };
            entryBytes = estimateEntryBytes(entry);
          }
        } catch {
          // Proceed with compacted entry
        }
      }
    }

    if (previews.length > 0 && totalBytes + styleBytes + entryBytes > maxResponseBytes) {
      truncated = true;
      for (let j = i; j < deduped.length; j += 1) {
        remainingItems.push(deduped[j] );
      }
      break;
    }

    if (pendingStyleKey && pendingStyleBundle) {
      projectStyles[pendingStyleKey] = pendingStyleBundle;
      totalBytes += styleBytes;
    }
    previews.push(entry);
    totalBytes += entryBytes;
  }

  return {
    previews,
    projectStyles,
    totalBytes,
    truncated,
    remainingItems,
  };
}
