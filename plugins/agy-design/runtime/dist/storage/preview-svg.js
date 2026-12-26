import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { escapeXml } from '../shared/escape.js';
                                                                  
import { getDesignDir, readManifest, readTokensCss, resolveDesignPath, sha256Hex, shortHash } from './topology.js';
                                                    

export const DEFAULT_ASSET_CHUNK_BYTES = 512 * 1024; // 512 KiB raw (~682 KiB base64)
export const DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES = 700 * 1024; // 700 KiB safe margin under 1 MiB MCP cap
const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024;
const MAX_SVG_MEM_CACHE_ENTRIES = 200;

                                     
                                  
                     
                     
                         
 

const svgPreviewMemCache = new Map                                                            ();

function getCachedSvgMem(key        )                                                                 {
  const hit = svgPreviewMemCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  svgPreviewMemCache.delete(key);
  svgPreviewMemCache.set(key, hit);
  return hit;
}

function setCachedSvgMem(key        , val                                                    )       {
  if (svgPreviewMemCache.has(key)) svgPreviewMemCache.delete(key);
  svgPreviewMemCache.set(key, val);
  if (svgPreviewMemCache.size > MAX_SVG_MEM_CACHE_ENTRIES) {
    const oldest = svgPreviewMemCache.keys().next().value;
    if (oldest !== undefined) svgPreviewMemCache.delete(oldest);
  }
}

