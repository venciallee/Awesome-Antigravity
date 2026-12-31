import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkController } from '../src/eval/static-probes.ts';
import { evaluateArenaMatches, evaluateArenaReportParity } from '../../evals/run-eval.mjs';
import { intake, checkFixture } from '../../evals/principal/check.mjs';
import { replay } from '../../evals/principal/replay.mjs';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { boardControllerScript } from '../src/compiler/preview.ts';

test('warn about common controller mistakes without treating clicks as proof', () => {
  const check = (logic: string) => checkController('sample', logic).map(f => f.id);
  assert.deepEqual(check("onAction('go', el => el.getAttribute('data-id'))"), ['FLOW-HANDLER-01']);
  assert.deepEqual(check("onAction('go', (event, el) => el.getAttribute('data-id'))"), []);
  assert.deepEqual(check("onAction('go', ev => ev.preventDefault())"), []);
  const init = 'export default function init(boardRoot, onAction) {}';
  assert.deepEqual(check(init), ['FLOW-INIT-01']);
  assert.deepEqual(check(init + '\ninit(boardRoot, onAction);'), []);
});

test('arena rejects unpaired, duplicated, too small, unresolved and forged reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'design-arena-'));
  try {
    const path = join(dir, 'arena.json');
    const rows = ['a', 'b', 'c'].map(promptId => ({
      playerA: 'agy-gold', playerB: 'reference', passAB: 'tie', passBA: 'tie', promptId,
    }));
    const parity = (data: object) => {
      writeFileSync(path, JSON.stringify(data));
      return evaluateArenaReportParity(path).parityProven;
    };
    assert.equal(evaluateArenaMatches([]).swapConsistencyRate, null);
    assert.equal(evaluateArenaMatches([{ ...rows[0], passBA: undefined, scoreA: 0.5 }]).judgeHealthOk, false);
    assert.equal(evaluateArenaMatches([rows[0]]).judgeHealthOk, false);
    assert.equal(evaluateArenaMatches([...rows, rows[0]]).judgeHealthOk, false);
    assert.equal(parity({ judgeHealthOk: true, ratings: { 'agy-gold': { elo: 1000 }, reference: { elo: 1000 } } }), false);
    assert.equal(parity({ matches: [...rows, { ...rows[0], promptId: 'd', passAB: 'A' }] }), false);
    assert.equal(parity({ matches: [...rows, { ...rows[0], playerB: 'reference-alt' }] }), false);
    assert.equal(parity({ matches: rows }), false);
    const rated = Array.from({length: 120}, (_, i) => ({
      playerA: 'agy-gold', playerB: 'reference', promptId: 'task-' + i,
      passAB: i % 4 ? 'A' : 'B', passBA: i % 4 ? 'B' : 'A',
    }));
    assert.equal(parity({ matches: rated }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('principal intake keeps the full denominator and cannot award an automatic P9', () => {
  const all = intake([]);
  assert.equal(all.counts.NOT_RUN, 52);
  assert.equal(intake([], true).planned, 13);
  const example = { caseId: 'G17', suiteVersion: all.version, runId: 'first', buildId: 'a'.repeat(64) };
  const status = (row: object) => intake([row]).results.find(item => item.id === 'G17').status;
  assert.equal(status(example), 'INCOMPLETE');
  assert.throws(() => intake([example, example]));
  const trace = { runId: 'first', buildId: example.buildId, traceDigest: 'b'.repeat(64), path: 'normal', outcome: 'PASS' };
  assert.equal(status({ ...example, replays: [{ ...trace, runId: 'other' }] }), 'INVALID');
  assert.equal(status({ ...example, replays: [trace, { ...trace, path: 'recovery' }] }), 'INVALID');
  assert.equal(status({ ...example, replays: [trace], observed: { all: { cupCount: 2 } } }), 'BLOCKED');
  assert.equal(checkFixture(['items','setEq',[1,2]], {items:[2,1]}),'PASS');
  assert.equal(checkFixture(['items','setEq',[1,2]], {items:[1,1]}),'FAIL');
  assert.equal(checkFixture(['x','sameAs','a.b'], {x:7}),'MISSING');
  assert.equal(checkFixture(['x','human',true], {x:true}),'REVIEW');
  assert.equal(checkFixture(['x','approx',0.1,0.001], {x:0.10001}),'PASS');
});

test('replay requires a genuine state change and captures click-time exceptions',
  { skip: !findChromiumBinary() }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'design-replay-'));
    try {
      const file = join(dir, 'view.html');
      const plan = { width: 375, height: 812, steps: [
        { click: 'button', expect: { selector: 'output', value: 'Done' } },
      ] };
      const run = async (controller: string, name: string) => {
        writeFileSync(file, '<button data-action="go">Go</button><output>Ready</output>' + boardControllerScript(controller));
        return replay(file, plan, join(dir, name));
      };
      const good = await run("onAction('go', (ev, el) => el.nextElementSibling.textContent = 'Done')", 'good');
      const keyboard = await replay(file, { ...plan, input: 'keyboard' }, join(dir, 'keyboard'));
      assert.equal(keyboard.passed, true);
      const bad = await run("onAction('go', el => el.getAttribute('data-id'))", 'bad');
      assert.equal(good.passed, true);
      assert.equal(bad.passed, false);
      assert.ok(bad.errors.length);
      assert.notEqual(good.previewDigest, bad.previewDigest);
      assert.deepEqual(JSON.parse(readFileSync(join(dir,'good','trace.json'), 'utf8')), good);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('measure wind relative to matched no-wind motion and detect global motion, gaps and drifting anchors', async () => {
  const { measureWind } = await import('../../evals/principal/physics.mjs');
  const samples = Array.from({ length: 901 }, (_, i) => {
    const t = i / 60;
    const drift = Math.sin(t);
    const offset = t < 7 ? 4 : t < 10.5 ? -4 : 0;
    return { t, height: 200, anchorError: 0, tipA: drift + offset, tipB: drift + 2 * offset, controlA: drift, controlB: drift };
  });
  const good = measureWind(samples, 0.1);
  assert.ok(good.freeEndA.oppositeWindowSigns && good.freeEndB.oppositeWindowSigns && good.windOffConverges);
  assert.equal(measureWind(samples.slice(0, 700), 0.1), null);
  const rigid = measureWind(samples.map(s => ({ ...s, tipA: s.controlA, anchorError: 10 })), 0.1);
  assert.equal(rigid.freeEndA.oppositeWindowSigns, false);
  assert.equal(rigid.maxAnchorP95OverHeight, 0.05);
  const noRecovery = measureWind(samples.map(s => s.t > 10 ? { ...s, tipB: s.controlB + 5 } : s), 0.1);
  assert.equal(noRecovery.windOffConverges, false);
});

test('walk and trot use distinct contacts independent of cycle start, with no duplicate hooves', async () => {
  const { measureGait } = await import('../../evals/principal/physics.mjs');
  const walk = Array(3).fill([['LH'], ['LF'], ['RH'], ['RF']]);
  const trot = [[['LF', 'RH'], ['RF', 'LH']], [['LH', 'RF'], ['RH', 'LF']], [['RF', 'LH'], ['LF', 'RH']]];
  assert.deepEqual(measureGait(walk, trot).trot.pairsCanonical, ['LF+RH', 'RF+LH']);
  assert.equal(measureGait(walk, walk).trot.stableBeatsPerCycle, 4);
  assert.equal(measureGait(walk, Array(3).fill([['LF', 'LF'], ['RH','LH']])), null);
});

test('probe serves only local raster assets referenced by a controller, even after a state change',
  { skip: !findChromiumBinary() }, async () => {
    const { controllerImages, mountImages } = await import('../src/eval/preview-assets.ts');
    const { RawCdpClient } = await import('../src/export/cdp.ts');
    const { mkdirSync, symlinkSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'design-photo-'));
    const client = new RawCdpClient({ width: 375, height: 812 });
    try {
      const assets = join(root, 'assets');
      mkdirSync(assets);
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      writeFileSync(join(assets, 'cake.png'), pixel);
      writeFileSync(join(assets, 'bread roll.png'), pixel);
      writeFileSync(join(root, 'outside.png'), pixel);
      symlinkSync(join(root, 'outside.png'), join(assets, 'alias.png'));
      const logic = `
        const photo = boardRoot.querySelector('img');
        const render = (alternate) => photo.setAttribute('src', alternate
          ? '../assets/bread roll.png' : '../assets/cake.png');
        render(false);
        onAction('replace', () => render(true));`;
      const images = controllerImages(root, logic + " const bad = ['../assets/../outside.png','assets/alias.png','assets/missing.png'];");
      assert.deepEqual([...images.keys()].sort(), ['assets/bread roll.png', 'assets/cake.png']);
      await client.launch();
      const mount = await mountImages(client, images);
      try {
        await client.setContent('<!doctype html><head>' + mount.base + '</head><body><img><button data-action="replace">Replace</button>' + boardControllerScript(logic) + '</body>');
        assert.equal(await client.evaluate('document.images[0].naturalWidth'), 1);
        await client.evaluate('document.querySelector("button").click()');
        await client.waitReady();
        assert.equal(await client.evaluate('document.images[0].naturalWidth'), 1);
        assert.equal(await client.evaluate('document.images[0].getAttribute("src")'), '../assets/bread roll.png');
      } finally {
        await mount.dispose();
      }
    } finally {
      await client.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('game scene coverage distinguishes painted pixels, blank surfaces and crowded controls',
  { skip: !findChromiumBinary() }, async () => {
    const { RawCdpClient } = await import('../src/export/cdp.ts');
    const { buildDomAuditScript } = await import('../src/eval/cdp-probes.ts');
    const rules = JSON.parse(readFileSync(new URL('../../packs/game-ui/rules.json', import.meta.url), 'utf8')).rules;
    const board = { id: 'play', label: 'Play', renderMode: 'shadow-static', contentHash: 'example', x: 0, y: 0, platform: 'web', file: 'boards/play.html', w: 800, h: 640 } as const;
    const audit = buildDomAuditScript(board, rules, []);
    const client = new RawCdpClient({ width: board.w, height: board.h, timeoutMs: 18000 });
    const paint = `<script>
      var c = document.querySelector('canvas').getContext('2d');
      var g = c.createLinearGradient(0,0,800,640);
      g.addColorStop(0,'#123456');
      g.addColorStop(1,'#ebdca8');
      c.fillStyle = g;
      c.fillRect(0,0,800,640);
    </script>`;
    const check = async (scene: string, crowded = false) => {
      await client.setContent(`<!doctype html><body style="margin:0">
        <main style="height:640px;position:relative">
        <canvas width="800" height="640" style="position:absolute;inset:0"></canvas>
        <button style="position:absolute;top:10px">Pause</button>
        <button style="position:absolute;bottom:10px">Resume</button>
        ${crowded ? '<button style="position:absolute;inset:10px">Overlay</button>' : ''}
        </main>${scene}</body>`);
      const result = await client.evaluate<{hierarchyFindings:{id:string}[]}>(audit);
      return result.hierarchyFindings.map(f => f.id);
    };
    try {
      await client.launch();
      const playable = await check(paint);
      assert.ok(!playable.includes('HIER-HOLLOW-01') && !playable.includes('HIER-SPACE-01'));
      const empty = await check('');
      assert.ok(empty.includes('GAME-SCENE-REVIEW-01') && empty.includes('HIER-SPACE-01'));
      assert.ok((await check(paint, true)).includes('HIER-SPACE-01'));
    } finally {
      await client.close();
    }
  });

test('G28 checks the actual support after separation even with correct mass and count', () => {
  const buildId = 'd'.repeat(64);
  const runId = 'ferry';
  const traceDigest = 'b'.repeat(64);
  const row = {
    caseId: 'G28', suiteVersion: intake([]).version, runId, buildId,
    observed: { all: { bagCount: 1 }, steady: { massDeltaKg: [0, 0, 0, -8] } },
    replays: [{ path: 'normal', outcome: 'PASS', runId, buildId, traceDigest }],
  };
  const assess = (delivery: object) =>
    intake([{ ...row, delivery }]).results.find(item => item.id === 'G28');
  const stuck = { bagId: 'P', traceDigest, carrierSeparated: true, onShore: false, onCarrier: true };
  assert.equal(assess(stuck).status, 'BLOCKED');
  assert.deepEqual(assess(stuck).failed, ['delivery.onShore', 'delivery.onCarrier']);
  for (const change of [{ bagId: 'Q' }, { traceDigest: 'c'.repeat(64) }, { carrierSeparated: false }]) {
    assert.equal(assess({ ...stuck, ...change }).status, 'INCOMPLETE');
  }
  const landed = { ...stuck, onShore: true, onCarrier: false };
  assert.ok(assess(landed).missing.includes('delivery.transferContinuous'));
  assert.equal(assess({ ...landed, transferContinuous: false }).status, 'BLOCKED');
  assert.ok(assess({ ...landed, transferContinuous: true }).review.includes('delivery.transferContinuous'));
  assert.equal(checkFixture(['ok', 'human', true], { ok: 'unknown' }), 'MISSING');
});

test('literal handlers on control IDs still need a matching action', () => {
  const logic = "onAction('go', () => {});";
  const markup = '<button data-ue-id="go">Go</button>';
  assert.deepEqual(checkController('a', logic, markup).map(f=>f.id), ['FLOW-BINDING-01']);
  assert.deepEqual(checkController('a', logic, '<button data-action="go" data-ue-id="go">Go</button>'), []);
  assert.deepEqual(checkController('a', logic, '<p data-ue-id="go">Title</p>'), []);
  assert.deepEqual(checkController('a', logic + "el.dataset.action='go';", markup), []);
});
