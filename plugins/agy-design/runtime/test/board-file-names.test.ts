import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  applyOps,
  copyBoard,
  editBoardLayer,
  ensureDesignWorkspace,
  findSharedBoardFiles,
  listSnapshots,
  migrateTopologyToV2,
  patchBoard,
  readBoardBundle,
  readComments,
  readManifest,
  upsertBoard,
} from '../src/storage/workspace.ts';
import type { ModularBoardEntry } from '../src/storage/workspace.ts';
import { boardFileStem, sha256Hex } from '../src/storage/topology.ts';
import { runDesignGc } from '../src/storage/gc.ts';
import { compileBoard } from '../src/compiler/index.ts';
import { layerHashes } from '../src/storage/source-edit.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import type { CommentThread, FlowEdge } from '../src/types.ts';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function layers(tag: string) {
  return {
    html: `<main data-ue-id="root-${tag}"><h1 data-ue-id="title-${tag}">Screen ${tag}</h1></main>\n`,
    css: `.screen-${tag} { color: red; }\n`,
    logicJs: `onAction("open-${tag}", () => {});\n`,
  };
}

function saveBoard(ws: string, id: string, tag: string) {
  return upsertBoard(ws, { id, label: `Board ${tag}`, platform: 'web', ...layers(tag) });
}

function assertHolds(ws: string, id: string, tag: string): void {
  const bundle = readBoardBundle(ws, id);
  const want = layers(tag);
  assert.equal(bundle.html, want.html, `HTML of board "${id}"`);
  assert.equal(bundle.css, want.css, `CSS of board "${id}"`);
  assert.equal(bundle.logicJs, want.logicJs, `logic of board "${id}"`);
}

function recordedFiles(ws: string, id: string): string[] {
  const board = readManifest(ws).boards[id] as ModularBoardEntry;
  return [board.file, board.cssFile, board.logicFile].filter((f): f is string => Boolean(f));
}

function designFile(ws: string, rel: string): string {
  return join(ws, '.design', rel);
}

// A workspace as older versions left it: both ids cleaned to "--", so both entries
// point at one set of files, which holds whatever was saved last.
function makeSharedWorkspace(): string {
  const ws = makeTempDir('ag-board-shared-');
  ensureDesignWorkspace(ws);
  const last = layers('last-saved');
  mkdirSync(designFile(ws, 'logic'), { recursive: true });
  writeFileSync(designFile(ws, 'boards/--.html'), last.html);
  writeFileSync(designFile(ws, 'boards/--.css'), last.css);
  writeFileSync(designFile(ws, 'logic/--.js'), last.logicJs);
  const manifestPath = designFile(ws, 'canvas.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = (id: string, uid: string, x: number) => ({
    id, uid, label: id, file: 'boards/--.html', cssFile: 'boards/--.css', logicFile: 'logic/--.js',
    platform: 'web', renderMode: 'shadow-static', x, y: 0, w: 1440, h: 900,
    contentHash: sha256Hex(last.html).slice(0, 12), status: 'draft', zone: 'canonical',
  });
  manifest.boards = { '首页': entry('首页', 'brd_00000001', 0), '设置': entry('设置', 'brd_00000002', 1600) };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return ws;
}

function assertSharedFilesUntouched(ws: string): void {
  const last = layers('last-saved');
  assert.equal(readFileSync(designFile(ws, 'boards/--.html'), 'utf8'), last.html);
  assert.equal(readFileSync(designFile(ws, 'boards/--.css'), 'utf8'), last.css);
  assert.equal(readFileSync(designFile(ws, 'logic/--.js'), 'utf8'), last.logicJs);
}

