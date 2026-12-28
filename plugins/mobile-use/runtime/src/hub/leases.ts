import type { ServerResponse } from 'node:http';
import type { Platform } from '../drivers/types.ts';

export interface PreviewTarget {
  platform: Platform;
  deviceId: string;
}

export interface WindowInfo {
  windowId: string;
  /** The folder whose project settings this window's preview page shows. */
  projectRoot?: string;
  previews: readonly PreviewTarget[];
  work?: readonly PreviewTarget[];
}

export type LeaseEvent = 'joined' | 'replacing';

interface Lease {
  readonly info: WindowInfo;
  readonly stream: ServerResponse;
}

const WINDOW_ID = /^[\w-]{1,64}$/;
const PLATFORMS: readonly Platform[] = ['ios', 'watchos', 'android'];

export function matchesTarget(target: PreviewTarget, filter: Partial<PreviewTarget>): boolean {
  return (filter.platform === undefined || filter.platform === target.platform) &&
    (filter.deviceId === undefined || filter.deviceId === target.deviceId);
}

function parseTarget(value: unknown): PreviewTarget {
  const { platform, deviceId } = (value ?? {}) as Record<string, unknown>;
  const known = PLATFORMS.find((item) => item === platform);
  if (!known || typeof deviceId !== 'string' || !deviceId) throw new Error('Each preview needs a platform and deviceId.');
  return { platform: known, deviceId };
}

export function parseWindowId(value: unknown): string {
  if (typeof value !== 'string' || !WINDOW_ID.test(value)) throw new Error('windowId is missing or invalid.');
  return value;
}

export function parseWindowInfo(value: unknown): WindowInfo {
  const { windowId, projectRoot, previews = [], work = [] } = (value ?? {}) as Record<string, unknown>;
  if (projectRoot !== undefined && typeof projectRoot !== 'string') throw new Error('projectRoot must be a string.');
  if (!Array.isArray(previews)) throw new Error('previews must be a list.');
  if (!Array.isArray(work)) throw new Error('work must be a list.');
  return { windowId: parseWindowId(windowId), projectRoot, previews: previews.map(parseTarget), work: work.map(parseTarget) };
}

/**
 * The windows that use this Hub. A lease is one open response, and it ends when that connection closes.
 * A window that crashes therefore loses its lease at once, without heartbeats.
 */
export class WindowLeases {
  private readonly leases = new Map<string, Lease>();

  has(windowId: string) { return this.leases.has(windowId); }

  isWorking(platform: Platform, deviceId: string): boolean {
    return [...this.leases.values()].some(({ info }) =>
      info.work?.some(target => matchesTarget(target, { platform, deviceId })));
  }

  get size(): number {
    return this.leases.size;
  }

  open(info: WindowInfo, stream: ServerResponse): void {
    // The window gave up while its request was read. Its lease would never end.
    if (stream.destroyed) return;
    const previous = this.leases.get(info.windowId);
    this.leases.set(info.windowId, { info, stream });
    previous?.stream.end();
    stream.once('close', () => {
      if (this.leases.get(info.windowId)?.stream === stream) this.leases.delete(info.windowId);
    });
    stream.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    this.send(stream, 'joined');
  }

  /** Returns false if the window has no lease. */
  update(info: WindowInfo): boolean {
    const lease = this.leases.get(info.windowId);
    if (!lease) return false;
    this.leases.set(info.windowId, { ...lease, info });
    return true;
  }

  release(windowId: string): void {
    const lease = this.leases.get(windowId);
    this.leases.delete(windowId);
    lease?.stream.end();
  }

  countOthers(windowId: string): number {
    return this.leases.size - (this.leases.has(windowId) ? 1 : 0);
  }

  projectRoot(windowId: string | null): string | undefined {
    return windowId ? this.leases.get(windowId)?.info.projectRoot : undefined;
  }

  work(windowId: string): readonly PreviewTarget[] {
    return this.leases.get(windowId)?.info.work ?? [];
  }

  previews(windowId: string): readonly PreviewTarget[] {
    return this.leases.get(windowId)?.info.previews ?? [];
  }

  isPreviewedByOthers(windowId: string, target: PreviewTarget): boolean {
    return [...this.leases.values()].some(({ info }) =>
      info.windowId !== windowId && info.previews.some((preview) => matchesTarget(preview, target)));
  }

  announce(event: LeaseEvent): void {
    for (const { stream } of this.leases.values()) this.send(stream, event);
  }

  private send(stream: ServerResponse, event: LeaseEvent): void {
    if (!stream.writableEnded) stream.write(`${JSON.stringify({ event })}\n`);
  }
}
