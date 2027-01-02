import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { AgThreeStage } from '../../starters/src/ag-three-stage.js';
import { bundleDirectoryToIife, UI_EXTERNALS } from '../scripts/build.mjs';
import { collectReferencedStarterScripts } from '../src/compiler/preview.ts';
import { SharedThreePlane } from '../ui/three-plane.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUNNER = join(PLUGIN_ROOT, 'scripts', 'blender_runner.py');
const FLAT = [Math.PI / 2, 0, 0];

// The same three parts in the one format and in the two older ones.
const SCENE = {
  background: '#FAF9F5', lightingPreset: 'cool-studio',
  primitives: [
    { id: 'slab', kind: 'box', position: [0, 0.5, 0], rotation: [0, 0.5, 0], scale: [1.6, 0.14, 1], color: '#141413', metalness: 0.8 },
    { id: 'pole', kind: 'cylinder', position: [-1, 0, 0], scale: [0.5, 0.5, 0.5], color: '#74a8b4', metalness: 0.1 },
    { id: 'ring', kind: 'torus', position: [0, 0.6, 0], rotation: FLAT, scale: [0.56, 0.56, 0.56], tube: 0.035, color: '#D97757', metalness: 0.3 },
  ],
};
const DOCS_SCENE = {
  background: '#FAF9F5', lighting: 'cool-studio',
  objects: [
    { primitive: 'box', position: [0, 0.5, 0], rotation: [0, 0.5, 0], size: [1.6, 0.14, 1], material: { color: '#141413', metalness: 0.8 } },
    { primitive: 'cylinder', position: [-1, 0, 0], radius: 0.25, material: { color: '#74a8b4', metalness: 0.1 } },
    { primitive: 'torus', position: [0, 0.6, 0], rotation: FLAT, radius: 0.28, tube: 0.035, material: { color: '#D97757', metalness: 0.3 } },
  ],
};
const CANVAS_SCENE = {
  background: '#FAF9F5', lighting: 'cool-studio',
  objects: SCENE.primitives.map(({ kind, metalness, ...rest }) => ({ ...rest, type: kind, metallic: metalness })),
};

interface Draw { points: number[][]; color: number[]; metallic: number }

// Stands in for WebGL: keeps the corners of every mesh it draws, in world coordinates.
function recordingGl() {
  let bound: { data?: Float32Array } = {};
  const attributes: Record<string, { data?: Float32Array }> = {};
  const uniforms: Record<string, number[]> = {};
  const draws: Draw[] = [];
  const clears: number[][] = [];
  const live = new Set<object>();
  const calls = {
    getAttribLocation: (_p: unknown, name: string) => name,
    getUniformLocation: (_p: unknown, name: string) => name,
    createBuffer: () => { const buffer = {}; live.add(buffer); return buffer; },
    deleteBuffer: (buffer: object) => { live.delete(buffer); },
    bindBuffer: (_t: number, buffer: object) => { bound = buffer; },
    bufferData: (_t: number, data: Float32Array) => { bound.data = data; },
    vertexAttribPointer: (name: string) => { attributes[name] = bound; },
    uniformMatrix4fv: (name: string, _t: boolean, m: Float32Array) => { uniforms[name] = Array.from(m); },
    uniform3f: (name: string, ...v: number[]) => { uniforms[name] = v; },
    uniform1f: (name: string, v: number) => { uniforms[name] = [v]; },
    clearColor: (...v: number[]) => { clears.push(v); },
    getExtension: () => null,
    drawArrays: (_m: number, _first: number, count: number) => {
      const data = attributes['aPos']!.data!;
      assert.equal(data.length, count * 3);
      const m = uniforms['uModel']!;
      const points = Array.from({ length: count }, (_, i) => [0, 1, 2].map((row) =>
        m[row]! * data[i * 3]! + m[4 + row]! * data[i * 3 + 1]! + m[8 + row]! * data[i * 3 + 2]! + m[12 + row]!));
      draws.push({ points, color: uniforms['uColor']!, metallic: uniforms['uMetallic']![0]! });
    },
  };
  const gl = new Proxy(calls as Record<string, unknown>, {
    get: (target, key: string) => target[key] ?? (/^[A-Z_0-9]+$/.test(key) ? 1 : () => ({})),
  });
  return { gl, draws, clears, live };
}

function openPlane(Plane = SharedThreePlane) {
  const recorder = recordingGl();
  const plane = new Plane({ style: {}, width: 0, height: 0, getContext: () => recorder.gl } as unknown as HTMLCanvasElement);
  plane.resize(800, 600, 1);
  return { ...recorder, plane };
}

