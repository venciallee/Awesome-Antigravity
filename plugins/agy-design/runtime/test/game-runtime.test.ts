import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { createGameKit } from '../src/game/kit.ts';
import { runTimedBoard } from '../src/game/timed.ts';
import { layerHashes, editSource } from '../src/storage/source-edit.ts';
import { editBoardLayer, ensureDesignWorkspace, readManifest, upsertBoard } from '../src/storage/workspace.ts';
import { sha256Hex } from '../src/storage/topology.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { validatePlayback } from '../src/eval/playback.ts';
import { searchControls } from '../src/eval/route.ts';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'game-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root, { activePacks: [] });
  return root;
}

const kit = createGameKit();
const start = { x: 0, y: 0 }, end = { x: 10, y: 0 };
test('continuous contact across a gap, moving target, initial overlap and first of two hits', () => {
  const a = { id: 'near', radius: 1, x: 3, y: 0 };
  const b = { ...a, id: 'far', x: 8 };
  assert.deepEqual(kit.sweep(start, end, 1, [b, a]), { id: 'near', t: .1, x: 1, y: 0 });
  assert.equal(kit.sweep(start, end, 1, [{ ...a, y: 2 }]).t, .3);
  assert.equal(kit.sweep(start, end, 1, [{ ...a, y: 2.01 }, { ...b, y: -2.01 }]), null);
  assert.equal(kit.sweep(start, start, 1, [a]), null);
  assert.equal(kit.sweep(start, start, 1, [{ ...a, x: 1 }]).t, 0);
  assert.equal(kit.sweep(start, start, 1, [{ ...b, end: start }]).t, .75);
  assert.throws(() => kit.sweep(start, end, -1, []));
});

test('bounded search distinguishes exhausted plans from a cutoff and replays a working route', () => {
  const initial = { fuel: 0, distance: 0 };
  const step = (s, n) => { s.fuel += n; if (n < 0) s.distance++; return s; };
  const outcome = s => s.fuel < 0 ? 'lose' : s.distance === 1 ? 'win' : 'play';
  const win = kit.solve(initial, [-1, 1], 2, step, outcome);
  assert.deepEqual(win.path, [1, -1]);
  assert.equal(kit.solve(initial, [-1, 1], 1, step, outcome).status, 'no-win-in-bounds');
  assert.equal(kit.solve(initial, [-1, 1], 2, step, outcome, 2).status, 'incomplete');
  for (const inputs of [win.path, [-1], []]) {
    assert.equal(kit.replay(initial, inputs, step, s => outcome(s) === 'win').won, inputs === win.path);
  }
  assert.deepEqual(initial, { fuel: 0, distance: 0 });
});

test('head catches gaze without double rotation or leaving the eye', () => {
  const target = { x: .4, y: .2 }, travel = { x: 4, y: 3 };
  assert.ok(kit.gaze(target, start, travel).x > kit.gaze(target, { x: .2, y: 0 }, travel).x);
  assert.deepEqual(kit.gaze(target, target, travel), { ...start, limited: false });
  const g = kit.gaze({ x: 2, y: 2 }, start, travel);
  assert.ok(g.limited && Math.hypot(g.x / 4, g.y / 3) <= 1.000001);
});

test('literal patch checks every span against the original and rejects bad controllers before writing', () => {
  const text = 'aaabcd';
  const patch = (...pairs) => editSource(text, { layer: 'css', expectedHash: sha256Hex(text),
    replacements: pairs.map(([find, replace]) => ({ find, replace })) });
  assert.equal(patch(['cd', '$&'], ['ab', 'cd']), 'aacd$&');
  assert.throws(() => patch(['aa', '0']), /one exact.*Replacement 1 has multiple matches/);
  assert.throws(() => patch(['ab', '0'], ['bc', '1']), /Overlapping/);
  assert.throws(() => patch(['ab', '0'], ['missing', '1']), /one exact.*Replacement 2 has no match/);
  for (const replace of ['const bad = ;', 'eval("x")', 'new Function("")']) {
    assert.throws(() => editSource(text, { layer: 'logicJs', expectedHash: sha256Hex(text),
      replacements: [{ find: text, replace }] }));
  }
});