// A board as an older version saved it: the id "my board" was cleaned to "my-board".
function addLegacyBoard(ws: string, tag: string): void {
  const old = layers(tag);
  writeFileSync(designFile(ws, 'boards/my-board.html'), old.html);
  const manifestPath = designFile(ws, 'canvas.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.boards['my board'] = {
    id: 'my board', uid: 'brd_0000000c', label: 'My board', file: 'boards/my-board.html', platform: 'web',
    renderMode: 'shadow-static', x: 0, y: 0, w: 1440, h: 900, contentHash: sha256Hex(old.html).slice(0, 12),
    status: 'draft',
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

// Two older entries share one HTML file and record no stylesheet or controller. Both files
// exist under the cleaned name, and both boards load them.
function makeImplicitSharedWorkspace(): string {
  const ws = makeTempDir('ag-board-implicit-');
  ensureDesignWorkspace(ws);
  const last = layers('last-saved');
  mkdirSync(designFile(ws, 'logic'), { recursive: true });
  writeFileSync(designFile(ws, 'boards/my-board.html'), last.html);
  writeFileSync(designFile(ws, 'boards/my-board.css'), last.css);
  writeFileSync(designFile(ws, 'logic/my-board.js'), last.logicJs);
  const manifestPath = designFile(ws, 'canvas.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = (id: string, uid: string, x: number) => ({
    id, uid, label: id, file: 'boards/my-board.html', platform: 'web', renderMode: 'shadow-static',
    x, y: 0, w: 1440, h: 900, contentHash: sha256Hex(last.html).slice(0, 12), status: 'draft', zone: 'canonical',
  });
  manifest.boards = {
    'my board': entry('my board', 'brd_00000011', 0),
    'my.board': entry('my.board', 'brd_00000012', 1600),
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return ws;
}

const COLLIDING_PAIRS: Array<[string, string, string]> = [
  ['首页', '设置', 'two ids written only in Chinese characters'],
  ['v1.2', 'v1-2', 'a dot and a hyphen'],
  ['v1-2', 'v1.2', 'a hyphen and a dot, saved in the other order'],
  ['sign in', 'sign.in', 'a space and a dot'],
  ['--', '首页', 'an id that already is the cleaned text'],
  ['Home', 'home', 'ids that differ only in letter case'],
];

describe('Board file names are unique per board', () => {
  for (const [first, second, why] of COLLIDING_PAIRS) {
    it(`keeps HTML, CSS and logic apart for "${first}" and "${second}" (${why})`, () => {
      const ws = makeTempDir('ag-board-names-');
      ensureDesignWorkspace(ws);
      saveBoard(ws, first, 'one');
      saveBoard(ws, second, 'two');

      assertHolds(ws, first, 'one');
      assertHolds(ws, second, 'two');

      // Compare without case: the default macOS and Windows file systems ignore it.
      const a = recordedFiles(ws, first).map((f) => f.toLowerCase());
      const b = recordedFiles(ws, second).map((f) => f.toLowerCase());
      assert.equal(a.length, 3);
      assert.equal(b.length, 3);
      assert.deepEqual(a.filter((f) => b.includes(f)), [], 'no file belongs to both boards');
      assert.deepEqual(findSharedBoardFiles(readManifest(ws)), []);

      // Saving the first board again must not reach the second one.
      saveBoard(ws, first, 'one-again');
      assertHolds(ws, first, 'one-again');
      assertHolds(ws, second, 'two');
    });
  }

  it('keeps the current file names for ids that need no cleaning', () => {
    const ws = makeTempDir('ag-board-names-');
    ensureDesignWorkspace(ws);
    const { board } = saveBoard(ws, 'home_v2-final', 'plain');
    assert.equal(board.file, 'boards/home_v2-final.html');
    assert.equal(board.cssFile, 'boards/home_v2-final.css');
    assert.equal(board.logicFile, 'logic/home_v2-final.js');
    assert.equal(boardFileStem('home_v2-final'), 'home_v2-final');

    const scene = upsertBoard(ws, { id: 'stage3d', platform: '3d', sceneJson: { primitives: [] } });
    assert.equal(scene.board.file, 'boards/stage3d.scene.json');
  });

  it('names a cleaned id after the cleaned text plus a hash of the id', () => {
    assert.match(boardFileStem('首页'), /^---[0-9a-f]{8}$/);
    assert.match(boardFileStem('v1.2'), /^v1-2-[0-9a-f]{8}$/);
    assert.notEqual(boardFileStem('首页'), boardFileStem('设置'));
    assert.equal(boardFileStem('首页'), boardFileStem('首页'));
  });

  it('does not let a copy overwrite a board whose id cleans to the same text', () => {
    const ws = makeTempDir('ag-board-names-');
    ensureDesignWorkspace(ws);
    saveBoard(ws, 'a-b', 'kept');
    saveBoard(ws, 'source', 'copied');
    copyBoard(ws, 'source', 'a b');
    assertHolds(ws, 'a-b', 'kept');
    assertHolds(ws, 'a b', 'copied');
    assert.deepEqual(findSharedBoardFiles(readManifest(ws)), []);
  });

  it('edits one layer of a hashed-name board without touching its twin', () => {
    const ws = makeTempDir('ag-board-names-');
    ensureDesignWorkspace(ws);
    const { board } = saveBoard(ws, '首页', 'one');
    saveBoard(ws, '设置', 'two');

    const hashes = layerHashes(ws, board);
    assert.deepEqual(Object.keys(hashes).sort(), ['css', 'html', 'logicJs']);
    editBoardLayer(ws, '首页', {
      layer: 'css',
      expectedHash: hashes.css!,
      replacements: [{ find: 'red', replace: 'blue' }],
    });
    assert.equal(readBoardBundle(ws, '首页').css, '.screen-one { color: blue; }\n');
    assertHolds(ws, '设置', 'two');
  });

  it('deleting one board leaves the other board with the same cleaned id', () => {
    const ws = makeTempDir('ag-board-names-');
    ensureDesignWorkspace(ws);
    saveBoard(ws, '首页', 'one');
    saveBoard(ws, '设置', 'two');
    const res = applyOps(ws, [{ type: 'board.delete', boardId: '首页' }]);
    assert.equal(res.ok, true);
    assert.equal(readManifest(ws).boards['首页'], undefined);
    assertHolds(ws, '设置', 'two');
  });
});

describe('Board file names through the MCP server', () => {
  it('saves two boards with Chinese ids and reads both back', async () => {
    const ws = makeTempDir('ag-board-mcp-');
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws, pictures: false });
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const reply = (await server.handleMessage({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
      })) as { result: { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } };
      assert.notEqual(reply.result.isError, true, `Tool ${name} failed: ${JSON.stringify(reply.result)}`);
      return reply.result;
    };

    const one = await callTool('design_upsert_board', { id: '首页', platform: 'web', ...layers('one') });
    const two = await callTool('design_upsert_board', { id: '设置', platform: 'web', ...layers('two') });
    assertHolds(ws, '首页', 'one');
    assertHolds(ws, '设置', 'two');

    const previewOne = String(one.structuredContent?.previewFile);
    const previewTwo = String(two.structuredContent?.previewFile);
    assert.notEqual(previewOne.toLowerCase(), previewTwo.toLowerCase());
    assert.match(readFileSync(join(ws, previewOne), 'utf8'), /Screen one/);
    assert.match(readFileSync(join(ws, previewTwo), 'utf8'), /Screen two/);

    const manifest = await callTool('design_get_manifest', { boardId: '首页' });
    const hashes = manifest.structuredContent?.layerHashes as Record<string, string>;
    assert.equal(hashes.html, sha256Hex(layers('one').html));
    assert.equal(hashes.css, sha256Hex(layers('one').css));
    assert.equal(hashes.logicJs, sha256Hex(layers('one').logicJs));
    assert.equal(manifest.structuredContent?.sharedBoardFiles, undefined);
  });

  it('reports boards that already share files', async () => {
    const ws = makeSharedWorkspace();
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws, pictures: false });
    const reply = (await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'design_get_manifest', arguments: {} },
    })) as { result: { content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } };
    const shared = reply.result.structuredContent?.sharedBoardFiles as Array<{ file: string; boardIds: string[] }>;
    assert.deepEqual(shared.map((s) => s.file).sort(), ['boards/--.css', 'boards/--.html', 'logic/--.js']);
    assert.deepEqual([...shared[0]!.boardIds].sort(), ['设置', '首页'].sort());
    assert.match(reply.result.content[0]?.text ?? '', /share/i);
  });
});

