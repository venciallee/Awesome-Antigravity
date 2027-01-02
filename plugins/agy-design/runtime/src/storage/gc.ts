import {
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { ReleaseManifest } from '../types.ts';
import { boardStem } from './board-files.ts';
import {
  atomicWriteJson,
  ensureDesignWorkspace,
  getDesignDir,
  readManifest,
  sha256Hex,
} from './workspace.ts';
import { rendersDir, renderStem } from './render-files.ts';
import { computeAssetReferenceGraph, getAssetManifestPath, readAssetManifest } from './assets.ts';

const GC_LOCK_TTL_MS = 30_000;

export interface RunDesignGcOptions {
  dryRun?: boolean;
  maxEvalRuns?: number;
  trashRetentionDays?: number;
}

export interface RunDesignGcResult {
  dryRun: boolean;
  freedBytes: number;
  candidates: string[];
  trashedPaths: string[];
  protectedRoots: number;
  warnings: string[];
}

interface GcCandidate {
  absPath: string;
  relPath: string;
  sizeBytes: number;
  reason: string;
  assetId?: string;
}

function acquireGcLock(workspaceRoot: string): () => void {
  const localDir = join(getDesignDir(workspaceRoot), '.local');
  mkdirSync(localDir, { recursive: true });
  const lockPath = join(localDir, 'gc.lock');

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(
        lockPath,
        fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
        0o644,
      );
      writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      closeSync(fd);
      return () => {
        try {
          if (existsSync(lockPath)) unlinkSync(lockPath);
        } catch {
          // Ignore unlock race
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && attempt === 0) {
        try {
          const st = statSync(lockPath);
          if (Date.now() - st.mtimeMs > GC_LOCK_TTL_MS) {
            unlinkSync(lockPath);
            continue;
          }
        } catch {
          continue;
        }
      }
      throw new Error('Another design_gc operation is currently holding .design/.local/gc.lock');
    }
  }
  return () => {};
}

function computeWorkspaceFingerprint(workspaceRoot: string): string {
  const manifest = readManifest(workspaceRoot);
  const boardSummary = Object.values(manifest.boards)
    .map((b) => `${b.id}:${b.contentHash}`)
    .sort()
    .join('|');
  return sha256Hex(`${manifest.rev}:${manifest.tokensHash}:${manifest.tweaksHash}:${boardSummary}`);
}

function directoryByteSize(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const name of readdirSync(path)) {
    total += directoryByteSize(join(path, name));
  }
  return total;
}

function countPinnedReleaseRoots(designDir: string): number {
  const relDir = join(designDir, 'releases');
  if (!existsSync(relDir)) return 0;
  let count = 0;
  for (const tag of readdirSync(relDir)) {
    const manifestPath = join(relDir, tag, 'release.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;
      if (parsed.pinned !== false) count += 1;
    } catch {
      // Ignore malformed release
    }
  }
  return count;
}

