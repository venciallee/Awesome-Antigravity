import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { pageUrl } from '../../src/hub/access.ts';
import { startPreviewHub, type PreviewHubHandle, type PreviewHubOptions } from '../../src/hub/server.ts';

/** A throwaway state directory, so that a test never reads or creates the key of the user who runs it. */
export function isolateState(t: TestContext): string {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-access-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export async function openHub(t: TestContext, options: PreviewHubOptions): Promise<PreviewHubHandle> {
  const hub = await startPreviewHub(options);
  t.after(() => hub.close());
  return hub;
}

function keyFromLink(link: string): string {
  return new URLSearchParams(new URL(link).hash.slice(1)).get('page') ?? '';
}

/** What a preview page sends after it was opened with this link from an MCP server. */
export function pageHeadersFromLink(link: string): Record<string, string> {
  return { 'content-type': 'application/json', authorization: `Bearer ${keyFromLink(link)}` };
}

/** The same for a Hub in this process, which has the key of the current state directory. */
export function pageHeaders(baseUrl: string): Record<string, string> {
  return pageHeadersFromLink(pageUrl(baseUrl, {}).href);
}

/** The address that a page opened with this link uses to read `path`. */
export function signedPath(link: string, path: string, at: number | string = Date.now()): string {
  const address = `${path}${path.includes('?') ? '&' : '?'}at=${at}`;
  return `${address}&sig=${createHmac('sha256', keyFromLink(link)).update(address).digest('hex')}`;
}