describe('Workspaces saved by older versions', () => {
  it('keeps using the file paths a board already records', () => {
    const ws = makeTempDir('ag-board-legacy-');
    ensureDesignWorkspace(ws);
    const old = layers('old');
    mkdirSync(designFile(ws, 'logic'), { recursive: true });
    writeFileSync(designFile(ws, 'boards/my-board.html'), old.html);
    writeFileSync(designFile(ws, 'boards/my-board.css'), old.css);
    writeFileSync(designFile(ws, 'logic/my-board.js'), old.logicJs);
    const manifestPath = designFile(ws, 'canvas.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.boards['my board'] = {
      id: 'my board', uid: 'brd_0000000a', label: 'My board', file: 'boards/my-board.html',
      cssFile: 'boards/my-board.css', logicFile: 'logic/my-board.js', platform: 'web',
      renderMode: 'shadow-static', x: 0, y: 0, w: 1440, h: 900, contentHash: 'x', status: 'draft',
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    assertHolds(ws, 'my board', 'old');
    const before = readdirSync(designFile(ws, 'boards')).sort();
    const { board, separatedFrom } = saveBoard(ws, 'my board', 'new');
    assert.equal(separatedFrom, undefined);
    assert.equal(board.file, 'boards/my-board.html');
    assert.equal(board.cssFile, 'boards/my-board.css');
    assert.equal(board.logicFile, 'logic/my-board.js');
    assert.deepEqual(readdirSync(designFile(ws, 'boards')).sort(), before);
    assertHolds(ws, 'my board', 'new');

    // The layer hashes and single-layer edits still reach the recorded files.
    assert.equal(layerHashes(ws, board).css, sha256Hex(layers('new').css));
  });

  it('gives a board its own files the first time it is saved after sharing', () => {
    const ws = makeSharedWorkspace();
    assert.equal(findSharedBoardFiles(readManifest(ws)).length, 3);

    // Only the HTML is sent: CSS and logic must come along as copies.
    const fresh = layers('fresh');
    const { board, separatedFrom } = upsertBoard(ws, { id: '首页', html: fresh.html });
    assert.deepEqual(separatedFrom?.sharedWith, ['设置']);
    assert.deepEqual([...(separatedFrom?.files ?? [])].sort(), ['boards/--.css', 'boards/--.html', 'logic/--.js']);
    assert.notEqual(board.file, 'boards/--.html');

    const own = readBoardBundle(ws, '首页');
    assert.equal(own.html, fresh.html);
    assert.equal(own.css, layers('last-saved').css);
    assert.equal(own.logicJs, layers('last-saved').logicJs);

    assertSharedFilesUntouched(ws);
    assertHolds(ws, '设置', 'last-saved');
    assert.deepEqual(findSharedBoardFiles(readManifest(ws)), []);

    // The board that stayed behind is now alone in the old files and saves in place.
    const second = saveBoard(ws, '设置', 'two');
    assert.equal(second.separatedFrom, undefined);
    assert.equal(second.board.file, 'boards/--.html');
    assert.equal(readBoardBundle(ws, '首页').html, fresh.html);
  });

  it('separates a sharing board before a patch or a single-layer edit', () => {
    const patched = makeSharedWorkspace();
    patchBoard(patched, { boardId: '首页', textPatch: { ueId: 'title-last-saved', text: 'Patched' } });
    assertSharedFilesUntouched(patched);
    assert.match(readBoardBundle(patched, '首页').html, /Patched/);
    assert.deepEqual(findSharedBoardFiles(readManifest(patched)), []);

    const edited = makeSharedWorkspace();
    const board = readManifest(edited).boards['首页']!;
    editBoardLayer(edited, '首页', {
      layer: 'css',
      expectedHash: layerHashes(edited, board).css!,
      replacements: [{ find: 'red', replace: 'green' }],
    });
    assertSharedFilesUntouched(edited);
    assert.match(readBoardBundle(edited, '首页').css, /green/);

    const ops = makeSharedWorkspace();
    const res = applyOps(ops, [{ type: 'el.setText', boardId: '设置', ueId: 'title-last-saved', text: 'Via ops' }]);
    assert.equal(res.ok, true);
    assertSharedFilesUntouched(ops);
    assert.match(readBoardBundle(ops, '设置').html, /Via ops/);
    assertHolds(ops, '首页', 'last-saved');
  });

  it('keeps shared files when one of the sharing boards is deleted', () => {
    const ws = makeSharedWorkspace();
    const res = applyOps(ws, [{ type: 'board.delete', boardId: '首页' }]);
    assert.equal(res.ok, true);
    assert.equal(readManifest(ws).boards['首页'], undefined);
    assertSharedFilesUntouched(ws);
    assertHolds(ws, '设置', 'last-saved');
  });

  it('keeps a stylesheet and a controller that sharing boards use without recording them', () => {
    const ws = makeImplicitSharedWorkspace();
    const last = layers('last-saved');
    assertHolds(ws, 'my board', 'last-saved');
    assertHolds(ws, 'my.board', 'last-saved');

    // Saving only the HTML must not drop the other two layers of that board.
    const html = '<main data-ue-id="root-new"><h1 data-ue-id="title-new">Saved again</h1></main>\n';
    upsertBoard(ws, { id: 'my board', html });
    const mine = readBoardBundle(ws, 'my board');
    assert.equal(mine.html, html);
    assert.equal(mine.css, last.css);
    assert.equal(mine.logicJs, last.logicJs);
    assertHolds(ws, 'my.board', 'last-saved');

    // The separated board owns copies, so editing its stylesheet leaves the other board's alone.
    const board = readManifest(ws).boards['my board'] as ModularBoardEntry;
    assert.ok(board.cssFile && board.cssFile !== 'boards/my-board.css', `own stylesheet, got ${board.cssFile}`);
    assert.ok(board.logicFile && board.logicFile !== 'logic/my-board.js', `own controller, got ${board.logicFile}`);
    editBoardLayer(ws, 'my board', {
      layer: 'css',
      expectedHash: layerHashes(ws, board).css!,
      replacements: [{ find: 'red', replace: 'blue' }],
    });
    assert.equal(readBoardBundle(ws, 'my board').css, '.screen-last-saved { color: blue; }\n');
    assertHolds(ws, 'my.board', 'last-saved');
  });

  it('copies unrecorded layers when a single-layer edit separates a sharing board', () => {
    const ws = makeImplicitSharedWorkspace();
    const last = layers('last-saved');
    const board = readManifest(ws).boards['my board'] as ModularBoardEntry;
    editBoardLayer(ws, 'my board', {
      layer: 'css',
      expectedHash: layerHashes(ws, board).css!,
      replacements: [{ find: 'red', replace: 'blue' }],
    });
    const mine = readBoardBundle(ws, 'my board');
    assert.equal(mine.css, '.screen-last-saved { color: blue; }\n');
    assert.equal(mine.html, last.html);
    assert.equal(mine.logicJs, last.logicJs);
    assertHolds(ws, 'my.board', 'last-saved');
  });

  it('keeps unrecorded layers of sharing boards when moving to the v2 layout', async () => {
    const ws = makeImplicitSharedWorkspace();
    await migrateTopologyToV2(ws);
    assertHolds(ws, 'my board', 'last-saved');
    assertHolds(ws, 'my.board', 'last-saved');
  });

  it('keeps both boards of a sharing pair when moving to the v2 layout', async () => {
    const ws = makeSharedWorkspace();
    const res = await migrateTopologyToV2(ws);
    assert.equal(res.boardsMigrated, 2);
    const manifest = readManifest(ws);
    assert.deepEqual(Object.keys(manifest.boards).sort(), ['设置', '首页'].sort());
    assert.deepEqual(findSharedBoardFiles(manifest), []);
    assert.match(res.warnings.join('\n'), /shared/i);
    assertHolds(ws, '首页', 'last-saved');
    assertHolds(ws, '设置', 'last-saved');
  });
});

describe('Board sidecars in the v2 layout', () => {
  function thread(id: string, boardId: string): CommentThread {
    const now = new Date().toISOString();
    return {
      id, relX: 0.5, relY: 0.5, text: `note on ${boardId}`, resolved: false, createdAt: now, updatedAt: now, replies: [],
      anchor: { boardId, screenLabel: boardId, ueId: 'root', astPath: '0', fingerprint: { tag: 'main', relRect: [0, 0, 1, 1] } },
    };
  }
  function edge(id: string, sourceBoardId: string, targetBoardId: string): FlowEdge {
    return { id, sourceBoardId, trigger: 'tap', branches: [{ id: `${id}-b`, label: 'go', targetBoardId, transition: 'push' }] };
  }

  it('keeps both boards, their comments and their flows', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    saveBoard(ws, '首页', 'one');
    saveBoard(ws, '设置', 'two');
    saveBoard(ws, 'plain', 'three');

    const manifest = readManifest(ws);
    assert.deepEqual(Object.keys(manifest.boards).sort(), ['plain', '设置', '首页'].sort());
    assertHolds(ws, '首页', 'one');
    assertHolds(ws, '设置', 'two');
    assert.ok(existsSync(designFile(ws, 'boards/plain.meta.json')), 'a plain id keeps its sidecar name');

    applyOps(ws, [
      { type: 'comment.upsert', thread: thread('t-one', '首页') },
      { type: 'comment.upsert', thread: thread('t-two', '设置') },
      { type: 'edge.upsert', edge: edge('e-one', '首页', 'plain') },
      { type: 'edge.upsert', edge: edge('e-two', '设置', 'plain') },
    ]);
    assert.deepEqual(Object.keys(readComments(ws).threads).sort(), ['t-one', 't-two']);
    assert.deepEqual(Object.keys(readManifest(ws).edges).sort(), ['e-one', 'e-two']);

    // Element edits go through the per-board fast path and must find the right sidecar.
    const fast = applyOps(ws, [{ type: 'el.setText', boardId: '设置', ueId: 'title-two', text: 'Fast path' }]);
    assert.equal(fast.ok, true);
    assert.match(readBoardBundle(ws, '设置').html, /Fast path/);
    assertHolds(ws, '首页', 'one');

    // Deleting one board removes its sidecar and comments only.
    applyOps(ws, [{ type: 'board.delete', boardId: '首页' }]);
    assert.deepEqual(Object.keys(readManifest(ws).boards).sort(), ['plain', '设置'].sort());
    assert.ok(readComments(ws).threads['t-two']);
    // As before this change, deleting a board through an op keeps its comment threads.
    assert.ok(readComments(ws).threads['t-one']);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-one', resolved: true }]);
    assert.equal(readComments(ws).threads['t-one']?.resolved, true);
  });

  it('keeps comments of a deleted board in the shard an older version wrote', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    const shards = (): string[] =>
      readdirSync(designFile(ws, 'boards')).filter((f) => f.endsWith('.comments.json')).sort();
    // The board "my board" is gone, its comments stayed behind under the cleaned name.
    writeFileSync(designFile(ws, 'boards/my-board.comments.json'), `${JSON.stringify({
      schemaVersion: 1, rev: 1, threads: { 't-old': thread('t-old', 'my board') },
    }, null, 2)}\n`);

    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-old', resolved: true }]);
    assert.equal(readComments(ws).threads['t-old']?.resolved, true);
    assert.deepEqual(shards(), ['my-board.comments.json']);

    // A live board that owns the cleaned name takes that shard. The old comments move, none are lost.
    saveBoard(ws, 'my-board', 'twin');
    applyOps(ws, [{ type: 'comment.upsert', thread: thread('t-twin', 'my-board') }]);
    const all = readComments(ws).threads;
    assert.equal(all['t-old']?.resolved, true);
    assert.equal(all['t-old']?.anchor.boardId, 'my board');
    assert.equal(all['t-twin']?.anchor.boardId, 'my-board');
    assert.equal(shards().length, 2);
    const twinShard = JSON.parse(readFileSync(designFile(ws, 'boards/my-board.comments.json'), 'utf8'));
    assert.deepEqual(Object.keys(twinShard.threads), ['t-twin']);
  });

  it('keeps an edit to a comment of a deleted board when a live board owns the cleaned name', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    writeFileSync(designFile(ws, 'boards/my-board.comments.json'), `${JSON.stringify({
      schemaVersion: 1, rev: 1, threads: { 't-old': thread('t-old', 'my board') },
    }, null, 2)}\n`);
    // The live board takes the cleaned name and has no comments of its own.
    saveBoard(ws, 'my-board', 'twin');

    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-old', resolved: true }]);
    assert.equal(readComments(ws).threads['t-old']?.resolved, true);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-old', resolved: false }]);
    assert.equal(readComments(ws).threads['t-old']?.resolved, false);

    const holders = readdirSync(designFile(ws, 'boards'))
      .filter((f) => f.endsWith('.comments.json'))
      .filter((f) => JSON.parse(readFileSync(designFile(ws, `boards/${f}`), 'utf8')).threads?.['t-old']);
    assert.equal(holders.length, 1, 'one shard holds the thread, no older copy is left to win on the next read');
  });

  it('keeps comments apart when a deleted board differed from a live one only in letter case', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    saveBoard(ws, 'Home', 'upper');
    saveBoard(ws, 'home', 'lower');
    applyOps(ws, [
      { type: 'comment.upsert', thread: thread('t-upper', 'Home') },
      { type: 'comment.upsert', thread: thread('t-lower', 'home') },
    ]);

    // The op keeps the comments of the deleted board. They must not land on the other board's shard.
    applyOps(ws, [{ type: 'board.delete', boardId: 'home' }]);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-lower', resolved: true }]);
    let all = readComments(ws).threads;
    assert.equal(all['t-upper']?.anchor.boardId, 'Home');
    assert.equal(all['t-upper']?.resolved, false);
    assert.equal(all['t-lower']?.resolved, true);

    applyOps(ws, [{ type: 'board.delete', boardId: 'Home' }]);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-upper', resolved: true }]);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-lower', resolved: false }]);
    all = readComments(ws).threads;
    assert.equal(all['t-upper']?.resolved, true);
    assert.equal(all['t-lower']?.resolved, false);
  });

  it('keeps comments apart for two missing boards whose ids differ only in letter case', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    applyOps(ws, [
      { type: 'comment.upsert', thread: thread('t-upper', 'Ghost') },
      { type: 'comment.upsert', thread: thread('t-lower', 'ghost') },
    ]);
    assert.deepEqual(Object.keys(readComments(ws).threads).sort(), ['t-lower', 't-upper']);

    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-lower', resolved: true }]);
    applyOps(ws, [{ type: 'comment.resolve', threadId: 't-upper', resolved: true }]);
    const all = readComments(ws).threads;
    assert.equal(all['t-upper']?.anchor.boardId, 'Ghost');
    assert.equal(all['t-upper']?.resolved, true);
    assert.equal(all['t-lower']?.anchor.boardId, 'ghost');
    assert.equal(all['t-lower']?.resolved, true);
  });

  // The hashed name of "v1.2" is itself a valid board id. Both orders of writing must keep both.
  for (const order of ['literal id first', 'cleaned id first'] as const) {
    it(`keeps the flows of a board whose id equals another board's hashed name (${order})`, async () => {
      const ws = makeTempDir('ag-board-v2-');
      ensureDesignWorkspace(ws);
      await migrateTopologyToV2(ws);
      const literal = boardFileStem('v1.2');
      assert.notEqual(literal, 'v1.2');
      saveBoard(ws, 'v1.2', 'one');
      saveBoard(ws, literal, 'two');
      saveBoard(ws, 'plain', 'three');
      const sources = order === 'literal id first' ? [literal, 'v1.2'] : ['v1.2', literal];
      applyOps(ws, [{ type: 'edge.upsert', edge: edge('e-first', sources[0]!, 'plain') }]);
      applyOps(ws, [{ type: 'edge.upsert', edge: edge('e-second', sources[1]!, 'plain') }]);
      const edges = readManifest(ws).edges;
      assert.deepEqual(Object.keys(edges).sort(), ['e-first', 'e-second']);
      assert.equal(edges['e-first']?.sourceBoardId, sources[0]);
      assert.equal(edges['e-second']?.sourceBoardId, sources[1]);

      // Removing one edge leaves the other, and no shard of the removed one.
      applyOps(ws, [{ type: 'edge.delete', edgeId: 'e-first' }]);
      assert.deepEqual(Object.keys(readManifest(ws).edges), ['e-second']);
      assert.equal(readdirSync(designFile(ws, 'flows')).filter((f) => f.endsWith('.edges.json')).length, 1);
      assertHolds(ws, 'v1.2', 'one');
      assertHolds(ws, literal, 'two');
    });

    it(`keeps the comments of a missing board whose id equals another missing board's hashed name (${order})`, async () => {
      const ws = makeTempDir('ag-board-v2-');
      ensureDesignWorkspace(ws);
      await migrateTopologyToV2(ws);
      const literal = boardFileStem('v1.2');
      const boards = order === 'literal id first' ? [literal, 'v1.2'] : ['v1.2', literal];
      applyOps(ws, [{ type: 'comment.upsert', thread: thread('t-first', boards[0]!) }]);
      applyOps(ws, [{ type: 'comment.upsert', thread: thread('t-second', boards[1]!) }]);
      assert.deepEqual(Object.keys(readComments(ws).threads).sort(), ['t-first', 't-second']);

      applyOps(ws, [{ type: 'comment.resolve', threadId: 't-first', resolved: true }]);
      applyOps(ws, [{ type: 'comment.resolve', threadId: 't-second', resolved: true }]);
      const all = readComments(ws).threads;
      assert.equal(all['t-first']?.anchor.boardId, boards[0]);
      assert.equal(all['t-first']?.resolved, true);
      assert.equal(all['t-second']?.anchor.boardId, boards[1]);
      assert.equal(all['t-second']?.resolved, true);
    });
  }

  it('drops the flow shard of a deleted edge when two source ids differ only in letter case', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    saveBoard(ws, 'Home', 'upper');
    saveBoard(ws, 'home', 'lower');
    saveBoard(ws, 'plain', 'three');
    applyOps(ws, [
      { type: 'edge.upsert', edge: edge('e-upper', 'Home', 'plain') },
      { type: 'edge.upsert', edge: edge('e-lower', 'home', 'plain') },
    ]);
    assert.deepEqual(Object.keys(readManifest(ws).edges).sort(), ['e-lower', 'e-upper']);

    // Where letter case counts, the shard of "Home" is a file of its own and must go with its edge.
    applyOps(ws, [{ type: 'edge.delete', edgeId: 'e-upper' }]);
    assert.deepEqual(Object.keys(readManifest(ws).edges), ['e-lower']);
    applyOps(ws, [{ type: 'edge.upsert', edge: edge('e-upper', 'Home', 'plain') }]);
    applyOps(ws, [{ type: 'edge.delete', edgeId: 'e-lower' }]);
    assert.deepEqual(Object.keys(readManifest(ws).edges), ['e-upper']);
    applyOps(ws, [{ type: 'edge.delete', edgeId: 'e-upper' }]);
    assert.deepEqual(Object.keys(readManifest(ws).edges), []);
    assert.deepEqual(readdirSync(designFile(ws, 'flows')).filter((f) => f.endsWith('.edges.json')), []);
  });

  it('keeps a sidecar where an older version wrote it', async () => {
    const ws = makeTempDir('ag-board-v2-');
    ensureDesignWorkspace(ws);
    await migrateTopologyToV2(ws);
    const old = layers('old');
    writeFileSync(designFile(ws, 'boards/my-board.html'), old.html);
    writeFileSync(designFile(ws, 'boards/my-board.meta.json'), `${JSON.stringify({
      schemaVersion: 2, id: 'my board', uid: 'brd_0000000b', label: 'My board', file: 'boards/my-board.html',
      platform: 'web', renderMode: 'shadow-static', x: 0, y: 0, w: 1440, h: 900, contentHash: 'x',
      status: 'draft', updatedAt: new Date().toISOString(),
    }, null, 2)}\n`);

    saveBoard(ws, 'my board', 'new');
    const sidecars = readdirSync(designFile(ws, 'boards')).filter((f) => f.endsWith('.meta.json'));
    assert.deepEqual(sidecars, ['my-board.meta.json']);
    assert.equal(readManifest(ws).boards['my board']?.file, 'boards/my-board.html');
    assertHolds(ws, 'my board', 'new');

    // A new board whose id cleans to the same text gets its own sidecar.
    saveBoard(ws, 'my-board', 'twin');
    assert.deepEqual(Object.keys(readManifest(ws).boards).sort(), ['my board', 'my-board']);
    assertHolds(ws, 'my board', 'new');
    assertHolds(ws, 'my-board', 'twin');
  });
});

