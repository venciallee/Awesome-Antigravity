/**
 * SessionSyncController (`runtime/ui/engine/session-sync.ts`)
 *
 * Manages bounded background revision polling (paused automatically when
 * `document.hidden === true`), bounded board/snapshot batch fetching
 * (`batchSize = 6` to stay well under Antigravity's 1 MiB trajectory cap),
 * native-bridge eager manifest loading, and clean `AbortController` teardown.
 */

import type { BoundedRpcScheduler, McpAppBridge, ToolCallResult } from '../rpc-client.ts';
import { BOARD_FETCH_BATCH_SIZE, REVISION_POLL_INTERVAL_MS } from './constants.ts';
import type { CachedBoardHtml } from './types.ts';
import type { AssetChunkResult } from '../../src/types.ts';

/** Bounded snapshot fetch batch size keeping responses far below the 1 MiB trajectory cap. */
export const SESSION_SNAPSHOT_BATCH_SIZE = 6;

export interface RawBoardPayloadItem {
  externalAssets?: CachedBoardHtml['externalAssets'];
  boardId?: string;
  id?: string;
  html?: string;
  css?: string;
  contentHash?: string;
  sceneJson?: Record<string, unknown>;
}

export type RawBoardsPayload = RawBoardPayloadItem[] | Record<string, RawBoardPayloadItem>;

/**
 * Normalize `design_app_get_boards` `structuredContent.boards` whether returned
 * as an Array (`[{ boardId, html, css, contentHash }]` from `mcp/server.ts`)
 * or as a keyed Record (`{ [boardId]: { html, css, contentHash } }` from native bridges).
 */
export function normalizeBoardsBatchResponse(
  rawBoards: RawBoardsPayload | undefined,
  getFallbackHash: (boardId: string) => string = () => '',
): Array<{ id: string; cached: CachedBoardHtml }> {
  if (!rawBoards) return [];
  const fetched: Array<{ id: string; cached: CachedBoardHtml }> = [];

  if (Array.isArray(rawBoards)) {
    for (const item of rawBoards) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.boardId ?? item.id ?? '');
      if (!id) continue;
      fetched.push({
        id,
        cached: {
          html: String(item.html ?? ''),
          css: String(item.css ?? ''),
          externalAssets: item.externalAssets,
          contentHash: String(item.contentHash ?? getFallbackHash(id)),
          ...(item.sceneJson ? { sceneJson: item.sceneJson as unknown as CachedBoardHtml['sceneJson'] } : {}),
        },
      });
    }
    return fetched;
  }

  for (const [key, item] of Object.entries(rawBoards)) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.boardId ?? item.id ?? key);
    if (!id) continue;
    fetched.push({
      id,
      cached: {
        html: String(item.html ?? ''),
        css: String(item.css ?? ''),
        externalAssets: item.externalAssets,
        contentHash: String(item.contentHash ?? getFallbackHash(id)),
        ...(item.sceneJson ? { sceneJson: item.sceneJson as unknown as CachedBoardHtml['sceneJson'] } : {}),
      },
    });
  }
  return fetched;
}

export interface SnapshotEntryPayload {
  boardId: string;
  hash: string;
  dataUri: string;
}

export interface SharedAssetsPayload {
  tokensCss?: string;
  packCss?: string;
  tweaks?: unknown;
  tweaksCss?: string;
  comments?: unknown;
}

export interface SessionSyncHost {
  bridge: McpAppBridge;
  scheduler: BoundedRpcScheduler;
  getActiveWorkspaceRoot: () => string | undefined;
  getCurrentRev: () => number;
  getBoardContentHash: (boardId: string) => string;
  onIngestToolResult: (result: ToolCallResult) => void;
  onBoardsFetched: (boards: Array<{ id: string; cached: CachedBoardHtml }>) => void;
  onSharedAssetsFetched?: (shared: SharedAssetsPayload) => void;
  onSnapshotsFetched: (snapshots: SnapshotEntryPayload[]) => void;
  onRemoteRevisionChanged: (newRev: number, changedBoardIds: string[]) => void;
  onLoadError: (detail: string) => void;
  onLoadRecovered: () => void;
}

