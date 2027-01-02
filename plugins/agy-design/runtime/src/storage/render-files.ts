import { join } from 'node:path';
import { getDesignDir } from './topology.ts';

export function rendersDir(workspaceRoot: string): string {
  return join(getDesignDir(workspaceRoot), '.cache', 'renders');
}

/** File name of a board's renders, without `.jpg` or `.prev.jpg`. Never contains a dot. */
export function renderStem(boardId: string): string {
  return boardId.replace(/[^a-zA-Z0-9_-]/g, '-');
}
