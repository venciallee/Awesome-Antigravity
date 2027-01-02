import { join } from 'node:path';
import { getDesignDir } from './topology.js';

export function rendersDir(workspaceRoot        )         {
  return join(getDesignDir(workspaceRoot), '.cache', 'renders');
}

/** File name of a board's renders, without `.jpg` or `.prev.jpg`. Never contains a dot. */
export function renderStem(boardId        )         {
  return boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
}