export async function runDesignGc(
  workspaceRoot: string,
  opts?: RunDesignGcOptions,
): Promise<RunDesignGcResult> {
  ensureDesignWorkspace(workspaceRoot);
  const dryRun = opts?.dryRun !== false; // dryRun: true by default!
  const maxEvalRuns = Math.max(1, opts?.maxEvalRuns ?? 5);
  const trashRetentionDays = Math.max(1, opts?.trashRetentionDays ?? 14);
  const warnings: string[] = [];

  const releaseLock = acquireGcLock(workspaceRoot);
  try {
    const designDir = getDesignDir(workspaceRoot);
    const fingerprintBefore = computeWorkspaceFingerprint(workspaceRoot);
    const manifest = readManifest(workspaceRoot);
    const liveBoardIds = new Set(Object.keys(manifest.boards));
    const liveBoardKeys = new Set<string>([
      ...liveBoardIds,
      ...Object.values(manifest.boards).map((b) => boardStem(b)),
    ]);
    const liveBoardHashes = new Set(Object.values(manifest.boards).map((b) => b.contentHash));

    const assetGraph = computeAssetReferenceGraph(workspaceRoot);
    const pinnedReleaseCount = countPinnedReleaseRoots(designDir);
    const protectedRoots = liveBoardIds.size + assetGraph.protectedIds.length + pinnedReleaseCount;

    const candidates: GcCandidate[] = [];

    // 1. Stale compiled cache entries in .design/.cache/boards/ (NEVER touch .design/.local/!)
    const cacheBoardsDir = join(designDir, '.cache', 'boards');
    if (existsSync(cacheBoardsDir)) {
      for (const file of readdirSync(cacheBoardsDir).sort()) {
        const abs = join(cacheBoardsDir, file);
        const boardPrefix = file.split('.')[0] ?? '';
        const isLiveBoard =
          liveBoardKeys.has(boardPrefix) ||
          (boardPrefix.startsWith('preview-') && liveBoardKeys.has(boardPrefix.slice('preview-'.length)));
        let stale = !isLiveBoard;
        if (isLiveBoard && file.endsWith('.json')) {
          try {
            const cached = JSON.parse(readFileSync(abs, 'utf8')) as { contentHash?: string };
            if (cached.contentHash && !liveBoardHashes.has(cached.contentHash)) {
              stale = true;
            }
          } catch {
            stale = true;
          }
        }
        if (stale) {
          candidates.push({
            absPath: abs,
            relPath: relative(designDir, abs).split('\\').join('/'),
            sizeBytes: directoryByteSize(abs),
            reason: 'stale-compiled-board-cache',
          });
        }
      }
    }

    // 2. Orphaned thumbnails in .design/snapshots/
    const snapshotsDir = join(designDir, 'snapshots');
    if (existsSync(snapshotsDir)) {
      for (const file of readdirSync(snapshotsDir).sort()) {
        const boardPrefix = file.split('.')[0] ?? '';
        if (!liveBoardKeys.has(boardPrefix)) {
          const abs = join(snapshotsDir, file);
          candidates.push({
            absPath: abs,
            relPath: relative(designDir, abs).split('\\').join('/'),
            sizeBytes: directoryByteSize(abs),
            reason: 'orphaned-snapshot',
          });
        }
      }
    }

    // Renders of boards that no longer exist in .design/.cache/renders/
    let rendersRoot: string | null = null;
    try {
      rendersRoot = rendersDir(workspaceRoot);
    } catch (error) {
      warnings.push(`Left saved renders alone: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (rendersRoot) {
      const liveStems = new Set([...liveBoardIds].map(renderStem));
      for (const file of readdirSync(rendersRoot).sort()) {
        if (!file.endsWith('.jpg') || liveStems.has(file.split('.')[0]!)) continue;
        const abs = join(rendersRoot, file);
        candidates.push({
          absPath: abs,
          relPath: `.cache/renders/${file}`,
          sizeBytes: lstatSync(abs).size,
          reason: 'orphaned-render',
        });
      }
    }

    // 3. Excess eval runs in .design/.eval/ beyond maxEvalRuns
    const evalDir = join(designDir, '.eval');
    if (existsSync(evalDir)) {
      const entries = readdirSync(evalDir)
        .map((name) => {
          const abs = join(evalDir, name);
          return { name, abs, mtimeMs: statSync(abs).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const old of entries.slice(maxEvalRuns)) {
        candidates.push({
          absPath: old.abs,
          relPath: relative(designDir, old.abs).split('\\').join('/'),
          sizeBytes: directoryByteSize(old.abs),
          reason: 'excess-eval-run',
        });
      }
    }

    // 4. Unreferenced & unpinned assets in .design/assets/blobs/ (protected: pinned + releases + .blend parents)
    for (const unref of assetGraph.unreferenced) {
      if (unref.relPath.startsWith('.local/')) continue; // Hard invariant: NEVER touch .local/
      const abs = join(designDir, unref.relPath);
      if (existsSync(abs)) {
        candidates.push({
          absPath: abs,
          relPath: unref.relPath,
          sizeBytes: statSync(abs).size,
          reason: 'unreferenced-asset',
          assetId: unref.assetId,
        });
      }
    }

    // 5. Purge expired .design/.trash/<iso>/ buckets older than trashRetentionDays
    const trashRoot = join(designDir, '.trash');
    const expiredTrashBuckets: string[] = [];
    if (existsSync(trashRoot)) {
      const cutoffMs = Date.now() - trashRetentionDays * 24 * 60 * 60 * 1000;
      for (const bucket of readdirSync(trashRoot).sort()) {
        const abs = join(trashRoot, bucket);
        if (statSync(abs).mtimeMs < cutoffMs) {
          expiredTrashBuckets.push(abs);
        }
      }
    }

    // Hard safety filter: guarantee ZERO .local/ paths ever enter candidate list
    const safeCandidates = candidates.filter((c) => !c.relPath.startsWith('.local/'));
    const freedBytes = safeCandidates.reduce((sum, c) => sum + c.sizeBytes, 0);

    if (dryRun) {
      return {
        dryRun: true,
        freedBytes,
        candidates: safeCandidates.map((c) => c.relPath),
        trashedPaths: [],
        protectedRoots,
        warnings,
      };
    }

    // TOCTOU guard: abort destructive sweep if workspace mutated during scan
    const fingerprintAfter = computeWorkspaceFingerprint(workspaceRoot);
    if (fingerprintAfter !== fingerprintBefore) {
      warnings.push('Aborted GC sweep due to concurrent workspace mutation (TOCTOU fingerprint mismatch).');
      return {
        dryRun: false,
        freedBytes: 0,
        candidates: safeCandidates.map((c) => c.relPath),
        trashedPaths: [],
        protectedRoots,
        warnings,
      };
    }

    const isoStamp = new Date().toISOString().replace(/[:.]/g, '-');
    const trashBucket = join(trashRoot, isoStamp);
    const restoreEntries: Array<{
      originalRelPath: string;
      trashedRelPath: string;
      sizeBytes: number;
      reason: string;
    }> = [];
    const trashedPaths: string[] = [];

    const assetManifest = readAssetManifest(workspaceRoot);
    let assetManifestDirty = false;

    for (const c of safeCandidates) {
      if (!existsSync(c.absPath)) continue;
      const destAbs = join(trashBucket, c.relPath);
      mkdirSync(dirname(destAbs), { recursive: true });
      renameSync(c.absPath, destAbs);
      const trashedRel = relative(designDir, destAbs).split('\\').join('/');
      trashedPaths.push(trashedRel);
      restoreEntries.push({
        originalRelPath: c.relPath,
        trashedRelPath: trashedRel,
        sizeBytes: c.sizeBytes,
        reason: c.reason,
      });
      if (c.assetId && assetManifest.assets[c.assetId]) {
        delete assetManifest.assets[c.assetId];
        assetManifestDirty = true;
      }
    }

    if (restoreEntries.length > 0) {
      atomicWriteJson(join(trashBucket, 'restore-manifest.json'), {
        schemaVersion: 1,
        trashedAt: new Date().toISOString(),
        retentionDays: trashRetentionDays,
        entries: restoreEntries,
      });
    }

    if (assetManifestDirty) {
      atomicWriteJson(getAssetManifestPath(workspaceRoot), assetManifest);
    }

    for (const expired of expiredTrashBuckets) {
      rmSync(expired, { recursive: true, force: true });
    }

    return {
      dryRun: false,
      freedBytes,
      candidates: safeCandidates.map((c) => c.relPath),
      trashedPaths,
      protectedRoots,
      warnings,
    };
  } finally {
    releaseLock();
  }
}
