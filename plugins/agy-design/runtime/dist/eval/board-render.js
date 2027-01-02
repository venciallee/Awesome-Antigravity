import { lstatSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { boardControllerScript, collectReferencedStarterScripts } from '../compiler/preview.js';
import { compileBoard } from '../compiler/index.js';
import { findChromiumBinary, RawCdpClient } from '../export/cdp.js';
import { resolveActivePacks } from '../packs/index.js';
import { rendersDir, renderStem } from '../storage/render-files.js';
import {
  atomicWriteFile, getDesignDir, readManifest, readTokensCss, readTweaks,
} from '../storage/workspace.js';
import { buildTweaksLayerCss, wrapBoardHtmlForProbe } from './cdp-probes.js';
import { captureJpeg, shareOfBudget } from './image-budget.js';
import { filterPackIdsForBoardPlatform, inlineLocalAssetsForCdpProbe } from './index.js';
import { controllerImages, mountImages, previewOrigin } from './preview-assets.js';

/** As in design_probe, so that both pictures agree. */
const DEVICE_SCALE = 2;

/** The longest that rendering may delay a save, including the wait for earlier renders. */
export const BOARD_RENDER_TIMEOUT_MS = 8_000;
export const NO_BROWSER_ERROR = 'Chrome or Chromium not found; set AGY_CHROME_PATH';

// A save must not fetch anything remote just to draw a picture. The paused requests in photograph()
// enforce that. This policy is a second layer and also covers what Fetch does not see, such as WebSocket.
const LOCAL_ONLY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; ` +
  `script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: ${previewOrigin}; ` +
  `font-src data:; media-src data: blob:; form-action 'none'">`;

// Jump to the end of entrances. Endless animations cannot finish and stay as they are.
const FINISH_ANIMATIONS = `document.getAnimations().forEach(a => { try { a.finish(); } catch {} })`;

                              
                                   
               
               
 

/** Writes a file in .design/.cache/renders/, optionally moving the current regular file to `previous`. Never writes through a link. */
export function writeRenderFile(workspaceRoot        , name        , bytes        , previous         )         {
  const dir = rendersDir(workspaceRoot, { create: true }) ;
  const entryOf = (entry        ) => lstatSync(join(dir, entry), { throwIfNoEntry: false });
  for (const entry of previous ? [name, previous] : [name]) {
    const found = entryOf(entry);
    if (found && !found.isFile() && !found.isSymbolicLink()) {
      throw new Error(`.design/.cache/renders/${entry} is not a regular file`);
    }
  }
  const file = join(dir, name);
  if (previous && entryOf(name)?.isFile()) renameSync(file, join(dir, previous));
  atomicWriteFile(file, bytes);
  return relative(workspaceRoot, join(getDesignDir(workspaceRoot), '.cache', 'renders', name)).replace(/\\/g, '/');
}

/** Writes the board's render and keeps the one that it replaces as <id>.prev.jpg. Never writes through a link. */
export function storeRender(workspaceRoot        , boardId        , jpeg        )         {
  const stem = renderStem(boardId);
  return writeRenderFile(workspaceRoot, `${stem}.jpg`, jpeg, `${stem}.prev.jpg`);
}

// The same document that design_probe photographs, so that both pictures agree.
export function buildPage(workspaceRoot        , boardId        , pluginRoot        ) {
  const designDir = getDesignDir(workspaceRoot);
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) throw new Error(`board "${boardId}" not found`);
  const { html, js, layers } = compileBoard(workspaceRoot, boardId, { bypassCache: true });
  const css = [layers?.componentsCss, layers?.boardCss].filter(Boolean).join('\n\n');
  const starters = collectReferencedStarterScripts(pluginRoot, html);
  const packs = resolveActivePacks(pluginRoot, workspaceRoot,
    filterPackIdsForBoardPlatform(manifest.activePacks, board.platform));
  const body = inlineLocalAssetsForCdpProbe(designDir, `<style>\n${css}\n</style>\n${html}`) +
    (starters ? `<script>${starters}</script>` : '') + boardControllerScript(js);
  const page = wrapBoardHtmlForProbe(board, body, readTokensCss(workspaceRoot), packs.mergedTokensCss,
    buildTweaksLayerCss(readTweaks(workspaceRoot)));
  return { board, page, images: controllerImages(designDir, js) };
}

/** Puts the policy before everything else, because a script above <head> would run without it. */
export function addPolicy(page        , base        )         {
  const doctype = /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(page)?.[0] ?? '';
  return doctype + LOCAL_ONLY + base + page.slice(doctype.length);
}

async function photograph(
  { board, page, images }                              , chromePath        , timeoutMs        , signal             ,
)                  {
  signal.throwIfAborted();
  const client = new RawCdpClient({ chromePath, width: board.w, height: board.h, timeoutMs, offline: true });
  const stop = () => { void client.close(); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    await client.launch();
    await client.setViewport(board.w, board.h, DEVICE_SCALE, ['ios', 'android', 'miniprogram'].includes(board.platform));
    const { base } = await mountImages(client, images, { offline: true });
    await client.setContent(addPolicy(page, images.size ? base : ''));
    await client.evaluate(FINISH_ANIMATIONS);
    await client.waitReady();
    return await captureJpeg(client, board, shareOfBudget(1), DEVICE_SCALE);
  } finally {
    signal.removeEventListener('abort', stop);
    await client.close();
  }
}

// One browser at a time. Renders finish in the order of their saves.
let queue                   = Promise.resolve();

/** Photographs the board as it is now. Rejects, without storing anything, when that is not possible in time. */
export async function renderSavedBoard(
  workspaceRoot        , boardId        , opts                                            ,
)                       {
  const timeoutMs = opts.timeoutMs ?? BOARD_RENDER_TIMEOUT_MS;
  const chromePath = findChromiumBinary();
  if (!chromePath) throw new Error(NO_BROWSER_ERROR);
  const page = buildPage(workspaceRoot, boardId, opts.pluginRoot);

  const abort = new AbortController();
  let timer                                           ;
  const expiry = new Promise       ((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`timed out after ${timeoutMs} ms`);
      abort.abort(error);
      reject(error);
    }, timeoutMs);
  });
  const work = queue.then(async () => {
    const jpeg = await photograph(page, chromePath, timeoutMs, abort.signal);
    abort.signal.throwIfAborted();
    return { path: storeRender(workspaceRoot, boardId, jpeg), jpeg };
  });
  const result = Promise.race([work, expiry]).finally(() => clearTimeout(timer));
  queue = result.catch(() => {});
  return result;
}
