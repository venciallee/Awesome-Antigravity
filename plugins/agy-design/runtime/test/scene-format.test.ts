import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { normalizeScene, SCENE_KINDS, sceneIssues } from '../../starters/src/scene-spec.js';
import { compileBoardSource } from '../src/compiler/index.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { render3dScene } from '../src/export/index.ts';
import { computeSourceHashes } from '../src/export/release.ts';
import { buildStandaloneOfflineHtml } from '../src/export/standalone-html.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCENE_FIELDS = [
  'autoRotate', 'background', 'camera', 'glbPath', 'lightingPreset', 'primitives', 'transparentBackground',
];
const PRIMITIVE_FIELDS = ['color', 'id', 'kind', 'metalness', 'position', 'rotation', 'roughness', 'scale', 'tube'];
const ENV_KEYS = ['AGY_BLENDER_PATH', 'AGY_CHROME_PATH'] as const;
const savedEnv = new Map<string, string | undefined>();
const tempDirs: string[] = [];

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
  const dir = mkdtempSync(join(tmpdir(), 'ag-scene-format-'));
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

function writeModel(ws: string, rel: string): void {
  mkdirSync(dirname(designFile(ws, rel)), { recursive: true });
  writeFileSync(designFile(ws, rel), 'glTF');
}

// One scene in the one format, and the same scene as older versions of the docs and the canvas wrote it.
const CAMERA = { position: [3.2, 2.1, 4], target: [0, 0.5, 0], fov: 38 };
const SCENE = {
  background: '#FAF9F5',
  lightingPreset: 'cool-studio',
  camera: CAMERA,
  glbPath: 'assets/3d/lamp.glb',
  primitives: [
    {
      id: 'chassis', kind: 'rounded-box', position: [0, 0.5, 0], rotation: [0, 0.5, 0], scale: [1.6, 0.14, 1],
      color: '#141413', metalness: 0.82, roughness: 0.24,
    },
    {
      id: 'ball', kind: 'sphere', position: [-1, 0, 0], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5],
      color: '#74a8b4', metalness: 0.1, roughness: 0.5,
    },
    {
      id: 'ring', kind: 'torus', position: [0, 0.62, 0], rotation: [1.5708, 0, 0], scale: [0.56, 0.56, 0.56], tube: 0.035,
      color: '#D97757', metalness: 0.35, roughness: 0.32,
    },
  ],
};
const DOCS_SCENE = {
  background: '#FAF9F5',
  lighting: 'cool-studio',
  camera: CAMERA,
  assetGlb: 'assets/3d/lamp.glb',
  objects: [
    {
      id: 'chassis', primitive: 'rounded-box', size: [1.6, 0.14, 1], bevel: 0.04, position: [0, 0.5, 0], rotation: [0, 0.5, 0],
      material: { color: '#141413', metalness: 0.82, roughness: 0.24 },
    },
    {
      id: 'ball', primitive: 'sphere', radius: 0.25, position: [-1, 0, 0],
      material: { color: '#74a8b4', metalness: 0.1, roughness: 0.5 },
    },
    {
      id: 'ring', primitive: 'torus', radius: 0.28, tube: 0.035, position: [0, 0.62, 0], rotation: [1.5708, 0, 0],
      material: { color: '#D97757', metalness: 0.35, roughness: 0.32 },
    },
  ],
};
const CANVAS_SCENE = {
  background: '#FAF9F5',
  lighting: 'cool-studio',
  camera: CAMERA,
  glbAsset: '.design/assets/3d/lamp.glb',
  objects: SCENE.primitives.map(({ kind, metalness, ...rest }) => ({ ...rest, type: kind, metallic: metalness })),
};

