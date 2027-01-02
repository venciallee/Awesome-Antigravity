import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { normalizeScene } from '../../../starters/src/scene-spec.js';
import { resolveDesignPath } from '../storage/topology.ts';
import { findChromiumBinary } from './cdp.ts';
import { findBlenderBinary } from './three-blender.ts';

export interface BoardSourceHash {
  file: string;
  contentHash: string;
  metaHash: string;
}

export interface SourceHashesSnapshot {
  canvasRev?: number;
  tokensHash: string;
  tweaksHash: string;
  flowsHash: string;
  packsHash: string;
  boards: Record<string, BoardSourceHash>;
  assets: Record<string, string>;
  inputFingerprint: string;
}

export interface ExportManifestRecord {
  format: string;
  outputPath: string;
  outputSha256: string;
  outputBytes: number;
  exportedAt: string;
  compilerVersion: string;
  boardIds?: string[];
  engineMeta: {
    chromiumAvailable: boolean;
    blenderAvailable: boolean;
    mode: 'full' | 'degraded';
  };
  privacyAudit?: {
    mode: string;
    findings: number;
    redactions: number;
  };
  inputFingerprint: string;
  sourceHashes: SourceHashesSnapshot;
}

export interface ExportsManifestFile {
  schemaVersion: 1;
  updatedAt: string;
  deliverables: Record<string, ExportManifestRecord>;
}

export interface ReleaseManifestRecord {
  schemaVersion: 1;
  tag: string;
  createdAt: string;
  note?: string;
  pinned: boolean;
  boardIds: string[];
  inputFingerprint: string;
  sourceHashes: SourceHashesSnapshot;
  deliverables: Record<string, { outputPath: string; outputSha256: string; format: string }>;
}

export type StalenessStatus =
  | 'fresh'
  | 'stale'
  | 'missing-output'
  | 'output-modified'
  | 'upgradeable-engine';

export interface CheckStalenessResult {
  status: StalenessStatus;
  staleTargets: string[];
  details: Array<Record<string, unknown>>;
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function shortHash(data: string | Buffer): string {
  return sha256Hex(data).slice(0, 12);
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item));
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = sortKeysDeep((value as Record<string, unknown>)[k]);
    }
    return sorted;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

