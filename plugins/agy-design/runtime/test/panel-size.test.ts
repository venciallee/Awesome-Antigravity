import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
import { pairedChecks, planCheckBatches } from '../src/eval/action-coverage.ts';

function change(boardId: string, minDelta = 48) {
  return {
    boardId,
    click: 'toggle',
    resize: { ueId: 'items', axis: 'height' as const, minDelta },
    expect: [{ ueId: 'title', text: 'Inventory' }],
  };
}

test('panel size requires a distinct surface, a bounded delta and the same change across themes', () => {
  const original = change('day');
  for (const invalid of [
    { minDelta: 0 },
    { minDelta: -5000 },
    { minDelta: 1.4 },
    { axis: 'top' },
    { ueId: 'toggle' },
  ]) {
    const step = { ...original, resize: { ...original.resize, ...invalid } };
    assert.throws(() => validateChecks([step], new Set(['day'])), /resize/);
  }
  const pair = [{ light: 'day', dark: 'night' }];
  const boards = ['day', 'night'].map((id) => ({ id, platform: 'web', w: 600, h: 400 }));
  assert.throws(() => pairedChecks(pair, [original, change('night', -48)], boards), /same ordered/);
  assert.deepEqual(pairedChecks(pair, [original], boards).at(-1)?.resize, original.resize);
});

test(
  'a real resize works both ways while clipped growth and extra rows in a fixed frame fail',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'panel-check-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const ids = ['open', 'clipped', 'fixed'];
    for (const id of ids)
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 600,
        h: 400,
        html:
          '<button data-action="size" data-ue-id="toggle" aria-expanded="false">Details</button>' +
          '<div class="frame"><section data-ue-id="items"><b data-ue-id="title">Inventory</b><div></div></section></div>',
        css:
          'button{width:100px;height:48px}section{height:100px;overflow:auto}' +
          (id === 'clipped' ? '.frame{max-height:118px;overflow:hidden}' : ''),
        logicJs: `onAction('size',(_,btn)=>{
        const panel=boardRoot.querySelector('section');
        const grow=btn.getAttribute('aria-expanded')==='false';
        btn.setAttribute('aria-expanded',String(grow));
        panel.lastElementChild.innerHTML=grow?'<p>More</p>'.repeat(12):'';
        ${id === 'fixed' ? '' : "panel.style.height=grow?'220px':'100px';"}
      })`,
      });
    const result = await runDesignProbe(root, {
      boardIds: ids,
      layers: [3],
      interactionChecks: [change('open'), change('open', -48), change('fixed'), change('clipped')],
    });
    const valid = result.interactions?.filter((r) => r.mode === 'journey' && r.boardId === 'open');
    assert.equal(valid?.length, 2);
    assert.ok(
      valid.every((r) => r.passed && r.detail.includes('CSS px')),
      JSON.stringify(valid),
    );
    for (const id of ['fixed', 'clipped'])
      assert.ok(
        result.findings.some((f) => f.boardId === id && f.id === 'ACTION-RESIZE'),
        JSON.stringify(result.findings),
      );
  },
);

test('a long plan keeps ordered state and paired boards without dropping private steps', () => {
  const pairs = ['a', 'b', 'c'].map((id) => ({ light: id + '1', dark: id + '2' }));
  const boards = pairs.flatMap(({ light, dark }) =>
    [light, dark].map((id) => ({ id, platform: 'web', w: 600, h: 400 })),
  );
  const input = [
    ...Array.from({ length: 8 }, () => [change('a1'), change('b2')]).flat(),
    ...Array.from({ length: 6 }, () => [change('c1'), change('c2')]).flat(),
  ];
  const batches = planCheckBatches(pairs, input);
  assert.deepEqual(
    batches.map((b) => b.cost),
    [32, 12],
  );
  assert.deepEqual(
    batches.flatMap((b) => b.steps),
    input.map((_, i) => i + 1),
  );
  assert.throws(() => pairedChecks(pairs, input, boards), /28 interactionChecks expand to 44/);
  for (const batch of batches) {
    const original = batch.steps.map((n) => input[n - 1]!);
    const result = pairedChecks(
      pairs.filter((p) => batch.boards.includes(p.light)),
      original,
      boards,
    );
    assert.equal(result.length, batch.cost);
  }
  assert.throws(
    () =>
      pairedChecks(
        pairs,
        Array.from({ length: 17 }, () => change('a1')),
        boards,
      ),
    /separately/,
  );
});