test('one-layer edit leaves other files intact and detects external edits and redirects', t => {
  const root = workspace(t);
  const { board } = upsertBoard(root, { id: 'lamp', html: '<main>scene</main>', css: 'main{}', logicJs: 'let light="warm"' });
  const prev = layerHashes(root, board);
  const change = { layer: 'logicJs', expectedHash: prev.logicJs, replacements: [{ find: 'warm', replace: 'cold' }] };
  const result = editBoardLayer(root, board.id, change);
  assert.deepEqual(layerHashes(root, board), { ...prev, logicJs: sha256Hex('let light="cold"\n') });
  assert.equal(result.board.contentHash, board.contentHash);
  assert.throws(() => editBoardLayer(root, board.id, change), /Layer changed/);
  const file = join(root, '.design/logic/lamp.js');
  writeFileSync(file, 'let light="warm";');
  assert.throws(() => editBoardLayer(root, board.id, change), /Layer changed/);
  assert.equal(readManifest(root).rev, result.manifest.rev);
  assert.equal(readFileSync(file, 'utf8'), 'let light="warm";');
  unlinkSync(file);
  symlinkSync(join(root, '.design/boards/lamp.html'), file);
  assert.equal(layerHashes(root, board).logicJs, undefined);
  assert.throws(() => editBoardLayer(root, board.id, change), /Missing/);
});

const route = { reset: 'reset', choices: [['left'], ['right']], depth: 2, goal: { ueId: 'result', text: 'won' } };
test('no success on reset, oversized plans, disabled choices or static labels', async () => {
  const step = { boardId: 'game', route };
  assert.throws(() => validatePlayback([{ ...step, click: 'left' }], new Set(['game'])));
  assert.throws(() => validatePlayback([{ ...step, route: { ...route, depth: 8 } }], new Set(['game'])));
  await assert.rejects(searchControls(route, async () => true, async () => 'won'), /already/);
  assert.deepEqual(await searchControls(route, async id => id !== 'right', async () => 'almost won'),
    { path: null, attempts: 4 });
});

const options = { id: 'game', platform: 'game', w: 640, h: 480, budgetMs: 30000, reserveMs: 5000 };
test('late generation is cancelled before it can save, and concurrent creation wins', async t => {
  const workspaceRoot = workspace(t);
  const draft = { html: '<div>late</div>', css: '', logicJs: '' };
  const r = await runTimedBoard({ ...options, workspaceRoot, budgetMs: 650, reserveMs: 200,
    generate: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve(draft))) });
  assert.ok(r.timedOut && !r.savedAtMs && !readManifest(workspaceRoot).boards.game);
  const second = await runTimedBoard({ ...options, workspaceRoot, generate: async () => {
    upsertBoard(workspaceRoot, { id: 'game', html: '<div>first</div>' });
    return draft;
  } });
  assert.match(second.issue, /already exists/);
  assert.match(readFileSync(join(workspaceRoot, '.design/boards/game.html'), 'utf8'), /first/);
});

test('actual Chrome inputs find a winning path and reject the same game after an incremental change',
  { skip: !findChromiumBinary() }, async t => {
    const workspaceRoot = workspace(t);
    const checks = { playbackChecks: [{ boardId: 'game', route }] };
    const opts = { ...options, workspaceRoot, checks };
    const r = await runTimedBoard({ ...opts, generate: async () => ({
      html: ['reset','left','right'].map(a => '<button data-action="'+a+'" data-ue-id="'+a+'">'+a+'</button>').join('') +
        '<div data-ue-id="result">ready</div>',
      css: 'button{width:100px;height:54px}div[data-ue-id=result]{width:120px;height:45px}',
      logicJs: `/* @agy-game */
        agyGame.replay(0, [1], (s, n) => s + n, s => s > 1);
        let path = '';
        const result = boardRoot.querySelector('[data-ue-id="result"]');
        onAction('*', (_, btn) => {
          const choice = btn.dataset.action;
          path = choice === 'reset' ? '' : path + choice;
          result.textContent = path === 'rightleft' && agyGame.gaze ? 'won' : 'ready';
        });`,
    }) });
    assert.deepEqual(r.reports[0]?.playback?.[0]?.route?.path, ['right', 'left'], r.issue ?? JSON.stringify(r.reports[0]?.playback));
    assert.ok(r.reports[0].findings.some(f => f.id === 'GAME-PLAN-UNVERIFIED'));
    assert.deepEqual(r.reports[0].viewports[0].gamePlans.replay, { tried: 1, won: 0 });
    const edit = await runTimedBoard({ ...opts, edit: true, generate: async ctx => ({
      sourceEdit: { layer: 'logicJs', expectedHash: ctx.layerHashes.logicJs, replacements: [{ find: 'rightleft', replace: 'rightleftleft' }] },
    }) });
    assert.equal(edit.status, 'failed');
    assert.deepEqual(edit.reports[0]?.playback?.[0]?.route, { path: null, attempts: 4 });
    assert.equal(edit.layerHashes.html, r.layerHashes.html);
    const stale = await runTimedBoard({ ...opts, edit: true, generate: async () => ({
      sourceEdit: { layer: 'logicJs', expectedHash: r.layerHashes.logicJs, replacements: [] },
    }) });
    assert.ok(!stale.savedAtMs && stale.previewFile === r.previewFile);
  });