const MIME_MAP                         = {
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

export function inferMimeType(filePath        )         {
  return MIME_MAP[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isDarkHexColor(hex        )          {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return false;
  let h = m[1] ;
  if (h.length === 3) h = `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.45;
}

function stripTagsAndCollapse(raw        )         {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBoardPreviewContent(
  board            ,
  sourceText        ,
  tokensCss        ,
)   
             
                 
                
                     
                      
                 
  {
  const cleaned = sourceText
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  const bgFromHtml = sourceText.match(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/)?.[1];
  const bg =
    board.dominantBg && /^#[0-9a-fA-F]{3,6}$/.test(board.dominantBg)
      ? board.dominantBg
      : bgFromHtml ?? (board.renderMode === 'webgl-3d' ? '#141413' : '#FAF9F5');

  const accentFromTokens = tokensCss.match(/--ag-color-accent\s*:\s*(#[0-9a-fA-F]{3,6})/i)?.[1];
  const accentFromHtml = sourceText.match(/--(?:ag-color-)?accent\s*:\s*(#[0-9a-fA-F]{3,6})/i)?.[1];
  const accent = accentFromHtml ?? accentFromTokens ?? '#D97757';

  const headings           = [];
  const hRe = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let m                        ;
  while ((m = hRe.exec(cleaned)) !== null && headings.length < 3) {
    const txt = stripTagsAndCollapse(m[1] ?? '');
    if (txt) headings.push(txt.slice(0, 44));
  }

  const ctas           = [];
  const btnRe = /<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi;
  while ((m = btnRe.exec(cleaned)) !== null && ctas.length < 2) {
    const txt = stripTagsAndCollapse(m[1] ?? '');
    if (txt && txt.length <= 28) ctas.push(txt);
  }

  const bodyLines           = [];
  const pRe = /<(?:p|li|td|span|aside)\b[^>]*>([\s\S]*?)<\/(?:p|li|td|span|aside)>/gi;
  while ((m = pRe.exec(cleaned)) !== null && bodyLines.length < 4) {
    const txt = stripTagsAndCollapse(m[1] ?? '');
    if (txt && txt.length >= 3 && !headings.includes(txt) && !ctas.includes(txt)) {
      bodyLines.push(txt.slice(0, 52));
    }
  }

  const title = (headings[0] || board.label || board.id).slice(0, 40);
  return { bg, accent, title, headings, bodyLines, ctas };
}

/**
 * Generates a fast, deterministic, zero-dependency miniature SVG preview (`data:image/svg+xml;base64,...`)
 * reflecting the board's real title, dominantBg, platform frame chrome, and text blocks so mobile LOD-0
 * overview never renders blank white `Tap to load` placeholders.
 */
export function generateBoardPreviewSvgDataUri(
  board            ,
  sourceText        ,
  tokensCss = '',
)                                                     {
  const aspect = board.w > 0 && board.h > 0 ? board.h / board.w : 1.6;
  const w = 320;
  const h = Math.max(160, Math.min(720, Math.round(w * aspect)));
  const info = extractBoardPreviewContent(board, sourceText, tokensCss);
  const dark = isDarkHexColor(info.bg);
  const ink = dark ? '#F8FAFC' : '#141413';
  const muted = dark ? '#94A3B8' : '#6B6A66';
  const cardBg = dark ? '#1E293B' : '#FFFFFF';
  const cardBorder = dark ? '#334155' : '#E6E4DD';
  const lineFill = dark ? '#334155' : '#E8E5DC';
  const sysFont = '-apple-system, BlinkMacSystemFont, sans-serif';

  const parts           = [];
  const radius = board.platform === 'ios' ? 24 : board.platform === 'android' ? 18 : 10;

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="${radius}" fill="${escapeXml(info.bg)}" stroke="${cardBorder}" stroke-width="2"/>`,
  );

  let cursorY = 18;
  if (board.platform === 'ios') {
    parts.push(
      `<text x="20" y="22" font-family="${sysFont}" font-size="10" font-weight="600" fill="${ink}">9:41</text>`,
      `<rect x="${Math.round(w / 2 - 34)}" y="10" width="68" height="16" rx="8" fill="#141413"/>`,
      `<rect x="${w - 42}" y="14" width="20" height="9" rx="2.5" fill="none" stroke="${ink}" stroke-width="1.2"/>`,
      `<rect x="${w - 40}" y="16" width="14" height="5" rx="1" fill="${ink}"/>`,
      `<rect x="${Math.round(w / 2 - 44)}" y="${h - 12}" width="88" height="4" rx="2" fill="${muted}" opacity="0.55"/>`,
    );
    cursorY = 44;
  } else if (board.platform === 'android') {
    parts.push(
      `<text x="18" y="21" font-family="${sysFont}" font-size="10" font-weight="600" fill="${ink}">9:41</text>`,
      `<circle cx="${Math.round(w / 2)}" cy="16" r="4.5" fill="#141413"/>`,
      `<rect x="${Math.round(w / 2 - 36)}" y="${h - 11}" width="72" height="3.5" rx="1.75" fill="${muted}" opacity="0.55"/>`,
    );
    cursorY = 40;
  } else if (board.platform === 'miniprogram') {
    parts.push(
      `<text x="16" y="22" font-family="${sysFont}" font-size="10" font-weight="600" fill="${ink}">9:41</text>`,
      `<rect x="${w - 78}" y="9" width="66" height="22" rx="11" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1"/>`,
      `<circle cx="${w - 57}" cy="20" r="2.2" fill="${ink}"/>`,
      `<circle cx="${w - 49}" cy="20" r="2.2" fill="${ink}"/>`,
      `<circle cx="${w - 28}" cy="20" r="4.5" fill="none" stroke="${ink}" stroke-width="1.4"/>`,
    );
    cursorY = 44;
  } else if (board.platform === 'web' || board.platform === 'doc') {
    parts.push(
      `<rect x="1" y="1" width="${w - 2}" height="24" rx="${radius}" fill="${cardBg}"/>`,
      `<line x1="1" y1="25" x2="${w - 1}" y2="25" stroke="${cardBorder}" stroke-width="1"/>`,
      `<circle cx="14" cy="13" r="3" fill="#EF4444" opacity="0.75"/>`,
      `<circle cx="25" cy="13" r="3" fill="#F59E0B" opacity="0.75"/>`,
      `<circle cx="36" cy="13" r="3" fill="#10B981" opacity="0.75"/>`,
      `<rect x="52" y="7" width="${w - 76}" height="12" rx="6" fill="${lineFill}" opacity="0.75"/>`,
    );
    cursorY = 42;
  } else if (board.platform === '3d' || board.platform === 'motion') {
    const cx = Math.round(w / 2);
    const cy = Math.round(h * 0.48);
    parts.push(
      `<polygon points="${cx},${cy - 36} ${cx + 42},${cy - 14} ${cx},${cy + 8} ${cx - 42},${cy - 14}" fill="${escapeXml(info.accent)}" opacity="0.28" stroke="${escapeXml(info.accent)}" stroke-width="1.5"/>`,
      `<polygon points="${cx - 42},${cy - 14} ${cx},${cy + 8} ${cx},${cy + 46} ${cx - 42},${cy + 24}" fill="${escapeXml(info.accent)}" opacity="0.14" stroke="${escapeXml(info.accent)}" stroke-width="1.2"/>`,
      `<polygon points="${cx + 42},${cy - 14} ${cx},${cy + 8} ${cx},${cy + 46} ${cx + 42},${cy + 24}" fill="${escapeXml(info.accent)}" opacity="0.2" stroke="${escapeXml(info.accent)}" stroke-width="1.2"/>`,
    );
    cursorY = 30;
  } else {
    parts.push(`<rect x="18" y="16" width="36" height="4" rx="2" fill="${escapeXml(info.accent)}"/>`);
    cursorY = 38;
  }

  const badgeText = board.platform.toUpperCase();
  parts.push(
    `<rect x="18" y="${cursorY}" width="58" height="16" rx="8" fill="${escapeXml(info.accent)}" opacity="0.16"/>`,
    `<text x="26" y="${cursorY + 11.5}" font-family="${sysFont}" font-size="8.5" font-weight="700" fill="${escapeXml(info.accent)}">${escapeXml(badgeText)}</text>`,
    `<text x="18" y="${cursorY + 36}" font-family="${sysFont}" font-size="14" font-weight="700" fill="${ink}">${escapeXml(info.title)}</text>`,
  );
  cursorY += 50;

  const blocks = info.bodyLines.length > 0 ? info.bodyLines : [board.label, `${board.w}×${board.h} ${board.platform}`];
  const cardAreaBottom = h - (info.ctas.length > 0 ? 64 : 26);
  const maxCards = board.platform === 'deck' ? 2 : 3;

  if (board.platform === 'deck' && cardAreaBottom - cursorY >= 48) {
    const colW = Math.floor((w - 48) / 2);
    const cardH = Math.min(72, cardAreaBottom - cursorY - 6);
    for (let i = 0; i < 2; i += 1) {
      const cx = 18 + i * (colW + 12);
      const line = blocks[i] ?? info.headings[i + 1] ?? `Section ${i + 1}`;
      parts.push(
        `<rect x="${cx}" y="${cursorY}" width="${colW}" height="${cardH}" rx="8" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1"/>`,
        `<text x="${cx + 10}" y="${cursorY + 20}" font-family="${sysFont}" font-size="9.5" font-weight="600" fill="${ink}">${escapeXml(line.slice(0, 22))}</text>`,
        `<rect x="${cx + 10}" y="${cursorY + 30}" width="${Math.max(24, colW - 28)}" height="6" rx="3" fill="${lineFill}"/>`,
        `<rect x="${cx + 10}" y="${cursorY + 42}" width="${Math.max(20, Math.round((colW - 28) * 0.7))}" height="6" rx="3" fill="${lineFill}"/>`,
      );
    }
    cursorY += cardH + 10;
  } else {
    for (let i = 0; i < Math.min(maxCards, blocks.length); i += 1) {
      if (cursorY + 46 > cardAreaBottom) break;
      const line = blocks[i] ;
      const cardH = Math.min(
        62,
        Math.max(44, Math.floor((cardAreaBottom - cursorY) / (Math.min(maxCards, blocks.length) - i)) - 8),
      );
      parts.push(
        `<rect x="18" y="${cursorY}" width="${w - 36}" height="${cardH}" rx="10" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1"/>`,
        `<text x="30" y="${cursorY + 20}" font-family="${sysFont}" font-size="10" font-weight="600" fill="${ink}">${escapeXml(line.slice(0, 36))}</text>`,
        `<rect x="30" y="${cursorY + 29}" width="${Math.max(60, w - 92)}" height="6" rx="3" fill="${lineFill}"/>`,
      );
      if (cardH >= 52) {
        parts.push(
          `<rect x="30" y="${cursorY + 40}" width="${Math.max(40, Math.round((w - 92) * 0.65))}" height="6" rx="3" fill="${lineFill}"/>`,
        );
      }
      cursorY += cardH + 8;
    }
  }

  if (info.ctas.length > 0 && h - 54 > cursorY - 6) {
    const ctaY = Math.max(cursorY + 4, h - 54);
    parts.push(
      `<rect x="18" y="${ctaY}" width="${w - 36}" height="30" rx="10" fill="${escapeXml(info.accent)}"/>`,
      `<text x="${Math.round(w / 2)}" y="${ctaY + 19}" text-anchor="middle" font-family="${sysFont}" font-size="11" font-weight="600" fill="#FFFFFF">${escapeXml(info.ctas[0] .slice(0, 26))}</text>`,
    );
  }

  parts.push('</svg>');
  const svg = parts.join('');
  return {
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    width: w,
    height: h,
  };
}

function buildDirPrefixIndex(dir        , extsRe        )                      {
  const index = new Map                ();
  if (!existsSync(dir)) return index;
  try {
    for (const file of readdirSync(dir)) {
      if (!extsRe.test(file)) continue;
      const dotIdx = file.lastIndexOf('.');
      if (dotIdx <= 0) continue;
      const stem = file.slice(0, dotIdx);
      if (index.has(stem)) continue;
      const full = join(dir, file);
      try {
        const stat = statSync(full);
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_SNAPSHOT_FILE_BYTES) {
          index.set(stem, full);
        }
      } catch {
        // Skip unreadable file
      }
    }
  } catch {
    // Ignore unreadable directory
  }
  return index;
}

function buildEvalShotsIndex(designDir        )                      {
  const imgExts = /\.(jpe?g|webp|png)$/i;
  const index = buildDirPrefixIndex(join(designDir, '.eval', 'latest', 'shots'), imgExts);
  const evalRoot = join(designDir, '.eval');
  if (!existsSync(evalRoot)) return index;

  try {
    const runs = readdirSync(evalRoot)
      .filter((name) => name !== 'latest')
      .sort()
      .reverse();
    for (const run of runs) {
      const runMap = buildDirPrefixIndex(join(evalRoot, run, 'shots'), imgExts);
      for (const [stem, full] of runMap.entries()) {
        if (!index.has(stem)) index.set(stem, full);
      }
    }
  } catch {
    // Ignore unreadable eval dir
  }
  return index;
}

function lookupIndexedFile(index                     , boardId        )                {
  const direct = index.get(boardId);
  if (direct) return direct;
  const safeId = boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return index.get(safeId) ?? null;
}

function getOrBuildSvgPreview(
  workspaceRoot        ,
  designDir        ,
  board            ,
  tokensCss        ,
  tokensHash        ,
)                                                     {
  const aspect = board.w > 0 && board.h > 0 ? board.h / board.w : 1.6;
  const width = 320;
  const height = Math.max(160, Math.min(720, Math.round(width * aspect)));
  const cacheFingerprint = `${workspaceRoot}|${board.id}|${board.contentHash}|${tokensHash}|${board.w}x${board.h}|${board.dominantBg ?? ''}|${board.platform}|${board.label}`;

  const memHit = getCachedSvgMem(cacheFingerprint);
  if (memHit) return memHit;

  const safeId = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
  const keyHash = shortHash(cacheFingerprint);
  const diskCacheDir = join(designDir, '.cache', 'boards');
  const diskCachePath = join(diskCacheDir, `preview-${safeId}.${keyHash}.svg`);

  if (existsSync(diskCachePath)) {
    try {
      const svgBuf = readFileSync(diskCachePath);
      if (svgBuf.length > 0 && svgBuf.length <= MAX_SNAPSHOT_FILE_BYTES) {
        const entry = { dataUri: `data:image/svg+xml;base64,${svgBuf.toString('base64')}`, width, height };
        setCachedSvgMem(cacheFingerprint, entry);
        return entry;
      }
    } catch {
      // Rebuild below
    }
  }

  let sourceText = '';
  try {
    const fullPath = resolveDesignPath(workspaceRoot, board.file);
    if (existsSync(fullPath)) sourceText = readFileSync(fullPath, 'utf8');
  } catch {
    sourceText = '';
  }

  const preview = generateBoardPreviewSvgDataUri(board, sourceText, tokensCss);
  setCachedSvgMem(cacheFingerprint, preview);

  try {
    mkdirSync(diskCacheDir, { recursive: true });
    const rawSvg = Buffer.from(preview.dataUri.replace('data:image/svg+xml;base64,', ''), 'base64');
    writeFileSync(diskCachePath, rawSvg);
  } catch {
    // Non-fatal cache write failure (e.g., read-only workspace)
  }

  return preview;
}

/**
 * Fetches LOD-0/LOD-1 board thumbnails in O(F) directory scans with contentHash SVG caching
 * and a strict response byte budget (default 700 KiB) so large workspaces never breach the 1 MiB MCP cap.
 */
export function listSnapshotsPaged(
  workspaceRoot        ,
  opts                                                     ,
)                     {
  const manifest = readManifest(workspaceRoot);
  const designDir = getDesignDir(workspaceRoot);
  const targetIds = (opts?.boardIds ?? Object.keys(manifest.boards)).filter((id) => Boolean(manifest.boards[id]));
  const maxResponseBytes = Math.max(8 * 1024, opts?.maxResponseBytes ?? DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES);

  // Single-pass O(F) directory indexes (eliminates per-board readdirSync thrash)
  const snapIndex = buildDirPrefixIndex(join(designDir, 'snapshots'), /\.(jpe?g|webp|png|svg)$/i);
  const evalIndex = buildEvalShotsIndex(designDir);

  let tokensCssCache                = null;
  const snapshots                       = [];
  let totalBytes = 64; // JSON envelope overhead
  let truncated = false;
  const nextBoardIds           = [];

  for (let i = 0; i < targetIds.length; i += 1) {
    const boardId = targetIds[i] ;
    const board = manifest.boards[boardId] ;
    let entry                    ;

    const snapFile = lookupIndexedFile(snapIndex, boardId);
    if (snapFile) {
      const mime = inferMimeType(snapFile);
      const dataUri = `data:${mime};base64,${readFileSync(snapFile).toString('base64')}`;
      entry = { boardId, hash: board.contentHash, mimeType: mime, dataUri, source: 'snapshot' };
    } else {
      const evalShot = lookupIndexedFile(evalIndex, boardId);
      if (evalShot) {
        const mime = inferMimeType(evalShot);
        const dataUri = `data:${mime};base64,${readFileSync(evalShot).toString('base64')}`;
        entry = { boardId, hash: board.contentHash, mimeType: mime, dataUri, source: 'eval-shot' };
      } else {
        if (tokensCssCache === null) tokensCssCache = readTokensCss(workspaceRoot);
        const preview = getOrBuildSvgPreview(workspaceRoot, designDir, board, tokensCssCache, manifest.tokensHash);
        entry = {
          boardId,
          hash: board.contentHash,
          mimeType: 'image/svg+xml',
          dataUri: preview.dataUri,
          source: 'svg-preview',
          width: preview.width,
          height: preview.height,
        };
      }
    }

    const entryBytes = entry.dataUri.length + entry.boardId.length + entry.hash.length + entry.mimeType.length + 128;
    if (snapshots.length > 0 && totalBytes + entryBytes > maxResponseBytes) {
      truncated = true;
      for (let j = i; j < targetIds.length; j += 1) {
        nextBoardIds.push(targetIds[j] );
      }
      break;
    }

    snapshots.push(entry);
    totalBytes += entryBytes;
  }

  return { snapshots, totalBytes, truncated, nextBoardIds };
}

export function listSnapshots(
  workspaceRoot        ,
  boardIds           ,
  opts                                ,
)                       {
  return listSnapshotsPaged(workspaceRoot, { boardIds, maxResponseBytes: opts?.maxResponseBytes }).snapshots;
}

export function readAssetChunk(
  workspaceRoot        ,
  relPath        ,
  offset = 0,
  length = DEFAULT_ASSET_CHUNK_BYTES,
)                   {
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
