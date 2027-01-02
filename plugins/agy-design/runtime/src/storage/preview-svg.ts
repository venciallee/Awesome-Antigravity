import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { escapeXml } from '../shared/escape.ts';
import type { BoardEntry, BoardSnapshotEntry } from '../types.ts';
import { boardStem, legacyBoardFileStem } from './board-files.ts';
import { getDesignDir, readManifest, readTokensCss, resolveDesignPath, sha256Hex, shortHash } from './topology.ts';
import type { AssetChunkResult } from '../types.ts';

export const DEFAULT_ASSET_CHUNK_BYTES = 512 * 1024; // 512 KiB raw (~682 KiB base64)
export const DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES = 700 * 1024; // 700 KiB safe margin under 1 MiB MCP cap
const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024;
const MAX_SVG_MEM_CACHE_ENTRIES = 200;

export interface SnapshotPageResult {
  snapshots: BoardSnapshotEntry[];
  totalBytes: number;
  truncated: boolean;
  nextBoardIds: string[];
}

const svgPreviewMemCache = new Map<string, { dataUri: string; width: number; height: number }>();

function getCachedSvgMem(key: string): { dataUri: string; width: number; height: number } | undefined {
  const hit = svgPreviewMemCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  svgPreviewMemCache.delete(key);
  svgPreviewMemCache.set(key, hit);
  return hit;
}