function one(primitive: Record<string, unknown>) {
  return normalizeScene({ primitives: [primitive] }).primitives[0]!;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe('normalizeScene', () => {
  it('leaves a scene in the one format as it is', () => {
    assert.deepEqual(normalizeScene(SCENE), SCENE);
  });

  it('reads the format of the old docs and of the old canvas as the same scene', () => {
    assert.deepEqual(normalizeScene(DOCS_SCENE), SCENE);
    assert.deepEqual(normalizeScene(CANVAS_SCENE), SCENE);
  });

  it('fills in the same defaults for every reader', () => {
    assert.deepEqual(normalizeScene({ primitives: [{ kind: 'sphere' }, { kind: 'torus', scale: [2, 2, 2] }] }).primitives, [
      {
        id: 'part-1', kind: 'sphere', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
        color: '#D97757', metalness: 0.15, roughness: 0.35,
      },
      {
        id: 'part-2', kind: 'torus', position: [0, 0, 0], rotation: [0, 0, 0], scale: [2, 2, 2], tube: 0.32,
        color: '#D97757', metalness: 0.15, roughness: 0.35,
      },
    ]);
  });

  it('gives the same result when it reads its own result', () => {
    const odd = { objects: [{ type: 'plane', size: 3, scale: 2, rotation: [90, 0, 0] }, { type: 'torus', radius: 1, tube: 9 }, { type: 'box', rotation: [0, 765, 0] }] };
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE, odd, { primitives: [] }]) {
      const first = normalizeScene(scene);
      assert.deepEqual(normalizeScene(first), first);
    }
  });

  it('never changes the scene it is given', () => {
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE]) {
      assert.doesNotThrow(() => normalizeScene(deepFreeze(structuredClone(scene))));
    }
  });

  it('prefers the one format when a scene mixes both', () => {
    const mixed = normalizeScene({
      lightingPreset: 'softbox', lighting: 'studio', glbPath: 'assets/3d/a.glb', glb: 'assets/3d/b.glb',
      primitives: [{ kind: 'box', type: 'sphere', color: '#111111', material: { color: '#222222' } }], objects: [{ type: 'torus' }],
    });
    assert.equal(mixed.lightingPreset, 'softbox');
    assert.equal(mixed.glbPath, 'assets/3d/a.glb');
    assert.deepEqual(mixed.primitives.map((p) => [p.kind, p.color]), [['box', '#111111']]);
    // An empty list does not hide the filled one.
    assert.equal(normalizeScene({ primitives: [], objects: [{ type: 'torus' }] }).primitives[0]!.kind, 'torus');
  });

  it('drops the old names and keeps every other field', () => {
    const scene = normalizeScene({ ...DOCS_SCENE, title: 'Lamp', autoRotate: false, schemaVersion: 1 });
    for (const old of ['objects', 'lighting', 'assetGlb', 'glbAsset', 'glb', 'modelPath']) assert.ok(!(old in scene), old);
    assert.deepEqual([scene['title'], scene.autoRotate, scene['schemaVersion']], ['Lamp', false, 1]);
    for (const part of scene.primitives) {
      for (const key of Object.keys(part)) assert.ok(PRIMITIVE_FIELDS.includes(key), key);
    }
  });

  it('writes every model path relative to .design', () => {
    for (const [name, path] of [
      ['glbPath', '.design/assets/3d/a.glb'], ['glb', 'assets/3d/a.glb'], ['modelPath', './assets/3d/a.glb'],
      ['glbAsset', '.design/assets/3d/a.glb'], ['assetGlb', ' assets/3d/a.glb '],
    ] as const) {
      assert.equal(normalizeScene({ [name]: path }).glbPath, 'assets/3d/a.glb', name);
    }
    assert.ok(!('glbPath' in normalizeScene({ glb: '  ' })));
  });

  it('reads sizes, one-number scales and both together', () => {
    assert.deepEqual(one({ kind: 'box', size: [1, 2, 3] }).scale, [1, 2, 3]);
    assert.deepEqual(one({ kind: 'box', scale: 1.5 }).scale, [1.5, 1.5, 1.5]);
    assert.deepEqual(one({ kind: 'box', size: [1, 2, 3], scale: [2, 1, 1] }).scale, [2, 2, 3]);
    assert.deepEqual(one({ kind: 'sphere', radius: 0.5, scale: 3 }).scale, [3, 3, 3]);
  });

  it('keeps the tube of a torus inside its ring', () => {
    assert.equal(one({ kind: 'torus', scale: [2, 2, 2], tube: 5 }).tube, 1);
    for (const tube of [0, -1, 'thin', undefined]) assert.equal(one({ kind: 'torus', scale: [2, 2, 2], tube }).tube, 0.32);
    assert.ok(!('tube' in one({ kind: 'box', tube: 0.2 })));
    // A mirrored ring keeps a tube that can be drawn.
    assert.equal(one({ kind: 'torus', scale: [-2, 2, 2] }).tube, 0.32);
    assert.equal(one({ kind: 'torus', scale: [-2, 2, 2], tube: 0.5 }).tube, 0.5);
  });

  it('makes a plane thin on its shortest side, and flat on the ground when in doubt', () => {
    for (const [scale, expected] of [
      [[5, 1, 5], [5, 0.01, 5]], [[4, 3, 0.02], [4, 3, 0.01]], [[2, 1, 1], [2, 0.01, 1]],
      [[1, 1, 1], [1, 0.01, 1]], [[5, 0.005, 5], [5, 0.005, 5]],
    ]) {
      assert.deepEqual(one({ kind: 'plane', scale }).scale, expected);
    }
  });

  it('reads rotations in radians, and in degrees when they pass a full turn', () => {
    const near = (actual: number[], expected: number[]) =>
      actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]!) < 1e-9, `${actual} is not ${expected}`));
    near(one({ kind: 'box', rotation: [1.5708, 0, -3.1416] }).rotation, [1.5708, 0, -3.1416]);
    near(one({ kind: 'box', rotation: [0, 6.2832, 0] }).rotation, [0, 6.2832, 0]);
    near(one({ kind: 'box', rotation: [3, 45, -90] }).rotation, [Math.PI / 60, Math.PI / 4, -Math.PI / 2]);
    near(one({ kind: 'box', rotation: [0, 765, 0] }).rotation, [0, Math.PI / 4, 0]);
  });

  it('writes colors as six hex digits', () => {
    for (const [color, expected] of [
      ['#abc', '#aabbcc'], ['4a5b6c', '#4a5b6c'], ['#11223380', '#112233'], ['#FAF9F5', '#FAF9F5'], ['red', '#D97757'], [12, '#D97757'],
    ]) {
      assert.equal(one({ kind: 'box', color }).color, expected);
    }
    assert.equal(normalizeScene({ background: '#123' }).background, '#112233');
    assert.ok(!('background' in normalizeScene({ background: 'paper' })));
  });

  it('reads anything without failing', () => {
    for (const raw of [null, undefined, 3, 'x', [], {}, { primitives: 'x' }, { objects: {} }]) {
      assert.deepEqual(normalizeScene(raw).primitives, []);
    }
    assert.deepEqual(normalizeScene({ primitives: [null, 4, [], { kind: 'box' }] }).primitives.map((p) => p.kind), ['box']);
    const bad = one({ kind: 'cone', position: [1, 2], rotation: ['a', 0, 0], scale: [1, null, 1], metalness: 7, roughness: -1 });
    assert.deepEqual(
      [bad.kind, bad.position, bad.rotation, bad.scale, bad.metalness, bad.roughness],
      ['box', [0, 0, 0], [0, 0, 0], [1, 1, 1], 1, 0],
    );
    assert.deepEqual(normalizeScene({ camera: { position: [1, 2], target: [0, 1, 0], fov: 'wide' } }).camera, { target: [0, 1, 0] });
    assert.ok(!('camera' in normalizeScene({ camera: 'front' })));
  });
});