function atomicWriteJsonSorted(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(sortKeysDeep(data), null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function collectBoardEntriesForHashing(
  designDir: string,
  filterBoardIds?: readonly string[],
): {
  canvasRev?: number;
  activePacks: string[];
  edges: unknown;
  boards: Array<{ id: string; file: string; meta: Record<string, unknown> }>;
} {
  const projectJsonPath = join(designDir, 'project.json');
  const canvasJsonPath = join(designDir, 'canvas.json');
  const boardsDir = join(designDir, 'boards');

  const manifest = existsSync(projectJsonPath)
    ? readJsonSafe(projectJsonPath)
    : readJsonSafe(canvasJsonPath);

  const canvasRev = typeof manifest['rev'] === 'number' ? manifest['rev'] : undefined;
  const activePacks = Array.isArray(manifest['activePacks'])
    ? manifest['activePacks'].map((x) => String(x)).sort()
    : [];

  // Collect flows from either Format v2 flows/*.edges.json or v1 canvas.json edges/flows
  const flowsDir = join(designDir, 'flows');
  let edgesData: unknown = manifest['edges'] ?? manifest['flows'] ?? {};
  if (existsSync(flowsDir)) {
    const flowFiles = readdirSync(flowsDir)
      .filter((f) => f.endsWith('.edges.json'))
      .sort();
    if (flowFiles.length > 0) {
      const sharded: Record<string, unknown> = {};
      for (const f of flowFiles) {
        sharded[f] = readJsonSafe(join(flowsDir, f));
      }
      edgesData = sharded;
    }
  }

  const byId = new Map<string, { id: string; file: string; meta: Record<string, unknown> }>();

  // Format v1 Record<string, BoardEntry> or legacy Array
  const rawBoards = manifest['boards'];
  if (rawBoards && typeof rawBoards === 'object') {
    const entries = Array.isArray(rawBoards)
      ? (rawBoards as Array<Record<string, unknown>>)
      : Object.entries(rawBoards as Record<string, Record<string, unknown>>).map(([k, v]) => ({
          ...v,
          id: String(v['id'] ?? k),
        }));
    for (const b of entries) {
      const id = String(b['id'] ?? '');
      if (!id) continue;
      const status = String(b['status'] ?? 'draft');
      if (status === 'archived' && (!filterBoardIds || !filterBoardIds.includes(id))) continue;
      const relFile = String(b['file'] ?? `boards/${id}.html`);
      byId.set(id, { id, file: relFile, meta: b });
    }
  }

  // Format v2 sidecars boards/*.meta.json
  if (existsSync(boardsDir)) {
    for (const entry of readdirSync(boardsDir).sort()) {
      if (!entry.endsWith('.meta.json')) continue;
      const meta = readJsonSafe(join(boardsDir, entry));
      const id = String(meta['id'] ?? entry.replace(/\.meta\.json$/, ''));
      if (!id) continue;
      const status = String(meta['status'] ?? 'draft');
      if (status === 'archived' && (!filterBoardIds || !filterBoardIds.includes(id))) continue;
      const relFile = String(meta['file'] ?? `boards/${id}.html`);
      byId.set(id, { id, file: relFile, meta });
    }

    // Fallback scan for plain boards/*.html not registered in canvas.json/meta.json
    if (byId.size === 0) {
      for (const entry of readdirSync(boardsDir).sort()) {
        if (!entry.endsWith('.html') && !entry.endsWith('.scene.json')) continue;
        const id = entry.replace(/\.(?:html|scene\.json)$/, '');
        if (!byId.has(id)) {
          byId.set(id, { id, file: `boards/${entry}`, meta: { id, file: `boards/${entry}` } });
        }
      }
    }
  }

  const boards: Array<{ id: string; file: string; meta: Record<string, unknown> }> = [];
  for (const id of Array.from(byId.keys()).sort()) {
    if (filterBoardIds && filterBoardIds.length > 0 && !filterBoardIds.includes(id)) continue;
    boards.push(byId.get(id)!);
  }

  return { canvasRev, activePacks, edges: edgesData, boards };
}

function extractSceneModelRef(workspaceRoot: string, content: string): string | null {
  if (!content.trim()) return null;
  try {
    const glbPath = normalizeScene(JSON.parse(content)).glbPath;
    if (!glbPath) return null;
    resolveDesignPath(workspaceRoot, glbPath);
    return glbPath;
  } catch {
    // Unreadable scenes and bad paths are reported by the quality gate.
    return null;
  }
}

/**
 * Computes deterministic cryptographic source hashes for staleness & release manifests (<5ms).
 */
export function computeSourceHashes(
  workspaceRoot: string,
  opts: { boardIds?: readonly string[] } = {},
): SourceHashesSnapshot {
  const designDir = join(workspaceRoot, '.design');
  const tokensPath = join(designDir, 'tokens.json');
  const tokensCssPath = join(designDir, 'tokens.css');
  const tweaksPath = join(designDir, 'tweaks.json');

  const tokensRaw =
    (existsSync(tokensPath) ? readFileSync(tokensPath, 'utf8') : '') +
    (existsSync(tokensCssPath) ? readFileSync(tokensCssPath, 'utf8') : '');
  const tokensHash = shortHash(tokensRaw);
  const tweaksHash = existsSync(tweaksPath) ? shortHash(readFileSync(tweaksPath, 'utf8')) : shortHash('');

  const { canvasRev, activePacks, edges, boards: boardEntries } = collectBoardEntriesForHashing(
    designDir,
    opts.boardIds,
  );
  const flowsHash = shortHash(canonicalJson(edges));
  const packsHash = shortHash(activePacks.join(','));

  const boards: Record<string, BoardSourceHash> = {};
  const assetRefs = new Set<string>();

  for (const entry of boardEntries) {
    const absFile = join(designDir, entry.file);
    const content = existsSync(absFile) ? readFileSync(absFile, 'utf8') : '';
    const metaSubset = {
      label: entry.meta['label'] ?? entry.meta['title'] ?? entry.id,
      platform: entry.meta['platform'] ?? 'web',
      w: entry.meta['w'] ?? entry.meta['width'] ?? 0,
      h: entry.meta['h'] ?? entry.meta['height'] ?? 0,
      frameChrome: entry.meta['frameChrome'] ?? '',
      status: entry.meta['status'] ?? 'draft',
    };
    boards[entry.id] = {
      file: entry.file,
      contentHash: shortHash(content),
      metaHash: shortHash(canonicalJson(metaSubset)),
    };

    if (entry.file.endsWith('.scene.json')) {
      const modelRef = extractSceneModelRef(workspaceRoot, content);
      if (modelRef) assetRefs.add(modelRef);
    } else {
      // Collect referenced local asset paths inside board source
      for (const m of content.matchAll(/(?:src|href|glbPath|glb)\s*[:=]\s*["']([^"']+)["']/gi)) {
        const ref = m[1]?.trim();
        if (ref && !ref.startsWith('http') && !ref.startsWith('data:') && !ref.startsWith('#')) {
          assetRefs.add(ref);
        }
      }
    }
  }

  // Also include shared components referenced by boards (<ag-part>)
  const componentsDir = join(designDir, 'components');
  if (existsSync(componentsDir)) {
    for (const entry of readdirSync(componentsDir).sort()) {
      const full = join(componentsDir, entry);
      if (statSync(full).isFile()) {
        assetRefs.add(`components/${entry}`);
      }
    }
  }

  const assets: Record<string, string> = {};
  for (const ref of Array.from(assetRefs).sort()) {
    const candidate = ref.startsWith('.design/')
      ? join(workspaceRoot, ref)
      : join(designDir, ref);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      const relKey = relative(designDir, candidate).replaceAll('\\', '/');
      assets[relKey] = shortHash(readFileSync(candidate));
    }
  }

  const fingerprintPayload = {
    tokensHash,
    tweaksHash,
    flowsHash,
    packsHash,
    boards,
    assets,
  };

  return {
    canvasRev,
    tokensHash,
    tweaksHash,
    flowsHash,
    packsHash,
    boards,
    assets,
    inputFingerprint: sha256Hex(canonicalJson(fingerprintPayload)),
  };
}

/**
 * Updates `.design/exports/exports-manifest.json` atomically after an export completes.
 */
export function writeExportsManifest(workspaceRoot: string, record: ExportManifestRecord): string {
  const manifestPath = join(workspaceRoot, '.design', 'exports', 'exports-manifest.json');
  const existing = existsSync(manifestPath)
    ? (readJsonSafe(manifestPath) as Partial<ExportsManifestFile>)
    : {};
  const deliverables: Record<string, ExportManifestRecord> = {
    ...(existing.deliverables ?? {}),
    [record.format]: record,
  };
  const updated: ExportsManifestFile = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    deliverables,
  };
  atomicWriteJsonSorted(manifestPath, updated);
  return manifestPath;
}