export class SessionSyncController {
  private readonly host: SessionSyncHost;
  private readonly ac: AbortController;
  private readonly fetchingBoards = new Set<string>();
  private readonly pendingImages = new Map<string, Promise<string>>();
  private readonly fetchingSnapshots = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;
  private disposed = false;

  constructor(host: SessionSyncHost) {
    this.host = host;
    this.ac = new AbortController();
    this.bindVisibilityPause();
  }

  private bindVisibilityPause(): void {
    if (typeof document === 'undefined') return;
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) {
          this.stopRevisionPoller();
        } else if (!this.disposed && this.host.bridge.isConnected()) {
          this.startRevisionPoller();
          void this.pollRevisionOnce();
        }
      },
      { signal: this.ac.signal },
    );
  }

  public startRevisionPoller(intervalMs = REVISION_POLL_INTERVAL_MS): void {
    if (this.disposed || this.pollTimer) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    this.pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void this.pollRevisionOnce();
    }, intervalMs);
  }

  public hasActiveFetches(): boolean {
    return this.fetchingBoards.size > 0 || this.fetchingSnapshots.size > 0;
  }

  public stopRevisionPoller(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public async pollRevisionOnce(): Promise<void> {
    if (this.disposed || this.pollingInFlight || !this.host.bridge.isConnected()) return;
    this.pollingInFlight = true;
    try {
      const wsRoot = this.host.getActiveWorkspaceRoot();
      const res = await this.host.scheduler.schedule(
        'inspect',
        () =>
          this.host.bridge.callServerTool('design_app_poll_revision', {
            sinceRev: this.host.getCurrentRev(),
            ...(wsRoot ? { workspaceRoot: wsRoot } : {}),
          }),
        'poll:rev',
      );
      const sc = res.structuredContent as
        | { changed?: boolean; unchanged?: boolean; rev?: number; changedBoardIds?: string[] }
        | undefined;
      if (!sc) return;
      const changed = sc.changed === true || sc.unchanged === false;
      if (changed && typeof sc.rev === 'number' && sc.rev > this.host.getCurrentRev()) {
        this.host.onRemoteRevisionChanged(sc.rev, Array.isArray(sc.changedBoardIds) ? sc.changedBoardIds : []);
      }
    } catch {
      // Non-fatal transient poll miss
    } finally {
      this.pollingInFlight = false;
    }
  }

  public async loadNativeManifest(): Promise<boolean> {
    if (this.disposed || !this.host.bridge.isConnected()) return false;
    const wsRoot = this.host.getActiveWorkspaceRoot();
    const args = wsRoot ? { workspaceRoot: wsRoot } : {};

    let res: ToolCallResult | null = null;
    let firstError: string | null = null;

    try {
      const primary = await this.host.scheduler.schedule('inspect', () =>
        this.host.bridge.callServerTool('design_app_get_manifest', args),
      );
      if (!primary.isError) {
        res = primary;
      } else {
        firstError = String(primary.content?.[0]?.text ?? 'design_app_get_manifest failed');
      }
    } catch (err) {
      firstError = err instanceof Error ? err.message : String(err);
    }

    // Fallback to `design_open_canvas` when connected to a live stdio MCP server
    // that does not register the native-only `design_app_get_manifest` alias.
    if (!res) {
      try {
        const fallback = await this.host.scheduler.schedule('inspect', () =>
          this.host.bridge.callServerTool('design_open_canvas', args),
        );
        if (fallback.isError) {
          this.host.onLoadError(
            String(fallback.content?.[0]?.text ?? firstError ?? 'Unable to load design manifest from host.'),
          );
          return false;
        }
        res = fallback;
      } catch (err) {
        this.host.onLoadError(
          err instanceof Error
            ? err.message
            : (firstError ?? 'Unable to reach host workspace. Tap Try again.'),
        );
        return false;
      }
    }

    if (this.disposed) return false;
    this.host.onLoadRecovered();
    this.host.onIngestToolResult(res);
    return true;
  }

  // Only hydrate compiler-listed images. A data-ag-asset attribute in authored
  // markup alone must never trigger a workspace file read.
  public hydrateImages(shadow: ShadowRoot, assets: CachedBoardHtml['externalAssets']): void {
    const root = this.host.getActiveWorkspaceRoot();
    if (!root || !assets?.length || this.disposed) return;
    const images = shadow.querySelectorAll<HTMLImageElement>('img[data-ag-asset]');
    for (const asset of assets) {
      if (!asset.mimeType.startsWith('image/') || !asset.relPath.startsWith('assets/')) continue;
      const targets = Array.from(images).filter(img => img.dataset.agAsset === asset.relPath);
      if (!targets.length) continue;
      const key = JSON.stringify([root, asset.relPath, asset.sizeBytes]);
      let pending = this.pendingImages.get(key);
      if (!pending) {
        pending = this.readImage(root, asset.relPath, asset.sizeBytes, asset.mimeType)
          .finally(() => this.pendingImages.delete(key));
        this.pendingImages.set(key, pending);
      }
      void pending.then(uri => {
        if (this.disposed || root !== this.host.getActiveWorkspaceRoot()) return;
        for (const img of targets) {
          if (img.isConnected && !img.getAttribute('src')) img.src = uri;
        }
      }).catch(() => { /* Keep the alt text when a local asset is unavailable. */ });
    }
  }

  private async readImage(workspaceRoot: string, relPath: string, size: number, mime: string): Promise<string> {
    // Whole three-byte groups make the base64 chunks directly concatenable.
    const length = 384 * 1024;
    const chunks: string[] = [];
    let hash: string | undefined;
    for (let offset = 0; offset < size; offset += length) {
      if (this.disposed || workspaceRoot !== this.host.getActiveWorkspaceRoot()) throw new Error('Workspace changed');
      const res = await this.host.scheduler.schedule('hydrate', () =>
        this.host.bridge.callServerTool('design_app_read_asset_chunk', { workspaceRoot, relPath, offset, length }));
      const chunk = res.structuredContent as AssetChunkResult | undefined;
      if (!chunk || chunk.offset !== offset || chunk.totalBytes !== size || chunk.mimeType !== mime ||
          chunk.length !== Math.min(length, size - offset) || (hash && chunk.sha256 !== hash)) {
        throw new Error('Image changed during transfer');
      }
      hash = chunk.sha256;
      chunks.push(chunk.base64Chunk);
    }
    return `data:${mime};base64,${chunks.join('')}`;
  }

  public async fetchBoardsBatch(boardIds: string[]): Promise<void> {
    if (this.disposed || !this.host.bridge.isConnected()) return;
    const needed = boardIds.filter((id) => !this.fetchingBoards.has(id)).slice(0, BOARD_FETCH_BATCH_SIZE);
    if (needed.length === 0) return;

    for (const id of needed) this.fetchingBoards.add(id);
    try {
      const wsRoot = this.host.getActiveWorkspaceRoot();
      const res = await this.host.scheduler.schedule(
        'hydrate',
        () =>
          this.host.bridge.callServerTool('design_app_get_boards', {
            boardIds: needed,
            ...(wsRoot ? { workspaceRoot: wsRoot } : {}),
          }),
        `boards:${needed.join(',')}`,
      );
      const sc = res.structuredContent as
        | {
            boards?: RawBoardsPayload;
            tokensCss?: string;
            packCss?: string;
            tweaks?: unknown;
            tweaksCss?: string;
            comments?: unknown;
            resolvedPacks?: { mergedCss?: string; mergedTokensCss?: string };
          }
        | undefined;
      if (!sc || this.disposed || wsRoot !== this.host.getActiveWorkspaceRoot()) return;

      const resolvedPackCss =
        typeof sc.packCss === 'string'
          ? sc.packCss
          : typeof sc.resolvedPacks?.mergedCss === 'string'
            ? sc.resolvedPacks.mergedCss
            : typeof sc.resolvedPacks?.mergedTokensCss === 'string'
              ? sc.resolvedPacks.mergedTokensCss
              : undefined;

      if (
        sc.tokensCss !== undefined ||
        resolvedPackCss !== undefined ||
        sc.tweaks !== undefined ||
        sc.tweaksCss !== undefined ||
        sc.comments !== undefined
      ) {
        this.host.onSharedAssetsFetched?.({
          ...(typeof sc.tokensCss === 'string' ? { tokensCss: sc.tokensCss } : {}),
          ...(resolvedPackCss !== undefined ? { packCss: resolvedPackCss } : {}),
          ...(sc.tweaks !== undefined ? { tweaks: sc.tweaks } : {}),
          ...(typeof sc.tweaksCss === 'string' ? { tweaksCss: sc.tweaksCss } : {}),
          ...(sc.comments !== undefined ? { comments: sc.comments } : {}),
        });
      }

      if (!sc.boards) return;

      const fetched = normalizeBoardsBatchResponse(sc.boards, (id) => this.host.getBoardContentHash(id));
      if (fetched.length > 0) {
        this.host.onBoardsFetched(fetched);
      }
    } catch {
      // Transient fetch abort on close/reload
    } finally {
      for (const id of needed) this.fetchingBoards.delete(id);
    }
  }

  public async fetchSnapshotsBatch(boardIds: string[]): Promise<void> {
    if (this.disposed || !this.host.bridge.isConnected()) return;
    const needed = boardIds
      .filter((id) => !this.fetchingSnapshots.has(id))
      .slice(0, SESSION_SNAPSHOT_BATCH_SIZE);
    if (needed.length === 0) return;

    for (const id of needed) this.fetchingSnapshots.add(id);
    try {
      const wsRoot = this.host.getActiveWorkspaceRoot();
      const res = await this.host.scheduler.schedule(
        'snapshot',
        () =>
          this.host.bridge.callServerTool('design_app_get_snapshots', {
            boardIds: needed,
            maxWidth: 360,
            ...(wsRoot ? { workspaceRoot: wsRoot } : {}),
          }),
        `snaps:${needed.join(',')}`,
      );
      const sc = res.structuredContent as
        | {
            snapshots?:
              | Record<string, { mime?: string; mimeType?: string; base64?: string; dataUri?: string; hash?: string }>
              | Array<{
                  boardId?: string;
                  id?: string;
                  mime?: string;
                  mimeType?: string;
                  base64?: string;
                  dataUri?: string;
                  hash?: string;
                }>;
          }
        | undefined;
      if (!sc?.snapshots || this.disposed) return;

      const entries: Array<[string, { mime?: string; mimeType?: string; base64?: string; dataUri?: string; hash?: string }]> =
        Array.isArray(sc.snapshots)
          ? sc.snapshots
              .filter((s) => Boolean(s.boardId || s.id))
              .map((s) => [String(s.boardId ?? s.id), s])
          : Object.entries(sc.snapshots);

      const normalized: SnapshotEntryPayload[] = [];
      for (const [id, snap] of entries) {
        const mime = snap.mimeType || snap.mime || 'image/webp';
        const dataUri = snap.dataUri || (snap.base64 ? `data:${mime};base64,${snap.base64}` : '');
        if (!dataUri) continue;
        normalized.push({
          boardId: id,
          hash: snap.hash ?? this.host.getBoardContentHash(id),
          dataUri,
        });
      }
      if (normalized.length > 0) {
        this.host.onSnapshotsFetched(normalized);
      }
    } catch {
      // Non-fatal snapshot miss
    } finally {
      for (const id of needed) this.fetchingSnapshots.delete(id);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopRevisionPoller();
    this.ac.abort();
    this.fetchingBoards.clear();
    this.fetchingSnapshots.clear();
  }
}
