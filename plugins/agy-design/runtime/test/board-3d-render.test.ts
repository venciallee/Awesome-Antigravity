import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { render3dScene } from '../src/export/index.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { copyBoard, ensureDesignWorkspace, migrateTopologyToV2, readManifest, upsertBoard } from '../src/storage/workspace.ts';
import { boardFileStem } from '../src/storage/topology.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUNNER = join(PLUGIN_ROOT, 'scripts', 'blender_runner.py');
const STARTER_PRIMITIVE = 'hero-body';
const ENV_KEYS = ['AGY_BLENDER_PATH', 'AGY_CHROME_PATH'] as const;
const savedEnv = new Map<string, string | undefined>();
const tempDirs: string[] = [];

// No Blender and no browser: the tool then writes one HTML stage that holds the scene it drew.
before(() => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    process.env[key] = '';
  }
});

after(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ag-board-3d-'));
  tempDirs.push(dir);
  return dir;
}

function makeWorkspace(): string {
  const ws = makeTempDir();
  ensureDesignWorkspace(ws);
  return ws;
}

function designFile(ws: string, rel: string): string {
  return join(ws, '.design', rel);
}

function scene(tag: string) {
  return { primitives: [{ id: `part-${tag}`, kind: 'sphere', position: [0, 0.5, 0], color: '#74a8b4' }] };
}

function save3d(ws: string, id: string, tag: string) {
  return upsertBoard(ws, { id, label: `Scene ${tag}`, platform: '3d', sceneJson: scene(tag) });
}

function sceneFiles(ws: string): string[] {
  return readdirSync(designFile(ws, 'boards')).filter((f) => f.endsWith('.scene.json')).sort();
}

function assertDrew(file: string, tag: string): void {
  const html = readFileSync(file, 'utf8');
  assert.ok(html.includes(`part-${tag}`), `${basename(file)} should hold the scene "${tag}"`);
  assert.ok(!html.includes(STARTER_PRIMITIVE), `${basename(file)} should not hold the starter scene`);
}

// Records a board's scene under the plain cleaned name, as older versions saved it.
function recordUnderPlainName(ws: string, id: string, plain: string): void {
  const manifestPath = designFile(ws, 'canvas.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const old = designFile(ws, manifest.boards[id].file);
  writeFileSync(designFile(ws, `boards/${plain}.scene.json`), readFileSync(old));
  rmSync(old);
  manifest.boards[id].file = `boards/${plain}.scene.json`;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

describe('3D render finds the scene of a board', () => {
  for (const id of ['首页', 'v1.2', 'sign in']) {
    it(`draws the saved scene of "${id}" and adds no starter scene`, async () => {
      const ws = makeWorkspace();
      const { board } = save3d(ws, id, 'mine');
      const before3d = sceneFiles(ws);
      const res = await render3dScene(ws, { boardId: id, engine: 'three' });
      assertDrew(res.renders[0]!, 'mine');
      assert.deepEqual(sceneFiles(ws), before3d);
      assert.equal(res.starterScene, undefined);
      assert.equal(basename(res.renders[0]!), `${boardFileStem(id)}-stage.html`);
      assert.equal(board.file, `boards/${boardFileStem(id)}.scene.json`);
    });
  }

  it('keeps the names of a board whose id needs no cleaning', async () => {
    const ws = makeWorkspace();
    save3d(ws, 'hero', 'mine');
    const res = await render3dScene(ws, { boardId: 'hero', engine: 'three' });
    assertDrew(res.renders[0]!, 'mine');
    assert.equal(res.renders[0], designFile(ws, 'assets/3d/hero-stage.html'));
  });

  it('keeps a view suffix separate from a board name in offline previews', async () => {
    const ws = makeWorkspace();
    save3d(ws, 'lamp', 'one');
    save3d(ws, 'lamp-front', 'two');
    const front = await render3dScene(ws, { boardId: 'lamp', engine: 'three', views: ['front'] });
    const hero = await render3dScene(ws, { boardId: 'lamp-front', engine: 'three' });
    assert.notEqual(front.renders[0], hero.renders[0]);
    assertDrew(front.renders[0]!, 'one');
    assertDrew(hero.renders[0]!, 'two');
  });

  for (const [a, b] of [['Home', 'home'], ['v1.2', 'v1-2'], ['首页', '设置']] as const) {
    it(`keeps the renders of "${a}" and "${b}" apart`, async () => {
      const ws = makeWorkspace();
      save3d(ws, a, 'one');
      save3d(ws, b, 'two');
      const one = await render3dScene(ws, { boardId: a, engine: 'three' });
      const two = await render3dScene(ws, { boardId: b, engine: 'three' });
      assert.notEqual(one.renders[0]!.toLowerCase(), two.renders[0]!.toLowerCase());
      assertDrew(one.renders[0]!, 'one');
      assertDrew(two.renders[0]!, 'two');
    });
  }

  it('reads the recorded file of a board saved by an older version', async () => {
    const ws = makeWorkspace();
    save3d(ws, 'v1.2', 'old');
    recordUnderPlainName(ws, 'v1.2', 'v1-2');
    const res = await render3dScene(ws, { boardId: 'v1.2', engine: 'three' });
    assertDrew(res.renders[0]!, 'old');
    assert.deepEqual(sceneFiles(ws), ['v1-2.scene.json']);
  });

  it('finds the scene in the v2 layout', async () => {
    const ws = makeWorkspace();
    save3d(ws, '首页', 'mine');
    await migrateTopologyToV2(ws);
    const res = await render3dScene(ws, { boardId: '首页', engine: 'three' });
    assertDrew(res.renders[0]!, 'mine');
  });

  it('fails when the recorded scene file of a 3D board is gone', async () => {
    const ws = makeWorkspace();
    const { board } = save3d(ws, 'hero', 'mine');
    rmSync(designFile(ws, board.file));
    await assert.rejects(render3dScene(ws, { boardId: 'hero', engine: 'three' }), /boards\/hero\.scene\.json/);
    assert.deepEqual(sceneFiles(ws), []);
  });

  it('draws the recorded scene through the MCP tool', async () => {
    const ws = makeWorkspace();
    save3d(ws, '首页', 'mine');
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws, pictures: false });
    const reply = (await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'design_render_3d', arguments: { boardId: '首页', engine: 'three' } },
    })) as { result: { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: { renders: string[] } } };
    assert.notEqual(reply.result.isError, true);
    assertDrew(reply.result.structuredContent!.renders[0]!, 'mine');
    assert.doesNotMatch(reply.result.content[0]?.text ?? '', /starter/i);
  });
});

