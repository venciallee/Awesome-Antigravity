import { rewriteBoardLinks } from '../storage/links.ts';
import { compileStandaloneBoardPreviewHtml } from '../export/board-preview.ts';
import { pluginDirectory } from '../storage/build-inputs.ts';
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, extname, join, posix, relative, resolve } from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import type {
  BoardEntry,
  BoardPlatform,
  CanvasManifest,
  CanvasPage,
  CanvasSection,
  ClaudeImportBoardResult,
  ClaudeImportMode,
  ClaudeImportOptions,
  ClaudeImportReport,
  ClaudeSyncLedgerEntry,
  CommentThread,
  CompileDiagnostic,
  TweakControl,
  TweaksConfig,
} from '../types.ts';
import { compileBoard } from '../compiler/index.ts';
import { registerAssetBlob, registerSvgIcon } from '../storage/assets.ts';
import { writeManifestBack } from '../storage/topology.ts';
import {
  applyOps,
  atomicWriteFile,
  atomicWriteJson,
  branchBoard,
  compileTokensToCss,
  ensureDesignWorkspace,
  escapeHtmlText,
  getDesignDir,
  readManifest,
  readTweaks,
  sha256Hex,
  shortHash,
  upsertBoard,
} from '../storage/workspace.ts';

const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB
const MAX_ZIP_RATIO = 100;
const INLINE_DATA_URI_EXTRACT_THRESHOLD = 8 * 1024; // > 8 KiB extracted to .design/assets/blobs/

const SYSTEM_SANS_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const SYSTEM_SERIF_STACK =
  'Georgia, "Iowan Old Style", "Songti SC", "Noto Serif CJK SC", serif';
const SYSTEM_MONO_STACK =
  '"SF Mono", Menlo, Consolas, ui-monospace, monospace';

const WEBFONT_SANS_RE =
  /\b(?:Inter|Plus Jakarta Sans|DM Sans|Geist|Roboto|Work Sans|Manrope|Outfit|Poppins|Montserrat|Lato|Open Sans|Nunito|Figtree|Sora|Space Grotesk|Public Sans)\b/i;
const WEBFONT_SERIF_RE =
  /\b(?:Newsreader|Instrument Serif|Playfair Display|Merriweather|Lora|Source Serif 4|Cormorant|Fraunces|Libre Baskerville|EB Garamond)\b/i;
const WEBFONT_MONO_RE =
  /\b(?:JetBrains Mono|Fira Code|IBM Plex Mono|Geist Mono|Source Code Pro|Space Mono|Inconsolata)\b/i;

function makeCodedError(code: string, message: string): Error & { code: string } {
  const err = new Error(`${code}: ${message}`) as Error & { code: string };
  err.code = code;
  return err;
}

function slugify(raw: string, fallback = 'claude-board'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function slugifyPageId(raw: string, fallback = 'page-1'): string {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const ascii = slugify(trimmed, '');
  if (ascii) return ascii;
  return `page-${shortHash(trimmed).slice(0, 8)}`;
}

const GENERIC_BUNDLE_SUBDIRS = new Set([
  'boards',
  'screens',
  'artboards',
  'specimens',
  'assets',
  'images',
  'icons',
  'fonts',
  'design-system',
  'tweaks',
  'previews',
  '_runtime',
  'runtime',
  'static',
  'styles',
  'css',
  'js',
]);

function inferPageNameFromRelPath(relPath: string): string | undefined {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length < 2) return undefined;
  const dirs = parts.slice(0, -1);
  // Look for `pages/<pageName>/...` first
  const pagesIdx = dirs.findIndex((d) => d.toLowerCase() === 'pages');
  if (pagesIdx >= 0 && dirs[pagesIdx + 1]) {
    return dirs[pagesIdx + 1]!.trim();
  }
  // Otherwise use the deepest non-generic directory segment
  for (let i = dirs.length - 1; i >= 0; i -= 1) {
    const seg = dirs[i]!.trim();
    if (!seg || seg.startsWith('.') || GENERIC_BUNDLE_SUBDIRS.has(seg.toLowerCase())) continue;
    return seg;
  }
  return undefined;
}

function inferPageNameFromBundlerFileName(fileName: string): string | undefined {
  const base = fileName.replace(/\.(?:html?|htm)$/i, '').trim();
  const m = base.match(/^.+?\s+[-–—]\s+(.+)$/);
  const candidate = m?.[1]?.trim();
  return candidate && candidate.length <= 64 ? candidate : undefined;
}

function mimeToExt(mime: string): string {
  const lower = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (lower === 'image/png') return '.png';
  if (lower === 'image/jpeg' || lower === 'image/jpg') return '.jpg';
  if (lower === 'image/webp') return '.webp';
  if (lower === 'image/gif') return '.gif';
  if (lower === 'image/svg+xml') return '.svg';
  if (lower === 'font/woff2' || lower === 'application/font-woff2') return '.woff2';
  if (lower === 'font/woff' || lower === 'application/font-woff') return '.woff';
  if (lower === 'font/ttf' || lower === 'application/x-font-ttf') return '.ttf';
  if (lower === 'font/otf' || lower === 'application/x-font-otf') return '.otf';
  return '.bin';
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function humanizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

function kebabKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .toLowerCase()
    .replace(/^-+|-+$/g, '');
}

// ============================================================================
// Pure Binary & Archive Helpers (Zero Runtime Deps)
// ============================================================================

/**
 * Parse PNG dimensions directly from the 24-byte PNG signature + IHDR chunk.
 */
export function parsePngDimensions(buf: Buffer): { w: number; h: number } | null {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  const chunkType = buf.toString('ascii', 12, 16);
  if (chunkType !== 'IHDR') return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w <= 0 || h <= 0 || w > 65536 || h > 65536) return null;
  return { w, h };
}

function parseJpegDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1]!;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2) break;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      const h = buf.readUInt16BE(offset + 5);
      const w = buf.readUInt16BE(offset + 7);
      if (w > 0 && h > 0) return { w, h };
    }
    offset += 2 + segLen;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    const w = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    const h = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
    return { w, h };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    const w = buf.readUInt16LE(26) & 0x3fff;
    const h = buf.readUInt16LE(28) & 0x3fff;
    if (w > 0 && h > 0) return { w, h };
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const w = (bits & 0x3fff) + 1;
    const h = ((bits >> 14) & 0x3fff) + 1;
    return { w, h };
  }
  return null;
}

export function parseImageDimensions(buf: Buffer, ext?: string): { w: number; h: number } | null {
  const lower = (ext ?? '').toLowerCase();
  if (lower === '.png') return parsePngDimensions(buf);
  if (lower === '.jpg' || lower === '.jpeg') return parseJpegDimensions(buf);
  if (lower === '.webp') return parseWebpDimensions(buf);
  return parsePngDimensions(buf) ?? parseJpegDimensions(buf) ?? parseWebpDimensions(buf);
}

function isZipMagic(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
}

/**
 * Pure Node zero-dependency ZIP central-directory reader with strict Zip-Slip and
 * decompression-bomb protection (`ERR_ZIP_TRAVERSAL`, `ERR_ZIP_LIMIT`).
 */
export function parseClaudeZipBuffer(
  zipBuf: Buffer,
  limits?: { maxEntries?: number; maxTotalBytes?: number; maxCompressionRatio?: number },
): Map<string, Buffer> {
  const maxEntries = limits?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;
  const maxRatio = limits?.maxCompressionRatio ?? MAX_ZIP_RATIO;

  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw makeCodedError('ERR_ZIP_INVALID', 'Input buffer is not a valid ZIP archive.');
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minEocdOffset = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minEocdOffset; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw makeCodedError('ERR_ZIP_INVALID', 'ZIP End-of-Central-Directory record not found.');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxEntries) {
    throw makeCodedError(
      'ERR_ZIP_LIMIT',
      `ZIP archive has ${totalEntries} entries, exceeding maximum limit of ${maxEntries}.`,
    );
  }
  if (cdOffset + cdSize > zipBuf.length) {
    throw makeCodedError('ERR_ZIP_INVALID', 'ZIP Central Directory extends beyond buffer length.');
  }

  const files = new Map<string, Buffer>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw makeCodedError('ERR_ZIP_INVALID', `Malformed Central Directory entry at index ${i}.`);
    }

    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const externalAttr = zipBuf.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);

    const rawName = zipBuf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replace(/\\/g, '/');

    // Zip-Slip & symlink checks
    if (
      normalizedName.includes('\0') ||
      normalizedName.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalizedName) ||
      /(^|\/)\.\.(\/|$)/.test(normalizedName)
    ) {
      throw makeCodedError('ERR_ZIP_TRAVERSAL', `Unsafe ZIP entry path rejected: "${rawName}".`);
    }
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw makeCodedError('ERR_ZIP_TRAVERSAL', `ZIP symlink entry rejected: "${rawName}".`);
    }

    if (normalizedName.endsWith('/')) continue;
    // Skip macOS AppleDouble resource forks
    if (normalizedName.startsWith('__MACOSX/') || basename(normalizedName).startsWith('._')) continue;

    if (
      uncompressedSize > maxTotalBytes ||
      totalUncompressed + uncompressedSize > maxTotalBytes
    ) {
      throw makeCodedError(
        'ERR_ZIP_LIMIT',
        `ZIP uncompressed size exceeds ${Math.round(maxTotalBytes / (1024 * 1024))} MiB cap.`,
      );
    }
    if (
      method === 8 &&
      uncompressedSize > 65536 &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > maxRatio
    ) {
      throw makeCodedError(
        'ERR_ZIP_LIMIT',
        `ZIP entry "${normalizedName}" exceeds ${maxRatio}:1 compression ratio limit.`,
      );
    }

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw makeCodedError('ERR_ZIP_INVALID', `Invalid local file header for "${normalizedName}".`);
    }

    const lNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuf.length) {
      throw makeCodedError('ERR_ZIP_INVALID', `ZIP entry "${normalizedName}" payload truncated.`);
    }

    const payload = zipBuf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(payload);
    } else if (method === 8) {
      try {
        content = inflateRawSync(payload, { maxOutputLength: maxTotalBytes - totalUncompressed });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/buffer length|maxOutputLength/i.test(msg)) {
          throw makeCodedError('ERR_ZIP_LIMIT', `ZIP entry "${normalizedName}" exceeded output cap.`);
        }
        throw makeCodedError('ERR_ZIP_INVALID', `Failed to inflate "${normalizedName}": ${msg}`);
      }
    } else {
      throw makeCodedError('ERR_ZIP_INVALID', `Unsupported ZIP compression method ${method} on "${normalizedName}".`);
    }

    totalUncompressed += content.length;
    if (totalUncompressed > maxTotalBytes) {
      throw makeCodedError('ERR_ZIP_LIMIT', 'ZIP total inflated payload exceeds 50 MiB cap.');
    }

    const cleanKey = posix.normalize(normalizedName).replace(/^\.\//, '');
    files.set(cleanKey, content);
  }

  return files;
}

// ============================================================================
// Pure Token & Tweaks Extraction Helpers (Zero eval())
// ============================================================================

function parseCssCustomProps(cssText: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const m of cssText.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g)) {
    const key = m[1]?.trim();
    const val = m[2]?.trim();
    if (key && val && !/^https?:\/\//i.test(val)) {
      vars[key] = normalizeFontValueIfNeeded(key, val);
    }
  }
  return vars;
}

function normalizeFontValueIfNeeded(propOrKey: string, val: string): string {
  if (!/font/i.test(propOrKey)) return val;
  if (WEBFONT_MONO_RE.test(val)) return SYSTEM_MONO_STACK;
  if (WEBFONT_SERIF_RE.test(val)) return SYSTEM_SERIF_STACK;
  if (WEBFONT_SANS_RE.test(val)) return SYSTEM_SANS_STACK;
  return val;
}

function classifyTokenCategory(
  varName: string,
  val: string,
): { group: string; type: string } {
  const clean = varName.replace(/^--/, '').toLowerCase();
  if (/^(#|rgba?\(|hsla?\(|oklch\(|oklab\()/i.test(val) || /color|bg|ink|surface|accent|border|text|fill/.test(clean)) {
    if (/^(#|rgba?\(|hsla?\(|oklch\(|oklab\(|transparent\b)/i.test(val)) {
      return { group: 'color', type: 'color' };
    }
  }
  if (/font|family|serif|sans|mono/.test(clean)) {
    return { group: 'typography', type: 'fontFamily' };
  }
  if (/radius|corner|round/.test(clean)) {
    return { group: 'radius', type: 'dimension' };
  }
  if (/space|gap|pad|margin/.test(clean)) {
    return { group: 'spacing', type: 'dimension' };
  }
  if (/duration|ease|motion|transition/.test(clean)) {
    return { group: 'motion', type: /ms$|s$/.test(val) ? 'duration' : 'cubicBezier' };
  }
  if (/^-?\d*\.?\d+(px|rem|em|%)$/.test(val)) {
    return { group: 'dimension', type: 'dimension' };
  }
  return { group: 'custom', type: 'other' };
}

/**
 * Extract `:root` (light) and dark-mode CSS custom properties from HTML or CSS
 * into DTCG-compatible token structures.
 */
export function extractClaudeRootTokens(cssOrHtml: string): {
  light: Record<string, string>;
  dark: Record<string, string>;
  dtcg: Record<string, Record<string, { $value: string; $type: string }>>;
  count: number;
} {
  let css = cssOrHtml;
  if (/<style\b/i.test(cssOrHtml)) {
    const blocks: string[] = [];
    for (const m of cssOrHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      if (m[1]) blocks.push(m[1]);
    }
    css = blocks.join('\n');
  }

  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};

  // Match dark theme blocks first so they don't overwrite light vars
  const darkRe =
    /(?:\[data-theme\s*=\s*["']dark["']\]|\[data-surface-mode\s*=\s*["']dark["']\]|\.dark\b)[^{]*\{([^{}]*)\}/gi;
  for (const m of css.matchAll(darkRe)) {
    Object.assign(dark, parseCssCustomProps(m[1] ?? ''));
  }

  // Match :root / html / :host blocks
  const rootRe = /(?:^|[}\s])(?::root|html|:host)(?:\s*,\s*(?::root|html|:host|\.ag-board-root))*\s*\{([^{}]*)\}/gim;
  for (const m of css.matchAll(rootRe)) {
    Object.assign(light, parseCssCustomProps(m[1] ?? ''));
  }

  const dtcg: Record<string, Record<string, { $value: string; $type: string }>> = {};
  for (const [varName, val] of Object.entries(light)) {
    const { group, type } = classifyTokenCategory(varName, val);
    const tokenKey = varName.replace(/^--/, '');
    if (!dtcg[group]) dtcg[group] = {};
    dtcg[group]![tokenKey] = { $value: val, $type: type };
  }

  return {
    light,
    dark,
    dtcg,
    count: Object.keys(light).length + Object.keys(dark).length,
  };
}

function trySafeParseObjectLiteral(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;

  // Attempt strict JSON first
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to safe normalization without eval()
  }

  // Strip JS line/block comments outside strings, normalize unquoted keys, single quotes, trailing commas
  const normalized = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
    .replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$-]*)(\s*:)/g, '$1"$2"$3')
    .replace(/:\s*'((?:\\'|[^'])*)'/g, (_m, inner) => `: "${String(inner).replace(/"/g, '\\"')}"`)
    .replace(/,\s*([}\]])/g, '$1');

  try {
    const parsed = JSON.parse(normalized) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function isColorLiteral(val: string): boolean {
  return /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|oklch\([^)]+\))$/i.test(val.trim());
}

/**
 * Zero-eval extractor for Claude Design `/*EDITMODE-BEGIN*\/.../*EDITMODE-END*\/` JSON blocks
 * and `const TWEAKS = {...}` defaults into typed AGY `TweakControl[]`.
 */