test('generation expiry preserves the last complete checkpoint and uses the verification reserve',
  { skip: !findChromiumBinary() }, async t => {
    const workspaceRoot = workspace(t);
    const r = await runTimedBoard({ ...options, workspaceRoot, budgetMs: 21000, reserveMs: 20000,
      generate: async ({ checkpoint, signal }) => {
        const scene = { html: '<main>first</main>', css: 'main{color:white}', logicJs: '' };
        checkpoint(scene);
        scene.html = '<main>second</main>';
        checkpoint(scene);
        scene.html = '<main>unfinished</main>';
        return new Promise(resolve => signal.addEventListener('abort', () => resolve(scene)));
      },
    });
    assert.ok(r.timedOut && r.usedCheckpoint && r.savedAtMs);
    assert.equal(r.reports.length, 1, r.issue);
    assert.notEqual(r.status, 'passed');
    assert.equal(readFileSync(join(workspaceRoot, '.design/boards/game.html'), 'utf8').trim(), '<main>second</main>');
  });

test('support stays fixed through weight transfer and unreachable limbs keep both lengths', () => {
  const plant = { x: 8, y: 4 };
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  for (const bend of [-1, 1]) {
    for (const x of [2, 3, 6, 7, 8, 10, 12, 25]) {
      const root = { x, y: 0 };
      const { joint, end, gap } = kit.limb(root, plant, 5, 4, bend);
      assert.ok(Math.abs(dist(root, joint) - 5) < 1e-8);
      assert.ok(Math.abs(dist(joint, end) - 4) < 1e-8);
      assert.ok(Math.abs(dist(end, plant) - gap) < 1e-8);
      assert.equal(gap > 0, x === 25);
    }
  }
  assert.equal(kit.limb(start, start, 4, 4, 1).gap, 0);
  assert.equal(kit.limb(start, start, 6, 4, 1).gap, 2);
});

test('approved boards cannot be reopened with an incremental edit', async t => {
  const root = workspace(t);
  const { board } = upsertBoard(root, { id: 'fixed', html: '<main>ready</main>' });
  const { setBoardStatus } = await import('../src/storage/workspace.ts');
  await setBoardStatus(root, board.id, 'approved', { by: 'reviewer' });
  const edit = { layer: 'html', expectedHash: layerHashes(root, board).html, replacements: [{ find: 'ready', replace: 'other' }] };
  assert.throws(() => editBoardLayer(root, board.id, edit), /frozen/);
  assert.match(readFileSync(join(root, '.design/boards/fixed.html'), 'utf8'), /ready/);
});

test('the planted end of the sole stays pinned through heel strike, roll and push-off in either direction', () => {
  const rest = { x: 125, y: 210 };
  for (const facing of [-1, 1]) {
    for (let i = -30; i <= 50; i++) {
      const { heel, toe, ankle, pivot } = kit.foot(rest, 40, i / 100, facing);
      assert.ok(Math.abs(Math.hypot(toe.x - heel.x, toe.y - heel.y) - 40) < 1e-8);
      assert.ok(heel.y <= rest.y && toe.y <= rest.y && ankle.y < rest.y);
      assert.deepEqual(pivot, i <= 0 ? rest : { x: rest.x + 40 * facing, y: rest.y });
    }
  }
  assert.throws(() => kit.foot(start, 30, Math.PI, 1));
  assert.throws(() => kit.foot(start, 30, 0, 0));
});

test('jump grace is consumed once, held keys do not auto-repeat and landing presses expire', () => {
  const tick = (s, grounded, jump) => kit.jump(s, grounded, jump, 20);
  let s = tick(null, true, false);
  for (let i = 0; i < 3; i++) s = tick(s, false, false);
  assert.equal(tick(tick(s, false, false), false, true).launch, false);
  s = tick(s, false, true);
  assert.ok(s.launch);
  assert.equal(tick(s, true, true).launch, false);
  s = tick(s, false, false);
  assert.ok(s.released);
  s = tick(s, false, true);
  assert.equal(s.launch, false);
  for (let i = 0; i < 4; i++) s = tick(s, false, false);
  const buffered = tick(s, true, false);
  assert.ok(buffered.launch && buffered.released);
  assert.equal(tick(tick(s, false, false), true, false).launch, false);
  assert.equal(kit.jump(null, true, true, 16, 0, 0).launch, true);
  assert.throws(() => kit.jump(null, false, false, -1));
});

test('a route that wins only on its nominal frame fails the timing window', () => {
  const events = [];
  const game = createGameKit((kind, passed) => events.push([kind, passed]));
  assert.deepEqual(game.jumpWindow(offset => offset === 0), { passed: false, misses: [-2, -1, 1, 2], tried: 5 });
  assert.deepEqual(game.jumpWindow(offset => Math.abs(offset) <= 3, 3), { passed: true, tried: 7, misses: [] });
  assert.deepEqual(events, [['jumpWindow', false], ['jumpWindow', true]]);
  assert.throws(() => game.jumpWindow(() => true, 10000));
});

