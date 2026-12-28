import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inventory } from '../../evals/review-run.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

function fixture(root: string, id: string, actions: string[], extra = {}) {
  const dir = join(root, '.design/.eval', id);
  for (const folder of ['shots', 'steps']) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, 'shots/seat.png'), png);
  const interactions = actions.map((click, i) => {
    const screenshot = 'steps/' + i + '.png';
    writeFileSync(join(dir, screenshot), png);
    return { boardId: 'seat', click, mode: 'journey', passed: true, screenshot };
  });
  writeFileSync(join(dir, 'report.json'), JSON.stringify({
    runId: id, passed: true, p0Count: 0, p1Count: 0, engine: { chromiumAvailable: true },
    screenshots: { seat: '.design/.eval/' + id + '/shots/seat.png' }, interactions, ...extra,
  }));
  return dir;
}

test('frozen review requires per-board and per-step captures and cannot grant P9', t => {
  const root = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = fixture(root, 'run-1', ['choose', 'undo']);
  const result = inventory(root, 'run-1');
  assert.equal(result.status, 'REVIEW_REQUIRED');
  assert.equal(result.images.length, 3);
  assert.equal(result.images[0].sha256.length, 64);
  writeFileSync(join(dir, 'steps/0.png'), 'not an image');
  assert.equal(inventory(root, 'run-1').status, 'INCOMPLETE');
  fixture(root, 'run-2', [], { p1Count: 1 });
  assert.equal(inventory(root, 'run-2').status, 'BLOCKED');
  fixture(root, 'run-3', ['choose'], { metrics: { seat: {}, pay: {} } });
  assert.equal(inventory(root, 'run-3').status, 'INCOMPLETE');
  fixture(root, 'run-4', ['choose'], { interactions: [{ boardId: 'seat', click: 'choose', passed: false, mode: 'auto' }] });
  assert.equal(inventory(root, 'run-4').status, 'BLOCKED');
});

