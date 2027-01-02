import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
                                                     

const raster                         = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
};
export const previewOrigin = 'https://agy-preview.invalid';
                                                                           

/** Only package explicit local raster paths. Never open a file named by a browser request. */
export function controllerImages(designDir        , logic        )                            {
  const images = new Map                      ();
  const paths = /(?:["'`])(?:\.\.\/|\.\/|\.design\/)?(assets\/[\p{L}\p{N} _./-]+\.(?:jpe?g|png|webp|avif|gif))(?:[?#][^"'`\r\n]*)?["'`]/giu;
  let remaining = 24 * 1024 * 1024;
  for (const match of logic.matchAll(paths)) {
    const path = match[1];
    if (!path || path.split('/').includes('..') || images.has(path)) continue;
    const mime = raster[extname(path).toLowerCase()];
    if (!mime) continue;
    try {
      const root = join(realpathSync(designDir), 'assets');
      const file = realpathSync(resolve(designDir, path));
      if (!file.startsWith(root + sep)) continue;
      const stat = statSync(file);
      if (!stat.isFile() || stat.size > Math.min(remaining, 4 * 1024 * 1024)) continue;
      const bytes = readFileSync(file);
      images.set(path, { bytes, mime, digest: createHash('sha256').update(bytes).digest('hex') });
      remaining -= bytes.length;
    } catch {
      // Preserve normal broken-image findings when the file is absent or unreadable.
    }
  }
  return images;
}

/**
 * A virtual base URL preserves the controller's original src and comparison semantics.
 * With `offline`, every request of the page is paused and all but the mounted images fail.
 */
export async function mountImages(client              , images                           , opts                        = {}) {
  const unsubscribe = client.on('Fetch.requestPaused', params => {
    const request = params.request                   ;
    const requestId = params.requestId;
    let image                          ;
    try {
      const url = new URL(request.url);
      if (url.origin === previewOrigin && params.resourceType === 'Image') {
        image = images.get(decodeURIComponent(url.pathname).slice(1).replace(/^previews\/(?:\.design\/)?/, ''));
      }
    } catch { /* reject malformed paths */ }
    const action = image
      ? client.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200, body: image.bytes.toString('base64'),
          responseHeaders: [{ name: 'Content-Type', value: image.mime }, { name: 'Cache-Control', value: 'no-store' }],
        })
      // An aborted navigation keeps the current page. Any other reason replaces it with an error page.
      : client.send('Fetch.failRequest', { requestId, errorReason: opts.offline ? 'Aborted' : 'BlockedByClient' });
    void action.catch(() => { /* navigation or teardown cancelled this request */ });
  });
  try {
    await client.send('Fetch.enable', { patterns: [{ urlPattern: opts.offline ? '*' : previewOrigin + '/*' }] });
  } catch (error) {
    unsubscribe();
    throw error;
  }
  return {
    base: '<base href="' + previewOrigin + '/previews/">',
    dispose: async () => {
      try { await client.send('Fetch.disable'); } finally { unsubscribe(); }
    },
  };
}