describe('sceneIssues', () => {
  it('has nothing to say about a readable scene in any format', () => {
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE, { primitives: [] }, { objects: [] }, { glb: 'assets/3d/a.glb' }]) {
      assert.deepEqual(sceneIssues(scene), []);
    }
  });

  it('names what it cannot read', () => {
    const issues = sceneIssues({ objects: [{ id: 'lid', type: 'cone' }, 7, { type: 'box', material: { color: 'red' } }, {}] });
    assert.equal(issues.length, 4);
    assert.match(issues[0]!, /objects\[0\].*lid.*cone.*box.*rounded-box.*torus/);
    assert.match(issues[1]!, /objects\[1\]/);
    assert.match(issues[2]!, /objects\[2\].*red.*#D97757/);
    assert.match(issues[3]!, /objects\[3\].*shape/);
    assert.match(sceneIssues({ meshes: [{}] })[0]!, /primitives/);
    assert.match(sceneIssues({ primitives: [], background: 'paper' })[0]!, /background.*paper/);
    assert.equal(sceneIssues(null).length, 1);
  });
});

describe('The compiler reads every scene format', () => {
  const compile = (scene: unknown, workspaceRoot?: string) =>
    compileBoardSource(JSON.stringify(scene), { boardId: 'lamp', renderMode: 'webgl-3d', ...(workspaceRoot ? { workspaceRoot } : {}) });

  it('hands the saved scene on unchanged', () => {
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE]) {
      const artifact = compile(scene);
      assert.deepEqual(artifact.sceneJson, scene);
      assert.deepEqual(artifact.diagnostics, []);
    }
  });

  it('warns about a shape that it cannot read', () => {
    const artifact = compile({ primitives: [{ id: 'lid', kind: 'cone' }] });
    assert.equal(artifact.diagnostics.length, 1);
    assert.deepEqual([artifact.diagnostics[0]!.level, artifact.diagnostics[0]!.code], ['warning', 'SCENE_FORMAT']);
    assert.match(artifact.diagnostics[0]!.message, /cone/);
  });

  it('lists the model whatever its field is called', () => {
    const ws = makeWorkspace();
    writeModel(ws, 'assets/3d/lamp.glb');
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE, { glb: 'assets/3d/lamp.glb' }, { modelPath: '.design/assets/3d/lamp.glb' }]) {
      assert.deepEqual(compile(scene, ws).externalAssets.map((a) => a.relPath), ['assets/3d/lamp.glb']);
    }
    assert.deepEqual(compile({ glb: '../../outside.glb' }, ws).externalAssets, []);
  });

  it('tells the agent on save', async () => {
    const ws = makeWorkspace();
    const reply = await callTool(ws, 'design_upsert_board', { id: 'lamp', platform: '3d', sceneJson: { primitives: [{ kind: 'cone' }] } });
    assert.match(JSON.stringify(reply), /SCENE_FORMAT/);
  });
});