function diffSourceHashes(
  recorded: SourceHashesSnapshot,
  current: SourceHashesSnapshot,
): {
  changedBoards: string[];
  addedBoards: string[];
  removedBoards: string[];
  tokensChanged: boolean;
  tweaksChanged: boolean;
  flowsChanged: boolean;
  packsChanged: boolean;
  assetsChanged: string[];
  reasons: string[];
} {
  const changedBoards: string[] = [];
  const addedBoards: string[] = [];
  const removedBoards: string[] = [];

  const recBoards = recorded.boards ?? {};
  const curBoards = current.boards ?? {};
  for (const id of Object.keys(curBoards)) {
    const prev = recBoards[id];
    const next = curBoards[id]!;
    if (!prev) {
      addedBoards.push(id);
    } else if (prev.contentHash !== next.contentHash || prev.metaHash !== next.metaHash) {
      changedBoards.push(id);
    }
  }
  for (const id of Object.keys(recBoards)) {
    if (!curBoards[id]) removedBoards.push(id);
  }

  const tokensChanged = recorded.tokensHash !== current.tokensHash;
  const tweaksChanged = recorded.tweaksHash !== current.tweaksHash;
  const flowsChanged = recorded.flowsHash !== current.flowsHash;
  const packsChanged = recorded.packsHash !== current.packsHash;

  const assetsChanged: string[] = [];
  const recAssets = recorded.assets ?? {};
  const curAssets = current.assets ?? {};
  const allAssetKeys = new Set([...Object.keys(recAssets), ...Object.keys(curAssets)]);
  for (const k of allAssetKeys) {
    if (recAssets[k] !== curAssets[k]) assetsChanged.push(k);
  }

  const reasons: string[] = [];
  if (changedBoards.length > 0) reasons.push(`boards edited: ${changedBoards.join(', ')}`);
  if (addedBoards.length > 0) reasons.push(`boards added: ${addedBoards.join(', ')}`);
  if (removedBoards.length > 0) reasons.push(`boards removed: ${removedBoards.join(', ')}`);
  if (tokensChanged) reasons.push('tokens changed');
  if (tweaksChanged) reasons.push('tweaks changed');
  if (flowsChanged) reasons.push('flows changed');
  if (packsChanged) reasons.push('active packs changed');
  if (assetsChanged.length > 0) reasons.push(`assets/components changed: ${assetsChanged.join(', ')}`);

  return {
    changedBoards,
    addedBoards,
    removedBoards,
    tokensChanged,
    tweaksChanged,
    flowsChanged,
    packsChanged,
    assetsChanged,
    reasons,
  };
}