export function extractClaudeEditModeTweaks(
  html: string,
  knownRootVars?: Record<string, string>,
): TweakControl[] {
  const rawObjects: Record<string, unknown>[] = [];

  for (const m of html.matchAll(/\/\*\s*EDITMODE-BEGIN\s*\*\/([\s\S]*?)\/\*\s*EDITMODE-END\s*\*\//gi)) {
    const parsed = trySafeParseObjectLiteral(m[1] ?? '');
    if (parsed) rawObjects.push(parsed);
  }

  for (const m of html.matchAll(
    /\b(?:const|let|var)\s+(?:TWEAKS|TWEAK_DEFAULTS|EDIT_MODE_DEFAULTS)\s*=\s*(\{[\s\S]*?\})\s*;/g,
  )) {
    const parsed = trySafeParseObjectLiteral(m[1] ?? '');
    if (parsed) rawObjects.push(parsed);
  }

  const byKey = new Map<string, TweakControl>();
  const rootKeys = new Set(Object.keys(knownRootVars ?? {}));

  for (const obj of rawObjects) {
    for (const [key, rawVal] of Object.entries(obj)) {
      if (!key || key.startsWith('__')) continue;
      const inferredVar = `--${kebabKey(key)}`;
      const matchedCssVar = rootKeys.has(inferredVar)
        ? inferredVar
        : rootKeys.has(`--${key}`)
          ? `--${key}`
          : undefined;

      if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
        const rec = rawVal as Record<string, unknown>;
        const val = rec.value ?? rec.default ?? rec.defaultValue;
        if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
          continue;
        }
        const options = Array.isArray(rec.options)
          ? rec.options.filter((x): x is string => typeof x === 'string')
          : undefined;
        let type: TweakControl['type'] = 'text';
        if (
          rec.type === 'color' ||
          rec.type === 'range' ||
          rec.type === 'select' ||
          rec.type === 'boolean' ||
          rec.type === 'text'
        ) {
          type = rec.type;
        } else if (options && options.length > 0) {
          type = 'select';
        } else if (typeof val === 'boolean') {
          type = 'boolean';
        } else if (typeof val === 'number') {
          type = 'range';
        } else if (typeof val === 'string' && isColorLiteral(val)) {
          type = 'color';
        }
        const cssVar = typeof rec.cssVar === 'string' ? rec.cssVar : matchedCssVar;
        byKey.set(key, {
          key,
          label: typeof rec.label === 'string' ? rec.label : humanizeKey(key),
          ...(cssVar ? { cssVar } : {}),
          type,
          value: val,
          defaultValue:
            typeof rec.defaultValue === 'string' ||
            typeof rec.defaultValue === 'number' ||
            typeof rec.defaultValue === 'boolean'
              ? rec.defaultValue
              : val,
          ...(typeof rec.min === 'number' ? { min: rec.min } : {}),
          ...(typeof rec.max === 'number' ? { max: rec.max } : {}),
          ...(typeof rec.step === 'number' ? { step: rec.step } : {}),
          ...(typeof rec.unit === 'string' ? { unit: rec.unit } : {}),
          ...(options ? { options } : {}),
        });
      } else if (
        typeof rawVal === 'string' ||
        typeof rawVal === 'number' ||
        typeof rawVal === 'boolean'
      ) {
        const type: TweakControl['type'] =
          typeof rawVal === 'boolean'
            ? 'boolean'
            : typeof rawVal === 'number'
              ? 'range'
              : isColorLiteral(rawVal)
                ? 'color'
                : 'text';
        byKey.set(key, {
          key,
          label: humanizeKey(key),
          ...(matchedCssVar ? { cssVar: matchedCssVar } : {}),
          type,
          value: rawVal,
          defaultValue: rawVal,
        });
      }
    }
  }

  return Array.from(byKey.values());
}

// ============================================================================
// 6-Step Zero-CDN CSP Sanitization Pipeline
// ============================================================================