async function callTool(ws: string, name: string, args: Record<string, unknown>) {
  const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: ws, pictures: false });
  const reply = (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as {
    result: { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Record<string, unknown> };
  };
  assert.notEqual(reply.result.isError, true, reply.result.content[0]?.text);
  return reply.result;
}

describe('design_render_3d reads every scene format', () => {
  // Stands in for Blender: keeps the scene file it was given, and where it was.
  function useFakeBlender(log: string, exitCode = 0): void {
    const file = join(makeTempDir(), 'fake-blender.mjs');
    writeFileSync(file, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(process.argv.indexOf('--') + 1);
const specPath = args[args.indexOf('--spec') + 1];
writeFileSync(${JSON.stringify(log)}, JSON.stringify({ specPath, spec: JSON.parse(readFileSync(specPath, 'utf8')) }));
if (${exitCode}) process.exit(${exitCode});
console.log('__AGY_EVENT__:' + JSON.stringify({ renders: [], warnings: [] }));
`);
    chmodSync(file, 0o755);
    process.env['AGY_BLENDER_PATH'] = file;
  }

  async function renderWithFakeBlender(scene: Record<string, unknown>, exitCode = 0) {
    const ws = makeWorkspace();
    const { board } = upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: scene });
    const log = join(makeTempDir(), 'seen.json');
    useFakeBlender(log, exitCode);
    try {
      const result = await render3dScene(ws, { boardId: 'lamp', engine: 'blender', pluginRoot: PLUGIN_ROOT });
      const seen = JSON.parse(readFileSync(log, 'utf8')) as { specPath: string; spec: Record<string, unknown> };
      return { ws, board, result, seen };
    } finally {
      process.env['AGY_BLENDER_PATH'] = '';
    }
  }

  it('gives Blender the one format and leaves the saved scene alone', { skip: process.platform === 'win32' }, async () => {
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE]) {
      const { ws, board, result, seen } = await renderWithFakeBlender(scene);
      assert.equal(result.engineUsed, 'blender');
      assert.deepEqual(seen.spec, { ...SCENE, id: 'lamp' });
      assert.ok(!existsSync(seen.specPath), 'the converted scene should be removed after the render');
      assert.deepEqual(JSON.parse(readFileSync(designFile(ws, board.file), 'utf8')), scene);
      assert.deepEqual(readdirSync(designFile(ws, 'boards')).filter((f) => f.endsWith('.scene.json')), ['lamp.scene.json']);
    }
  });

  it('removes the converted scene when Blender fails', { skip: process.platform === 'win32' }, async () => {
    const { result, seen } = await renderWithFakeBlender(DOCS_SCENE, 3);
    assert.equal(result.engineUsed, 'three');
    assert.ok(!existsSync(seen.specPath));
  });

  it('draws the same picture without Blender', async () => {
    const pages: string[] = [];
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE]) {
      const ws = makeWorkspace();
      upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: scene });
      const result = await render3dScene(ws, { boardId: 'lamp', engine: 'three' });
      pages.push(readFileSync(result.renders[0]!, 'utf8'));
    }
    assert.ok(pages[0]!.includes('"kind":"torus"'));
    assert.equal(pages[1], pages[0]);
    assert.equal(pages[2], pages[0]);
  });

  it('keeps markup in a title or an id from running in the page', async () => {
    const ws = makeWorkspace();
    const title = '</title><script>inTitle()</script>';
    const id = '</script><script>inId()</script>';
    upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: { title, primitives: [{ id, kind: 'box' }] } });
    const result = await render3dScene(ws, { boardId: 'lamp', engine: 'three' });
    const page = readFileSync(result.renders[0]!, 'utf8');
    assert.equal(page.match(/<script/g)?.length, 1);
    assert.ok(page.includes('inTitle()') && page.includes('inId()'), 'the texts themselves should stay');
  });

  it('says when there is nothing to draw', async () => {
    const ws = makeWorkspace();
    upsertBoard(ws, { id: 'empty', platform: '3d', sceneJson: { primitives: [] } });
    upsertBoard(ws, { id: 'full', platform: '3d', sceneJson: DOCS_SCENE });
    const empty = await render3dScene(ws, { boardId: 'empty', engine: 'three' });
    const full = await render3dScene(ws, { boardId: 'full', engine: 'three' });
    assert.ok(empty.warnings.some((w) => /no primitives/i.test(w)), empty.warnings.join('\n'));
    assert.ok(!full.warnings.some((w) => /no primitives/i.test(w)));
  });

  it('writes its starter scene in the one format, with the ring lying flat', async () => {
    const ws = makeWorkspace();
    await render3dScene(ws, { boardId: 'hero', engine: 'three' });
    const starter = JSON.parse(readFileSync(designFile(ws, 'boards/hero.scene.json'), 'utf8'));
    assert.equal(starter.glbPath, 'assets/3d/hero.glb');
    assert.deepEqual(sceneIssues(starter), []);
    for (const part of starter.primitives) {
      for (const key of Object.keys(part)) assert.ok(PRIMITIVE_FIELDS.includes(key), key);
    }
    const ring = starter.primitives.find((p: { kind: string }) => p.kind === 'torus');
    assert.ok(Math.abs(ring.rotation[0] - Math.PI / 2) < 0.01);
  });
});

describe('The quality gate and the exports find the model of every scene format', () => {
  const MODEL_FIELDS = ['glbPath', 'glb', 'modelPath', 'glbAsset', 'assetGlb'];

  async function missingModels(ws: string): Promise<string[]> {
    const res = await runDesignProbe(ws, {});
    return res.findings.filter((f) => f.id === 'L1-3D-GLB-MISSING').map((f) => f.boardId!).sort();
  }

  it('reports a missing model whatever its field is called', async () => {
    const ws = makeWorkspace();
    for (const name of MODEL_FIELDS) upsertBoard(ws, { id: `b-${name}`, platform: '3d', sceneJson: { [name]: 'assets/3d/gone.glb' } });
    assert.deepEqual(await missingModels(ws), MODEL_FIELDS.map((n) => `b-${n}`).sort());
  });

  it('accepts a model that exists, and the one that design_render_3d has yet to write', async () => {
    const ws = makeWorkspace();
    writeModel(ws, 'assets/3d/there.glb');
    upsertBoard(ws, { id: 'there', platform: '3d', sceneJson: { glbPath: '.design/assets/3d/there.glb' } });
    upsertBoard(ws, { id: 'later', platform: '3d', sceneJson: { ...SCENE, glbPath: 'assets/3d/later.glb' } });
    upsertBoard(ws, { id: 'other', platform: '3d', sceneJson: { ...SCENE, glbPath: 'assets/3d/later.glb' } });
    await render3dScene(ws, { boardId: 'starter', engine: 'three' });
    upsertBoard(ws, { id: 'starter', platform: '3d', sceneJson: JSON.parse(readFileSync(designFile(ws, 'boards/starter.scene.json'), 'utf8')) });
    // Nothing would ever draw a scene that has only the model of a render that cannot happen.
    upsertBoard(ws, { id: 'hollow', platform: '3d', sceneJson: { glbPath: 'assets/3d/hollow.glb' } });
    assert.deepEqual(await missingModels(ws), ['hollow', 'other']);
  });

  it('puts the model into the offline HTML', () => {
    const ws = makeWorkspace();
    writeModel(ws, 'assets/3d/lamp.glb');
    writeModel(ws, '../models/root.glb');
    const scenes: Array<Record<string, unknown>> = [
      SCENE, DOCS_SCENE, CANVAS_SCENE, { glb: 'assets/3d/lamp.glb' }, { glbPath: '.design/assets/3d/lamp.glb' }, { glbPath: 'models/root.glb' },
    ];
    for (const sceneJson of scenes) {
      const { html } = buildStandaloneOfflineHtml({
        title: 'Lamp', rootDir: ws, tokensCss: '', flows: [],
        boards: [{ id: 'lamp', title: 'Lamp', widthPx: 800, heightPx: 600, html: '<p>Lamp</p>', sceneJson }],
      });
      assert.ok(html.includes('data-agy-glb="lamp"'), JSON.stringify(sceneJson).slice(0, 80));
    }
  });

  it('puts nothing but a .glb model into the offline HTML', () => {
    const ws = makeWorkspace();
    writeFileSync(join(ws, '.env'), 'EXAMPLE=1');
    writeFileSync(join(ws, 'notes.txt'), 'notes');
    for (const sceneJson of [{ glbPath: '.env' }, { modelPath: 'notes.txt' }, { glbPath: '.env?x.glb' }, { glb: 'notes.txt#a.glb' }]) {
      const { html } = buildStandaloneOfflineHtml({
        title: 'Lamp', rootDir: ws, tokensCss: '', flows: [],
        boards: [{ id: 'lamp', title: 'Lamp', widthPx: 800, heightPx: 600, html: '<p>Lamp</p>', sceneJson }],
      });
      assert.ok(!html.includes('data-agy-glb="lamp"'), JSON.stringify(sceneJson));
    }
  });

  it('counts a changed model as a changed source', () => {
    const ws = makeWorkspace();
    writeModel(ws, 'assets/3d/lamp.glb');
    for (const scene of [SCENE, DOCS_SCENE, CANVAS_SCENE]) {
      upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: scene });
      assert.ok('assets/3d/lamp.glb' in computeSourceHashes(ws).assets);
    }
    upsertBoard(ws, { id: 'lamp', platform: '3d', sceneJson: { glbPath: '../../../outside.glb' } });
    assert.deepEqual(computeSourceHashes(ws).assets, {});
    writeFileSync(designFile(ws, 'boards/lamp.scene.json'), '{ not json');
    assert.deepEqual(computeSourceHashes(ws).assets, {});
  });

  it('still counts the images of an HTML board, also those outside .design', () => {
    const ws = join(makeTempDir(), 'packages', 'app');
    mkdirSync(ws, { recursive: true });
    ensureDesignWorkspace(ws);
    for (const file of ['../../shared.png', '../public/logo.png', 'assets/photo.png']) writeModel(ws, file);
    upsertBoard(ws, { id: 'home', html: '<img src="../../shared.png"><img src="../public/logo.png"><img src="/assets/photo.png">' });
    assert.deepEqual(Object.keys(computeSourceHashes(ws).assets).sort(), ['../../shared.png', '../public/logo.png', 'assets/photo.png']);
  });
});

describe('The docs and the tool describe the one format', () => {
  it('shows an example that needs no conversion', () => {
    const doc = readFileSync(join(PLUGIN_ROOT, 'skills/design-motion-3d/references/three-blender-3d.md'), 'utf8');
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(doc)![1]!);
    assert.deepEqual(sceneIssues(example), []);
    for (const key of Object.keys(example)) assert.ok(SCENE_FIELDS.includes(key), key);
    const read = normalizeScene(example);
    assert.ok(read.primitives.length >= 2);
    example.primitives.forEach((part: Record<string, unknown>, i: number) => {
      const readPart = read.primitives[i] as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(part)) assert.deepEqual(readPart[key], value, `${key} of primitive ${i}`);
    });
    for (const old of ['objects', 'assetGlb', 'turntableRpm', '"lighting"', '"primitive"']) assert.ok(!doc.includes(old), old);
    for (const kind of SCENE_KINDS) assert.ok(doc.includes(`\`${kind}\``), kind);
  });

  it('says when a rotation is read as degrees', () => {
    const doc = readFileSync(join(PLUGIN_ROOT, 'skills/design-motion-3d/references/three-blender-3d.md'), 'utf8');
    assert.match(doc, /6\.3[^\n]*degrees/);
  });

  it('describes the format where the agent saves a scene', async () => {
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: makeWorkspace(), pictures: false });
    const reply = (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
      result: { tools: Array<{ name: string; inputSchema: { properties: Record<string, any> } }> };
    };
    const schema = reply.result.tools.find((t) => t.name === 'design_upsert_board')!.inputSchema.properties['sceneJson'];
    assert.equal(schema.type, 'object');
    assert.match(schema.description, /radians/);
    assert.deepEqual(Object.keys(schema.properties).sort(), SCENE_FIELDS);
    const part = schema.properties.primitives.items;
    assert.deepEqual(Object.keys(part.properties).sort(), PRIMITIVE_FIELDS);
    assert.deepEqual([...part.properties.kind.enum].sort(), [...SCENE_KINDS].sort());
    assert.deepEqual(part.required, ['kind']);
  });
});
