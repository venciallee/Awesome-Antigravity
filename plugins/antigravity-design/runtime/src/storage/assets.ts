import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import type {
  AssetKind,
  AssetManifest,
  AssetOrigin,
  AssetRecord,
  AssetStorageTier,
  ReleaseManifest,
} from '../types.ts';
import {
  atomicWriteFile,
  atomicWriteJson,
  ensureDesignWorkspace,
  getDesignDir,
  inferMimeType,
  resolveDesignPath,
  sha256Hex,
} from './workspace.ts';

const GIT_BLOB_MAX_BYTES = 256 * 1024; // <= 256 KiB committed directly in Git
const LFS_BLOB_MAX_BYTES = 10 * 1024 * 1024; // <= 10 MiB recommended for Git LFS; > 10 MiB external-ref

export function getAssetManifestPath(workspaceRoot: string): string {
  return join(getDesignDir(workspaceRoot), 'assets', 'manifest.json');
}

export function readAssetManifest(workspaceRoot: string): AssetManifest {
  const path = getAssetManifestPath(workspaceRoot);
  if (!existsSync(path)) return { schemaVersion: 1, assets: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as AssetManifest;
    return { schemaVersion: 1, assets: parsed.assets ?? {} };
  } catch {
    return { schemaVersion: 1, assets: {} };
  }
}

function inferKindFromExt(ext: string): AssetKind {
  switch (ext.toLowerCase()) {
    case '.svg':
      return 'icon';
    case '.woff':
    case '.woff2':
    case '.ttf':
    case '.otf':
      return 'font';
    case '.glb':
    case '.gltf':
      return 'glb';
    case '.blend':
      return 'blend';
    case '.mp4':
    case '.webm':
      return 'video';
    default:
      return 'image';
  }
}

export function registerAssetBlob(
  workspaceRoot: string,
  opts: {
    buffer?: Buffer;
    sourcePath?: string;
    ext?: string;
    label?: string;
    kind?: AssetKind;
    origin?: AssetOrigin;
    license?: string;
    pinned?: boolean;
    tags?: string[];
    dimensions?: { w: number; h: number };
    threeMeta?: AssetRecord['threeMeta'];
  },
): { record: AssetRecord; deduplicated: boolean; warnings: string[] } {
  ensureDesignWorkspace(workspaceRoot);
  const warnings: string[] = [];

  const buf = opts.buffer ?? (opts.sourcePath ? readFileSync(opts.sourcePath) : null);
  if (!buf) {
    throw new Error('registerAssetBlob requires either buffer or sourcePath');
  }

  const rawExt = opts.ext ?? (opts.sourcePath ? extname(opts.sourcePath) : '.bin');
  const cleanExt = rawExt.startsWith('.') ? rawExt.toLowerCase() : `.${rawExt.toLowerCase()}`;
  const sha256 = sha256Hex(buf);
  const sha16 = sha256.slice(0, 16);
  const manifest = readAssetManifest(workspaceRoot);

  // Deduplicate by exact SHA-256 content hash
  const existing = Object.values(manifest.assets).find((a) => a.sha256 === sha256);
  if (existing) {
    if (opts.pinned && !existing.pinned) {
      existing.pinned = true;
      atomicWriteJson(getAssetManifestPath(workspaceRoot), manifest);
    }
    return { record: existing, deduplicated: true, warnings };
  }

  const kind: AssetKind = opts.kind ?? inferKindFromExt(cleanExt);
  let storageTier: AssetStorageTier = 'git';
  let relPath: string;

  if (buf.length > LFS_BLOB_MAX_BYTES) {
    storageTier = 'external-ref';
    relPath = `.local/external-cache/${sha16}${cleanExt}`;
    const cacheAbs = resolveDesignPath(workspaceRoot, relPath);
    atomicWriteFile(cacheAbs, buf);

    const extRefsPath = join(getDesignDir(workspaceRoot), 'assets', 'external-refs.json');
    const extRefs = existsSync(extRefsPath)
      ? (JSON.parse(readFileSync(extRefsPath, 'utf8')) as Record<string, unknown>)
      : { schemaVersion: 1, refs: {} as Record<string, unknown> };
    const refsMap = (extRefs.refs as Record<string, unknown>) ?? {};
    refsMap[sha16] = {
      sha256,
      sizeBytes: buf.length,
      ext: cleanExt,
      label: opts.label ?? `${kind}-${sha16.slice(0, 6)}`,
      localCacheRelPath: relPath,
    };
    extRefs.refs = refsMap;
    atomicWriteJson(extRefsPath, extRefs);
    warnings.push(
      `Asset exceeds 10 MiB (${(buf.length / (1024 * 1024)).toFixed(2)} MiB): stored in gitignored .local/external-cache/ and indexed in assets/external-refs.json.`,
    );
  } else {
    if (buf.length > GIT_BLOB_MAX_BYTES) {
      storageTier = 'lfs-recommended';
      warnings.push(
        `Asset exceeds 256 KiB (${(buf.length / 1024).toFixed(1)} KiB): consider tracking .design/assets/blobs/*${cleanExt} via Git LFS.`,
      );
    }
    relPath = `assets/blobs/${sha16}${cleanExt}`;
    atomicWriteFile(resolveDesignPath(workspaceRoot, relPath), buf);
  }

  const assetId = `${kind}-${sha16.slice(0, 8)}`;
  const record: AssetRecord = {
    assetId,
    kind,
    relPath,
    sha256,
    sizeBytes: buf.length,
    mimeType: inferMimeType(cleanExt),
    label: opts.label ?? assetId,
    storageTier,
    origin: opts.origin ?? 'user-upload',
    ...(opts.license ? { license: opts.license } : {}),
    ...(opts.pinned ? { pinned: true } : {}),
    ...(opts.tags ? { tags: opts.tags } : {}),
    ...(opts.dimensions ? { dimensions: opts.dimensions } : {}),
    ...(opts.threeMeta ? { threeMeta: opts.threeMeta } : {}),
    createdAt: new Date().toISOString(),
  };

  manifest.assets[assetId] = record;
  atomicWriteJson(getAssetManifestPath(workspaceRoot), manifest);
  return { record, deduplicated: false, warnings };
}

