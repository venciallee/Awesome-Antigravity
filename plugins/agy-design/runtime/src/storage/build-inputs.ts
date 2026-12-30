import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  mkdtempSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDesignDir, resolveDesignPath, sha256Hex, atomicWriteFile, atomicWriteJson } from './topology.ts';
import type { BoardEntry, CanvasManifest } from '../types.ts';
import { resolveActivePacks } from '../packs/index.ts';

export const buildVersion = '2.5.1';
export const pluginDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export function readDependency(root: string, rel: string): Buffer | undefined {
  const file = resolveDesignPath(root, rel);
  if (!existsSync(file)) return;
  const dir = realpathSync(getDesignDir(root));
  if (realpathSync(file) !== resolve(dir, rel) || !lstatSync(file).isFile()) {
    throw new Error('Expected local design file: ' + rel);
  }
  return readFileSync(file);
}

export function packIdentity(root: string, ids: string[], plugin = pluginDirectory) {
  const packs = resolveActivePacks(plugin, root, ids);
  return sha256Hex(JSON.stringify([buildVersion, ids, packs.mergedTokensCss, packs.mergedRules]));
}

export function sourceInputs(root: string, board: BoardEntry & { cssFile?: string; logicFile?: string }) {
  const files = new Map<string, Buffer>();
  const parts = new Set<string>();
  const safe = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
  const visit = (rel: string) => {
    if (files.has(rel)) return;
    const bytes = readDependency(root, rel);
    if (!bytes) return;
    files.set(rel, bytes);
    if (rel.startsWith('assets/')) return;
    const body = bytes.toString('utf8');
    for (const match of body.matchAll(/<ag-part\b[^>]*?\s(?:src|name)\s*=\s*["']([^"']+)["']/gi)) {
      const name = match[1]!
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!name || parts.has(name)) continue;
      parts.add(name);
      visit('components/' + name + '.html');
      visit('components/' + name + '.css');
    }
    for (const m of body.matchAll(/<ag-icon\b[^>]*?\bname=["']([\w-]+)["']/gi))
      visit('assets/icons/' + m[1] + '.svg');
    // Resolve references relative to .design/boards, .design/components or the design root.
    for (const m of body.matchAll(
      /(?:["'(=]\s*)(?:\.\.\/|\.\/|\.design\/)?(assets\/[^"'\x60()?#<>\r\n]+)(?=["'\x60)?#>])/gi,
    )) {
      const key = m[1]!.trim();
      if (key.includes('\\') || key.split('/').includes('..')) continue;
      visit(key);
    }
  };
  visit(board.file);
  if (!board.file.endsWith('.scene.json')) {
    visit(board.cssFile ?? 'boards/' + safe + '.css');
    visit(board.logicFile ?? 'logic/' + safe + '.js');
  }
  // Legacy components can install global CSS. New scoped styles only apply to consumers.
  const dir = join(getDesignDir(root), 'components');
  if (existsSync(dir))
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.css') || file.startsWith('.')) continue;
      if (globalStyle(root, file.slice(0, -4))) visit('components/' + file);
    }
  return { files, parts };
}

export function globalStyle(root: string, name: string): boolean {
  const file = readDependency(root, 'components/' + name + '.meta.json');
  return !file || JSON.parse(file.toString()).styleScope !== 'consumers';
}

export function approvedRoot(root: string, board: BoardEntry): string {
  const key = board.approvedBuild;
  if (!key || !['approved', 'implemented'].includes(board.status ?? '')) return root;
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid approval key');
  const rel = 'approvals/' + key;
  if (!readDependency(root, rel + '/.design/canvas.json'))
    throw Error('Missing approved revision. Restore its snapshot before rendering.');
  return resolveDesignPath(root, rel);
}

// Publish the snapshot directory before its pointer. An interrupted write cannot alter a live approval.
export function freezeBoard(root: string, manifest: CanvasManifest, board: BoardEntry): string {
  const { files, parts } = sourceInputs(root, board);
  for (const file of ['tokens.json', 'tokens.css', 'tweaks.json', 'ue-spec.json']) {
    const bytes = readDependency(root, file);
    if (bytes) files.set(file, bytes);
  }
  for (const name of parts) {
    const rel = 'components/' + name + '.meta.json';
    const meta = readDependency(root, rel);
    if (meta) files.set(rel, meta);
  }
  const packs = resolveActivePacks(pluginDirectory, root, manifest.activePacks ?? []);
  files.set(
    'approved-pack.json',
    Buffer.from(JSON.stringify({ css: packs.mergedTokensCss, rules: packs.mergedRules })),
  );
  const copy = { ...board, approvedBuild: undefined };
  const snapshot = { ...manifest, formatVersion: 1, boards: { [board.id]: copy }, edges: {}, sections: {} };
  const key = sha256Hex(
    JSON.stringify([buildVersion, snapshot, Array.from(files, ([k, b]) => [k, sha256Hex(b)])]),
  );
  const dir = resolveDesignPath(root, 'approvals');
  mkdirSync(dir, { recursive: true });
  if (realpathSync(dir) !== join(realpathSync(getDesignDir(root)), 'approvals'))
    throw Error('Invalid approval directory');
  const out = join(dir, key);
  if (!existsSync(out)) {
    const tmp = mkdtempSync(join(dir, '.publishing-'));
    for (const [rel, data] of files) {
      const dst = resolveDesignPath(tmp, rel);
      mkdirSync(dirname(dst), { recursive: true });
      atomicWriteFile(dst, data);
    }
    atomicWriteJson(resolveDesignPath(tmp, 'canvas.json'), snapshot);
    renameSync(tmp, out);
  }
  return key;
}
