import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RawCdpClient } from '../../runtime/dist/export/cdp.js';
import { createScene } from './scenes.mjs';
import { driver, replays } from './replay.mjs';

async function runtime(pluginRoot) {
  const load = path => import(pathToFileURL(join(pluginRoot, 'runtime/dist', path)).href);
  const { ensureDesignWorkspace, upsertBoard } = await load('storage/workspace.js');
  const { upsertComponent } = await load('compiler/parts.js');
  const { compileStandaloneBoardPreviewHtml } = await load('mcp/server.js');
  const { render3dScene } = await load('export/three-blender.js');
  return { pluginRoot, ensureDesignWorkspace, upsertBoard, upsertComponent, compileStandaloneBoardPreviewHtml, render3dScene };
}

// Compare actual decoded pixels, not PNG bytes, timestamps, DOM state or model labels.
export async function differentPixels(client, left, right) {
  const urls = [left, right].map(png => 'data:image/png;base64,' + png.toString('base64'));
  return client.evaluate(`(async () => {
    const images = await Promise.all(${JSON.stringify(urls)}.map(async url => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, img.width, img.height);
    }));
    const [a, b] = images;
    if (a.width !== b.width || a.height !== b.height) return 1;
    let changed = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      for (let j = i; j < i + 4; j++) {
        if (Math.abs(a.data[j] - b.data[j]) > 16) { changed++; break; }
      }
    }
    return changed / (a.width * a.height);
  })()`);
}

async function checkViews(rt, workspace, client, output) {
  const boardId = 'cam-views';
  const scene = {
    camera: { position: [2, 1, 4], target: [0, 0, 0], fov: 36 },
    primitives: [
      { id: 'pin', kind: 'sphere', position: [-1, 0, 0], color: '#74a8b4' },
      { id: 'rod', kind: 'box', position: [0, 0, 0], scale: [2, 0.25, 0.25], color: '#da9839' },
    ],
  };
  for (const lightingPreset of ['studio-3pt', 'softbox']) {
    rt.upsertBoard(workspace, { id: boardId, platform: '3d', sceneJson: { ...scene, lightingPreset } });
    const saved = JSON.parse(readFileSync(join(workspace, '.design/boards/cam-views.scene.json'), 'utf8'));
    assert.deepEqual(saved, { ...scene, lightingPreset }, 'Relighting must preserve the camera and all primitives');
  }
  const result = await rt.render3dScene(workspace, {
    boardId, engine: 'webgl2', pluginRoot: rt.pluginRoot, views: ['front', 'side'],
  });
  assert.equal(result.renders.length, 2, 'Missing front/side PNGs');
  if (rt.pluginRoot === fileURLToPath(new URL('../../', import.meta.url))) {
    assert.equal(result.engineUsed, 'webgl2', 'Unexpected render backend: ' + result.warnings.join(' '));
  }
  const views = result.renders.map((file, i) => {
    assert.ok(file.endsWith('.png'), 'Expected a render, got a fallback document');
    const png = readFileSync(file);
    writeFileSync(join(output, i ? 'C05-side.png' : 'C05-front.png'), png);
    return png;
  });
  assert.ok(await differentPixels(client, ...views) > 0.0001, 'Front and side renders are indistinguishable');
}

async function runScene(rt, client, id, folder, output, errors, mutate) {
  const workspace = join(folder, id);
  const example = createScene(id);
  if (mutate) mutate(example);
  const { board, component } = example;
  rt.ensureDesignWorkspace(workspace, { activePacks: id.startsWith('C') ? [] : ['game-ui'] });
  if (component) rt.upsertComponent(workspace, component);
  rt.upsertBoard(workspace, board);
  const { html } = rt.compileStandaloneBoardPreviewHtml(workspace, board.id, { pluginRoot: rt.pluginRoot });
  const path = join(workspace, 'preview.html');
  writeFileSync(path, html);
  await client.setViewport(board.w + 32, 510, 1);
  await client.navigate(pathToFileURL(path).href);
  const overview = id + '-overview.png';
  writeFileSync(join(output, overview), await client.screenshot());
  const frames = [];
  const browser = driver(client, async label => {
    const r = await browser.rect('.scene');
    const usable = await client.evaluate(`(() => {
      const scene = document.querySelector('.scene');
      const b = scene.getBoundingClientRect();
      return [0.1, 0.5, 0.9].every(f => [0.1, 0.5, 0.9].every(g =>
        scene.contains(document.elementFromPoint(b.x + f * b.width, b.y + g * b.height))));
    })()`);
    assert.ok(usable && r.width === 320 && r.height === 180, 'Stage clipped or covered');
    const png = await client.screenshot({ clip: { x: r.x, y: r.y, width: r.width, height: r.height } });
    const file = id + '-' + label + '.png';
    writeFileSync(join(output, file), png);
    frames.push({ file, png });
  });
  await replays[id](browser);
  assert.ok(frames.length >= 2, 'No before/after frame pair');
  const delta = await differentPixels(client, frames[0].png, frames.at(-1).png);
  assert.ok(delta > 0.0005, 'Action or timeline produced no visible change');
  if (id === 'C05') await checkViews(rt, workspace, client, output);
  if (errors.length) throw new Error(errors.join(' | '));
  const files = [overview, ...frames.map(frame => frame.file)];
  if (id === 'C05') files.push('C05-front.png', 'C05-side.png');
  return { delta, frames: files };
}

export async function runBoards(pluginRoot, output, ids, { mutations = {}, reference } = {}) {
  const rt = await runtime(pluginRoot);
  const client = new RawCdpClient({ width: 680, height: 510, timeoutMs: 30000 });
  const folder = mkdtempSync(join(tmpdir(), 'game-cg-'));
  const results = [];
  const errors = [];
  try {
    mkdirSync(output, { recursive: true });
    await client.launch();
    client.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) =>
      errors.push(d.exception?.description || d.text));
    client.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type === 'error' || (type === 'warning' && args[0]?.value === '[AGY Preview logic]')) {
        errors.push(args.map(a => a.description || a.value).join(' '));
      }
    });
    for (const id of ids) {
      errors.length = 0;
      try {
        const measurements = await runScene(rt, client, id, folder, output, errors, mutations[id]);
        if (reference?.ids.has(id)) {
          const changes = {};
          for (const file of measurements.frames) {
            changes[file] = await differentPixels(client,
              readFileSync(join(reference.folder, file)), readFileSync(join(output, file)));
          }
          measurements.changes = changes;
        }
        results.push({ id, passed: true, ...measurements });
      } catch (error) {
        const detail = [error.message, ...errors].join(' ').replaceAll(folder, '<fixture>')
          .replaceAll(pluginRoot, '<plugin>').replaceAll(output, '<output>');
        results.push({ id, passed: false, error: detail.split('\n')[0].slice(0, 220) });
        await client.screenshot().then(png => writeFileSync(join(output, id + '-failure.png'), png)).catch(() => {});
      }
    }
  } finally {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  }
  return results;
}