export function sanitizeSvgIcon(svg: string): string {
  return svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
}

export function registerSvgIcon(
  workspaceRoot: string,
  name: string,
  svgContent: string,
  opts?: { label?: string; license?: string; pinned?: boolean },
): { record: AssetRecord; relPath: string } {
  ensureDesignWorkspace(workspaceRoot);
  const safeName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!safeName) throw new Error(`Invalid SVG icon name: "${name}"`);

  const sanitized = sanitizeSvgIcon(svgContent);
  if (!/<svg\b/i.test(sanitized)) {
    throw new Error(`Icon "${safeName}" must contain an <svg> root element`);
  }

  const relPath = `assets/icons/${safeName}.svg`;
  const absPath = resolveDesignPath(workspaceRoot, relPath);
  atomicWriteFile(absPath, `${sanitized}\n`);
  const buf = Buffer.from(`${sanitized}\n`, 'utf8');
  const sha256 = sha256Hex(buf);
  const assetId = `icon-${safeName}`;

  const manifest = readAssetManifest(workspaceRoot);
  const record: AssetRecord = {
    assetId,
    kind: 'icon',
    relPath,
    sha256,
    sizeBytes: buf.length,
    mimeType: 'image/svg+xml',
    label: opts?.label ?? safeName,
    storageTier: 'git',
    origin: 'generated-svg',
    ...(opts?.license ? { license: opts.license } : {}),
    ...(opts?.pinned ? { pinned: true } : {}),
    createdAt: new Date().toISOString(),
  };
  manifest.assets[assetId] = record;
  atomicWriteJson(getAssetManifestPath(workspaceRoot), manifest);
  return { record, relPath };
}

export function resolveAssetById(workspaceRoot: string, assetId: string): AssetRecord | null {
  const manifest = readAssetManifest(workspaceRoot);
  return manifest.assets[assetId] ?? null;
}

function collectTextFiles(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        results.push(...collectTextFiles(full, exts));
      } else if (exts.some((ext) => name.endsWith(ext))) {
        results.push(full);
      }
    } catch {
      // Skip unreadable
    }
  }
  return results;
}

export interface AssetReferenceGraphResult {
  referencedBy: Record<string, string[]>;
  unreferenced: AssetRecord[];
  protectedIds: string[];
  totalAssets: number;
}

/**
 * 5-root asset reachability graph:
 * 1. Active boards (.design/boards/* + .design/projects/*\/boards/*)
 * 2. Reusable components (.design/components/*.html)
 * 3. Design tokens (.design/tokens.css + tokens.json)
 * 4. Pinned releases (.design/releases/*\/release.json)
 * 5. Provenance parents (threeMeta.sourceBlendAssetId of reachable .glb assets)
 */
