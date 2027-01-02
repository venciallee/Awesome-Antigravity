import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { getDesignDir, sha256Hex } from './topology.ts';

/**
 * File name of a board's pictures, without the extension. Never contains a dot or a path separator.
 * An id that had to be cleaned gets part of its hash, because several ids can clean to the same text.
 */
export function renderStem(boardId: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(boardId)) return boardId;
  return `${boardId.replace(/[^a-zA-Z0-9_-]/g, '-')}-${sha256Hex(boardId).slice(0, 8)}`;
}

/**
 * The directory of saved renders, or null when there is none and `create` is not set. A workspace can
 * come from someone else, so this throws when a link below .design would lead the caller elsewhere, or when a file is in the way.
 */
export function rendersDir(workspaceRoot: string, opts: { create?: boolean } = {}): string | null {
  let dir = realpathSync(getDesignDir(workspaceRoot));
  for (const part of ['.cache', 'renders']) {
    dir = join(dir, part);
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new Error('.design/.cache/renders is reached through a link');
    if (entry && !entry.isDirectory()) throw new Error(`.design/.cache${part === 'renders' ? '/renders' : ''} is not a directory`);
    if (entry) continue;
    if (!opts.create) return null;
    mkdirSync(dir);
  }
  return dir;
}