function drawOnCanvas(scene: unknown, Plane = SharedThreePlane) {
  const opened = openPlane(Plane);
  opened.plane.upsertBoard('b', { x: 0, y: 0, w: 800, h: 600 }, scene as never);
  opened.plane.renderFrame({ tx: 0, ty: 0, z: 1 }, 0);
  return opened;
}

function size(points: number[][]): number[] {
  return points[0]!.map((_, axis) => Math.max(...points.map((p) => p[axis]!)) - Math.min(...points.map((p) => p[axis]!)));
}

function assertNear(actual: number[], expected: number[], tolerance = 0.005): void {
  assert.equal(actual.length, expected.length);
  actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]!) <= tolerance, `${actual.map((v) => v.toFixed(3))} is not ${expected}`));
}

describe('The canvas draws the scene it is given', () => {
  it('draws each shape at its size', () => {
    for (const kind of ['box', 'rounded-box', 'sphere', 'cylinder']) {
      const { draws } = drawOnCanvas({ primitives: [{ kind, scale: [2, 1, 4], position: [1, 2, 3] }] });
      assert.equal(draws.length, 1);
      assertNear(size(draws[0]!.points), [2, 1, 4]);
      assertNear([0, 1, 2].map((a) => Math.max(...draws[0]!.points.map((p) => p[a]!))), [2, 2.5, 5]);
    }
    assertNear(size(drawOnCanvas({ primitives: [{ kind: 'plane', scale: [4, 1, 2] }] }).draws[0]!.points), [4, 0.01, 2]);
  });

  it('draws a cylinder round, standing along y', () => {
    const { points } = drawOnCanvas({ primitives: [{ kind: 'cylinder', scale: [2, 3, 2] }] }).draws[0]!;
    assert.ok(points.every(([x, , z]) => Math.hypot(x!, z!) < 1.001));
    for (const y of [-1.5, 1.5]) assert.ok(points.filter((p) => Math.abs(p[1]! - y) < 1e-6).length >= 24);
    assert.ok(points.some(([x, y, z]) => Math.hypot(x!, z!) < 1e-6 && Math.abs(y!) > 1.4), 'the ends are closed');
  });

  it('draws a torus as a ring with its own tube', () => {
    const { draws } = drawOnCanvas({
      primitives: [{ kind: 'torus', scale: [2, 2, 2], tube: 0.25 }, { kind: 'torus', scale: [2, 2, 2], tube: 0.05 }],
    });
    for (const [i, tube] of [0.25, 0.05].entries()) {
      assertNear(size(draws[i]!.points), [2 + 2 * tube, 2 + 2 * tube, 2 * tube]);
      assertNear([Math.min(...draws[i]!.points.map(([x, y]) => Math.hypot(x!, y!)))], [1 - tube], 0.02);
    }
  });

  it('draws the same picture for every scene format', () => {
    const expected = drawOnCanvas(SCENE);
    assert.equal(expected.draws.length, 3);
    for (const scene of [DOCS_SCENE, CANVAS_SCENE]) {
      const actual = drawOnCanvas(scene);
      assert.deepEqual(actual.draws, expected.draws);
      assert.deepEqual(actual.clears, expected.clears);
    }
    assertNear(size(expected.draws[2]!.points), [0.63, 0.07, 0.63]);
    assertNear(expected.draws[0]!.color, [20 / 255, 20 / 255, 19 / 255]);
    assertNear([expected.draws[0]!.metallic], [0.8]);
  });

  it('draws nothing of its own for an empty scene', () => {
    for (const scene of [{ primitives: [] }, { objects: [] }, {}, { glbPath: 'assets/3d/a.glb' }]) {
      assert.equal(drawOnCanvas(scene).draws.length, 0);
    }
  });

  it('reuses its meshes and gives all of them back', () => {
    const opened = drawOnCanvas(SCENE);
    const buffers = opened.live.size;
    opened.plane.renderFrame({ tx: 0, ty: 0, z: 1 }, 0);
    assert.equal(opened.live.size, buffers);
    opened.plane.dispose();
    assert.equal(opened.live.size, 0);
  });

  it('draws the new scene after a change', () => {
    const { plane, draws } = drawOnCanvas(SCENE);
    draws.length = 0;
    plane.upsertBoard('b', { x: 0, y: 0, w: 800, h: 600 }, { primitives: [{ kind: 'sphere' }] } as never);
    plane.renderFrame({ tx: 0, ty: 0, z: 1 }, 0);
    assert.equal(draws.length, 1);
  });
});