export function computeAssetReferenceGraph(workspaceRoot: string): AssetReferenceGraphResult {
  const designDir = getDesignDir(workspaceRoot);
  const manifest = readAssetManifest(workspaceRoot);
  const allAssets = Object.values(manifest.assets);
  const byAssetId = new Map<string, AssetRecord>(allAssets.map((a) => [a.assetId, a]));
  const byRelPath = new Map<string, AssetRecord>(allAssets.map((a) => [a.relPath, a]));
  const byIconName = new Map<string, AssetRecord>();
  for (const a of allAssets) {
    if (a.kind === 'icon' && a.assetId.startsWith('icon-')) {
      byIconName.set(a.assetId.slice('icon-'.length), a);
    }
  }

  const refSets = new Map<string, Set<string>>();
  function addRef(assetId: string, source: string): void {
    const set = refSets.get(assetId) ?? new Set<string>();
    set.add(source);
    refSets.set(assetId, set);
  }

  function scanContent(content: string, sourceTag: string): void {
    // 1. asset://<assetId>
    for (const m of content.matchAll(/asset:\/\/([a-zA-Z0-9_-]+)/g)) {
      const id = m[1];
      if (id && byAssetId.has(id)) addRef(id, sourceTag);
    }
    // 2. <ag-icon name="...">
    for (const m of content.matchAll(/<ag-icon\b[^>]*\bname\s*=\s*["']([^"']+)["']/gi)) {
      const name = m[1]?.trim().toLowerCase();
      const rec = name ? byIconName.get(name) : undefined;
      if (rec) addRef(rec.assetId, sourceTag);
    }
    // 3. Direct relative asset paths or blob hashes
    for (const rec of allAssets) {
      if (content.includes(rec.relPath) || content.includes(rec.sha256.slice(0, 16))) {
        addRef(rec.assetId, sourceTag);
      }
    }
  }

  // Root 1: Active boards (root + multi-project)
  const boardFiles = [
    ...collectTextFiles(join(designDir, 'boards'), ['.html', '.scene.json']),
    ...collectTextFiles(join(designDir, 'projects'), ['.html', '.scene.json']),
  ];
  for (const f of boardFiles) {
    scanContent(readFileSync(f, 'utf8'), f.slice(designDir.length + 1));
  }

  // Root 2: Reusable components
  for (const f of collectTextFiles(join(designDir, 'components'), ['.html'])) {
    scanContent(readFileSync(f, 'utf8'), f.slice(designDir.length + 1));
  }

  // Root 3: Tokens
  for (const tokenFile of ['tokens.css', 'tokens.json']) {
    const full = join(designDir, tokenFile);
    if (existsSync(full)) scanContent(readFileSync(full, 'utf8'), tokenFile);
  }

  // Root 4: Releases (pinned or all active releases)
  const releasesDir = join(designDir, 'releases');
  if (existsSync(releasesDir)) {
    for (const relFile of collectTextFiles(releasesDir, ['release.json'])) {
      try {
        const rel = JSON.parse(readFileSync(relFile, 'utf8')) as ReleaseManifest;
        const tag = `release:${rel.tag}`;
        for (const [assetKey, sha] of Object.entries(rel.sourceHashes?.assets ?? {})) {
          if (byAssetId.has(assetKey)) addRef(assetKey, tag);
          const byHash = allAssets.find((a) => a.sha256 === sha || a.relPath === assetKey);
          if (byHash) addRef(byHash.assetId, tag);
        }
        scanContent(readFileSync(relFile, 'utf8'), tag);
      } catch {
        // Ignore malformed release manifest
      }
    }
  }

  // Root 5: Provenance parents (sourceBlendAssetId of reachable .glb assets)
  for (const [assetId] of refSets.entries()) {
    const rec = byAssetId.get(assetId);
    const parentId = rec?.threeMeta?.sourceBlendAssetId;
    if (parentId && byAssetId.has(parentId)) {
      addRef(parentId, `provenance:${assetId}`);
    }
  }

  // Include explicit pinned assets
  const protectedIds = new Set<string>(refSets.keys());
  for (const rec of allAssets) {
    if (rec.pinned) protectedIds.add(rec.assetId);
  }

  const referencedBy: Record<string, string[]> = {};
  for (const [id, set] of refSets.entries()) {
    referencedBy[id] = [...set].sort();
  }
  const unreferenced = allAssets.filter((a) => !protectedIds.has(a.assetId));

  // Cache derived graph inside gitignored .cache/ (never dirty Git-committed assets/manifest.json!)
  mkdirSync(join(designDir, '.cache'), { recursive: true });
  atomicWriteJson(join(designDir, '.cache', 'asset-refs.json'), {
    computedAt: new Date().toISOString(),
    referencedBy,
    unreferencedIds: unreferenced.map((u) => u.assetId),
  });

  // Reference check to avoid unused var warning on byRelPath
  void byRelPath;

  return {
    referencedBy,
    unreferenced,
    protectedIds: [...protectedIds].sort(),
    totalAssets: allAssets.length,
  };
}