/**
 * O(N) deliverable staleness checker (<5 ms). Checks either a named release tag or all exports-manifest deliverables.
 */
export async function checkDeliverableStaleness(
  workspaceRoot: string,
  opts: { tag?: string } = {},
): Promise<CheckStalenessResult> {
  const designDir = join(workspaceRoot, '.design');
  const details: Array<Record<string, unknown>> = [];
  const staleTargets: string[] = [];

  if (opts.tag) {
    const releasePath = join(designDir, 'releases', opts.tag, 'release.json');
    if (!existsSync(releasePath)) {
      return {
        status: 'missing-output',
        staleTargets: [opts.tag],
        details: [{ target: opts.tag, status: 'missing-output', reasons: [`Release not found: ${releasePath}`] }],
      };
    }
    const rel = readJsonSafe(releasePath) as unknown as ReleaseManifestRecord;
    const current = computeSourceHashes(workspaceRoot, {
      boardIds: rel.boardIds && rel.boardIds.length > 0 ? rel.boardIds : undefined,
    });
    if (current.inputFingerprint === rel.inputFingerprint) {
      return {
        status: 'fresh',
        staleTargets: [],
        details: [{ target: opts.tag, status: 'fresh', inputFingerprint: current.inputFingerprint }],
      };
    }
    const diff = diffSourceHashes(rel.sourceHashes, current);
    return {
      status: 'stale',
      staleTargets: [opts.tag],
      details: [{ target: opts.tag, status: 'stale', ...diff }],
    };
  }

  const exportsManifestPath = join(designDir, 'exports', 'exports-manifest.json');
  const chromeNow = Boolean(findChromiumBinary());
  const blenderNow = Boolean(findBlenderBinary());

  if (existsSync(exportsManifestPath)) {
    const manifest = readJsonSafe(exportsManifestPath) as unknown as ExportsManifestFile;
    const deliverables = manifest.deliverables ?? {};
    let overallStatus: StalenessStatus = 'fresh';

    for (const [key, rec] of Object.entries(deliverables)) {
      const absOut = rec.outputPath.startsWith('/') ? rec.outputPath : join(workspaceRoot, rec.outputPath);
      if (!existsSync(absOut)) {
        staleTargets.push(key);
        overallStatus = 'missing-output';
        details.push({ target: key, format: rec.format, status: 'missing-output', reasons: ['Export file missing on disk'] });
        continue;
      }

      // Check output integrity for files (not directories like handoff/)
      if (statSync(absOut).isFile() && rec.outputSha256) {
        const actualSha = sha256Hex(readFileSync(absOut));
        if (actualSha !== rec.outputSha256) {
          staleTargets.push(key);
          if (overallStatus === 'fresh') overallStatus = 'output-modified';
          details.push({
            target: key,
            format: rec.format,
            status: 'output-modified',
            reasons: ['Exported artifact was modified on disk after export'],
          });
          continue;
        }
      }

      const current = computeSourceHashes(workspaceRoot, { boardIds: rec.boardIds });
      if (current.inputFingerprint !== rec.inputFingerprint) {
        const diff = diffSourceHashes(rec.sourceHashes, current);
        staleTargets.push(key);
        overallStatus = 'stale';
        details.push({ target: key, format: rec.format, status: 'stale', ...diff });
        continue;
      }

      if (rec.engineMeta?.mode === 'degraded' && (chromeNow || blenderNow)) {
        staleTargets.push(key);
        if (overallStatus === 'fresh') overallStatus = 'upgradeable-engine';
        details.push({
          target: key,
          format: rec.format,
          status: 'upgradeable-engine',
          reasons: ['Previously exported in degraded mode; higher-fidelity engine is now available'],
        });
        continue;
      }

      details.push({ target: key, format: rec.format, status: 'fresh', inputFingerprint: current.inputFingerprint });
    }

    return { status: overallStatus, staleTargets, details };
  }

  // Fallback: check latest release if no exports-manifest.json exists yet
  const releasesDir = join(designDir, 'releases');
  if (existsSync(releasesDir)) {
    const tags = readdirSync(releasesDir).sort().reverse();
    if (tags[0]) {
      return checkDeliverableStaleness(workspaceRoot, { tag: tags[0] });
    }
  }

  return {
    status: 'missing-output',
    staleTargets: [],
    details: [{ status: 'missing-output', reasons: ['No exports-manifest.json or releases found'] }],
  };
}