test('the gaze leads the head, holds fixation through the turn and mirrors correctly', () => {
  for (const x of [-.5, .5]) {
    const target = { x, y: .15 }, travel = { x: 6, y: 3 };
    const initial = kit.look(start, target, 110, travel);
    assert.equal(initial.head.x, 0);
    assert.equal(Math.sign(initial.iris.x), Math.sign(x));
    for (const ms of [170, 300, 450, 600, 1000]) {
      const pose = kit.look(start, target, ms, travel);
      assert.ok(Math.abs(pose.head.x + pose.iris.x * .65 / travel.x - x) < 1e-8);
      assert.ok(Math.abs(pose.head.y + pose.iris.y * .45 / travel.y - target.y) < 1e-8);
    }
  }
});

test('an interrupted host leaves the latest parseable checkpoint and a reopenable preview on disk', async t => {
  const workspaceRoot = workspace(t);
  const { spawnSync } = await import('node:child_process');
  const module = new URL('../src/game/timed.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runTimedBoard } from ${JSON.stringify(module)}
    await runTimedBoard({ ...${JSON.stringify(options)}, workspaceRoot: process.argv[1],
      async generate({ checkpoint }) {
        const draft = { html: '<main>early</main>', css: '', logicJs: 'const ready = true' }
        checkpoint(draft)
        checkpoint({ ...draft, html: '<main>playable</main>' })
        try { checkpoint({ ...draft, logicJs: 'const broken =' }) } catch { process.exit(23) }
        process.exit(24)
      }
    })
  `, workspaceRoot], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 23, result.stderr);
  assert.equal(readFileSync(join(workspaceRoot, '.design/boards/game.html'), 'utf8'), '<main>playable</main>');
  assert.match(readFileSync(join(workspaceRoot, '.design/previews/game.html'), 'utf8'), /playable/);
  assert.match(readFileSync(join(workspaceRoot, '.design/logic/game.js'), 'utf8'), /ready/);
});

test('a checkpoint refuses to overwrite a conflicting change or write after the turn', async t => {
  const workspaceRoot = workspace(t);
  const file = join(workspaceRoot, '.design/boards/game.html');
  const scene = { html: '<main>early</main>', css: '', logicJs: '' };
  let late;
  const r = await runTimedBoard({ ...options, workspaceRoot, generate: async ({ checkpoint }) => {
    late = checkpoint;
    checkpoint(scene);
    writeFileSync(file, '<main>another edit</main>');
    return { ...scene, html: '<main>replacement</main>' };
  } });
  assert.match(r.issue, /Checkpoint changed/);
  assert.equal(r.saves.length, 1);
  late(scene);
  assert.equal(readFileSync(file, 'utf8'), '<main>another edit</main>');
});

test('the second stage uses a guarded edit and reports weak timing despite successful nominal playback',
  { skip: !findChromiumBinary() }, async t => {
    const workspaceRoot = workspace(t);
    const r = await runTimedBoard({ ...options, workspaceRoot, generate: async ({ checkpoint }) => {
      const scene = { html: '<main>route</main>', css: '',
        logicJs: '/* @agy-game */ agyGame.jumpWindow(offset => Math.abs(offset) <= 0);' };
      checkpoint(scene);
      return scene;
    }, refine: async ({ layerHashes }, report) => {
      assert.ok(report.findings.some(f => f.id === 'GAME-JUMP-WINDOW'));
      return { layer: 'logicJs', expectedHash: layerHashes.logicJs,
        replacements: [{ find: '<= 0', replace: '<= 2' }] };
    } });
    assert.equal(r.issue, undefined);
    assert.deepEqual(r.saves.map(s => s.kind), ['checkpoint', 'edit']);
    assert.equal(r.saves[0].hashes.html, r.saves[1].hashes.html);
    assert.notEqual(r.saves[0].hashes.logicJs, r.saves[1].hashes.logicJs);
    assert.deepEqual(r.reports[1].viewports[0].gamePlans.jumpWindow, { tried: 1, won: 1 });
    assert.ok(!r.reports[1].findings.some(f => f.id === 'GAME-JUMP-WINDOW'));
  });

test('motion phases reach both endpoints exactly so misses can return and rearm', () => {
  assert.ok(-.16 + 1.16 < 1);
  assert.equal(kit.phase(7, 7, -.16, 1), 1);
  assert.equal(kit.phase(8, 7, -.16, 1), 1);
  assert.equal(kit.phase(-1, 7, -.16, 1), -.16);
  assert.equal(kit.phase(1, 4, 5, 1), 4);
  assert.throws(() => kit.phase(0, 0));
});
