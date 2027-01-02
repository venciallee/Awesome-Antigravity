import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileBoard } from '../src/compiler/index.ts';
import { upsertComponent } from '../src/compiler/parts.ts';
import { upsertBoard, patchBoard, ensureDesignWorkspace } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { validatePlayback } from '../src/eval/playback.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { compileStandaloneBoardPreviewHtml } from '../src/export/board-preview.ts';

function workspace(t) {
  const folder = mkdtempSync(join(tmpdir(), 'motion-check-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  ensureDesignWorkspace(folder, { activePacks: [] });
  return folder;
}

test('only unique component-local selectors are qualified, with no mutation of the source', t => {
  const root = workspace(t);
  const html = '<ag-part data-ue-id="one" src="panel"></ag-part>';
  upsertComponent(root, { name: 'panel', html: '<canvas data-ue-id="track"></canvas>' });
  const logicJs = `const canvas = boardRoot.querySelector('[data-ue-id="track"]');`;
  upsertBoard(root, { id: 'a', html, logicJs });
  assert.ok(compileBoard(root, 'a').logicJs.includes('one::track'));
  assert.equal(readFileSync(join(root, '.design/logic/a.js'), 'utf8').trim(), logicJs);
  upsertBoard(root, { id: 'a', html: html + html.replace('one','two'), logicJs });
  const repeated = compileBoard(root, 'a');
  assert.ok(repeated.diagnostics.some(d => d.code === 'PART_SELECTOR_AMBIGUOUS'));
  assert.equal(repeated.logicJs.trim(), logicJs);
  upsertBoard(root, { id: 'a', html: html + '<span data-ue-id="track"></span>', logicJs });
  assert.equal(compileBoard(root, 'a').logicJs.trim(), logicJs);
});

test('lighting-only patch keeps camera and geometry and refuses mixed or stale writes', t => {
  const root = workspace(t);
  const scene = {
    title: '</script><img alt="test">',
    lighting: 'warm-studio', camera: { position: [1, 2, 3] },
    objects: [{ primitive: 'box', size: [1, 2, 3], material: { color: '#182634' } }],
  };
  const { board } = upsertBoard(root, { id: 'cam', platform: '3d', sceneJson: scene });
  const change = { boardId: 'cam', lightingPatch: { lighting: 'cool-studio' } };
  patchBoard(root, { ...change, expectedContentHash: board.contentHash });
  assert.throws(() => patchBoard(root, { ...change, expectedContentHash: board.contentHash }), /conflict/);
  assert.throws(() => patchBoard(root, { ...change, meta: { w: 300 } }), /lightingPatch/);
  assert.throws(() => patchBoard(root, { ...change, lightingPatch: { lightingPreset: 'softbox' } }), /structured/);
  assert.throws(() => patchBoard(root, { ...change, lightingPatch: { lighting: 'a', camera: {} } }), /lightingPatch/);
  const actual = compileBoard(root, 'cam');
  assert.deepEqual(actual.sceneJson, { ...scene, lighting: 'cool-studio' });
  assert.ok(!actual.html.includes('</script>'));
  const preview = compileStandaloneBoardPreviewHtml(root, 'cam', { pluginRoot: join(import.meta.dirname, '../..') });
  assert.match(preview.html, /cool-studio/);
  assert.ok(!preview.html.includes(scene.title));
});

test('playback requires a selected board, bounded inputs, observations and a live browser', async t => {
  const root = workspace(t);
  upsertBoard(root, { id: 'a', platform: 'motion', html: '<canvas data-ue-id="art"></canvas>' });
  const boards = new Set(['a']);
  const step = { boardId: 'a', changed: 'art', advanceMs: 800 };
  for (const item of [{ boardId: 'b' }, { advanceMs: -1 }, { keyDown: 'X' }, { keyDown: 'KeyX', click: 'a' }])
    assert.throws(() => validatePlayback([{ ...step, ...item }], boards));
  assert.throws(() => validatePlayback(Array(40).fill(step), boards));
  assert.throws(() => validatePlayback([{ boardId: 'a', keyUp: 'Space' }], boards));
  const report = await runDesignProbe(root, { layers: [1], playbackChecks: [step] });
  assert.ok(report.findings.some(f => f.id === 'PLAYBACK-UNVERIFIED'));
});

test('real preview distinguishes early hits, correct contact, frozen frames and startup errors',
  { skip: !findChromiumBinary() }, async t => {
    const root = workspace(t);
    const html = '<div data-ue-id="scene" style="width:160px;height:90px;background:navy"></div><output data-ue-id="hits">0</output>';
    const logicJs = `
    const hits = boardRoot.querySelector('output');
    window.onkeydown = e => {
      if (e.code !== 'Space') return;
      const start = performance.now();
      requestAnimationFrame(function move(t) {
        if (t - start < 80) return requestAnimationFrame(move);
        hits.textContent = '1';
        boardRoot.querySelector('[data-ue-id="scene"]').style.background = 'orange';
      });
    };`;
    for (const [id, code] of Object.entries({
      good: logicJs, early: logicJs.replace('< 80','< 40'), still: logicJs.replace('orange','navy'),
      broken: "throw new Error('invalid joint')",
    })) upsertBoard(root, { id, html, logicJs: code, platform: 'game', w: 390, h: 620 });
    const checks = ['good', 'early', 'still'].flatMap(boardId => [
      { boardId, keyDown: 'Space', advanceMs: 64, expect: { ueId: 'hits', text: '0' } },
      { boardId, keyUp: 'Space', advanceMs: 16, changed: 'scene', expect: { ueId: 'hits', text: '1' } },
    ]);
    const report = await runDesignProbe(root, { layers: [3], playbackChecks: checks });
    assert.equal(report.playback?.length, 6, JSON.stringify(report.findings));
    assert.deepEqual(report.playback?.filter(c => c.boardId==='good').map(c => c.passed), [true,true]);
    assert.ok(report.playback?.some(c => c.boardId === 'early' && !c.passed && c.timeMs === 64));
    assert.ok(report.playback?.some(c => c.boardId === 'still' && c.detail.includes('No frame change')));
    assert.ok(report.findings.some(f => f.boardId === 'broken' && f.id === 'ACTION-ERROR'));
    assert.equal(report.passed, false);
  });

test(
  'single unmodified shortcuts dispatch the same physical key on press and release',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = workspace(t);
    const boardId = 'keys';
    const html = '<output data-ue-id="result">Ready</output>';
    const logicJs = `
      const report = e => boardRoot.querySelector('output').textContent = [e.type,e.code,e.key].join('/');
      window.onkeydown = report;
      window.onkeyup = report;`;
    upsertBoard(root, { id: boardId, platform: 'ios', html, logicJs });
    const playbackChecks = ['l', 'e', 'f', '3'].flatMap((key) => {
      const code = key === '3' ? 'Digit3' : 'Key' + key.toUpperCase();
      return [
        { boardId, keyDown: key, expect: { ueId: 'result', text: 'keydown/' + code + '/' + key } },
        { boardId, keyUp: code, expect: { ueId: 'result', text: 'keyup/' + code + '/' + key } },
      ];
    });
    const report = await runDesignProbe(root, { layers: [3], playbackChecks });
    assert.equal(report.playback?.length, 8);
    assert.ok(
      report.playback.every((r) => r.passed),
      JSON.stringify(report.playback),
    );
  },
);