function setCachedSvgMem(key: string, val: { dataUri: string; width: number; height: number }): void {
  if (svgPreviewMemCache.has(key)) svgPreviewMemCache.delete(key);
  svgPreviewMemCache.set(key, val);
  if (svgPreviewMemCache.size > MAX_SVG_MEM_CACHE_ENTRIES) {
    const oldest = svgPreviewMemCache.keys().next().value;
    if (oldest !== undefined) svgPreviewMemCache.delete(oldest);
  }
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

function isDarkHexColor(hex: string): boolean {
  const m = hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return false;
  let h = m[1]!;
  if (h.length === 3) h = `${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.45;
}

function stripTagsAndCollapse(raw: string): string {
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

const DEFAULT_BOILERPLATE_ACCENT = '#D97757';

function extractPrimaryAccent(sourceText: string, tokensCss: string, dark: boolean): string {
  const neutralFallback = dark ? '#F4F4F5' : '#18181B';

  // 1. Inline background/background-color on <button> or CTA anchor
  const btnInline = sourceText.match(
    /<(?:button|a)\b[^>]*\bstyle\s*=\s*["'][^"']*background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/i,
  )?.[1];
  if (btnInline) return btnInline;

  // 2. CSS rule for button / .btn / .cta / .primary background
  const btnRule = sourceText.match(
    /(?:button|\.btn(?:-primary)?|\.cta|\.primary-btn)\s*\{[^}]*background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/i,
  )?.[1];
  if (btnRule) return btnRule;

  // 3. Explicit accent CSS custom property inside board HTML
  const htmlAccent = sourceText.match(
    /--(?:ag-color-|ag-|color-|brand-)?(?:accent|primary)\s*:\s*(#[0-9a-fA-F]{3,6})\b/i,
  )?.[1];
  if (htmlAccent) return htmlAccent;

  // 4. Custom non-boilerplate accent in tokens.css (skip untouched default #D97757 scaffold)
  const tokenAccent = tokensCss.match(
    /--(?:ag-color-|ag-|color-|brand-)?(?:accent|primary)\s*:\s*(#[0-9a-fA-F]{3,6})\b/i,
  )?.[1];
  if (tokenAccent && tokenAccent.toUpperCase() !== DEFAULT_BOILERPLATE_ACCENT) {
    return tokenAccent;
  }

  return neutralFallback;
}

function extractBoardPreviewContent(
  board: BoardEntry,
  sourceText: string,
  tokensCss: string,
): {
  bg: string;
  accent: string;
  title: string;
  headings: string[];
  bodyLines: string[];
  ctas: string[];
} {
  const cleaned = sourceText
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  const bgFromHtml = sourceText.match(/background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b/)?.[1];
  const bg =
    board.dominantBg && /^#[0-9a-fA-F]{3,6}$/.test(board.dominantBg)
      ? board.dominantBg
      : bgFromHtml ?? (board.renderMode === 'webgl-3d' ? '#111112' : '#FFFFFF');

  const dark = isDarkHexColor(bg);
  const accent = extractPrimaryAccent(sourceText, tokensCss, dark);

  const headings: string[] = [];
  const hRe = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let m: RegExpExecArray | null;
  while ((m = hRe.exec(cleaned)) !== null && headings.length < 3) {
    const txt = stripTagsAndCollapse(m[1] ?? '');
    if (txt) headings.push(txt.slice(0, 44));
  }

  const ctas: string[] = [];
  const btnRe = /<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi;
  while ((m = btnRe.exec(cleaned)) !== null && ctas.length < 2) {
    const txt = stripTagsAndCollapse(m[1] ?? '');
    if (txt && txt.length <= 28) ctas.push(txt);
  }

  const bodyLines: string[] = [];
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
 * Generates a fast, deterministic, refined Apple x Linear skeleton SVG preview (`data:image/svg+xml;base64,...`)
 * reflecting the board's real aspect ratio, background tone, extracted accent, platform chrome, and headings/copy
 * when no headless Chromium JPEG snapshot exists yet.
 */
export function generateBoardPreviewSvgDataUri(
  board: BoardEntry,
  sourceText: string,
  tokensCss = '',
): { dataUri: string; width: number; height: number } {
  const aspect = board.w > 0 && board.h > 0 ? board.h / board.w : 1.6;
  const w = 320;
  const h = Math.max(160, Math.min(720, Math.round(w * aspect)));
  const info = extractBoardPreviewContent(board, sourceText, tokensCss);
  const dark = isDarkHexColor(info.bg);
  const ink = dark ? '#F4F4F5' : '#18181B';
  const muted = dark ? '#A1A1AA' : '#71717A';
  const surface = dark ? '#1C1C1F' : '#F5F5F7';
  const hairline = dark ? '#2E2E32' : '#E4E4E7';
  const skeletonFill = dark ? '#27272A' : '#E4E4E7';
  const ctaText = isDarkHexColor(info.accent) ? '#FFFFFF' : '#18181B';
  const sysFont = '-apple-system, BlinkMacSystemFont, sans-serif';

  const parts: string[] = [];
  const radius = board.platform === 'ios' ? 24 : board.platform === 'android' ? 18 : 10;

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="${radius}" fill="${escapeXml(info.bg)}" stroke="${hairline}" stroke-width="1"/>`,
  );

  let cursorY = 18;
  if (board.platform === 'ios') {
    parts.push(
      `<text x="20" y="21" font-family="${sysFont}" font-size="9.5" font-weight="600" fill="${ink}">9:41</text>`,
      `<rect x="${Math.round(w / 2 - 30)}" y="10" width="60" height="14" rx="7" fill="${dark ? '#09090B' : '#18181B'}"/>`,
      `<rect x="${w - 38}" y="14" width="18" height="8" rx="2" fill="none" stroke="${muted}" stroke-width="1"/>`,
      `<rect x="${w - 36}" y="16" width="12" height="4" rx="1" fill="${ink}"/>`,
      `<rect x="${Math.round(w / 2 - 42)}" y="${h - 11}" width="84" height="3.5" rx="1.75" fill="${muted}" opacity="0.45"/>`,
    );
    cursorY = 42;
  } else if (board.platform === 'android') {
    parts.push(
      `<text x="18" y="20" font-family="${sysFont}" font-size="9.5" font-weight="600" fill="${ink}">9:41</text>`,
      `<circle cx="${Math.round(w / 2)}" cy="16" r="4" fill="${dark ? '#09090B' : '#18181B'}"/>`,
      `<rect x="${Math.round(w / 2 - 34)}" y="${h - 10}" width="68" height="3" rx="1.5" fill="${muted}" opacity="0.45"/>`,
    );
    cursorY = 38;
  } else if (board.platform === 'miniprogram') {
    parts.push(
      `<text x="16" y="21" font-family="${sysFont}" font-size="9.5" font-weight="600" fill="${ink}">9:41</text>`,
      `<rect x="${w - 74}" y="9" width="62" height="20" rx="10" fill="${surface}" stroke="${hairline}" stroke-width="1"/>`,
      `<circle cx="${w - 54}" cy="19" r="2" fill="${ink}"/>`,
      `<circle cx="${w - 46}" cy="19" r="2" fill="${ink}"/>`,
      `<circle cx="${w - 27}" cy="19" r="4" fill="none" stroke="${ink}" stroke-width="1.2"/>`,
    );
    cursorY = 42;
  } else if (board.platform === 'web' || board.platform === 'doc') {
    parts.push(
      `<rect x="1" y="1" width="${w - 2}" height="22" rx="${radius}" fill="${surface}"/>`,
      `<line x1="1" y1="23" x2="${w - 1}" y2="23" stroke="${hairline}" stroke-width="1"/>`,
      `<circle cx="13" cy="12" r="2.5" fill="${muted}" opacity="0.5"/>`,
      `<circle cx="23" cy="12" r="2.5" fill="${muted}" opacity="0.5"/>`,
      `<circle cx="33" cy="12" r="2.5" fill="${muted}" opacity="0.5"/>`,
      `<rect x="48" y="7" width="${w - 72}" height="10" rx="5" fill="${skeletonFill}" opacity="0.65"/>`,
    );
    cursorY = 38;
  } else if (board.platform === '3d' || board.platform === 'motion') {
    const cx = Math.round(w / 2);
    const cy = Math.round(h * 0.5);
    parts.push(
      `<polygon points="${cx},${cy - 34} ${cx + 40},${cy - 13} ${cx},${cy + 8} ${cx - 40},${cy - 13}" fill="${escapeXml(info.accent)}" opacity="0.18" stroke="${escapeXml(info.accent)}" stroke-width="1.2"/>`,
      `<polygon points="${cx - 40},${cy - 13} ${cx},${cy + 8} ${cx},${cy + 42} ${cx - 40},${cy + 21}" fill="${escapeXml(info.accent)}" opacity="0.1" stroke="${escapeXml(info.accent)}" stroke-width="1"/>`,
      `<polygon points="${cx + 40},${cy - 13} ${cx},${cy + 8} ${cx},${cy + 42} ${cx + 40},${cy + 21}" fill="${escapeXml(info.accent)}" opacity="0.14" stroke="${escapeXml(info.accent)}" stroke-width="1"/>`,
    );
    cursorY = 26;
  } else {
    parts.push(`<rect x="18" y="16" width="28" height="3" rx="1.5" fill="${escapeXml(info.accent)}"/>`);
    cursorY = 32;
  }

  // Minimal header: quiet platform micro-label + crisp title + hairline divider
  parts.push(
    `<text x="18" y="${cursorY + 9}" font-family="${sysFont}" font-size="8" font-weight="600" letter-spacing="0.06em" fill="${muted}">${escapeXml(board.platform.toUpperCase())}</text>`,
    `<text x="18" y="${cursorY + 28}" font-family="${sysFont}" font-size="13.5" font-weight="650" fill="${ink}">${escapeXml(info.title)}</text>`,
    `<line x1="18" y1="${cursorY + 38}" x2="${w - 18}" y2="${cursorY + 38}" stroke="${hairline}" stroke-width="1"/>`,
  );
  cursorY += 48;

  // Proportional minimal content blocks derived from extracted headings/copy
  const snippets = [...info.headings.slice(1), ...info.bodyLines].slice(0, 3);
  const contentBottom = h - 38;
  const barRatios = [0.86, 0.62, 0.74];

  if (board.platform === 'deck' && contentBottom - cursorY >= 46) {
    const colW = Math.floor((w - 46) / 2);
    const cardH = Math.min(68, contentBottom - cursorY - 6);
    for (let i = 0; i < 2; i += 1) {
      const cx = 18 + i * (colW + 10);
      const label = snippets[i] ?? `Column ${i + 1}`;
      parts.push(
        `<rect x="${cx}" y="${cursorY}" width="${colW}" height="${cardH}" rx="8" fill="${surface}" stroke="${hairline}" stroke-width="1"/>`,
        `<text x="${cx + 10}" y="${cursorY + 18}" font-family="${sysFont}" font-size="9" font-weight="600" fill="${ink}">${escapeXml(label.slice(0, 22))}</text>`,
        `<rect x="${cx + 10}" y="${cursorY + 27}" width="${Math.max(24, Math.round((colW - 20) * 0.84))}" height="4.5" rx="2.25" fill="${skeletonFill}"/>`,
        `<rect x="${cx + 10}" y="${cursorY + 37}" width="${Math.max(20, Math.round((colW - 20) * 0.58))}" height="4.5" rx="2.25" fill="${skeletonFill}"/>`,
      );
    }
    cursorY += cardH + 10;
  } else {
    const lineCount = Math.max(1, snippets.length);
    for (let i = 0; i < lineCount; i += 1) {
      if (cursorY + 34 > contentBottom) break;
      const snippet = snippets[i] ?? `${board.w}×${board.h} ${board.platform}`;
      const barW = Math.max(56, Math.round((w - 56) * (barRatios[i] ?? 0.72)));
      const blockH = i === 0 && contentBottom - cursorY > 90 ? 52 : 34;
      parts.push(
        `<rect x="18" y="${cursorY}" width="${w - 36}" height="${blockH}" rx="8" fill="${surface}" stroke="${hairline}" stroke-width="0.75"/>`,
        `<text x="28" y="${cursorY + 16}" font-family="${sysFont}" font-size="9.5" font-weight="500" fill="${ink}">${escapeXml(snippet.slice(0, 38))}</text>`,
        `<rect x="28" y="${cursorY + 23}" width="${barW}" height="4" rx="2" fill="${skeletonFill}"/>`,
      );
      if (blockH >= 48) {
        parts.push(
          `<rect x="28" y="${cursorY + 33}" width="${Math.round(barW * 0.68)}" height="4" rx="2" fill="${skeletonFill}"/>`,
        );
      }
      cursorY += blockH + 8;
    }
  }

  // Compact CTA pill only when a real button/CTA exists in the board (uses real extracted accent or neutral)
  if (info.ctas.length > 0 && cursorY + 26 <= contentBottom) {
    const label = info.ctas[0]!.slice(0, 22);
    const pillW = Math.min(w - 36, Math.max(84, label.length * 6.5 + 28));
    parts.push(
      `<rect x="18" y="${cursorY + 2}" width="${Math.round(pillW)}" height="24" rx="7" fill="${escapeXml(info.accent)}"/>`,
      `<text x="${Math.round(18 + pillW / 2)}" y="${cursorY + 17.5}" text-anchor="middle" font-family="${sysFont}" font-size="9.5" font-weight="600" fill="${ctaText}">${escapeXml(label)}</text>`,
    );
  }

  // Quiet bottom-right "Draft preview" micro-pill
  parts.push(
    `<rect x="${w - 84}" y="${h - 28}" width="68" height="15" rx="7.5" fill="${surface}" stroke="${hairline}" stroke-width="0.75"/>`,
    `<text x="${w - 50}" y="${h - 17.5}" text-anchor="middle" font-family="${sysFont}" font-size="7.5" font-weight="500" fill="${muted}">Draft preview</text>`,
  );

  parts.push('</svg>');
  const svg = parts.join('');
  return {
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    width: w,
    height: h,
  };
}

