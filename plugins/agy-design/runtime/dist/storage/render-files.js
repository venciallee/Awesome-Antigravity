import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { getDesignDir } from './topology.js';

/** File name of a board's pictures, without the extension. Never contains a dot or a path separator. */
export function renderStem(boardId        )         {
  return boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/**
 * The directory of saved renders, or null when there is none and `create` is not set. A workspace can
 * come from someone else, so this throws when a link below .design would lead the caller elsewhere.
 */
export function rendersDir(workspaceRoot        , opts                       = {})                {
  let dir = realpathSync(getDesignDir(workspaceRoot));
  for (const part of ['.cache', 'renders']) {
    dir = join(dir, part);
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new Error('.design/.cache/renders is reached through a link');
    if (entry) continue;
    if (!opts.create) return null;
    mkdirSync(dir);
  }
  return dir;
}
