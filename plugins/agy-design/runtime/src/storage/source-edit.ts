import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { sanitizeLogicJsForClassicScript } from '../export/standalone-html.ts';
import { Script } from 'node:vm';
import { resolveDesignPath, sha256Hex } from './topology.ts';
import { boardStem, candidateBoardFileStems } from './board-files.ts';
import type { BoardEntry } from '../types.ts';

export interface SourceEdit {
  layer: 'html' | 'css' | 'logicJs';
  expectedHash: string;
  replacements: { find: string; replace: string }[];
}

type EditableBoard = BoardEntry & { cssFile?: string; logicFile?: string };

export function layerSource(
  root: string,
  board: EditableBoard,
  layer: SourceEdit['layer'],
): { file: string; text: string; hash: string } | null {
  const stem = boardStem(board);
  const rel =
    layer === 'html'
      ? board.file
      : layer === 'css'
        ? (board.cssFile ?? `boards/${stem}.css`)
        : (board.logicFile ?? `logic/${stem}.js`);
  const canonicalPaths = candidateBoardFileStems(board.id).map((s) =>
    layer === 'logicJs' ? `logic/${s}.js` : `boards/${s}.${layer}`,
  );
  if (!canonicalPaths.includes(rel)) return null;
  const file = resolveDesignPath(root, rel);
  if (!existsSync(file) || realpathSync(file) !== resolve(realpathSync(root), '.design', rel)) return null;
  const text = readFileSync(file, 'utf8');
  return { file, text, hash: sha256Hex(text) };
}

export function layerHashes(root: string, board: EditableBoard): Partial<Record<SourceEdit['layer'], string>> {
  if (board.renderMode === 'webgl-3d') return {};
  const result: Partial<Record<SourceEdit['layer'], string>> = {};
  for (const layer of ['html', 'css', 'logicJs'] as const) {
    const source = layerSource(root, board, layer);
    if (source) result[layer] = source.hash;
  }
  return result;
}

// All matches refer to the original snapshot. Validate the entire batch before the atomic rename.
export function editSource(text: string, edit: SourceEdit): string {
  if (typeof edit.expectedHash !== 'string' || edit.expectedHash !== sha256Hex(text)) {
    throw Object.assign(new Error('Layer changed. Read the latest layer hash and source before editing.'), { code: 'OCC_CONFLICT' });
  }
  if (!Array.isArray(edit.replacements) || !edit.replacements.length || edit.replacements.length > 32) {
    const count = Array.isArray(edit.replacements) ? edit.replacements.length : 'a non-array';
    throw new Error('Expected 1–32 literal replacements in sourceEdit.replacements, received ' + count +
      '. Supply [{"find":"unique original fragment","replace":"new fragment"}]. No edits applied.');
  }
  const spans = edit.replacements.map((pair, index) => {
    if (typeof pair?.find !== 'string' || !pair.find || typeof pair.replace !== 'string') {
      throw new Error('Expected sourceEdit.replacements[' + index + '] to contain a non-empty find and a string replace. Received ' +
        (Array.isArray(pair) ? 'an array' : typeof pair) + '. No edits applied. For a single change use replacements: [{"find":"old value","replace":"new value"}].');
    }
    const start = text.indexOf(pair.find);
    if (start < 0 || text.indexOf(pair.find, start + 1) !== -1) {
      const reason = start < 0 ? 'no match. Read the current layer' : 'multiple matches. Include unique surrounding text';
      throw new Error('Expected one exact match per edit. Replacement ' + (index + 1) + ' has ' + reason + '. No edits applied.');
    }
    return { start, end: start + pair.find.length, value: pair.replace };
  }).sort((a, b) => a.start - b.start);
  let cursor = 0, next = '';
  for (const span of spans) {
    if (span.start < cursor) throw new Error('Overlapping replacements');
    next += text.slice(cursor, span.start) + span.value;
    cursor = span.end;
  }
  next += text.slice(cursor);
  if (edit.layer === 'logicJs') {
    validateController(next);
  }
  return next;
}

export function validateController(next: string) {
  // Parse only. Never run an authored controller in the Node host.
  if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(next)) throw new Error('Controller violates preview CSP');
  const binding = next.trimStart().startsWith('/* @agy-game */') ? 'const agyGame = {};' : '';
  new Script(`(function(boardRoot, onAction) {\n${binding}\n${sanitizeLogicJsForClassicScript(next)}\n})`);
}