test('shrinking, substituting and reordering a journey cannot look like an improvement', t => {
  const root = mkdtempSync(join(tmpdir(), 'compare-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  fixture(root, 'run-1', ['choose', 'undo', 'choose']);
  for (const steps of [['choose', 'undo'], ['choose', 'choose', 'undo'], ['choose', 'help', 'choose']]) {
    fixture(root, 'run-2', steps);
    assert.equal(inventory(root, 'run-2', 'run-1').status, 'INCOMPLETE');
  }
  fixture(root, 'run-3', ['choose', 'help', 'undo', 'choose']);
  assert.equal(inventory(root, 'run-3', 'run-1').status, 'REVIEW_REQUIRED');
});

test('never borrow a capture from another run or follow a link outside the run', t => {
  const root = mkdtempSync(join(tmpdir(), 'isolation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = fixture(root, 'run-1', ['pick']);
  fixture(root, 'run-2', ['pick'], { screenshots: { seat: '.design/.eval/run-1/shots/seat.png' } });
  assert.equal(inventory(root, 'run-2').status, 'INCOMPLETE');
  const shot = join(dir, 'shots/seat.png');
  rmSync(shot);
  symlinkSync(join(root, '.design/.eval/run-2/shots/seat.png'), shot);
  assert.equal(inventory(root, 'run-1').status, 'INCOMPLETE');
  assert.throws(() => inventory(root, '../bad'));
  fixture(root, 'run-3', ['pick'], { runId: 'run-2' });
  assert.throws(() => inventory(root, 'run-3'));
});

test('blind comparison binds a decision to bytes, conceals names and refuses duplicate inputs', async t => {
  const { comparison } = await import('../../evals/compare-taste.mjs');
  const root = mkdtempSync(join(tmpdir(), 'pair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, 'chosen-direction.png'), b = join(root, 'other-direction.png');
  writeFileSync(a, png);
  writeFileSync(b, png);
  assert.throws(() => comparison(a, b), /Identical/);
  writeFileSync(b, '<svg/>');
  assert.throws(() => comparison(a, b), /PNG/);
  writeFileSync(b, Buffer.concat([png, Buffer.from([1])]));
  const { sourceOrder, html } = comparison(a, b, true);
  assert.ok(html.indexOf(sourceOrder[1]) < html.indexOf(sourceOrder[0]));
  assert.doesNotMatch(html, /chosen-direction|other-direction|https?:|localStorage/);
  assert.deepEqual(sourceOrder, comparison(a, b, false).sourceOrder);
});

test('choosing the first displayed image after shuffling saves the second source digest',
  { skip: !findChromiumBinary() }, async t => {
    const { comparison } = await import('../../evals/compare-taste.mjs');
    const root = mkdtempSync(join(tmpdir(), 'visual-pick-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const a = join(root, 'one.png'), b = join(root, 'two.png');
    writeFileSync(a, png);
    writeFileSync(b, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/qcXH5wAAAABJRU5ErkJggg==', 'base64'));
    const { sourceOrder, html } = comparison(a, b, true);
    const client = new RawCdpClient({ width: 390, height: 844, timeoutMs: 18000 });
    try {
      await client.launch();
      await client.setContent(html);
      const result = await client.evaluate<string>(`(() => {
        const form = document.querySelector('form');
        for (const [name, value] of Object.entries({first:'Task', pick:'0', why:'<quote>', cost:'Density'}))
          form.elements.namedItem(name).value = value;
        form.requestSubmit();
        return document.querySelector('output').textContent;
      })()`);
      assert.equal(JSON.parse(result).selected, sourceOrder[1]);
      assert.equal(JSON.parse(result).reason, '<quote>');
      assert.ok(await client.evaluate("!document.getElementById('save').hidden"));
    } finally {
      await client.close();
    }
  });

test('probe packages bounded local controller art without changing code expressions or following escapes', async t => {
  const { inlineControllerArtForProbe } = await import('../src/eval/index.ts');
  const dir = mkdtempSync(join(tmpdir(), 'probe-art-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const assets = join(dir, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'hand layer.png'), png);
  writeFileSync(join(dir, 'outside.png'), png);
  writeFileSync(join(assets, 'large.png'), Buffer.alloc(4 * 1024 * 1024 + 1));
  symlinkSync(join(dir, 'outside.png'), join(assets, 'escape.png'));
  const allowed = "  hand.src = '../assets/hand layer.png';";
  assert.equal(inlineControllerArtForProbe(dir, allowed), "  hand.src = 'data:image/png;base64," + png.toString('base64') + "';");
  for (const path of ['assets/../outside.png', 'assets/escape.png', 'assets/large.png', 'assets/missing.png',
    'assets/hand layer.svg', 'https://example.com/icon.jpg']) {
    const source = "asset.src = '" + path + "';";
    assert.equal(inlineControllerArtForProbe(dir, source), source);
  }
  const expression = "asset.src = '../assets/hand layer.png' + suffix;";
  assert.equal(inlineControllerArtForProbe(dir, expression), expression);
});

test('a rendered sprite is available in the isolated click document without a network request',
  { skip: !findChromiumBinary() }, async t => {
    const { inlineControllerArtForProbe } = await import('../src/eval/index.ts');
    const dir = mkdtempSync(join(tmpdir(), 'sprite-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets/hero.png'), png);
    const client = new RawCdpClient({ width: 360, height: 700, timeoutMs: 18000 });
    try {
      await client.launch();
      const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="img-src data:">
        <canvas width="1" height="1"></canvas><script>
        const actor = new Image();
        actor.src = '../assets/hero.png';
        </script>`;
      await client.setContent(inlineControllerArtForProbe(dir, html));
      assert.equal(await client.evaluate(`actor.decode().then(() => {
        const context = document.querySelector('canvas').getContext('2d');
        context.drawImage(actor, 0, 0);
        return actor.naturalWidth;
      })`, { awaitPromise: true, returnByValue: true }), 1);
    } finally {
      await client.close();
    }
  });

test('game scene coverage distinguishes painted pixels, blank surfaces and crowded controls',
  { skip: !findChromiumBinary() }, async () => {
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
    const check = async (scene: string, crowded = false, backdrop = false, atlas = '') => {
      await client.setContent(`<!doctype html><body style="margin:0">
        <main style="height:640px;position:relative">
        ${backdrop ? '<img aria-hidden="true" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none" src="data:image/png;base64,' + png.toString('base64') + '">' : ''}
        ${atlas}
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
      assert.ok(!(await check(paint, false, true)).includes('HIER-SPACE-01'));
      assert.ok((await check('', false, true)).includes('HIER-SPACE-01'));
      const atlas = '<div aria-hidden="true" style="position:absolute;width:1px;height:1px;overflow:hidden">' +
        '<img style="width:800px;height:640px" src="data:image/png;base64,' + png.toString('base64') + '"></div>';
      assert.ok(!(await check(paint, false, false, atlas)).includes('HIER-SPACE-01'));
      assert.ok((await check(paint, false, false, atlas.replace('overflow:hidden', 'overflow:visible'))).includes('HIER-SPACE-01'));
      const uniform = await check(paint.replace('#ebdca8', '#123456'));
      assert.ok(uniform.includes('GAME-SCENE-REVIEW-01') && uniform.includes('HIER-SPACE-01'));
      const empty = await check('');
      assert.ok(empty.includes('GAME-SCENE-REVIEW-01') && empty.includes('HIER-SPACE-01'));
      assert.ok((await check(paint, true)).includes('HIER-SPACE-01'));
    } finally {
      await client.close();
    }
  });