function buildDirPrefixIndex(dir: string, extsRe: RegExp): Map<string, string> {
  const index = new Map<string, string>();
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

function buildEvalShotsIndex(designDir: string): Map<string, string> {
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

function lookupIndexedFile(index: Map<string, string>, board: Pick<BoardEntry, 'id' | 'file'>): string | null {
  const stem = boardStem(board);
  const byStem = index.get(stem);
  if (byStem) return byStem;
  if (legacyBoardFileStem(board.id) !== board.id) {
    return index.get(board.id) ?? null;
  }
  return null;
}

function isSnapshotFresh(snapFile: string, boardContentHash: string): boolean {
  const dotIdx = snapFile.lastIndexOf('.');
  if (dotIdx <= 0) return true;
  const hashSidecar = `${snapFile.slice(0, dotIdx)}.hash`;
  if (!existsSync(hashSidecar)) return true;
  try {
    const recorded = readFileSync(hashSidecar, 'utf8').trim();
    if (!recorded) return true;
    return recorded === boardContentHash;
  } catch {
    return true;
  }
}

function getOrBuildSvgPreview(
  workspaceRoot: string,
  designDir: string,
  board: BoardEntry,
  tokensCss: string,
  tokensHash: string,
): { dataUri: string; width: number; height: number } {
  const aspect = board.w > 0 && board.h > 0 ? board.h / board.w : 1.6;
  const width = 320;
  const height = Math.max(160, Math.min(720, Math.round(width * aspect)));
  const cacheFingerprint = `${workspaceRoot}|${board.id}|${board.contentHash}|${tokensHash}|${board.w}x${board.h}|${board.dominantBg ?? ''}|${board.platform}|${board.label}`;

  const memHit = getCachedSvgMem(cacheFingerprint);
  if (memHit) return memHit;

  const stem = boardStem(board);
  const keyHash = shortHash(cacheFingerprint);
  const diskCacheDir = join(designDir, '.cache', 'boards');
  const diskCachePath = join(diskCacheDir, `preview-${stem}.${keyHash}.svg`);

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
  workspaceRoot: string,
  opts?: { boardIds?: string[]; maxResponseBytes?: number },
): SnapshotPageResult {
  const manifest = readManifest(workspaceRoot);
  const designDir = getDesignDir(workspaceRoot);
  const targetIds = (opts?.boardIds ?? Object.keys(manifest.boards)).filter((id) => Boolean(manifest.boards[id]));
  const maxResponseBytes = Math.max(8 * 1024, opts?.maxResponseBytes ?? DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES);

  // Single-pass O(F) directory indexes (eliminates per-board readdirSync thrash)
  const snapIndex = buildDirPrefixIndex(join(designDir, 'snapshots'), /\.(jpe?g|webp|png|svg)$/i);
  const evalIndex = buildEvalShotsIndex(designDir);

  let tokensCssCache: string | null = null;
  const snapshots: BoardSnapshotEntry[] = [];
  let totalBytes = 64; // JSON envelope overhead
  let truncated = false;
  const nextBoardIds: string[] = [];

  for (let i = 0; i < targetIds.length; i += 1) {
    const boardId = targetIds[i]!;
    const board = manifest.boards[boardId]!;
    let entry: BoardSnapshotEntry;

    const snapFile = lookupIndexedFile(snapIndex, board);
    if (snapFile && isSnapshotFresh(snapFile, board.contentHash)) {
      const mime = inferMimeType(snapFile);
      const dataUri = `data:${mime};base64,${readFileSync(snapFile).toString('base64')}`;
      entry = { boardId, hash: board.contentHash, mimeType: mime, dataUri, source: 'snapshot' };
    } else {
      // The current name first. Runs before it was introduced used the raw id.
      const evalShot = lookupIndexedFile(evalIndex, board);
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
        nextBoardIds.push(targetIds[j]!);
      }
      break;
    }

    snapshots.push(entry);
    totalBytes += entryBytes;
  }

  return { snapshots, totalBytes, truncated, nextBoardIds };
}

export function listSnapshots(
  workspaceRoot: string,
  boardIds?: string[],
  opts?: { maxResponseBytes?: number },
): BoardSnapshotEntry[] {
  return listSnapshotsPaged(workspaceRoot, { boardIds, maxResponseBytes: opts?.maxResponseBytes }).snapshots;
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