describe('3D render of an id without a saved scene', () => {
  it('creates a starter scene and says so', async () => {
    const ws = makeWorkspace();
    const res = await render3dScene(ws, { boardId: 'hero', engine: 'three' });
    assert.equal(res.starterScene, 'boards/hero.scene.json');
    assert.deepEqual(sceneFiles(ws), ['hero.scene.json']);

    // The starter is an ordinary scene from then on.
    const again = await render3dScene(ws, { boardId: 'hero', engine: 'three' });
    assert.equal(again.starterScene, undefined);
  });

  it('says in the MCP answer that the picture shows a starter scene', async () => {
    const ws = makeWorkspace();
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws, pictures: false });
    const reply = (await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'design_render_3d', arguments: { boardId: 'her.o', engine: 'three' } },
    })) as { result: { content: Array<{ text?: string }> } };
    const text = reply.result.content[0]?.text ?? '';
    assert.match(text, /starter scene/i);
    assert.ok(text.includes(`boards/${boardFileStem('her.o')}.scene.json`), text);
  });

  it('uses a scene file written by hand under the id itself', async () => {
    const ws = makeWorkspace();
    writeFileSync(designFile(ws, 'boards/lamp.v2.scene.json'), JSON.stringify(scene('hand')));
    const res = await render3dScene(ws, { boardId: 'lamp.v2', engine: 'three' });
    assertDrew(res.renders[0]!, 'hand');
    assert.equal(res.starterScene, undefined);
    assert.deepEqual(sceneFiles(ws), ['lamp.v2.scene.json']);
  });

  it("never draws or replaces another board's scene", async () => {
    const ws = makeWorkspace();
    save3d(ws, 'v1.2', 'old');
    recordUnderPlainName(ws, 'v1.2', 'v1-2');
    const saved = readFileSync(designFile(ws, 'boards/v1-2.scene.json'), 'utf8');
    const res = await render3dScene(ws, { boardId: 'v1-2', engine: 'three' });
    assert.ok(!readFileSync(res.renders[0]!, 'utf8').includes('part-old'));
    assert.ok(res.starterScene);
    assert.notEqual(res.starterScene, 'boards/v1-2.scene.json');
    assert.equal(readFileSync(designFile(ws, 'boards/v1-2.scene.json'), 'utf8'), saved);
  });

  it('writes nothing outside .design for an id that is a path', async () => {
    const parent = makeTempDir();
    const ws = join(parent, 'project');
    ensureDesignWorkspace(ws);
    const res = await render3dScene(ws, { boardId: '../../../escaped', engine: 'three' });
    assert.deepEqual(readdirSync(parent), ['project']);
    assert.deepEqual(readdirSync(ws), ['.design']);
    assert.ok(res.renders[0]!.startsWith(designFile(ws, 'assets/3d/')));
  });
});