describe('Board pictures', () => {
  it('does not show one board a snapshot saved for another', () => {
    const ws = makeTempDir('ag-board-snap-');
    ensureDesignWorkspace(ws);
    const { board } = saveBoard(ws, '首页', 'one');
    saveBoard(ws, '设置', 'two');

    const stem = board.file.replace(/^boards\//, '').replace(/\.html$/, '');
    writeFileSync(designFile(ws, `snapshots/${stem}.png`), PNG_1PX);

    const shots = listSnapshots(ws);
    assert.equal(shots.find((s) => s.boardId === '首页')?.source, 'snapshot');
    assert.equal(shots.find((s) => s.boardId === '设置')?.source, 'svg-preview');
  });

  it('does not give a new board the snapshot of an older board that owns the cleaned name', () => {
    const ws = makeTempDir('ag-board-snap-');
    ensureDesignWorkspace(ws);
    addLegacyBoard(ws, 'old');
    const { board } = saveBoard(ws, 'my-board', 'twin');
    assert.notEqual(board.file, 'boards/my-board.html');
    assertHolds(ws, 'my-board', 'twin');
    assert.equal(readBoardBundle(ws, 'my board').html, layers('old').html);

    writeFileSync(designFile(ws, 'snapshots/my-board.png'), PNG_1PX);
    const shots = listSnapshots(ws);
    assert.equal(shots.find((s) => s.boardId === 'my board')?.source, 'snapshot');
    assert.equal(shots.find((s) => s.boardId === 'my-board')?.source, 'svg-preview');
  });
});

describe('Board caches', () => {
  it('keeps the compile cache inside its folder and alive for a hashed name', async () => {
    const ws = makeTempDir('ag-board-cache-');
    ensureDesignWorkspace(ws);
    saveBoard(ws, '首页', 'one');
    // New ids may not contain a slash. A board that an older version saved with one keeps it.
    const old = layers('two');
    writeFileSync(designFile(ws, 'boards/---sign-in.html'), old.html);
    const manifestPath = designFile(ws, 'canvas.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.boards['../sign/in'] = {
      id: '../sign/in', uid: 'brd_0000000d', label: 'Sign in', file: 'boards/---sign-in.html', platform: 'web',
      renderMode: 'shadow-static', x: 2000, y: 0, w: 1440, h: 900, contentHash: sha256Hex(old.html).slice(0, 12),
      status: 'draft',
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    compileBoard(ws, '首页');
    compileBoard(ws, '../sign/in');

    const cacheDir = designFile(ws, '.cache/boards');
    const cached = readdirSync(cacheDir).sort();
    assert.equal(cached.length, 2, `only the two cache files, found: ${cached.join(', ')}`);
    assert.ok(cached.every((name) => /^[a-zA-Z0-9_-]+\.[0-9a-f]+\.json$/.test(name)), cached.join(', '));
    assert.ok(cached.some((name) => name.startsWith(`${boardFileStem('首页')}.`)));
    // Nothing named after a board id lands outside the boards cache folder.
    assert.deepEqual(
      readdirSync(designFile(ws, '.cache')).filter((name) => name !== 'boards' && name !== 'part-deps.json'),
      [],
    );

    const gc = await runDesignGc(ws);
    assert.deepEqual(gc.candidates.filter((c) => c.startsWith('.cache/boards/')), []);
  });
});