type StageClass = typeof AgThreeStage;

// Draws <ag-three-stage> on a stand-in 2D canvas, seen from the front.
function drawOnStage(scene: unknown, Stage: StageClass = AgThreeStage) {
  const shapes: Array<{ fill: unknown; points: number[][] }> = [];
  const texts: string[] = [];
  let points: number[][] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (target, key: string) => ({
      beginPath: () => { points = []; },
      lineTo: (x: number, y: number) => { points.push([x, y]); },
      fill: () => { shapes.push({ fill: target['fillStyle'], points }); },
      fillText: (text: string) => { texts.push(text); },
    })[key] ?? target[key] ?? (() => undefined),
    set: (target, key: string, value) => { target[key] = value; return true; },
  });
  const stage = new Stage() as unknown as Record<string, unknown> & { _drawFallback(): void };
  const attributes: Record<string, string> = { 'data-scene': JSON.stringify(scene) };
  stage['_root'] = { querySelector: (s: string) => (s === '.fallback-canvas' ? { width: 640, height: 420, getContext: () => ctx } : null) };
  stage['getAttribute'] = (name: string) => attributes[name] ?? null;
  stage['hasAttribute'] = (name: string) => name in attributes;
  stage['querySelector'] = () => null;
  stage['_orbit'] = { azimuth: 0, elevation: 0, distance: 4 };
  stage._drawFallback();
  return { shapes, texts };
}

describe('<ag-three-stage> draws the scene it is given', () => {
  const outline = (scene: unknown) => size(drawOnStage(scene).shapes.flatMap((s) => s.points));

  it('draws the same picture for every scene format', () => {
    const expected = drawOnStage(SCENE);
    assert.ok(expected.shapes.length > 50);
    for (const scene of [DOCS_SCENE, CANVAS_SCENE]) assert.deepEqual(drawOnStage(scene).shapes, expected.shapes);
  });

  it('draws shapes in the proportions of the canvas', () => {
    for (const [part, ratio] of [
      [{ kind: 'box', scale: [2, 1, 4] }, 2],
      [{ kind: 'plane', scale: [4, 2, 0.01] }, 2],
      [{ kind: 'torus', scale: [2, 2, 2], tube: 0.25 }, 1],
      [{ kind: 'torus', scale: [2, 1, 2], tube: 0.25 }, 2],
      [{ kind: 'torus', scale: [2, 2, 2], tube: 0.25, rotation: FLAT }, 2.5 / 0.5],
      [{ kind: 'torus', scale: [2, 2, 2], rotation: FLAT }, 2.64 / 0.64],
    ] as const) {
      const [width, height] = outline({ primitives: [part] });
      assertNear([width! / height!], [ratio], ratio * 0.02);
    }
  });

  it('draws a shape it does not know as a box', () => {
    assert.deepEqual(drawOnStage({ primitives: [{ kind: 'cone' }] }).shapes, drawOnStage({ primitives: [{ kind: 'box' }] }).shapes);
  });

  it('says when there is nothing to draw', () => {
    const { shapes, texts } = drawOnStage({ primitives: [] });
    assert.equal(shapes.length, 0);
    assert.match(texts[0]!, /No inline geometry/);
  });
});

describe('The bundles contain the scene reader', () => {
  class Element {}

  it('runs in the canvas page, which keeps only one copy of it', () => {
    const startersJs = bundleDirectoryToIife(join(PLUGIN_ROOT, 'starters', 'src'), ['./index.js'], '__AG_STARTERS__');
    const uiJs = bundleDirectoryToIife(join(PLUGIN_ROOT, 'runtime', 'ui'), ['./three-plane.js'], '__PLANE__', UI_EXTERNALS);
    assert.ok(startersJs.includes('function normalizeScene'));
    assert.ok(!uiJs.includes('function normalizeScene'));
    const window: Record<string, any> = {};
    const context = vm.createContext({ window, Float32Array, Math });
    vm.runInContext(startersJs, context);
    vm.runInContext(uiJs, context);
    const { draws } = drawOnCanvas(DOCS_SCENE, window['__PLANE__'].SharedThreePlane);
    assert.equal(draws.length, 3);
  });

  it('runs in the offline preview of a board', () => {
    const script = collectReferencedStarterScripts(PLUGIN_ROOT, '<ag-three-stage data-scene="{}"></ag-three-stage>');
    assert.doesNotMatch(script, /^\s*(?:import|export)\b/m);
    const defined = new Map<string, StageClass>();
    const customElements = { get: (n: string) => defined.get(n), define: (n: string, c: StageClass) => { defined.set(n, c); } };
    vm.runInNewContext(script, { customElements, HTMLElement: Element, CustomEvent: Element });
    const Stage = defined.get('ag-three-stage')!;
    assert.equal(drawOnStage(DOCS_SCENE, Stage).shapes.length, drawOnStage(SCENE).shapes.length);
  });

  it('still bundles the device frames for the preview', () => {
    const script = collectReferencedStarterScripts(PLUGIN_ROOT, '<ag-ios-frame></ag-ios-frame><ag-three-stage></ag-three-stage>');
    assert.doesNotThrow(() => new vm.Script(script));
    assert.equal(script.split('function normalizeScene').length, 2);
  });
});