/**
 * Freezes a lightweight, Git-committable release manifest at `.design/releases/<tag>/release.json`
 * (<15 KiB) with `pinned: true` GC root protection and gitignored `artifacts/` directory.
 */
export async function createDesignRelease(
  workspaceRoot: string,
  opts: {
    tag: string;
    note?: string;
    boardIds?: string[];
    pinned?: boolean;
    includeSpec?: boolean;
  },
): Promise<{
  releasePath: string;
  tag: string;
  boardCount: number;
  sourceHashes: Record<string, unknown>;
}> {
  const safeTag = opts.tag.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!safeTag) {
    throw new Error('Release tag must be non-empty');
  }

  const designDir = join(workspaceRoot, '.design');
  const releaseDir = join(designDir, 'releases', safeTag);
  mkdirSync(join(releaseDir, 'artifacts'), { recursive: true });

  const sourceHashes = computeSourceHashes(workspaceRoot, { boardIds: opts.boardIds });
  const boardIds = Object.keys(sourceHashes.boards).sort();

  const exportsManifestPath = join(designDir, 'exports', 'exports-manifest.json');
  const deliverablesSummary: ReleaseManifestRecord['deliverables'] = {};
  if (existsSync(exportsManifestPath)) {
    const exp = readJsonSafe(exportsManifestPath) as unknown as ExportsManifestFile;
    for (const [k, rec] of Object.entries(exp.deliverables ?? {})) {
      deliverablesSummary[k] = {
        outputPath: rec.outputPath,
        outputSha256: rec.outputSha256,
        format: rec.format,
      };
    }
  }

  const releaseRecord: ReleaseManifestRecord = {
    schemaVersion: 1,
    tag: safeTag,
    createdAt: new Date().toISOString(),
    note: opts.note,
    pinned: opts.pinned ?? true,
    boardIds,
    inputFingerprint: sourceHashes.inputFingerprint,
    sourceHashes,
    deliverables: deliverablesSummary,
  };

  const releasePath = join(releaseDir, 'release.json');
  atomicWriteJsonSorted(releasePath, releaseRecord);

  // Optionally freeze lightweight tokens.dtcg.json & SPEC.md alongside release.json
  const tokensPath = join(designDir, 'tokens.json');
  if (existsSync(tokensPath)) {
    writeFileSync(join(releaseDir, 'tokens.dtcg.json'), readFileSync(tokensPath, 'utf8'), 'utf8');
  }
  if (opts.includeSpec !== false) {
    const specLines = [
      `# Design Release: ${safeTag}`,
      '',
      `- Created: ${releaseRecord.createdAt}`,
      `- Pinned (GC Protected): ${releaseRecord.pinned}`,
      `- Input Fingerprint: \`${releaseRecord.inputFingerprint}\``,
      ...(opts.note ? [`- Note: ${opts.note}`] : []),
      '',
      '## Included Boards',
      ...boardIds.map((id) => {
        const bh = sourceHashes.boards[id];
        return `- \`${id}\` (\`${bh?.file ?? ''}\`, hash \`${bh?.contentHash ?? ''}\`)`;
      }),
      '',
    ];
    writeFileSync(join(releaseDir, 'SPEC.md'), specLines.join('\n'), 'utf8');
  }

  return {
    releasePath,
    tag: safeTag,
    boardCount: boardIds.length,
    sourceHashes: sourceHashes as unknown as Record<string, unknown>,
  };
}