describe('Blender output names', () => {
  const hasPython = spawnSync('python3', ['--version']).status === 0;

  // Stands in for Blender: names its output as the runner is told to, and reports it.
  // Like the runner's argument parser, it takes a value that starts with "-" only as "--name=value".
  function useFakeBlender(): void {
    const file = join(makeTempDir(), 'fake-blender.mjs');
    writeFileSync(file, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(process.argv.indexOf('--') + 1);
const arg = (name) => {
  const joined = args.find((a) => a.startsWith(name + '='));
  if (joined) return joined.slice(name.length + 1);
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1].startsWith('-')) process.exit(2);
  return i < 0 ? undefined : args[i + 1];
};
const spec = readFileSync(arg('--spec'), 'utf8');
const name = arg('--name') ?? JSON.parse(spec).id ?? 'scene';
writeFileSync(arg('--out-glb'), spec);
const renders = arg('--views').split(',').map((v) => join(arg('--out-dir'), name + '-' + v + '.png'));
for (const r of renders) writeFileSync(r, spec);
console.log('__AGY_EVENT__:' + JSON.stringify({ status: 'ok', engineUsed: 'CYCLES', deviceUsed: 'CPU', glbPath: arg('--out-glb'), renders, warnings: [] }));
`);
    chmodSync(file, 0o755);
    process.env['AGY_BLENDER_PATH'] = file;
  }

  it('keeps the renders and models of two boards apart', { skip: process.platform === 'win32' }, async () => {
    useFakeBlender();
    try {
      const ws = makeWorkspace();
      save3d(ws, '首页', 'one');
      save3d(ws, 'hero', 'two');
      // A copy keeps the id written inside the scene it was copied from.
      upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: { id: 'lamp', ...scene('three') } });
      copyBoard(ws, 'lamp', 'lamp-2');
      upsertBoard(ws, { id: 'lamp-2', platform: '3d', sceneJson: { id: 'lamp', ...scene('four') } });

      const outputs = new Map<string, string>();
      for (const [id, tag] of [['首页', 'one'], ['hero', 'two'], ['lamp', 'three'], ['lamp-2', 'four']] as const) {
        const res = await render3dScene(ws, { boardId: id, engine: 'blender', views: ['hero', 'side'] });
        assert.equal(res.engineUsed, 'blender');
        assert.deepEqual(res.renders.map((r) => basename(r)), [`${boardFileStem(id)}-hero.png`, `${boardFileStem(id)}-side.png`]);
        assert.equal(basename(res.glbPath!), `${boardFileStem(id)}.glb`);
        for (const file of [...res.renders, res.glbPath!]) outputs.set(file, tag);
      }
      assert.equal(outputs.size, 12);
      for (const [file, tag] of outputs) assert.ok(readFileSync(file, 'utf8').includes(`part-${tag}`), basename(file));
      assert.equal(Object.keys(readManifest(ws).boards).length, 4);
    } finally {
      process.env['AGY_BLENDER_PATH'] = '';
    }
  });

  // Runs the real runner against stand-ins for Blender's Python modules.
  function runRunner(spec: Record<string, unknown>, extra: string[]): string[] {
    const dir = makeTempDir();
    const specPath = join(dir, 'any.scene.json');
    writeFileSync(specPath, JSON.stringify(spec));
    const program = [
      'import runpy, sys, types',
      'from unittest.mock import MagicMock',
      'bpy = MagicMock()',
      'bpy.app.version = (4, 2, 0)',
      "sys.modules['bpy'] = bpy",
      "mathutils = types.ModuleType('mathutils')",
      'mathutils.Vector = MagicMock()',
      "sys.modules['mathutils'] = mathutils",
      'runner = sys.argv[1]',
      "sys.argv = ['blender', '--'] + sys.argv[2:]",
      "runpy.run_path(runner, run_name='__main__')",
    ].join('\n');
    const proc = spawnSync(
      'python3',
      ['-c', program, RUNNER, '--spec', specPath, '--out-dir', dir, '--views', 'hero,turntable', ...extra],
      { encoding: 'utf8' },
    );
    assert.equal(proc.status, 0, proc.stderr);
    const line = proc.stdout.split('\n').find((l) => l.startsWith('__AGY_EVENT__:'));
    const event = JSON.parse(line!.slice('__AGY_EVENT__:'.length)) as { renders: string[]; glbPath: string };
    return [...event.renders, event.glbPath].map((f) => basename(f));
  }

  it('names the output of the runner after --name', { skip: !hasPython }, () => {
    for (const spec of [{ id: 'other' }, {}]) {
      const names = runRunner(spec, ['--name', 'hero-1']);
      assert.equal(names.length, 14);
      assert.deepEqual([names[0], names[1], names.at(-1)], ['hero-1-hero.png', 'hero-1-turntable-001.png', 'hero-1.glb']);
    }
    // The file name of a board with a Chinese id starts with "-".
    assert.equal(runRunner({}, [`--name=${boardFileStem('首页')}`])[0], '---203c08e0-hero.png');
  });

  it('falls back to the id in the scene when the runner gets no --name', { skip: !hasPython }, () => {
    assert.equal(runRunner({ id: 'other' }, [])[0], 'other-hero.png');
    assert.equal(runRunner({}, [])[0], 'scene-hero.png');
    assert.ok(existsSync(RUNNER));
  });
});