function makePlaceholderSvgDataUri(altText: string): string {
  const safeAlt = escapeHtmlText((altText || 'Image placeholder').slice(0, 48));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" role="img" aria-label="${safeAlt}">` +
    `<rect width="320" height="180" rx="8" fill="#E5E5E7"/>` +
    `<rect x="1" y="1" width="318" height="178" rx="7" fill="none" stroke="#C7C7CC"/>` +
    `<text x="160" y="95" text-anchor="middle" font-family="-apple-system,system-ui,sans-serif" font-size="13" fill="#52525B">${safeAlt}</text>` +
    `</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function replaceWebFontFamiliesInCss(css: string, diagnostics: CompileDiagnostic[], preserveStack=false): string {
  let replaced = false;
  // Strip @import url("https://...")
  let out = css.replace(/@import\s+(?:url\(\s*)?["']?https?:\/\/[^"')\s;]+["']?\s*\)?[^;]*;/gi, (m) => {
    diagnostics.push({
      level: 'warning',
      code: 'IMPORT_STRIP_EXTERNAL_IMPORT',
      message: `Stripped external CSS @import: ${m.slice(0, 96)}`,
    });
    return '';
  });

  // Strip @font-face blocks pointing to remote https?:// URLs
  out = out.replace(/@font-face\s*\{[^}]*https?:\/\/[^}]*\}/gi, () => {
    diagnostics.push({
      level: 'warning',
      code: 'IMPORT_STRIP_REMOTE_FONTFACE',
      message: 'Stripped remote @font-face declaration blocked by offline CSP.',
    });
    return '';
  });

  // Replace webfont font-family values with Latin-first CJK-safe system stacks
  out = out.replace(/(font-family\s*:\s*)([^;{}]+)(;?)/gi, (_m, prefix, rawVal, semi) => {
    const val = String(rawVal).trim();
    // Preserve the authored metrics of self-contained project boards. Remote loaders are stripped separately.
    if(preserveStack && /,\s*(sans-serif|serif|monospace|cursive|fantasy|ui-rounded)\s*(!important)?$/i.test(val))return _m;
    // A local fallback is already a complete offline solution. Keep its order and metrics.
    if (/(?:^|,)\s*(?:system-ui|-apple-system|BlinkMacSystemFont|ui-(?:sans-serif|serif|monospace)|Arial|Menlo|Georgia|Helvetica)\s*(?:,|$)/i.test(val)) {
      return _m;
    }
    if (WEBFONT_MONO_RE.test(val)) {
      replaced = true;
      return `${prefix}${SYSTEM_MONO_STACK}${semi}`;
    }
    if (WEBFONT_SERIF_RE.test(val)) {
      replaced = true;
      return `${prefix}${SYSTEM_SERIF_STACK}${semi}`;
    }
    if (WEBFONT_SANS_RE.test(val)) {
      replaced = true;
      return `${prefix}${SYSTEM_SANS_STACK}${semi}`;
    }
    return `${prefix}${val}${semi}`;
  });

  // Neutralize remote CSS url("https://...")
  out = out.replace(/url\(\s*["']?https?:\/\/[^"')]+["']?\s*\)/gi, () => {
    diagnostics.push({
      level: 'warning',
      code: 'IMPORT_STRIP_REMOTE_CSS_URL',
      message: 'Neutralized remote CSS url(https://...) to maintain zero-CDN CSP.',
    });
    return 'none';
  });

  if (replaced) {
    diagnostics.push({
      level: 'info',
      code: 'IMPORT_NORMALIZE_SYSTEM_FONTS',
      message: 'Mapped external webfont families to Latin-first CJK-safe system font stacks.',
    });
  }
  return out;
}

const MEMORY_STORAGE_SHIM =
  'const __agMemMap = new Map(); ' +
  'const __agMemStorage = { ' +
  'getItem: (k) => (__agMemMap.has(String(k)) ? __agMemMap.get(String(k)) : null), ' +
  'setItem: (k, v) => { __agMemMap.set(String(k), String(v)); }, ' +
  'removeItem: (k) => { __agMemMap.delete(String(k)); }, ' +
  'clear: () => { __agMemMap.clear(); } };\n';

const CLAUDE_COMPLETE_OFFLINE_STUB =
  'const __agClaudeOfflineStub = () => Promise.resolve({ text: "[offline-stub]" });\n';

export interface SanitizeClaudeHtmlResult {
  html: string;
  diagnostics: CompileDiagnostic[];
  remotePlaceholdersInserted: number;
  extractedAssets: Array<{
    assetId?: string;
    relPath?: string;
    sha256: string;
    ext: string;
    deduplicated: boolean;
  }>;
}

export interface UnpackClaudeBundlerResult {
  isBundler: boolean;
  html: string;
  subPages: Array<{ uuid: string; html: string }>;
  diagnostics: CompileDiagnostic[];
  extractedAssets: SanitizeClaudeHtmlResult['extractedAssets'];
}

/**
 * Pure-Node zero-dependency unpacker for Claude Design single-file `__bundler/*` HTML exports
 * (`<script type="__bundler/manifest">`, `<script type="__bundler/template">`, `<script type="__bundler/page_order">`).
 */
export function unpackClaudeBundlerHtml(
  rawHtml: string,
  opts?: { workspaceRoot?: string; dryRun?: boolean },
): UnpackClaudeBundlerResult {
  const manifestMatch = rawHtml.match(
    /<script\b[^>]*\btype\s*=\s*["']__bundler\/manifest["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  const templateMatch = rawHtml.match(
    /<script\b[^>]*\btype\s*=\s*["']__bundler\/template["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!manifestMatch?.[1] || !templateMatch?.[1]) {
    return { isBundler: false, html: rawHtml, subPages: [], diagnostics: [], extractedAssets: [] };
  }

  const diagnostics: CompileDiagnostic[] = [];
  const extractedAssets: SanitizeClaudeHtmlResult['extractedAssets'] = [];

  let manifestObj: Record<string, { mime?: string; compressed?: boolean; data?: string }>;
  let templateHtml: string;
  try {
    manifestObj = JSON.parse(manifestMatch[1].trim()) as Record<
      string,
      { mime?: string; compressed?: boolean; data?: string }
    >;
    const parsedTpl = JSON.parse(templateMatch[1].trim()) as unknown;
    if (typeof parsedTpl !== 'string') {
      return { isBundler: false, html: rawHtml, subPages: [], diagnostics: [], extractedAssets: [] };
    }
    templateHtml = parsedTpl;
  } catch {
    return { isBundler: false, html: rawHtml, subPages: [], diagnostics: [], extractedAssets: [] };
  }

  const pageOrderMatch = rawHtml.match(
    /<script\b[^>]*\btype\s*=\s*["']__bundler\/page_order["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  let pageOrder: string[] = [];
  if (pageOrderMatch?.[1]) {
    try {
      const parsedOrder = JSON.parse(pageOrderMatch[1].trim()) as unknown;
      if (Array.isArray(parsedOrder)) {
        pageOrder = parsedOrder.filter((x): x is string => typeof x === 'string');
      }
    } catch {
      // Ignore malformed page_order
    }
  }
  const pageOrderSet = new Set(pageOrder);

  let totalDecodedBytes = 0;
  const subPageTexts = new Map<string, string>();
  const uuidReplacement = new Map<string, string>();
  const stripScriptUuids = new Set<string>();
  const cssInlines = new Map<string, string>();

  for (const [uuid, entry] of Object.entries(manifestObj)) {
    if (!entry || typeof entry.data !== 'string') continue;
    const mime = String(entry.mime ?? 'application/octet-stream');
    const rawBuf = Buffer.from(entry.data, 'base64');
    let decodedBuf: Buffer = rawBuf;
    if (entry.compressed) {
      const remaining = MAX_ZIP_UNCOMPRESSED_BYTES - totalDecodedBytes;
      if (remaining <= 0) {
        throw makeCodedError('ERR_ZIP_LIMIT', 'Claude bundler payload exceeds 50 MiB uncompressed cap.');
      }
      try {
        decodedBuf = gunzipSync(rawBuf, { maxOutputLength: remaining });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/buffer length|maxOutputLength/i.test(msg)) {
          throw makeCodedError('ERR_ZIP_LIMIT', `Claude bundler entry "${uuid}" exceeded output cap.`);
        }
        diagnostics.push({
          level: 'warning',
          code: 'IMPORT_BUNDLER_DECODE_FAILED',
          message: `Skipped unreadable gzipped bundler asset ${uuid}: ${msg}`,
        });
        continue;
      }
    }
    totalDecodedBytes += decodedBuf.length;
    if (totalDecodedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw makeCodedError('ERR_ZIP_LIMIT', 'Claude bundler payload exceeds 50 MiB uncompressed cap.');
    }

    if (pageOrderSet.has(uuid)) {
      subPageTexts.set(uuid, decodedBuf.toString('utf8'));
      continue;
    }

    if (/^(?:text|application)\/(?:x-)?javascript/i.test(mime)) {
      stripScriptUuids.add(uuid);
      continue;
    }

    if (/^text\/css/i.test(mime)) {
      cssInlines.set(uuid, decodedBuf.toString('utf8'));
      continue;
    }

    if (/^image\//i.test(mime)) {
      const ext = mimeToExt(mime);
      const sha256 = sha256Hex(decodedBuf);
      if (decodedBuf.length > INLINE_DATA_URI_EXTRACT_THRESHOLD && opts?.workspaceRoot && !opts.dryRun) {
        const res = registerAssetBlob(opts.workspaceRoot, {
          buffer: decodedBuf,
          ext,
          kind: 'image',
          origin: 'user-upload',
          label: `claude-bundler-${sha256.slice(0, 6)}${ext}`,
        });
        uuidReplacement.set(uuid, `../${res.record.relPath}`);
        extractedAssets.push({
          assetId: res.record.assetId,
          relPath: res.record.relPath,
          sha256: res.record.sha256,
          ext,
          deduplicated: res.deduplicated,
        });
      } else if (decodedBuf.length > INLINE_DATA_URI_EXTRACT_THRESHOLD && opts?.dryRun) {
        extractedAssets.push({ sha256, ext, deduplicated: false });
        uuidReplacement.set(uuid, `data:${mime};base64,${decodedBuf.toString('base64')}`);
      } else {
        uuidReplacement.set(uuid, `data:${mime};base64,${decodedBuf.toString('base64')}`);
      }
      continue;
    }

    if (/^(?:font\/|application\/(?:x-)?font-)/i.test(mime)) {
      const ext = mimeToExt(mime);
      const sha256 = sha256Hex(decodedBuf);
      if (opts?.workspaceRoot && !opts.dryRun) {
        const res = registerAssetBlob(opts.workspaceRoot, {
          buffer: decodedBuf,
          ext,
          kind: 'font',
          origin: 'user-upload',
          label: `claude-font-${sha256.slice(0, 6)}${ext}`,
        });
        uuidReplacement.set(uuid, `../${res.record.relPath}`);
        extractedAssets.push({
          assetId: res.record.assetId,
          relPath: res.record.relPath,
          sha256: res.record.sha256,
          ext,
          deduplicated: res.deduplicated,
        });
      } else {
        extractedAssets.push({ sha256, ext, deduplicated: false });
        uuidReplacement.set(uuid, `data:${mime};base64,${decodedBuf.toString('base64')}`);
      }
    }
  }

  const applyReplacements = (doc: string): string => {
    let out = doc;
    for (const uuid of stripScriptUuids) {
      const escaped = uuid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(
        new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*["']${escaped}["'][^>]*>[\\s\\S]*?<\\/script>`, 'gi'),
        '',
      );
    }
    for (const [uuid, css] of cssInlines.entries()) {
      const escaped = uuid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(
        new RegExp(`<link\\b[^>]*\\bhref\\s*=\\s*["']${escaped}["'][^>]*\\/?>`, 'gi'),
        `<style>\n${css}\n</style>`,
      );
    }
    for (const [uuid, target] of uuidReplacement.entries()) {
      if (out.includes(uuid)) {
        out = out.split(uuid).join(target);
      }
    }
    return out;
  };

  const unpackedHtml = applyReplacements(templateHtml);
  const subPages: Array<{ uuid: string; html: string }> = [];
  for (const uuid of pageOrder) {
    const rawSub = subPageTexts.get(uuid);
    if (rawSub) {
      subPages.push({ uuid, html: applyReplacements(rawSub) });
    }
  }

  diagnostics.push({
    level: 'info',
    code: 'IMPORT_UNPACK_CLAUDE_BUNDLER',
    message: `Unpacked Claude Design __bundler HTML (${Object.keys(manifestObj).length} manifest assets${subPages.length > 0 ? `, ${subPages.length} sub-pages` : ''}).`,
  });

  return {
    isBundler: true,
    html: unpackedHtml,
    subPages,
    diagnostics,
    extractedAssets,
  };
}

/**
 * Unwraps Claude Design `<x-dc>` / `<helmet>` markup, strips local `_runtime/*.js` and
 * `<script type="text/x-dc">` wrappers, and restores `sc-camel-*` attributes (e.g. `viewBox`).
 */
export function unwrapClaudeDcHtml(rawHtml: string, diagnostics: CompileDiagnostic[]): string {
  let html = rawHtml;

  // Strip local Claude Design _runtime/*.js script tags
  html = html.replace(
    /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/|\.\.\/)*_runtime\/[^"']+["'][^>]*>[\s\S]*?<\/script>/gi,
    () => {
      diagnostics.push({
        level: 'info',
        code: 'IMPORT_STRIP_DC_RUNTIME',
        message: 'Removed Claude Design local _runtime script (static DOM already pre-rendered).',
      });
      return '';
    },
  );

  // Strip <script type="text/x-dc" ...>...</script>
  html = html.replace(
    /<script\b[^>]*\btype\s*=\s*["']text\/x-dc["'][^>]*>([\s\S]*?)<\/script>/gi,
    (_m, body) => {
      const compact = String(body ?? '').replace(/\s+/g, ' ').trim();
      const isTrivial =
        !compact ||
        /^class\s+Component\s+extends\s+DCLogic\s*\{\s*renderVals\s*\(\s*\)\s*\{\s*return\s*\{\s*\}\s*;?\s*\}\s*\}$/.test(
          compact,
        );
      diagnostics.push({
        level: isTrivial ? 'info' : 'warning',
        code: isTrivial ? 'IMPORT_STRIP_DC_SCRIPT' : 'IMPORT_STRIP_DC_SCRIPT_DYNAMIC',
        message: isTrivial
          ? 'Removed inert Claude Design <script type="text/x-dc"> block.'
          : 'Removed dynamic Claude Design <script type="text/x-dc"> DCLogic script (static snapshot preserved).',
      });
      return '';
    },
  );

  // Unwrap <x-dc>...</x-dc> and <helmet>...</helmet> (keep inner <style> & DOM)
  if (/<x-dc\b/i.test(html)) {
    html = html.replace(/<\/?x-dc\b[^>]*>/gi, '');
    html = html.replace(/<\/?helmet\b[^>]*>/gi, '');
    diagnostics.push({
      level: 'info',
      code: 'IMPORT_UNWRAP_X_DC',
      message: 'Unwrapped Claude Design <x-dc>/<helmet> container into standard HTML.',
    });
  }

  // Restore sc-camel-* attributes (e.g. sc-camel-view-box -> viewBox, sc-camel-gradient-units -> gradientUnits)
  let camelCount = 0;
  html = html.replace(/\bsc-camel-([a-z0-9-]+)(?=\s*=)/gi, (full, rawAttr) => {
    const lower = String(rawAttr).toLowerCase();
    if (lower === 'dangerously-set-inner-h-t-m-l') return 'data-stripped-dangerous-attr';
    camelCount += 1;
    return lower.replace(/-([a-z])/g, (_m2, ch: string) => ch.toUpperCase());
  });
  if (camelCount > 0) {
    diagnostics.push({
      level: 'info',
      code: 'IMPORT_NORMALIZE_SC_CAMEL',
      message: `Normalized ${camelCount} Claude Design sc-camel-* SVG/DOM attribute(s) to standard camelCase.`,
    });
  }

  return html;
}

/**
 * 6-step zero-CDN CSP sanitizer preparing Claude Design HTML for AGY Design Open Shadow DOM:
 * 1. Unwraps Claude `<x-dc>`/`<helmet>` & strips external `<script src="https://...">`, external `<link>`, `@import`, and `<template id="__bundler_thumbnail">`.
 * 2. Maps Google Fonts / webfonts to Latin-first CJK-safe system stacks.
 * 3. Unwraps `<iframe srcdoc="...">` into Light DOM and strips remote `https://` iframes.
 * 4. Strips `eval()`/`new Function()`, shims benign `localStorage`/`sessionStorage` to in-memory Map, stubs `window.claude.complete`.
 * 5. Replaces remote `<img src="https://...">` with local SVG placeholders by default (`fetchRemoteAssets: false`).
 * 6. Extracts `> 8 KiB` base64 `data:image/*` blobs into `.design/assets/blobs/` via `registerAssetBlob()`.
 */
export function sanitizeClaudeHtmlForAgy(
  rawHtml: string,
  opts?: { workspaceRoot?: string; dryRun?: boolean; fetchRemoteAssets?: boolean; preserveFontStack?: boolean },
): SanitizeClaudeHtmlResult {
  const diagnostics: CompileDiagnostic[] = [];
  let remotePlaceholdersInserted = 0;
  const extractedAssets: SanitizeClaudeHtmlResult['extractedAssets'] = [];

  let html = rawHtml;

  // Step 0: Unwrap Claude Design __bundler single-file shell and <x-dc>/<helmet> wrappers
  if (/<script\b[^>]*\btype\s*=\s*["']__bundler\/template["']/i.test(html)) {
    const unpacked = unpackClaudeBundlerHtml(html, opts);
    if (unpacked.isBundler) {
      html = unpacked.html;
      diagnostics.push(...unpacked.diagnostics);
      extractedAssets.push(...unpacked.extractedAssets);
    }
  }
  html = unwrapClaudeDcHtml(html, diagnostics);

  // Step 1a: Strip <template id="__bundler_thumbnail">...</template>
  html = html.replace(
    /<template\b[^>]*\bid\s*=\s*["']__bundler_thumbnail["'][^>]*>[\s\S]*?<\/template>/gi,
    () => {
      diagnostics.push({
        level: 'info',
        code: 'IMPORT_STRIP_BUNDLER_THUMBNAIL',
        message: 'Removed Claude bundler thumbnail <template id="__bundler_thumbnail">.',
      });
      return '';
    },
  );

  // Step 1b: Strip external <script src="https://..."> and <link href="https://...">
  html = html.replace(
    /<script\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"']+["'][^>]*>[\s\S]*?<\/script>/gi,
    (m) => {
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STRIP_EXTERNAL_CDN',
        message: `Stripped external script blocked by default-src 'none': ${m.slice(0, 96)}`,
      });
      return '';
    },
  );

  html = html.replace(
    /<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"']+["'][^>]*\/?>/gi,
    (m) => {
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STRIP_EXTERNAL_CDN',
        message: `Stripped external link/stylesheet: ${m.slice(0, 96)}`,
      });
      return '';
    },
  );

  // Step 3: Unwrap <iframe srcdoc="..."> into Light DOM; strip remote <iframe src="https://...">
  html = html.replace(
    /<iframe\b([^>]*)>([\s\S]*?)<\/iframe>|<iframe\b([^>]*)\/>/gi,
    (_m, attrs1, _inner, attrs2) => {
      const attrs = String(attrs1 ?? attrs2 ?? '');
      const srcdocMatch = attrs.match(/\bsrcdoc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (srcdocMatch) {
        const decoded = decodeHtmlEntities(srcdocMatch[1] ?? srcdocMatch[2] ?? '');
        const innerStyles: string[] = [];
        const stripped = decoded.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_sm, css) => {
          innerStyles.push(`<style>${css}</style>`);
          return '';
        });
        const bodyMatch = stripped.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
        const bodyInner = (
          bodyMatch?.[1] ??
          stripped.replace(/<!doctype[^>]*>/gi, '').replace(/<\/?(?:html|head|body)\b[^>]*>/gi, '')
        ).trim();
        diagnostics.push({
          level: 'info',
          code: 'IMPORT_UNWRAP_SRCDOC_IFRAME',
          message: 'Unwrapped <iframe srcdoc> into Open Shadow DOM compatible markup.',
        });
        return `${innerStyles.join('\n')}\n<div class="ag-unwrapped-srcdoc">${bodyInner}</div>`;
      }
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STRIP_REMOTE_IFRAME',
        message: 'Stripped non-srcdoc <iframe> blocked by Antigravity MCP App CSP.',
      });
      return '';
    },
  );

  // Step 2: Normalize <style> blocks (strip @import / remote @font-face / map Google Fonts)
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    const cleanCss = replaceWebFontFamiliesInCss(String(css), diagnostics,opts?.preserveFontStack);
    return `<style${attrs}>${cleanCss}</style>`;
  });

  // Also normalize inline style="font-family: ..."
  html = html.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi, (_m, q, styleVal) => {
    const cleanStyle = replaceWebFontFamiliesInCss(String(styleVal), diagnostics,opts?.preserveFontStack);
    // A quoted font name must never close the surrounding HTML attribute.
    const encoded = cleanStyle.replaceAll(q, q === '"' ? '&quot;' : '&#39;');
    return `style=${q}${encoded}${q}`;
  });

  // Step 4: Script sanitization (block eval(), shim localStorage, stub window.claude.complete, strip host editmode bridge)
  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs, body) => {
    const attrStr = String(attrs ?? '');
    if (/\btype\s*=\s*["']application\/json["']/i.test(attrStr)) {
      return full;
    }
    if (/\btype\s*=\s*["']text\/babel["']/i.test(attrStr)) {
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STRIP_BABEL_SCRIPT',
        message: 'Stripped CDN-dependent <script type="text/babel"> (unsupported offline).',
      });
      return '';
    }
    let js = String(body ?? '');
    if (!js.trim()) return '';

    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(js)) {
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STRIP_EVAL',
        message: 'Stripped inline script containing eval() or new Function() blocked by CSP.',
      });
      return '';
    }

    // Strip Claude edit-mode host postMessage bridge scripts (tweaks already extracted into tweaks.json)
    if (/__edit_mode_available|__activate_edit_mode|EDITMODE-BEGIN/.test(js)) {
      diagnostics.push({
        level: 'info',
        code: 'IMPORT_STRIP_EDITMODE_BRIDGE',
        message: 'Removed Claude host __edit_mode postMessage script after migrating controls to tweaks.json.',
      });
      return '';
    }

    let prepend = '';
    if (/\b(?:localStorage|sessionStorage)\b/.test(js)) {
      prepend += MEMORY_STORAGE_SHIM;
      js = js
        .replace(/\bwindow\.(?:localStorage|sessionStorage)\b/g, '__agMemStorage')
        .replace(/\b(?:localStorage|sessionStorage)\b/g, '__agMemStorage');
      diagnostics.push({
        level: 'info',
        code: 'IMPORT_SHIM_STORAGE',
        message: 'Rewrote browser storage calls to an ephemeral in-memory Map shim.',
      });
    }

    if (/\b(?:window\.)?claude\.complete\s*\(/.test(js)) {
      prepend += CLAUDE_COMPLETE_OFFLINE_STUB;
      js = js.replace(/\b(?:window\.)?claude\.complete\s*\(/g, '__agClaudeOfflineStub(');
      diagnostics.push({
        level: 'warning',
        code: 'IMPORT_STUB_CLAUDE_COMPLETE',
        message: 'Replaced cloud-only window.claude.complete() call with an offline stub.',
      });
    }

    return `<script${attrStr}>\n${prepend}${js}\n</script>`;
  });

  // Step 5: Replace remote <img src="https://..."> with clean neutral local SVG placeholders
  html = html.replace(/<img\b([^>]*)>/gi, (full, attrsRaw) => {
    const attrs = String(attrsRaw ?? '');
    const srcMatch = attrs.match(/\bsrc\s*=\s*(["'])(https?:\/\/[^"']+)\1/i);
    if (!srcMatch) return full;
    const altMatch = attrs.match(/\balt\s*=\s*(["'])([^"']*)\1/i);
    const placeholder = makePlaceholderSvgDataUri(altMatch?.[2] ?? 'Remote image');
    remotePlaceholdersInserted += 1;
    diagnostics.push({
      level: 'warning',
      code: 'IMPORT_REMOTE_IMAGE_PLACEHOLDER',
      message: `Replaced remote image with local SVG placeholder (offline default): ${srcMatch[2]?.slice(0, 80)}`,
    });
    const replacedAttrs = attrs.replace(
      /\bsrc\s*=\s*(["'])https?:\/\/[^"']+\1/i,
      `src="${placeholder}" data-remote-src-stripped="true"`,
    );
    return `<img${replacedAttrs}>`;
  });

  // Step 6: Extract large inline data:image/*;base64,... (> 8 KiB) to .design/assets/blobs/
  html = html.replace(
    /data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)/gi,
    (full, subtypeRaw, b64Raw) => {
      const cleanB64 = String(b64Raw).replace(/\s+/g, '');
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length <= INLINE_DATA_URI_EXTRACT_THRESHOLD) {
        return full;
      }
      const subtype = String(subtypeRaw).toLowerCase();
      const ext = subtype === 'jpeg' ? '.jpg' : `.${subtype}`;
      const sha256 = sha256Hex(buf);
      if (opts?.workspaceRoot && !opts.dryRun) {
        const res = registerAssetBlob(opts.workspaceRoot, {
          buffer: buf,
          ext,
          kind: 'image',
          origin: 'user-upload',
          label: `claude-inline-${sha256.slice(0, 6)}`,
        });
        extractedAssets.push({
          assetId: res.record.assetId,
          relPath: res.record.relPath,
          sha256: res.record.sha256,
          ext,
          deduplicated: res.deduplicated,
        });
        return `../${res.record.relPath}`;
      }
      extractedAssets.push({
        sha256,
        ext,
        deduplicated: false,
      });
      return full;
    },
  );

  return {
    html,
    diagnostics,
    remotePlaceholdersInserted,
    extractedAssets,
  };
}

// ============================================================================
// Multi-Artboard HTML Parsing & Sticky Notes Extraction
// ============================================================================

interface ExtractedStickyNote {
  text: string;
  relX: number;
  relY: number;
}

interface ExtractedBoardCandidate {
  nativePath?: string;
  inferredSection?: string;
  sourceKey: string;
  label: string;
  html: string;
  platform: BoardPlatform;
  w: number;
  h: number;
  x?: number;
  y?: number;
  hasExplicitCoords?: boolean;
  pageId?: string;
  pageName?: string;
  sectionTitle?: string;
  frameChrome?: string;
  syncId?: string;
  syncBoardId?: string;
  stickyNotes: ExtractedStickyNote[];
  isVisualReference?: boolean;
  tags?: string[];
}

function findMatchingCloseTag(html: string, afterOpenIdx: number, tagName: string): number {
  const lowerTag = tagName.toLowerCase();
  const re = new RegExp(`<(\\/?)${lowerTag}\\b[^>]*>`, 'gi');
  re.lastIndex = afterOpenIdx;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const full = match[0]!;
    if (match[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        return match.index + full.length;
      }
    } else if (!full.endsWith('/>')) {
      depth += 1;
    }
  }
  return -1;
}

function extractAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = attrs.match(re);
  return m?.[1] ?? m?.[2] ?? m?.[3];
}

function parseNumericAttrOrStyle(attrs: string, attrNames: string[], cssProp: string): number | undefined {
  for (const name of attrNames) {
    const v = extractAttr(attrs, name);
    if (v && /^\s*-?\d+(?:\.\d+)?(?:px)?\s*$/i.test(v)) {
      return Math.round(parseFloat(v));
    }
  }
  const style = extractAttr(attrs, 'style');
  if (style) {
    const re = new RegExp(`(?:^|;|\\s)${cssProp}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)px`, 'i');
    const m = style.match(re);
    if (m?.[1]) return Math.round(parseFloat(m[1]));
  }
  return undefined;
}

function inferPlatformFromSizeAndHtml(
  w: number,
  h: number,
  html: string,
  explicitPlatform?: string,
  sourceHint?: string,
): BoardPlatform {
  if (
    explicitPlatform === 'ios' ||
    explicitPlatform === 'android' ||
    explicitPlatform === 'miniprogram' ||
    explicitPlatform === 'web' ||
    explicitPlatform === 'deck' ||
    explicitPlatform === 'doc' ||
    explicitPlatform === 'motion' ||
    explicitPlatform === '3d'
  ) {
    return explicitPlatform;
  }
  if (/<deck-stage\b/i.test(html) || (w === 1920 && h === 1080) || (w === 1280 && h === 720)) {
    return 'deck';
  }
  if (w >= 760 && w <= 850 && h >= 1000 && h <= 1200) return 'doc';
  if (w <= 440 && h >= 680) {
    if (/miniprogram|wechat|mp-capsule|capsule/i.test(html)) return 'miniprogram';
    if (
      (sourceHint && /(?:^|[-_/])(?:and|android)(?:[-_.]|$)/i.test(sourceHint)) ||
      (w >= 405 && /roboto|material|m3/i.test(html))
    ) {
      return 'android';
    }
    return 'ios';
  }
  return 'web';
}

function parseRoundTripSyncMarkers(html: string): { syncId?: string; syncBoardId?: string; pageId?: string } {
  const commentMatch = html.match(
    /<!--\s*agy-design:(?:sync\b[^>]*?|board\s*=\s*([a-zA-Z0-9_-]+)[^>]*?)-->/i,
  );
  let syncBoardId = commentMatch?.[1];
  let syncId: string | undefined;
  let pageId: string | undefined;
  if (commentMatch?.[0]) {
    const bMatch = commentMatch[0].match(/\bboard=([a-zA-Z0-9_-]+)/i);
    if (bMatch?.[1]) syncBoardId = bMatch[1];
    const uMatch = commentMatch[0].match(/\b(?:uid|syncId)=([a-zA-Z0-9_-]+)/i);
    if (uMatch?.[1]) syncId = uMatch[1];
    const pMatch = commentMatch[0].match(/\bpage=([a-zA-Z0-9_-]+)/i);
    if (pMatch?.[1]) pageId = pMatch[1];
  }
  const attrMatch = html.match(/\bdata-agy-sync-id\s*=\s*["']([^"']+)["']/i);
  if (attrMatch?.[1]) syncId = attrMatch[1];
  const pageIdAttr = html.match(/\bdata-page-id\s*=\s*["']([^"']+)["']/i);
  if (pageIdAttr?.[1]) pageId = pageIdAttr[1];
  return { syncId, syncBoardId, pageId };
}

function stripTagsToText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractAndStripStickyNotes(html: string): { html: string; notes: ExtractedStickyNote[] } {
  const notes: ExtractedStickyNote[] = [];
  let out = html;

  // 1. HTML comment sticky notes: <!-- sticky: ... -->
  out = out.replace(/<!--\s*sticky\s*:\s*([\s\S]*?)-->/gi, (_m, txt) => {
    const clean = String(txt).trim();
    if (clean) notes.push({ text: clean, relX: 0.85, relY: 0.1 });
    return '';
  });

  // 2. Element sticky notes: <sticky-note>, [data-sticky], .dc-sticky, .sticky-note
  const openRe =
    /<(sticky-note|div|aside|section|p)\b([^>]*(?:\bdata-sticky\b|\bdata-role\s*=\s*["']sticky-note["']|\bclass\s*=\s*["'][^"']*\b(?:dc-sticky|sticky-note)\b[^"']*["'])[^>]*)>/gi;

  let guard = 0;
  while (guard < 50) {
    guard += 1;
    openRe.lastIndex = 0;
    const m = openRe.exec(out);
    if (!m) break;
    const tag = m[1]!;
    const attrs = m[2] ?? '';
    const start = m.index;
    const openEnd = start + m[0].length;
    const closeEnd = findMatchingCloseTag(out, openEnd, tag);
    if (closeEnd === -1) break;
    const inner = out.slice(openEnd, closeEnd - `</${tag}>`.length);
    const text = stripTagsToText(inner);
    if (text) {
      const rx = Number(extractAttr(attrs, 'data-rel-x') ?? 0.82);
      const ry = Number(extractAttr(attrs, 'data-rel-y') ?? 0.14);
      notes.push({
        text,
        relX: Number.isFinite(rx) ? Math.max(0.05, Math.min(0.95, rx)) : 0.82,
        relY: Number.isFinite(ry) ? Math.max(0.05, Math.min(0.95, ry)) : 0.14,
      });
    }
    out = `${out.slice(0, start)}${out.slice(closeEnd)}`;
  }

  // Also catch bare <sticky-note> without extra attrs
  out = out.replace(/<sticky-note\b[^>]*>([\s\S]*?)<\/sticky-note>/gi, (_m, inner) => {
    const text = stripTagsToText(String(inner));
    if (text) notes.push({ text, relX: 0.82, relY: 0.14 });
    return '';
  });

  return { html: out, notes };
}

function collectGlobalStyles(html: string): string {
  const styles: string[] = [];
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (m[1]?.trim()) styles.push(`<style>\n${m[1].trim()}\n</style>`);
  }
  return styles.join('\n');
}

function extractEmbeddedAgyCanvasPages(html: string): CanvasPage[] {
  const m = html.match(
    /<script\b[^>]*\bid\s*=\s*["']agy-canvas-pages["'][^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!m?.[1]) return [];
  try {
    const parsed = JSON.parse(m[1].trim()) as unknown;
    if (!Array.isArray(parsed)) return [];
    const pages: CanvasPage[] = [];
    for (let i = 0; i < parsed.length; i += 1) {
      const rec = parsed[i] as Record<string, unknown> | null;
      if (!rec || typeof rec !== 'object') continue;
      const id = typeof rec.id === 'string' && rec.id.trim() ? slugifyPageId(rec.id) : '';
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id;
      if (id && name) {
        pages.push({
          id,
          name,
          order: typeof rec.order === 'number' ? rec.order : i,
        });
      }
    }
    return pages;
  } catch {
    return [];
  }
}

function extractBoardsFromClaudeHtml(
  rawHtml: string,
  sourceLabel: string,
): { boards: ExtractedBoardCandidate[]; globalNotes: ExtractedStickyNote[]; pages: CanvasPage[] } {
  const declaredPages = extractEmbeddedAgyCanvasPages(rawHtml);
  const { html: withoutStickies, notes: globalNotes } = extractAndStripStickyNotes(rawHtml);
  const globalStyles = collectGlobalStyles(withoutStickies);
  const baseSlug = slugify(sourceLabel.replace(/\.(?:dc\.)?(html?|htm)$/i, ''), 'claude-board');

  // Pattern A: Multi-artboard <iframe srcdoc="...">
  const srcdocFrames: Array<{ attrs: string; srcdoc: string }> = [];
  const iframeRe = /<iframe\b([^>]*)>(?:[\s\S]*?<\/iframe>)?/gi;
  let im: RegExpExecArray | null;
  while ((im = iframeRe.exec(withoutStickies)) !== null) {
    const attrs = im[1] ?? '';
    const sd = attrs.match(/\bsrcdoc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (sd) {
      srcdocFrames.push({ attrs, srcdoc: decodeHtmlEntities(sd[1] ?? sd[2] ?? '') });
    }
  }
  if (srcdocFrames.length > 0) {
    const boards: ExtractedBoardCandidate[] = srcdocFrames.map((frame, idx) => {
      const label =
        extractAttr(frame.attrs, 'data-screen-label') ??
        extractAttr(frame.attrs, 'title') ??
        extractAttr(frame.attrs, 'data-board-id') ??
        `${baseSlug}-${idx + 1}`;
      const explicitId =
        extractAttr(frame.attrs, 'data-board-id') ??
        extractAttr(frame.attrs, 'data-artboard') ??
        extractAttr(frame.attrs, 'id');
      const w = parseNumericAttrOrStyle(frame.attrs, ['data-w', 'data-width', 'width'], 'width') ?? 1440;
      const h = parseNumericAttrOrStyle(frame.attrs, ['data-h', 'data-height', 'height'], 'height') ?? 900;
      const x = parseNumericAttrOrStyle(frame.attrs, ['data-x'], 'left');
      const y = parseNumericAttrOrStyle(frame.attrs, ['data-y'], 'top');
      const sync = parseRoundTripSyncMarkers(`${frame.attrs}\n${frame.srcdoc}`);
      const explicitPlat = extractAttr(frame.attrs, 'data-platform');
      const pageId = extractAttr(frame.attrs, 'data-page-id') ?? sync.pageId;
      const pageName = extractAttr(frame.attrs, 'data-page');
      return {
        sourceKey: explicitId ? slugify(explicitId) : `${baseSlug}-frame-${idx + 1}`,
        label,
        html: frame.srcdoc,
        platform: inferPlatformFromSizeAndHtml(w, h, frame.srcdoc, explicitPlat, sourceLabel),
        w,
        h,
        x,
        y,
        hasExplicitCoords: typeof x === 'number' && typeof y === 'number',
        ...(pageId ? { pageId } : {}),
        ...(pageName ? { pageName } : {}),
        syncId: sync.syncId,
        syncBoardId: sync.syncBoardId,
        stickyNotes: idx === 0 ? globalNotes : [],
      };
    });
    return { boards, globalNotes: [], pages: declaredPages };
  }

  // Pattern B: Claude <deck-stage> > <section> slides (default 1920x1080)
  const deckMatch = withoutStickies.match(/<deck-stage\b([^>]*)>([\s\S]*?)<\/deck-stage>/i);
  if (deckMatch) {
    const deckAttrs = deckMatch[1] ?? '';
    const deckInner = deckMatch[2] ?? '';
    const deckW = parseNumericAttrOrStyle(deckAttrs, ['data-w', 'data-width', 'width'], 'width') ?? 1920;
    const deckH = parseNumericAttrOrStyle(deckAttrs, ['data-h', 'data-height', 'height'], 'height') ?? 1080;

    const slides: ExtractedBoardCandidate[] = [];
    const secOpenRe = /<section\b([^>]*)>/gi;
    let cursor = 0;
    while (cursor < deckInner.length) {
      secOpenRe.lastIndex = cursor;
      const sm = secOpenRe.exec(deckInner);
      if (!sm) break;
      const start = sm.index;
      const openEnd = start + sm[0].length;
      const closeEnd = findMatchingCloseTag(deckInner, openEnd, 'section');
      if (closeEnd === -1) break;
      const secAttrs = sm[1] ?? '';
      const secFull = deckInner.slice(start, closeEnd);
      const idx = slides.length;
      const label =
        extractAttr(secAttrs, 'data-screen-label') ??
        extractAttr(secAttrs, 'aria-label') ??
        `Slide ${idx + 1}`;
      const explicitId = extractAttr(secAttrs, 'data-board-id') ?? extractAttr(secAttrs, 'id');
      const sync = parseRoundTripSyncMarkers(secFull);
      const slideHtml = `${globalStyles}\n${secFull}`.trim();
      const pageId = extractAttr(secAttrs, 'data-page-id') ?? sync.pageId;
      const pageName = extractAttr(secAttrs, 'data-page');
      slides.push({
        sourceKey: explicitId ? slugify(explicitId) : `${baseSlug}-slide-${idx + 1}`,
        label,
        html: slideHtml,
        platform: 'deck',
        w: parseNumericAttrOrStyle(secAttrs, ['data-w', 'width'], 'width') ?? deckW,
        h: parseNumericAttrOrStyle(secAttrs, ['data-h', 'height'], 'height') ?? deckH,
        ...(pageId ? { pageId } : {}),
        ...(pageName ? { pageName } : {}),
        syncId: sync.syncId,
        syncBoardId: sync.syncBoardId,
        stickyNotes: idx === 0 ? globalNotes : [],
      });
      cursor = closeEnd;
    }

    if (slides.length > 0) {
      return { boards: slides, globalNotes: [], pages: declaredPages };
    }
  }

  // Pattern C: Multi-artboard containers (<artboard>, [data-artboard], [data-board-id], [data-screen-label])
  const multiCandidates: ExtractedBoardCandidate[] = [];
  const artboardOpenRe =
    /<(artboard|design-artboard|section|article|div)\b([^>]*(?:\bdata-artboard\b|\bdata-board-id\b|\bdata-screen-label\b|\bdata-agy-sync-id\b)[^>]*)>/gi;
  let cursor = 0;
  while (cursor < withoutStickies.length) {
    artboardOpenRe.lastIndex = cursor;
    const am = artboardOpenRe.exec(withoutStickies);
    if (!am) break;
    const tag = am[1]!;
    const attrs = am[2] ?? '';
    const start = am.index;
    const openEnd = start + am[0].length;
    const closeEnd = findMatchingCloseTag(withoutStickies, openEnd, tag);
    if (closeEnd === -1) {
      cursor = openEnd;
      continue;
    }
    const block = withoutStickies.slice(start, closeEnd);
    const idx = multiCandidates.length;
    const label =
      extractAttr(attrs, 'data-screen-label') ??
      extractAttr(attrs, 'data-label') ??
      extractAttr(attrs, 'data-artboard') ??
      extractAttr(attrs, 'title') ??
      extractAttr(attrs, 'data-board-id') ??
      `${baseSlug}-${idx + 1}`;
    const explicitId =
      extractAttr(attrs, 'data-board-id') ??
      extractAttr(attrs, 'data-artboard') ??
      extractAttr(attrs, 'id');
    const w =
      parseNumericAttrOrStyle(attrs, ['data-w', 'data-width', 'data-canvas-width', 'width'], 'width') ?? 1440;
    const h =
      parseNumericAttrOrStyle(attrs, ['data-h', 'data-height', 'data-canvas-height', 'height'], 'height') ?? 900;
    const x = parseNumericAttrOrStyle(attrs, ['data-x'], 'left');
    const y = parseNumericAttrOrStyle(attrs, ['data-y'], 'top');
    const sync = parseRoundTripSyncMarkers(block);
    const explicitPlat = extractAttr(attrs, 'data-platform');
    const pageId = extractAttr(attrs, 'data-page-id') ?? sync.pageId;
    const pageName = extractAttr(attrs, 'data-page');
    multiCandidates.push({
      sourceKey: explicitId ? slugify(explicitId) : `${baseSlug}-${idx + 1}`,
      label,
      html: `${globalStyles}\n${block}`.trim(),
      platform: inferPlatformFromSizeAndHtml(w, h, block, explicitPlat, sourceLabel),
      w,
      h,
      x,
      y,
      hasExplicitCoords: typeof x === 'number' && typeof y === 'number',
      ...(pageId ? { pageId } : {}),
      ...(pageName ? { pageName } : {}),
      sectionTitle: extractAttr(attrs, 'data-section') ?? pageName,
      syncId: sync.syncId,
      syncBoardId: sync.syncBoardId,
      stickyNotes: idx === 0 ? globalNotes : [],
    });
    cursor = closeEnd;
  }

  // Use multi-artboard extraction when >= 2 boards found OR explicit <design-canvas>/<artboard> wrapper present
  if (
    multiCandidates.length >= 2 ||
    (multiCandidates.length === 1 && /<design-canvas\b|<artboard\b/i.test(withoutStickies))
  ) {
    return { boards: multiCandidates, globalNotes: [], pages: declaredPages };
  }

  // Pattern D: Single standalone HTML board (including unpacked Claude __bundler / .dc.html)
  const titleMatch = withoutStickies.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const screenLabelMatch =
    withoutStickies.match(/\bdata-screen-label\s*=\s*["']([^"']+)["']/i) ??
    withoutStickies.match(/\bdata-label\s*=\s*["']([^"']+)["']/i);
  const label =
    (screenLabelMatch?.[1] ? decodeHtmlEntities(screenLabelMatch[1].trim()) : '') ||
    (titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1].trim()) : '') ||
    baseSlug;
  const sync = parseRoundTripSyncMarkers(withoutStickies);
  const hzWMatch = withoutStickies.match(
    /<meta\b[^>]*\bname\s*=\s*["']hz:canvas-width["'][^>]*\bcontent\s*=\s*["'](\d+)["']/i,
  );
  const hzHMatch = withoutStickies.match(
    /<meta\b[^>]*\bname\s*=\s*["']hz:canvas-height["'][^>]*\bcontent\s*=\s*["'](\d+)["']/i,
  );
  const dataCanvasWMatch = withoutStickies.match(/\bdata-canvas-width\s*=\s*["'](\d+)["']/i);
  const dataCanvasHMatch = withoutStickies.match(/\bdata-canvas-height\s*=\s*["'](\d+)["']/i);
  const vpMatch = withoutStickies.match(/<meta\b[^>]*content\s*=\s*["'][^"']*width=(\d+)/i);
  const bodyWMatch = withoutStickies.match(/body\s*\{[^}]*\bwidth\s*:\s*(\d+)px/i);
  const bodyHMatch = withoutStickies.match(/body\s*\{[^}]*\b(?:min-)?height\s*:\s*(\d+)px/i);
  const rootDivStyleMatch = withoutStickies.match(
    /<div\b[^>]*\bstyle\s*=\s*["'][^"']*\bwidth\s*:\s*(\d+)px[^"']*\bheight\s*:\s*(\d+)px/i,
  );
  const w = Number(
    hzWMatch?.[1] ??
      dataCanvasWMatch?.[1] ??
      vpMatch?.[1] ??
      bodyWMatch?.[1] ??
      rootDivStyleMatch?.[1] ??
      1440,
  );
  const h = Number(
    hzHMatch?.[1] ??
      dataCanvasHMatch?.[1] ??
      bodyHMatch?.[1] ??
      rootDivStyleMatch?.[2] ??
      (w <= 440 ? 852 : 900),
  );
  const explicitPlat = withoutStickies.match(/\bdata-platform\s*=\s*["']([^"']+)["']/i)?.[1];
  const pageId = sync.pageId;
  const pageName = withoutStickies.match(/\bdata-page\s*=\s*["']([^"']+)["']/i)?.[1];

  return {
    boards: [
      {
        sourceKey: sync.syncBoardId ?? baseSlug,
        label: label || baseSlug,
        html: withoutStickies,
        platform: inferPlatformFromSizeAndHtml(w, h, withoutStickies, explicitPlat, sourceLabel),
        w,
        h,
        ...(pageId ? { pageId } : {}),
        ...(pageName ? { pageName } : {}),
        syncId: sync.syncId,
        syncBoardId: sync.syncBoardId,
        stickyNotes: globalNotes,
      },
    ],
    globalNotes: [],
    pages: declaredPages,
  };
}

// ============================================================================
// Import Map & Sync Ledger Persistence (Shape 4)
// ============================================================================

interface LocalClaudeImportMap {
  schemaVersion: 1;
  imports: Record<
    string,
    {
      sourceLabel: string;
      lastImportedAt: string;
      boards: Record<string, ClaudeSyncLedgerEntry>;
      inferredSections?: Record<string, string | null>;
      headingIds?: string[];
      headingKeys?: Record<string,string>;
      headingHashes?: Record<string,string>;
    }
  >;
}

function getLocalImportMapPath(workspaceRoot: string): string {
  return join(getDesignDir(workspaceRoot), '.local', 'claude-import-map.json');
}

function readLocalImportMap(workspaceRoot: string): LocalClaudeImportMap {
  const path = getLocalImportMapPath(workspaceRoot);
  if (!existsSync(path)) return { schemaVersion: 1, imports: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as LocalClaudeImportMap;
    return { schemaVersion: 1, imports: parsed.imports ?? {} };
  } catch {
    return { schemaVersion: 1, imports: {} };
  }
}

function readClaudeSyncLedger(workspaceRoot: string): Record<string, ClaudeSyncLedgerEntry> {
  const syncPath = join(getDesignDir(workspaceRoot), 'sync-map.json');
  if (!existsSync(syncPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(syncPath, 'utf8')) as {
      claude?:
        | { boards?: Record<string, ClaudeSyncLedgerEntry> }
        | Record<string, ClaudeSyncLedgerEntry>;
    };
    const claude = parsed.claude;
    if (!claude || typeof claude !== 'object') return {};
    if ('boards' in claude && claude.boards && typeof claude.boards === 'object') {
      return claude.boards as Record<string, ClaudeSyncLedgerEntry>;
    }
    return claude as Record<string, ClaudeSyncLedgerEntry>;
  } catch {
    return {};
  }
}

function mergeDelimitedDesignMd(
  workspaceRoot: string,
  sourceSlug: string,
  incomingMarkdown: string,
): void {
  const mdPath = join(getDesignDir(workspaceRoot), 'DESIGN.md');
  const startTag = `<!-- claude-import:start:${sourceSlug} -->`;
  const endTag = `<!-- claude-import:end:${sourceSlug} -->`;
  const block = `${startTag}\n${incomingMarkdown.trim()}\n${endTag}`;

  if (!existsSync(mdPath)) {
    atomicWriteFile(mdPath, `# Design System & Handoff Notes\n\n${block}\n`);
    return;
  }

  const existing = readFileSync(mdPath, 'utf8');
  const escapedStart = startTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = endTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRe = new RegExp(`${escapedStart}[\\s\\S]*?${escapedEnd}`);
  if (blockRe.test(existing)) {
    atomicWriteFile(mdPath, existing.replace(blockRe, block));
  } else {
    atomicWriteFile(mdPath, `${existing.trimEnd()}\n\n${block}\n`);
  }
}

function mergeExtractedTokensIntoWorkspace(
  workspaceRoot: string,
  extracted: ReturnType<typeof extractClaudeRootTokens>,
): void {
  if (extracted.count === 0) return;
  const designDir = getDesignDir(workspaceRoot);
  const tokensJsonPath = join(designDir, 'tokens.json');
  const existingJson: Record<string, unknown> = existsSync(tokensJsonPath)
    ? (JSON.parse(readFileSync(tokensJsonPath, 'utf8')) as Record<string, unknown>)
    : {};

  for (const [group, entries] of Object.entries(extracted.dtcg)) {
    const prevGroup =
      existingJson[group] && typeof existingJson[group] === 'object'
        ? (existingJson[group] as Record<string, unknown>)
        : {};
    existingJson[group] = { ...prevGroup, ...entries };
  }
  atomicWriteJson(tokensJsonPath, existingJson);

  const tokensCssPath = join(designDir, 'tokens.css');
  const compiled = compileTokensToCss(existingJson);
  const darkLines = Object.entries(extracted.dark).map(([k, v]) => `    ${k}: ${v};`);
  const darkBlock =
    darkLines.length > 0
      ? `\n@layer tokens {\n  [data-surface-mode="dark"], :host([data-surface-mode="dark"]) {\n${darkLines.join('\n')}\n  }\n}\n`
      : '';
  atomicWriteFile(tokensCssPath, `${compiled}${darkBlock}`);
}

function mergeExtractedTweaksIntoWorkspace(
  workspaceRoot: string,
  controls: TweakControl[],
): void {
  if (controls.length === 0) return;
  const existing: TweaksConfig = readTweaks(workspaceRoot);
  const byKey = new Map<string, TweakControl>(existing.controls.map((c) => [c.key, c]));
  for (const ctrl of controls) {
    byKey.set(ctrl.key, ctrl);
  }
  const updated: TweaksConfig = {
    schemaVersion: 1,
    rev: (existing.rev ?? 0) + 1,
    controls: Array.from(byKey.values()),
  };
  atomicWriteJson(join(getDesignDir(workspaceRoot), 'tweaks.json'), updated);
}

// ============================================================================
// Directory / Bundle Collector (Shape 2) & Image Loader (Shape 3)
// ============================================================================

function collectDirectoryFiles(rootDir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || name === 'node_modules' || name === '__MACOSX') continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        const rel = relative(rootDir, full).replace(/\\/g, '/');
        files.set(rel, readFileSync(full));
      }
    }
  };
  walk(rootDir);
  return files;
}

function detectLogicalImageBoardDimensions(
  fileName: string,
  rawDims: { w: number; h: number } | null,
): { w: number; h: number; platform: BoardPlatform } {
  if (!rawDims) {
    return { w: 1280, h: 800, platform: 'web' };
  }
  let { w, h } = rawDims;
  const has2xName = /@2x\b/i.test(fileName);
  const isRetinaMobile =
    (w >= 740 && w <= 860 && h >= 1580 && h <= 1870) ||
    (has2xName && w >= 640 && h >= 960);
  const isRetinaDeck = (w === 2560 && h === 1440) || (has2xName && w === 2560);

  if (isRetinaMobile || isRetinaDeck || has2xName) {
    w = Math.round(w / 2);
    h = Math.round(h / 2);
  }

  let platform: BoardPlatform = 'web';
  if (w === 1280 && h === 720) platform = 'deck';
  else if (w <= 440 && h >= 680) platform = 'ios';
  else if (w >= 760 && w <= 850 && h >= 1000) platform = 'doc';

  return { w, h, platform };
}

function isImageExt(ext: string): boolean {
  return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext.toLowerCase());
}

// ============================================================================
// Main Orchestrator: importFromClaudeDesign()
// ============================================================================

function findMatchedExistingBoard(
  manifest: CanvasManifest | null,
  candidate: ExtractedBoardCandidate,
  localImportEntry: Record<string, ClaudeSyncLedgerEntry>,
  syncLedger: Record<string, ClaudeSyncLedgerEntry>,
): { board: BoardEntry; lastImportedHash?: string } | null {
  if (!manifest) return null;

  // 1. Explicit round-trip syncId or syncBoardId
  if (candidate.syncId) {
    for (const [ledgerBoardId, entry] of Object.entries(syncLedger)) {
      if (entry.syncId === candidate.syncId) {
        const b = manifest.boards[entry.boardId] ?? manifest.boards[ledgerBoardId];
        if (b) return { board: b, lastImportedHash: entry.lastImportedContentHash };
      }
    }
    const byUid = Object.values(manifest.boards).find((b) => b.uid === candidate.syncId);
    if (byUid) return { board: byUid };
  }
  if (candidate.syncBoardId && manifest.boards[candidate.syncBoardId]) {
    const b = manifest.boards[candidate.syncBoardId]!;
    const mapped = localImportEntry[candidate.sourceKey];
    return { board: b, lastImportedHash: mapped?.lastImportedContentHash };
  }

  // 2. Local import map match
  const mapped = localImportEntry[candidate.sourceKey];
  if (mapped) {
    const byId = manifest.boards[mapped.boardId];
    if (byId) return { board: byId, lastImportedHash: mapped.lastImportedContentHash };
    const byUid = Object.values(manifest.boards).find((b) => b.uid === mapped.syncId);
    if (byUid) return { board: byUid, lastImportedHash: mapped.lastImportedContentHash };
  }

  // 3. Exact normalized ID match in manifest
  const slugId = slugify(candidate.sourceKey);
  if (manifest.boards[slugId]) {
    return { board: manifest.boards[slugId]! };
  }

  return null;
}

function computeNextBranchId(existingIds: Set<string>, baseId: string): string {
  let ver = 2;
  while (existingIds.has(`${baseId}-claude-v${ver}`)) ver += 1;
  return `${baseId}-claude-v${ver}`;
}

interface ClaudeNativeCanvasPage {
  id: string;
  name?: string;
}

interface ClaudeNativeCanvasArtboard {
  file: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  title?: string;
  page?: string;
  radius?: number;
  is_interactive?: boolean;
}

interface ClaudeNativeCanvasAnnotation {
  id?: string;
  x?: number;
  y?: number;
  w?: number;
  maxW?: number;
  text?: string;
  kind?: string;
  page?: string;
  size?: number;
  fill?: string;
}

// Project exports encode section titles as spatial annotations. A heading
// may describe several columns on a page, but a board crossing boundaries
// or sitting below two competing titles has no reliable section.
export function inferSection(
  board: { x?: number; y?: number; w: number },
  headings: readonly Pick<CanvasSection, 'x' | 'y' | 'w' | 'id'>[],
) {
  const { x, y, w } = board;
  if (x === undefined || y === undefined || ![x, y, w].every(Number.isFinite) || w <= 0) return;
  let nearest: (typeof headings)[number] | undefined;
  let tied = false;
  for (const h of headings) {
    if (![h.x, h.y, h.w].every(Number.isFinite) || h.w <= 0 || h.y >= y || h.x >= x + w || h.x + h.w <= x)
      continue;
    if (!nearest || h.y > nearest.y) {
      nearest = h;
      tied = false;
    } else if (h.y === nearest.y) tied = true;
  }
  if (!tied && nearest && nearest.x <= x && nearest.x + nearest.w >= x + w) return nearest.id;
}

interface ClaudeNativeCanvasJson {
  boards?:Record<string,ClaudeNativeCanvasArtboard>;
  order?:string[];
  pages?: ClaudeNativeCanvasPage[];
  artboards?: ClaudeNativeCanvasArtboard[];
  annotations?: ClaudeNativeCanvasAnnotation[];
  launch?: { view?: string; page?: string };
}

interface AgyExportManifestJson {
  source?: string;
  pages?: Array<{ id: string; name: string; order?: number }>;
  boards?: Array<{
    id: string;
    syncId?: string;
    label?: string;
    title?: string;
    platform?: string;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    pageId?: string;
    pageName?: string;
    file?: string;
  }>;
}

function findBundleJsonFile(
  bundleFiles: Map<string, Buffer>,
  targetName: string,
): { key: string; prefix: string; data: unknown } | null {
  const lowerTarget = targetName.toLowerCase();
  // Prefer exact root file first, then shallowest path (e.g. `<project>/canvas.json`)
  const matches = Array.from(bundleFiles.keys())
    .filter((k) => {
      const clean = k.toLowerCase();
      return clean === lowerTarget || clean.endsWith(`/${lowerTarget}`);
    })
    .sort((a, b) => a.split('/').length - b.split('/').length);

  for (const key of matches) {
    const buf = bundleFiles.get(key);
    if (!buf) continue;
    try {
      const data = JSON.parse(buf.toString('utf8')) as unknown;
      const slashIdx = key.lastIndexOf('/');
      const prefix = slashIdx >= 0 ? key.slice(0, slashIdx + 1) : '';
      return { key, prefix, data };
    } catch {
      continue;
    }
  }
  return null;
}

function compileAssetRewriteMatchers(
  assetRelRewrite: Map<string, string>,
): Array<{ attrRe: RegExp; urlRe: RegExp; targetRel: string }> {
  const matchers: Array<{ attrRe: RegExp; urlRe: RegExp; targetRel: string }> = [];
  for (const [origRel, targetRel] of assetRelRewrite.entries()) {
    const escaped = origRel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matchers.push({
      attrRe: new RegExp(`((?:src|href)\\s*=\\s*["'])(?:\\.\\.?\\/)*${escaped}(["'])`, 'gi'),
      urlRe: new RegExp(`(url\\(\\s*["']?)(?:\\.\\.?\\/)*${escaped}(["']?\\s*\\))`, 'gi'),
      targetRel,
    });
  }
  return matchers;
}

function rewriteBundleAssetRefs(
  rawHtml: string,
  matchers: ReadonlyArray<{ attrRe: RegExp; urlRe: RegExp; targetRel: string }>,
): string {
  if (matchers.length === 0) return rawHtml;
  let rewritten = rawHtml;
  for (const { attrRe, urlRe, targetRel } of matchers) {
    attrRe.lastIndex = 0;
    urlRe.lastIndex = 0;
    rewritten = rewritten.replace(attrRe, `$1${targetRel}$2`);
    rewritten = rewritten.replace(urlRe, `$1${targetRel}$2`);
  }
  return rewritten;
}

function syncImportedPages(
  workspaceRoot: string,
  existingManifest: CanvasManifest | null,
  desiredPages: CanvasPage[],
  incomingSections: Record<string, CanvasSection>,
  dryRun: boolean,
): {
  pagesSynced: CanvasPage[];
  pageIdByRawId: Map<string, string>;
  pageIdByNameLower: Map<string, string>;
  pageNameById: Map<string, string>;
  manifestAfterSync: CanvasManifest | null;
} {
  const pageIdByRawId = new Map<string, string>();
  const pageIdByNameLower = new Map<string, string>();
  const pageNameById = new Map<string, string>();

  if (desiredPages.length === 0 && Object.keys(incomingSections).length === 0) {
    return {
      pagesSynced: [],
      pageIdByRawId,
      pageIdByNameLower,
      pageNameById,
      manifestAfterSync: existingManifest,
    };
  }

  const hasExistingBoards = Boolean(
    existingManifest && Object.keys(existingManifest.boards ?? {}).length > 0,
  );
  const hasExplicitExistingPages = Boolean(
    existingManifest && Array.isArray(existingManifest.pages) && existingManifest.pages.length > 0,
  );

  // On a brand-new empty workspace, replace implicit default Page 1 cleanly so no empty phantom page remains
  const mergedPages: CanvasPage[] =
    hasExplicitExistingPages
      ? existingManifest!.pages!.map((p, idx) => ({
          id: p.id,
          name: p.name,
          order: p.order ?? idx,
        }))
      : hasExistingBoards
        ? [{ id: 'page-1', name: 'Page 1', order: 0 }]
        : [];

  const syncedMap = new Map<string, CanvasPage>();

  for (const incoming of desiredPages) {
    const cleanId = slugifyPageId(incoming.id || incoming.name);
    const cleanName = incoming.name.trim() || cleanId;
    const nameKey = cleanName.toLowerCase();

    const byId = mergedPages.find((p) => p.id === cleanId);
    if (byId) {
      if (cleanName && byId.name !== cleanName) byId.name = cleanName;
      pageIdByRawId.set(incoming.id, byId.id);
      pageIdByRawId.set(cleanId, byId.id);
      pageIdByNameLower.set(nameKey, byId.id);
      pageNameById.set(byId.id, byId.name);
      syncedMap.set(byId.id, byId);
      continue;
    }

    const byName = mergedPages.find((p) => p.name.trim().toLowerCase() === nameKey);
    if (byName) {
      pageIdByRawId.set(incoming.id, byName.id);
      pageIdByRawId.set(cleanId, byName.id);
      pageIdByNameLower.set(nameKey, byName.id);
      pageNameById.set(byName.id, byName.name);
      syncedMap.set(byName.id, byName);
      continue;
    }

    const nextPage: CanvasPage = {
      id: cleanId,
      name: cleanName,
      order: mergedPages.length,
    };
    mergedPages.push(nextPage);
    pageIdByRawId.set(incoming.id, nextPage.id);
    pageIdByRawId.set(cleanId, nextPage.id);
    pageIdByNameLower.set(nameKey, nextPage.id);
    pageNameById.set(nextPage.id, nextPage.name);
    syncedMap.set(nextPage.id, nextPage);
  }

  for (const p of mergedPages) {
    pageNameById.set(p.id, p.name);
  }

  let manifestAfterSync = existingManifest;
  if (!dryRun) {
    const live = readManifest(workspaceRoot);
    if (mergedPages.length > 0) {
      live.pages = mergedPages.map((p, idx) => ({ ...p, order: idx }));
    }
    if (Object.keys(incomingSections).length > 0) {
      live.sections = { ...(live.sections ?? {}), ...incomingSections };
    }
    live.rev += 1;
    writeManifestBack(workspaceRoot, live, { projectDirty: true, touchedBoardIds: [] });
    manifestAfterSync = live;
  }

  return {
    pagesSynced: Array.from(syncedMap.values()),
    pageIdByRawId,
    pageIdByNameLower,
    pageNameById,
    manifestAfterSync,
  };
}

export async function importFromClaudeDesign(
  workspaceRoot: string,
  opts: ClaudeImportOptions,
): Promise<ClaudeImportReport> {
  const absSource = resolve(workspaceRoot, opts.sourcePath);
  if (!existsSync(absSource)) {
    throw makeCodedError('ERR_SOURCE_NOT_FOUND', `Source path does not exist: ${opts.sourcePath}`);
  }

  const dryRun = Boolean(opts.dryRun);
  const preservePages = opts.preservePages !== false;
  const explicitPageIdOpt = opts.pageId?.trim() || undefined;
  const explicitPageNameOpt = opts.pageName?.trim() || undefined;
  const extractTokensFlag = opts.extractTokens !== false;
  const extractTweaksFlag = opts.extractTweaks !== false;
  const importStickiesFlag = opts.importStickyNotes !== false;
  const preserveApproved = opts.preserveApproved !== false;
  const overwriteModifiedDrafts = Boolean(opts.overwriteModifiedDrafts);
  const fetchRemoteAssets = Boolean(opts.fetchRemoteAssets);

  const st = statSync(absSource);
  const sourceExt = st.isFile() ? extname(absSource).toLowerCase() : '';
  const requestedMode: ClaudeImportMode = opts.mode ?? 'auto';

  let detectedMode: 'html' | 'bundle' | 'images';
  if (requestedMode !== 'auto') {
    detectedMode = requestedMode;
  } else if (st.isDirectory()) {
    const dirFiles = collectDirectoryFiles(absSource);
    const hasHtmlOrCss = Array.from(dirFiles.keys()).some(
      (k) => /\.(html?|htm|css)$/i.test(k) || /(?:^|\/)canvas\.json$/i.test(k),
    );
    detectedMode = hasHtmlOrCss ? 'bundle' : 'images';
  } else if (sourceExt === '.zip') {
    detectedMode = 'bundle';
  } else if (sourceExt === '.html' || sourceExt === '.htm') {
    detectedMode = 'html';
  } else if (isImageExt(sourceExt) || sourceExt === '.pdf') {
    detectedMode = 'images';
  } else {
    const head = readFileSync(absSource);
    detectedMode = isZipMagic(head) ? 'bundle' : 'html';
  }

  const diagnostics: CompileDiagnostic[] = [];
  const warnings: string[] = [];
  let assetsIngested = 0;
  let assetsDeduplicated = 0;
  let remotePlaceholdersInserted = 0;

  const candidates: ExtractedBoardCandidate[] = [];
  const declaredPages: CanvasPage[] = [];
  const incomingSections: Record<string, CanvasSection> = Object.create(null);
  const headingKeys: Record<string,string> = Object.create(null);
  const headingHashes: Record<string,string> = Object.create(null);
  const preSectionsCreated = new Set<string>();
  const combinedCssSources: string[] = [];
  const combinedTweakSources: string[] = [];
  let handoffMarkdown = '';
  const sourceLabel = basename(absSource);
  const sourceKeyHash = shortHash(absSource);

  // --------------------------------------------------------------------------
  // Shape 1: Standalone / Multi-Artboard / Claude __bundler HTML
  // --------------------------------------------------------------------------
  if (detectedMode === 'html') {
    const rawFileHtml = readFileSync(absSource, 'utf8');
    const unpacked = unpackClaudeBundlerHtml(rawFileHtml, { workspaceRoot, dryRun });
    if (unpacked.isBundler) {
      diagnostics.push(...unpacked.diagnostics);
      for (const a of unpacked.extractedAssets) {
        if (a.deduplicated) assetsDeduplicated += 1;
        else assetsIngested += 1;
      }
      const inferredFilePageName =
        preservePages && !explicitPageIdOpt && !explicitPageNameOpt
          ? inferPageNameFromBundlerFileName(sourceLabel)
          : undefined;
      const htmlDocs =
        unpacked.subPages.length > 0
          ? unpacked.subPages.map((sp, i) => ({
              html: sp.html,
              label: `${sourceLabel.replace(/\.(?:html?|htm)$/i, '')}-page-${i + 1}`,
            }))
          : [{ html: unpacked.html, label: sourceLabel }];

      for (const doc of htmlDocs) {
        combinedCssSources.push(doc.html);
        combinedTweakSources.push(doc.html);
        const extracted = extractBoardsFromClaudeHtml(doc.html, doc.label);
        declaredPages.push(...extracted.pages);
        for (const b of extracted.boards) {
          if (inferredFilePageName && !b.pageName && !b.pageId) {
            b.pageName = inferredFilePageName;
          }
          candidates.push(b);
        }
      }
    } else {
      combinedCssSources.push(rawFileHtml);
      combinedTweakSources.push(rawFileHtml);
      const extracted = extractBoardsFromClaudeHtml(rawFileHtml, sourceLabel);
      declaredPages.push(...extracted.pages);
      candidates.push(...extracted.boards);
    }
  }

  // --------------------------------------------------------------------------
  // Shape 2: Handoff Bundle Directory OR ZIP Archive (incl. Claude canvas.json)
  // --------------------------------------------------------------------------
  if (detectedMode === 'bundle') {
    const bundleFiles = st.isDirectory()
      ? collectDirectoryFiles(absSource)
      : parseClaudeZipBuffer(readFileSync(absSource));

    // Step 2a: Ingest binary/image/font/SVG assets first and build rewrite map (skip _runtime/*)
    const assetRelRewrite = new Map<string, string>();
    for (const [relPath, buf] of bundleFiles.entries()) {
      if (/(?:^|\/)_runtime\//i.test(relPath)) continue;
      const ext = extname(relPath).toLowerCase();
      if (ext === '.svg') {
        const iconName = slugify(basename(relPath, '.svg'), 'icon');
        if (!dryRun) {
          try {
            const res = registerSvgIcon(workspaceRoot, iconName, buf.toString('utf8'), {
              label: basename(relPath, '.svg'),
            });
            assetRelRewrite.set(relPath, `../${res.relPath}`);
            assetRelRewrite.set(basename(relPath), `../${res.relPath}`);
            assetsIngested += 1;
          } catch {
            // Fall through to generic blob if non-icon SVG
          }
        } else {
          assetsIngested += 1;
        }
      } else if (isImageExt(ext) || ['.woff', '.woff2', '.ttf', '.otf'].includes(ext)) {
        if (!dryRun) {
          const res = registerAssetBlob(workspaceRoot, {
            buffer: buf,
            ext,
            label: basename(relPath),
            origin: 'user-upload',
          });
          assetRelRewrite.set(relPath, `../${res.record.relPath}`);
          assetRelRewrite.set(basename(relPath), `../${res.record.relPath}`);
          if (res.deduplicated) assetsDeduplicated += 1;
          else assetsIngested += 1;
        } else {
          assetsIngested += 1;
        }
      }
    }
    const assetMatchers = compileAssetRewriteMatchers(assetRelRewrite);

    // Step 2b: Collect CSS tokens & handoff docs
    for (const [relPath, buf] of bundleFiles.entries()) {
      if (/(?:^|\/)_runtime\//i.test(relPath)) continue;
      const lower = relPath.toLowerCase();
      if (lower.endsWith('.css')) {
        combinedCssSources.push(buf.toString('utf8'));
      } else if (/(?:^|\/)(?:handoff|readme|design|spec)\.md$/i.test(lower)) {
        handoffMarkdown += `${handoffMarkdown ? '\n\n' : ''}${buf.toString('utf8')}`;
      }
    }

    // Step 2c: Prefer native Claude Design `canvas.json` (pages + artboards + annotations)
    const canvasJsonHit = findBundleJsonFile(bundleFiles, 'canvas.json');
    const canvasDoc =
      canvasJsonHit?.data &&
      typeof canvasJsonHit.data === 'object' &&
      !Array.isArray(canvasJsonHit.data)
        ? (canvasJsonHit.data as ClaudeNativeCanvasJson)
        : null;

    if (canvasDoc?.boards && !canvasDoc.artboards && !Array.isArray(canvasDoc.boards)) {
      const table = canvasDoc.boards;
      const ids = [...new Set([...(Array.isArray(canvasDoc.order)?canvasDoc.order:[]),...Object.keys(table)])];
      const native = ids.filter(k=>typeof k==='string' && Object.hasOwn(table,k) && /\.dc\.html$/i.test(k))
        .map(file=>({...table[file]!,file}));
      if(native.length) canvasDoc.artboards=native;
    }
    if (canvasDoc && Array.isArray(canvasDoc.artboards) && canvasDoc.artboards.length > 0) {
      const prefix = canvasJsonHit!.prefix;
      const claudePageNameById = new Map<string, string>();
      if (Array.isArray(canvasDoc.pages)) {
        for (let i = 0; i < canvasDoc.pages.length; i += 1) {
          const p = canvasDoc.pages[i];
          if (!p || typeof p.id !== 'string' || !p.id.trim()) continue;
          const rawId = p.id.trim();
          const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : rawId;
          claudePageNameById.set(rawId, name);
          declaredPages.push({ id: slugifyPageId(rawId), name, order: i });
        }
      }

      const bundleLookup = new Map<string, Buffer>();
      for (const [k, v] of bundleFiles.entries()) {
        bundleLookup.set(k, v);
        if (prefix && k.startsWith(prefix)) {
          bundleLookup.set(k.slice(prefix.length), v);
        }
      }

      // Track candidates per Claude page so sticky annotations can attach to nearest artboard
      const candidatesByRawPage = new Map<string, ExtractedBoardCandidate[]>();

      for (const ab of canvasDoc.artboards) {
        if (!ab || typeof ab.file !== 'string' || !ab.file.trim()) continue;
        const cleanFile = ab.file.replace(/^\.\//, '').trim();
        const fileBuf =
          bundleLookup.get(`${prefix}${cleanFile}`) ??
          bundleLookup.get(cleanFile);
        if (!fileBuf) {
          warnings.push(`canvas.json references missing artboard file: ${ab.file}`);
          continue;
        }
        const rawHtml = fileBuf.toString('utf8');
        combinedCssSources.push(rawHtml);
        combinedTweakSources.push(rawHtml);

        const rewritten = rewriteBundleAssetRefs(rawHtml, assetMatchers);
        const { html: withoutStickies, notes: inlineStickies } = extractAndStripStickyNotes(rewritten);
        const sync = parseRoundTripSyncMarkers(withoutStickies);
        const baseKey = slugify(cleanFile.replace(/\.(?:dc\.)?(html?|htm)$/i, ''), 'claude-board');
        const w = typeof ab.w === 'number' && ab.w > 0 ? Math.round(ab.w) : 1440;
        const h = typeof ab.h === 'number' && ab.h > 0 ? Math.round(ab.h) : 900;
        const x = typeof ab.x === 'number' && Number.isFinite(ab.x) ? Math.round(ab.x) : undefined;
        const y = typeof ab.y === 'number' && Number.isFinite(ab.y) ? Math.round(ab.y) : undefined;
        const rawPageId = typeof ab.page === 'string' && ab.page.trim() ? ab.page.trim() : undefined;
        const pageName = rawPageId ? (claudePageNameById.get(rawPageId) ?? rawPageId) : undefined;
        const label =
          (typeof ab.title === 'string' && ab.title.trim()) ||
          basename(cleanFile).replace(/\.(?:dc\.)?(html?|htm)$/i, '');

        const cand: ExtractedBoardCandidate = {
          nativePath:posix.normalize(cleanFile),
          frameChrome: 'none',
          tags: ['source-layout'],
          sourceKey: sync.syncBoardId ?? baseKey,
          label,
          html: withoutStickies,
          platform: inferPlatformFromSizeAndHtml(w, h, withoutStickies, undefined, cleanFile),
          w,
          h,
          x,
          y,
          hasExplicitCoords: typeof x === 'number' && typeof y === 'number',
          ...(rawPageId ? { pageId: slugifyPageId(rawPageId), pageName } : {}),
          syncId: sync.syncId,
          syncBoardId: sync.syncBoardId,
          stickyNotes: inlineStickies,
        };
        candidates.push(cand);
        if (rawPageId && typeof ab.w === 'number' && ab.w > 0) {
          const list = candidatesByRawPage.get(rawPageId) ?? [];
          list.push(cand);
          candidatesByRawPage.set(rawPageId, list);
        }
      }

      const headings = new Map<string, CanvasSection[]>();
      const prior = existsSync(getDesignDir(workspaceRoot)) ? readManifest(workspaceRoot) : undefined;
      const previous = prior ? readLocalImportMap(workspaceRoot).imports[sourceKeyHash] : undefined;
      const legacyIds = new Set(previous?.headingKeys ? [] : (previous?.headingIds ?? []));
      const counts = new Map<string, number>();
      const fingerprint = (s: CanvasSection) =>
        shortHash(JSON.stringify([s.title, s.x, s.y, s.w, s.h, s.color]));
      // Process Claude canvas.json annotations (title1 -> CanvasSection; notes -> CommentThread on nearest artboard)
      if (Array.isArray(canvasDoc.annotations)) {
        for (let i = 0; i < canvasDoc.annotations.length; i += 1) {
          const ann = canvasDoc.annotations[i];
          const text = typeof ann?.text === 'string' ? ann.text.trim() : '';
          if (!ann || !text) continue;
          const rawPage = typeof ann.page === 'string' ? ann.page.trim() : '';
          if (ann.kind === 'title1') {
            const baseId = slugify(ann.id ?? `claude-sec-${i + 1}`, `claude-sec-${i + 1}`);
            const rawKey = JSON.stringify([rawPage, ann.id ?? baseId]);
            const index = counts.get(rawKey) ?? 0;
            counts.set(rawKey, index + 1);
            const key = shortHash(JSON.stringify([rawKey, index]));
            const known = previous?.headingKeys?.[key];
            let secId = known ?? baseId;
            let attempt = 0;
            // Reuse headings from this source. Never overwrite a local section
            // merely because it happens to have the same slug.
            while (
              Object.hasOwn(incomingSections, secId) ||
              (prior?.sections &&
                Object.hasOwn(prior.sections, secId) &&
                secId !== known &&
                !legacyIds.has(secId) &&
                !(
                  previous &&
                  !previous.headingIds &&
                  prior.sections[secId]?.title === text &&
                  prior.sections[secId]?.x === ann.x &&
                  prior.sections[secId]?.y === ann.y
                ))
            ) {
              secId = baseId + '-' + shortHash(JSON.stringify([sourceKeyHash, key, attempt++])).slice(0, 8);
            }
            incomingSections[secId] = {
              id: secId,
              title: text,
              x: typeof ann.x === 'number' ? Math.round(ann.x) : 0,
              y: typeof ann.y === 'number' ? Math.round(ann.y) : 0,
              w: Math.round(ann.maxW ?? ann.w ?? 480),
              h: 80,
              color: '#D97757',
            };
            headingKeys[key] = secId;
            const local = prior?.sections?.[secId];
            const original = previous?.headingHashes?.[secId];
            if (local && original && fingerprint(local) !== original) {
              // Compare to the last managed value again next time. A second
              // sync must not silently reclaim a manually edited heading.
              headingHashes[secId] = original;
              incomingSections[secId] = local;
            } else headingHashes[secId] = fingerprint(incomingSections[secId]!);
            if (
              rawPage &&
              Number.isFinite(ann.x) &&
              Number.isFinite(ann.y) &&
              Number.isFinite(ann.maxW ?? ann.w) &&
              incomingSections[secId]!.w > 0
            ) {
              const row = headings.get(rawPage) ?? [];
              row.push(incomingSections[secId]!);
              headings.set(rawPage, row);
            }
            preSectionsCreated.add(text);
          } else if (importStickiesFlag) {
            const pageBoards = (rawPage ? candidatesByRawPage.get(rawPage) : undefined) ?? candidates;
            if (pageBoards.length > 0) {
              const ax = typeof ann.x === 'number' ? ann.x : 0;
              const ay = typeof ann.y === 'number' ? ann.y : 0;
              let nearest = pageBoards[0]!;
              let bestDist = Infinity;
              for (const b of pageBoards) {
                const cx = (b.x ?? 0) + b.w / 2;
                const cy = (b.y ?? 0) + b.h / 2;
                const dist = Math.hypot(ax - cx, ay - cy);
                if (dist < bestDist) {
                  bestDist = dist;
                  nearest = b;
                }
              }
              nearest.stickyNotes.push({ text, relX: 0.92, relY: 0.08 });
            }
          }
        }
      }

      for (const [page, group] of candidatesByRawPage) {
        const titles = headings.get(page);
        if (titles) for (const c of group) c.inferredSection = inferSection(c, titles);
      }
      diagnostics.push({
        level: 'info',
        code: 'IMPORT_CLAUDE_CANVAS_JSON',
        message: `Parsed Claude Design canvas.json (${declaredPages.length} pages, ${candidates.length} artboards).`,
      });
    } else {
      // Check for AGY exported `manifest.json` with pages/boards metadata
      const agyManifestHit = findBundleJsonFile(bundleFiles, 'manifest.json');
      const agyManifestDoc =
        agyManifestHit?.data &&
        typeof agyManifestHit.data === 'object' &&
        !Array.isArray(agyManifestHit.data)
          ? (agyManifestHit.data as AgyExportManifestJson)
          : null;
      const manifestBoardMetaByFile = new Map<
        string,
        NonNullable<AgyExportManifestJson['boards']>[number]
      >();
      if (agyManifestDoc) {
        if (Array.isArray(agyManifestDoc.pages)) {
          for (let i = 0; i < agyManifestDoc.pages.length; i += 1) {
            const p = agyManifestDoc.pages[i];
            if (!p || typeof p.id !== 'string' || !p.id.trim()) continue;
            declaredPages.push({
              id: slugifyPageId(p.id),
              name: (typeof p.name === 'string' && p.name.trim()) || p.id.trim(),
              order: typeof p.order === 'number' ? p.order : i,
            });
          }
        }
        if (Array.isArray(agyManifestDoc.boards)) {
          const mPrefix = agyManifestHit!.prefix;
          for (const b of agyManifestDoc.boards) {
            if (!b || typeof b.file !== 'string') continue;
            const norm = b.file.replace(/^\.\//, '');
            manifestBoardMetaByFile.set(`${mPrefix}${norm}`, b);
            manifestBoardMetaByFile.set(norm, b);
          }
        }
      }

      // Step 2d: Collect HTML boards (rewrite local asset refs, unpack __bundler if nested, infer page from subdir)
      const htmlEntries = Array.from(bundleFiles.entries()).filter(
        ([k]) => /\.html?$/i.test(k) && !/(?:^|\/)_runtime\//i.test(k),
      );
      const hasSubdirBoards = htmlEntries.some(([k]) => k.includes('/'));
      for (const [relPath, buf] of htmlEntries) {
        // Skip wrapper index.html if dedicated board subdirectories exist and index.html has no artboard markers
        const rawInitial = buf.toString('utf8');
        if (
          hasSubdirBoards &&
          relPath.toLowerCase() === 'index.html' &&
          !/<deck-stage\b|<design-canvas\b|data-artboard|data-screen-label|<iframe\b[^>]*srcdoc|__bundler\/template/i.test(
            rawInitial,
          )
        ) {
          continue;
        }
        const unpackedInner = unpackClaudeBundlerHtml(rawInitial, { workspaceRoot, dryRun });
        const raw = unpackedInner.isBundler ? unpackedInner.html : rawInitial;
        if (unpackedInner.isBundler) {
          diagnostics.push(...unpackedInner.diagnostics);
          for (const a of unpackedInner.extractedAssets) {
            if (a.deduplicated) assetsDeduplicated += 1;
            else assetsIngested += 1;
          }
        }
        combinedCssSources.push(raw);
        combinedTweakSources.push(raw);

        const rewritten = rewriteBundleAssetRefs(raw, assetMatchers);
        const extracted = extractBoardsFromClaudeHtml(rewritten, basename(relPath));
        declaredPages.push(...extracted.pages);
        const manifestMeta = manifestBoardMetaByFile.get(relPath);
        const subdirPageName = inferPageNameFromRelPath(relPath);

        for (const b of extracted.boards) {
          if (manifestMeta) {
            if (manifestMeta.pageId && !b.pageId) b.pageId = slugifyPageId(manifestMeta.pageId);
            if (manifestMeta.pageName && !b.pageName) b.pageName = manifestMeta.pageName;
            if (typeof manifestMeta.x === 'number' && b.x === undefined) b.x = manifestMeta.x;
            if (typeof manifestMeta.y === 'number' && b.y === undefined) b.y = manifestMeta.y;
            if (typeof manifestMeta.x === 'number' && typeof manifestMeta.y === 'number') {
              b.hasExplicitCoords = true;
            }
            if (typeof manifestMeta.w === 'number' && manifestMeta.w > 0) b.w = manifestMeta.w;
            if (typeof manifestMeta.h === 'number' && manifestMeta.h > 0) b.h = manifestMeta.h;
            if (manifestMeta.syncId && !b.syncId) b.syncId = manifestMeta.syncId;
            if (manifestMeta.id && !b.syncBoardId) b.syncBoardId = manifestMeta.id;
          }
          if (!b.pageId && !b.pageName && subdirPageName) {
            b.pageName = subdirPageName;
          }
          candidates.push(b);
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Shape 3: Static PNG / JPEG / WebP Visual Reference Boards
  // --------------------------------------------------------------------------
  if (detectedMode === 'images') {
    if (sourceExt === '.pdf') {
      throw makeCodedError(
        'ERR_PDF_RASTERIZER_UNAVAILABLE',
        'PDF rasterization requires PNG exports from Claude Design or a local PDF-to-PNG tool.',
      );
    }

    const imageFiles: Array<{ name: string; relPath: string; buf: Buffer; ext: string }> = [];
    if (st.isDirectory()) {
      for (const [relPath, buf] of collectDirectoryFiles(absSource).entries()) {
        const ext = extname(relPath).toLowerCase();
        if (isImageExt(ext)) {
          imageFiles.push({ name: basename(relPath), relPath, buf, ext });
        }
      }
    } else {
      imageFiles.push({
        name: sourceLabel,
        relPath: sourceLabel,
        buf: readFileSync(absSource),
        ext: sourceExt || '.png',
      });
    }

    for (const img of imageFiles) {
      const rawDims = parseImageDimensions(img.buf, img.ext);
      const { w, h, platform } = detectLogicalImageBoardDimensions(img.name, rawDims);
      let relAssetPath = `assets/blobs/${sha256Hex(img.buf).slice(0, 16)}${img.ext}`;
      if (!dryRun) {
        const res = registerAssetBlob(workspaceRoot, {
          buffer: img.buf,
          ext: img.ext,
          kind: 'image',
          origin: 'user-upload',
          label: img.name,
          ...(rawDims ? { dimensions: rawDims } : {}),
        });
        relAssetPath = res.record.relPath;
        if (res.deduplicated) assetsDeduplicated += 1;
        else assetsIngested += 1;
      } else {
        assetsIngested += 1;
      }

      const baseName = img.name.replace(/@2x/i, '').replace(/\.[^.]+$/, '');
      const slug = slugify(baseName, 'claude-ref');
      const refHtml =
        `<figure data-ue-id="ref-frame" data-claude-ref="true" data-screen-label="${escapeHtmlText(baseName)}" ` +
        `style="margin:0;width:100%;height:100%;background:#111112;display:flex;align-items:center;justify-content:center;">\n` +
        `  <img data-ue-id="ref-img" src="../${relAssetPath}" alt="${escapeHtmlText(baseName)}" ` +
        `style="display:block;width:100%;height:100%;object-fit:contain;" />\n` +
        `</figure>\n`;

      const subdirPageName = st.isDirectory() ? inferPageNameFromRelPath(img.relPath) : undefined;
      candidates.push({
        sourceKey: `${slug}-ref`,
        label: `${baseName} (Ref)`,
        html: refHtml,
        platform,
        w,
        h,
        ...(subdirPageName ? { pageName: subdirPageName } : {}),
        stickyNotes: [],
        isVisualReference: true,
        tags: ['claude-import-ref', 'visual-reference'],
      });
    }
  }

  if (candidates.length === 0) {
    throw makeCodedError('ERR_NO_BOARDS_DETECTED', `No importable boards found in ${opts.sourcePath}.`);
  }

  // --------------------------------------------------------------------------
  // Token & Tweaks Extraction
  // --------------------------------------------------------------------------
  const extractedTokens = extractTokensFlag
    ? extractClaudeRootTokens(combinedCssSources.join('\n'))
    : { light: {}, dark: {}, dtcg: {}, count: 0 };

  const extractedTweaks = extractTweaksFlag
    ? extractClaudeEditModeTweaks(combinedTweakSources.join('\n'), extractedTokens.light)
    : [];

  // Read existing workspace state WITHOUT mutating disk during dryRun
  const hasExistingDesign = existsSync(getDesignDir(workspaceRoot));
  const initialManifest: CanvasManifest | null = hasExistingDesign
    ? readManifest(workspaceRoot)
    : null;
  const localImportMap = hasExistingDesign
    ? readLocalImportMap(workspaceRoot)
    : { schemaVersion: 1 as const, imports: {} };
  const syncLedger = hasExistingDesign ? readClaudeSyncLedger(workspaceRoot) : {};
  const priorSourceEntries = localImportMap.imports[sourceKeyHash]?.boards ?? {};
  const inferredSections: Record<string,string|null> = { ...localImportMap.imports[sourceKeyHash]?.inferredSections };
  const sectionUpdates = new Map<string,string|undefined>();

  if (!dryRun) {
    ensureDesignWorkspace(workspaceRoot);
    if (extractTokensFlag && extractedTokens.count > 0) {
      mergeExtractedTokensIntoWorkspace(workspaceRoot, extractedTokens);
    }
    if (extractTweaksFlag && extractedTweaks.length > 0) {
      mergeExtractedTweaksIntoWorkspace(workspaceRoot, extractedTweaks);
    }
    if (handoffMarkdown.trim()) {
      mergeDelimitedDesignMd(workspaceRoot, slugify(sourceLabel, 'claude'), handoffMarkdown);
    }
  }

  // --------------------------------------------------------------------------
  // Page Synchronization (explicit override > declared pages > inferred pages)
  // --------------------------------------------------------------------------
  const desiredPages: CanvasPage[] = [];
  const seenDesiredPageKey = new Set<string>();
  const pushDesiredPage = (idRaw: string | undefined, nameRaw: string | undefined): void => {
    const cleanName = nameRaw?.trim() || idRaw?.trim() || '';
    if (!cleanName) return;
    const cleanId = idRaw?.trim() ? slugifyPageId(idRaw) : slugifyPageId(cleanName);
    const dedupKey = `${cleanId}::${cleanName.toLowerCase()}`;
    if (seenDesiredPageKey.has(cleanId) || seenDesiredPageKey.has(dedupKey)) return;
    seenDesiredPageKey.add(cleanId);
    seenDesiredPageKey.add(dedupKey);
    desiredPages.push({ id: cleanId, name: cleanName, order: desiredPages.length });
  };

  if (explicitPageIdOpt || explicitPageNameOpt) {
    pushDesiredPage(explicitPageIdOpt, explicitPageNameOpt ?? explicitPageIdOpt);
  } else if (preservePages) {
    for (const dp of declaredPages) {
      pushDesiredPage(dp.id, dp.name);
    }
    for (const c of candidates) {
      if (c.pageId || c.pageName) {
        pushDesiredPage(c.pageId, c.pageName ?? c.pageId);
      }
    }
  }

  const pageSync = syncImportedPages(
    workspaceRoot,
    initialManifest,
    desiredPages,
    incomingSections,
    dryRun,
  );
  let workingManifest: CanvasManifest | null = !dryRun
    ? (pageSync.manifestAfterSync ?? readManifest(workspaceRoot))
    : initialManifest;

  const resolveCandidatePage = (
    candidate: ExtractedBoardCandidate,
  ): { pageId?: string; pageName?: string } => {
    if (explicitPageIdOpt || explicitPageNameOpt) {
      const pid =
        (explicitPageIdOpt ? pageSync.pageIdByRawId.get(explicitPageIdOpt) : undefined) ??
        (explicitPageNameOpt
          ? pageSync.pageIdByNameLower.get(explicitPageNameOpt.toLowerCase())
          : undefined) ??
        (explicitPageIdOpt ? slugifyPageId(explicitPageIdOpt) : slugifyPageId(explicitPageNameOpt!));
      return {
        pageId: pid,
        pageName: pageSync.pageNameById.get(pid) ?? explicitPageNameOpt ?? pid,
      };
    }
    if (!preservePages) return {};
    if (candidate.pageId) {
      const pid =
        pageSync.pageIdByRawId.get(candidate.pageId) ??
        pageSync.pageIdByRawId.get(slugifyPageId(candidate.pageId)) ??
        slugifyPageId(candidate.pageId);
      return {
        pageId: pid,
        pageName: pageSync.pageNameById.get(pid) ?? candidate.pageName ?? pid,
      };
    }
    if (candidate.pageName) {
      const pid =
        pageSync.pageIdByNameLower.get(candidate.pageName.toLowerCase()) ??
        slugifyPageId(candidate.pageName);
      return {
        pageId: pid,
        pageName: pageSync.pageNameById.get(pid) ?? candidate.pageName,
      };
    }
    return {};
  };

  // Track board IDs and per-page horizontal cursor for clean +80px auto-layout
  const activeIds = new Set<string>(Object.keys(workingManifest?.boards ?? {}));
  const defaultPageKey = workingManifest?.pages?.[0]?.id ?? 'page-1';
  const nextAutoXByPage = new Map<string, number>();
  if (workingManifest) {
    for (const b of Object.values(workingManifest.boards)) {
      const pKey = b.pageId ?? defaultPageKey;
      const prev = nextAutoXByPage.get(pKey) ?? 0;
      nextAutoXByPage.set(pKey, Math.max(prev, b.x + b.w + 80));
    }
  }
  const getNextAutoX = (pKey: string): number => nextAutoXByPage.get(pKey) ?? 0;
  const bumpNextAutoX = (pKey: string, rightEdge: number): void => {
    nextAutoXByPage.set(pKey, Math.max(getNextAutoX(pKey), rightEdge + 80));
  };

  const boardResults: ClaudeImportBoardResult[] = [];
  const sectionsCreated = new Set<string>(preSectionsCreated);
  const allCommentOps: Array<{ type: 'comment.upsert'; thread: CommentThread }> = [];
  let commentsImported = 0;
  const updatedLedgerEntries: Record<string, ClaudeSyncLedgerEntry> = { ...priorSourceEntries };
  let latestRev = workingManifest?.rev ?? 0;

  const links={mapped:0,unresolved:0,unsupportedScripts:0};
  const targets=new Map<string,string>(), reserved=new Set<string>();
  const nativeSources=new Map<string,string>();
  for(const c of candidates){
    if(!c.nativePath)continue;
    if(reserved.has(slugify(c.sourceKey)))c.sourceKey=slugify(c.sourceKey)+'-'+shortHash(c.nativePath).slice(0,8);
    reserved.add(slugify(c.sourceKey));
    const previous=findMatchedExistingBoard(initialManifest,c,priorSourceEntries,syncLedger);
    targets.set(c.nativePath,previous?.board.id??slugify(c.sourceKey));
  }
  for (const candidate of candidates) {
    const sanitized = sanitizeClaudeHtmlForAgy(candidate.html, {
      preserveFontStack: !!candidate.nativePath,
      workspaceRoot,
      dryRun,
      fetchRemoteAssets,
    });
    diagnostics.push(...sanitized.diagnostics);
    remotePlaceholdersInserted += sanitized.remotePlaceholdersInserted;
    for (const a of sanitized.extractedAssets) {
      if (a.deduplicated) assetsDeduplicated += 1;
      else assetsIngested += 1;
    }

    if(sanitized.diagnostics.some(d=>d.code==='IMPORT_STRIP_DC_SCRIPT_DYNAMIC'))links.unsupportedScripts++;
    const cleanHtml = candidate.nativePath?rewriteBoardLinks(sanitized.html,candidate.nativePath,targets,links):sanitized.html;
    if(candidate.nativePath)nativeSources.set(candidate.nativePath,sanitized.html);
    const incomingHash = shortHash(cleanHtml);
    const boardWarnings = sanitized.diagnostics
      .filter((d) => d.level === 'warning' || d.level === 'error')
      .map((d) => `${d.code}: ${d.message}`);
    warnings.push(...boardWarnings);

    const { pageId: resolvedPageId, pageName: resolvedPageName } = resolveCandidatePage(candidate);
    const layoutPageKey = resolvedPageId ?? defaultPageKey;

    const matched = findMatchedExistingBoard(
      workingManifest,
      candidate,
      priorSourceEntries,
      syncLedger,
    );

    let action: ClaudeImportBoardResult['action'] = 'created';
    let targetBoardId = slugify(candidate.sourceKey);
    let branchedFromId: string | undefined;
    let finalX = candidate.x ?? getNextAutoX(layoutPageKey);
    let finalY = candidate.y ?? 0;

    if (matched) {
      const existing = matched.board;
      const isFrozen = existing.status === 'approved' || existing.status === 'implemented';
      if (candidate.nativePath) {
        candidate.tags = [...new Set([...(existing.tags ?? []), 'source-layout'])];
        candidate.frameChrome = existing.frameChrome ?? candidate.frameChrome;
      }
      const needsMetaUpdate =
        Boolean(candidate.nativePath && !isFrozen && !existing.tags?.includes('source-layout')) ||
        Boolean(resolvedPageId && existing.pageId !== resolvedPageId) ||
        Boolean(candidate.label && candidate.label !== existing.label) ||
        Boolean(
          candidate.hasExplicitCoords &&
            (existing.x !== candidate.x || existing.y !== candidate.y),
        );

      if (existing.contentHash === incomingHash && !needsMetaUpdate) {
        action = 'skipped';
        targetBoardId = existing.id;
        finalX = existing.x;
        finalY = existing.y;
      } else if (isFrozen && preserveApproved) {
        action = 'branched';
        branchedFromId = existing.id;
        targetBoardId = computeNextBranchId(activeIds, existing.id);
        activeIds.add(targetBoardId);
        finalX = Math.max(getNextAutoX(layoutPageKey), existing.x + existing.w + 80);
        finalY = existing.y;

        if (!dryRun) {
          await branchBoard(workspaceRoot, existing.id, {
            newId: targetBoardId,
            label: `${existing.label} (Claude Import)`,
            x: finalX,
            y: finalY,
          });
          const up = upsertBoard(workspaceRoot, {
            id: targetBoardId,
            label: `${existing.label} (Claude Import)`,
            platform: candidate.platform,
            html: cleanHtml,
            x: finalX,
            y: finalY,
            w: candidate.w,
            h: candidate.h,
            ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
            ...(candidate.frameChrome ? {frameChrome:candidate.frameChrome} : {}),
            ...(candidate.tags ? { tags: candidate.tags } : {}),
            allowOverlap: true,
          });
          workingManifest = up.manifest;
          latestRev = up.manifest.rev;
          compileBoard(workspaceRoot, targetBoardId, { bypassCache: true });
          updatedLedgerEntries[candidate.sourceKey] = {
            syncId: candidate.syncId ?? up.board.uid ?? targetBoardId,
            boardId: targetBoardId,
            sha256: sha256Hex(cleanHtml),
            importedAt: new Date().toISOString(),
            sourceKey: candidate.sourceKey,
            lastImportedContentHash: up.board.contentHash,
          };
        }
        bumpNextAutoX(layoutPageKey, finalX + candidate.w);
      } else if (
        matched.lastImportedHash &&
        existing.contentHash !== matched.lastImportedHash &&
        !overwriteModifiedDrafts
      ) {
        action = 'branched';
        branchedFromId = existing.id;
        targetBoardId = computeNextBranchId(activeIds, existing.id);
        activeIds.add(targetBoardId);
        finalX = Math.max(getNextAutoX(layoutPageKey), existing.x + existing.w + 80);
        finalY = existing.y;

        if (!dryRun) {
          await branchBoard(workspaceRoot, existing.id, {
            newId: targetBoardId,
            label: `${existing.label} (Claude Import)`,
            x: finalX,
            y: finalY,
          });
          const up = upsertBoard(workspaceRoot, {
            id: targetBoardId,
            label: `${existing.label} (Claude Import)`,
            platform: candidate.platform,
            html: cleanHtml,
            x: finalX,
            y: finalY,
            w: candidate.w,
            h: candidate.h,
            ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
            ...(candidate.frameChrome ? {frameChrome:candidate.frameChrome} : {}),
            ...(candidate.tags ? { tags: candidate.tags } : {}),
            allowOverlap: true,
          });
          workingManifest = up.manifest;
          latestRev = up.manifest.rev;
          compileBoard(workspaceRoot, targetBoardId, { bypassCache: true });
          updatedLedgerEntries[candidate.sourceKey] = {
            syncId: candidate.syncId ?? up.board.uid ?? targetBoardId,
            boardId: targetBoardId,
            sha256: sha256Hex(cleanHtml),
            importedAt: new Date().toISOString(),
            sourceKey: candidate.sourceKey,
            lastImportedContentHash: up.board.contentHash,
          };
        }
        bumpNextAutoX(layoutPageKey, finalX + candidate.w);
      } else {
        // Safe in-place update on mutable draft
        action = 'updated';
        targetBoardId = existing.id;
        finalX = candidate.hasExplicitCoords ? candidate.x! : existing.x;
        finalY = candidate.hasExplicitCoords ? candidate.y! : existing.y;

        if (!dryRun) {
          const up = upsertBoard(workspaceRoot, {
            id: targetBoardId,
            label: candidate.label || existing.label,
            platform: candidate.platform,
            html: cleanHtml,
            ...(candidate.hasExplicitCoords ? { x: finalX, y: finalY, allowOverlap: true } : {}),
            w: candidate.w,
            h: candidate.h,
            ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
            ...(candidate.frameChrome ? {frameChrome:candidate.frameChrome} : {}),
            ...(candidate.tags ? { tags: candidate.tags } : {}),
            ...(isFrozen && !preserveApproved ? { forceReopen: true } : {}),
          });
          workingManifest = up.manifest;
          latestRev = up.manifest.rev;
          compileBoard(workspaceRoot, targetBoardId, { bypassCache: true });
          updatedLedgerEntries[candidate.sourceKey] = {
            syncId: candidate.syncId ?? up.board.uid ?? targetBoardId,
            boardId: targetBoardId,
            sha256: sha256Hex(cleanHtml),
            importedAt: new Date().toISOString(),
            sourceKey: candidate.sourceKey,
            lastImportedContentHash: up.board.contentHash,
          };
        }
      }
    } else {
      // Brand new board
      action = 'created';
      while (activeIds.has(targetBoardId)) {
        targetBoardId = `${targetBoardId}-${shortHash(`${targetBoardId}:${activeIds.size}`).slice(0, 4)}`;
      }
      activeIds.add(targetBoardId);
      finalX = candidate.x ?? getNextAutoX(layoutPageKey);
      finalY = candidate.y ?? 0;

      if (!dryRun) {
        const up = upsertBoard(workspaceRoot, {
          id: targetBoardId,
          label: candidate.label,
          platform: candidate.platform,
          html: cleanHtml,
          x: finalX,
          y: finalY,
          w: candidate.w,
          h: candidate.h,
          ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
          ...(candidate.frameChrome ? { frameChrome: candidate.frameChrome } : {}),
          ...(candidate.tags ? { tags: candidate.tags } : {}),
          ...(candidate.hasExplicitCoords ? { allowOverlap: true } : {}),
        });
        workingManifest = up.manifest;
        latestRev = up.manifest.rev;
        compileBoard(workspaceRoot, targetBoardId, { bypassCache: true });
        updatedLedgerEntries[candidate.sourceKey] = {
          syncId: candidate.syncId ?? up.board.uid ?? targetBoardId,
          boardId: targetBoardId,
          sha256: sha256Hex(cleanHtml),
          importedAt: new Date().toISOString(),
          sourceKey: candidate.sourceKey,
          lastImportedContentHash: up.board.contentHash,
        };
      }
      bumpNextAutoX(layoutPageKey, finalX + candidate.w);
    }

    if (opts.sectionTitle || candidate.sectionTitle) {
      sectionsCreated.add(opts.sectionTitle ?? candidate.sectionTitle!);
    }

    // Queue sticky notes as CommentThread pins
    if (importStickiesFlag && candidate.stickyNotes.length > 0) {
      const nowIso = new Date().toISOString();
      for (let idx = 0; idx < candidate.stickyNotes.length; idx += 1) {
        const note = candidate.stickyNotes[idx]!;
        const thread: CommentThread = {
          id: `cmt-claude-${shortHash(`${targetBoardId}:${idx}:${note.text}`).slice(0, 8)}`,
          anchor: {
            boardId: targetBoardId,
            screenLabel: candidate.label,
            ueId: `root-${targetBoardId}`,
            astPath: 'div[0]',
            fingerprint: {
              tag: 'div',
              textHash: shortHash(note.text),
              relRect: [note.relX, note.relY, 0.15, 0.08],
            },
          },
          relX: note.relX,
          relY: note.relY,
          text: note.text,
          resolved: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          replies: [],
        };
        allCommentOps.push({ type: 'comment.upsert' as const, thread });
      }
      commentsImported += candidate.stickyNotes.length;
    }

    // Repair missing metadata on legacy imports without rewriting the
    // board source. A local reassignment (including ungrouping) wins.
    if (candidate.nativePath) {
      const board = workingManifest?.boards[targetBoardId];
      const wasManaged = Object.hasOwn(inferredSections, targetBoardId);
      const priorId = wasManaged ? (inferredSections[targetBoardId] ?? undefined) : undefined;
      if (
        action === 'created' ||
        (board &&
          !board.locked &&
          board.status === 'draft' &&
          board.sectionId === priorId &&
          (wasManaged || priorSourceEntries[candidate.sourceKey]?.boardId === board.id))
      ) {
        const nextId = candidate.inferredSection;
        if (board && board.sectionId !== nextId) sectionUpdates.set(board.id, nextId);
        inferredSections[targetBoardId] = nextId ?? null;
      }
    }
    boardResults.push({
      sourceKey: candidate.sourceKey,
      boardId: targetBoardId,
      label: candidate.label,
      action,
      ...(branchedFromId ? { branchedFromId } : {}),
      ...(resolvedPageId ? { pageId: resolvedPageId } : {}),
      ...(resolvedPageName ? { pageName: resolvedPageName } : {}),
      platform: candidate.platform,
      w: candidate.w,
      h: candidate.h,
      x: finalX,
      y: finalY,
      isVisualReference: Boolean(candidate.isVisualReference),
      warnings: boardWarnings,
    });
  }

  if (!dryRun && sectionUpdates.size) {
    const live = readManifest(workspaceRoot);
    const touchedBoardIds: string[] = [];
    for (const [id, sectionId] of sectionUpdates) {
      const board = live.boards[id],
        previous = workingManifest?.boards[id];
      if (
        !board ||
        !previous ||
        board.uid !== previous.uid ||
        board.sectionId !== previous.sectionId ||
        board.status !== 'draft' ||
        board.locked ||
        (sectionId && !Object.hasOwn(live.sections, sectionId))
      )
        continue;
      if (sectionId) board.sectionId = sectionId;
      else delete board.sectionId;
      touchedBoardIds.push(id);
    }
    if (touchedBoardIds.length) {
      live.rev += 1;
      writeManifestBack(workspaceRoot, live, { touchedBoardIds, projectDirty: false });
      workingManifest = live;
      latestRev = live.rev;
    }
  }

  // Resolve the actual destination after conflict branches and ID allocations.
  const nativeBoards=candidates.flatMap((c,i)=>c.nativePath?[{key:c.sourceKey,path:c.nativePath,id:boardResults[i]!.boardId}]:[]);
  for(const b of nativeBoards)targets.set(b.path,b.id);
  if(!dryRun&&nativeBoards.length){
    for(const b of nativeBoards){
      const entry=workingManifest?.boards[b.id];
      if(!entry || entry.status==='approved'||entry.status==='implemented')continue;
      const markup=rewriteBoardLinks(nativeSources.get(b.path)!,b.path,targets,{mapped:0,unresolved:0,unsupportedScripts:0});
      const ledger=updatedLedgerEntries[b.key];
      if(ledger && entry.contentHash===ledger.lastImportedContentHash && entry.contentHash!==shortHash(markup)){
        const up=upsertBoard(workspaceRoot,{id:b.id,html:markup,allowOverlap:true});
        workingManifest=up.manifest;
        latestRev=up.manifest.rev;
        ledger.lastImportedContentHash=up.board.contentHash;
        ledger.sha256=sha256Hex(markup);
      }
    }
    for(const b of nativeBoards){
      const view=compileStandaloneBoardPreviewHtml(workspaceRoot,b.id,{pluginRoot:pluginDirectory});
      atomicWriteFile(join(getDesignDir(workspaceRoot),view.previewRelPath),view.html);
    }
  }
  if(links.unresolved)warnings.push(String(links.unresolved)+' internal links have no matching destination in this import.');
  // Apply batched sticky-note comments once
  if (!dryRun && allCommentOps.length > 0) {
    const res = applyOps(workspaceRoot, allCommentOps);
    latestRev = res.rev;
  }

  // Persist local import map (gitignored .design/.local/claude-import-map.json)
  if (!dryRun) {
    localImportMap.imports[sourceKeyHash] = {
      sourceLabel,
      lastImportedAt: new Date().toISOString(),
      boards: updatedLedgerEntries,
      inferredSections,
      headingIds:Object.keys(incomingSections),
      headingKeys,
      headingHashes,
    };
    atomicWriteJson(getLocalImportMapPath(workspaceRoot), localImportMap);
  }

  return {
    ok: true,
    dryRun,
    detectedMode,
    rev: latestRev,
    boards: boardResults,
    links,
    pagesSynced: pageSync.pagesSynced,
    sectionsCreated: Array.from(sectionsCreated),
    tokensExtracted: extractedTokens.count,
    tweaksExtracted: extractedTweaks.length,
    commentsImported,
    assetsIngested,
    assetsDeduplicated,
    remotePlaceholdersInserted,
    diagnostics,
    warnings,
  };
}