describe('The Blender runner builds the scene it is given', () => {
  const hasPython = spawnSync('python3', ['--version']).status === 0;

  interface Built { meshes: Array<[string, Record<string, number>]>; mode: string; euler: number[]; scale: number[]; applied: Array<Record<string, boolean>> }

  // Runs the scene builder against stand-ins for Blender's Python modules, one part at a time.
  function build(parts: Array<Record<string, unknown>>): Built[] {
    const program = [
      'import json, runpy, sys, types',
      'from unittest.mock import MagicMock',
      "mathutils = types.ModuleType('mathutils')",
      'mathutils.Vector = MagicMock()',
      "sys.modules['mathutils'] = mathutils",
      "build = runpy.run_path(sys.argv[1], run_name='runner')['build_scene_from_spec']",
      'def plain(v): return [float(n) for n in v] if isinstance(v, tuple) else []',
      'out = []',
      'for scene in json.load(sys.stdin):',
      '    bpy = MagicMock()',
      '    build(bpy, scene)',
      '    obj = bpy.context.active_object',
      "    meshes = [(c[0].split('.')[-1], {k: v for k, v in c[2].items() if isinstance(v, (int, float))}) for c in bpy.mock_calls if c[0].startswith('ops.mesh.primitive')]",
      "    applied = [c[2] for c in bpy.mock_calls if c[0] == 'ops.object.transform_apply']",
      "    out.append(dict(meshes=meshes, applied=applied, mode=str(obj.rotation_mode), euler=plain(obj.rotation_euler), scale=plain(obj.scale)))",
      'print(json.dumps(out))',
    ].join('\n');
    const input = JSON.stringify(parts.map((part) => ({ primitives: Object.keys(part).length ? [part] : [] })));
    const proc = spawnSync('python3', ['-c', program, RUNNER], { encoding: 'utf8', input });
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout) as Built[];
  }

  it('turns rotations from Three.js into Blender', { skip: !hasPython }, () => {
    // Three.js (x, y, z) is Blender (x, -z, y), and the canvas turns about x first, then y, then z.
    const [built] = build([{ kind: 'box', rotation: [0.1, 0.2, 0.3], scale: [2, 4, 6] }]);
    assert.equal(built!.mode, 'XZY');
    assertNear(built!.euler, [0.1, -0.3, 0.2], 1e-9);
    assertNear(built!.scale, [1, 3, 2], 1e-9);
  });

  it('gives a torus its tube and stands it up as Three.js does', { skip: !hasPython }, () => {
    const [built] = build([{ kind: 'torus', scale: [2, 2, 2], tube: 0.25 }]);
    const [name, options] = built!.meshes[0]!;
    assert.equal(name, 'primitive_torus_add');
    assertNear([options['minor_radius']! / options['major_radius']!], [0.25], 1e-9);
    assert.equal(built!.applied.length, 1);
    assert.deepEqual([built!.applied[0]!['rotation'], built!.applied[0]!['location'], built!.applied[0]!['scale']], [true, false, false]);
  });

  it('builds a plane as a thin sheet, and nothing for an empty scene', { skip: !hasPython }, () => {
    const [plane, nothing] = build([{ kind: 'plane', scale: [4, 3, 0.01] }, {}]);
    assert.equal(plane!.meshes[0]![0], 'primitive_cube_add');
    assertNear(plane!.scale, [2, 0.005, 1.5], 1e-9);
    assert.deepEqual(nothing!.meshes, []);
  });
});
