import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
import { pairedChecks } from '../src/eval/action-coverage.ts';
import { reviewBatch } from '../src/eval/review.ts';

const step = {
  boardId: 'a',
  click: 'west',
  filter: { ueId: 'query', list: 'rooms', text: 'west' },
  expect: [{ ueId: 'result', text: 'Room 2', change: 'updates' as const }],
};
test('filter checks are separate from edit markers and match across themes', () => {
  const ids = new Set(['a', 'b']);
  for (const filter of [
    { ...step.filter, text: '' },
    { ...step.filter, text: 'x'.repeat(81) },
    { ...step.filter, list: 'query' },
    { ...step.filter, ueId: 'west' },
  ]) {
    assert.throws(() => validateChecks([{ ...step, filter }], ids), /filter/);
  }
  assert.throws(() => validateChecks([{ ...step, edit: { ueId: 'query', text: 'west' } }], ids), /filter/);
  const boards = ['a', 'b'].map((id) => ({ id, platform: 'ios', w: 390, h: 844 })) as Parameters<
    typeof pairedChecks
  >[2];
  const pairs = [{ dark: 'a', light: 'b' }];
  const both = pairedChecks(pairs, [step], boards);
  assert.deepEqual(both[0]?.filter, both[1]?.filter);
  assert.throws(
    () => pairedChecks(pairs, [step, { ...both[1]!, filter: { ...step.filter, text: 'east' } }], boards),
    /same ordered/,
  );
});
test(
  'real list search must change actionable results before activating a matching row',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'search-room-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    const ids = ['a', 'ignored', 'wrong', 'secret', 'unchanged'];
    for (let id of ids)
      upsertBoard(ws, {
        id,
        platform: 'web',
        w: 480,
        h: 720,
        html:
          '<main><input type="' +
          (id === 'secret' ? 'password' : 'search') +
          '" data-ue-id="query"><div data-ue-id="rooms"><button data-ue-id="east" data-action="choose">East</button><button data-ue-id="west" data-action="choose">' +
          (id === 'wrong' ? 'South' : 'West') +
          '</button></div><h2 data-ue-id="result">Pick one</h2></main>',
        css: 'button,input{min-width:120px;min-height:48px;font:1rem sans-serif}',
        logicJs:
          'const q=boardRoot.querySelector("input");q.addEventListener("input",()=>{' +
          (id === 'ignored' ? '' : 'boardRoot.querySelector("button").hidden=true;') +
          '});onAction("choose",()=>{' +
          (id === 'unchanged' ? '' : 'boardRoot.querySelector("h2").textContent="Room 2";') +
          '})',
      });
    const r = await runDesignProbe(ws, {
      boardIds: ids,
      interactionChecks: ids.map((boardId) => ({ ...step, boardId })),
      saveDraft: true,
    });
    const events = r.interactions!.filter((s) => s.mode === 'journey');
    assert.equal(events.length, 5);
    assert.deepEqual(
      events.filter((s) => s.passed).map((s) => s.boardId),
      ['a'],
    );
    const live = events.find((s) => s.boardId === 'a')!;
    assert(live.filterScreenshot && live.screenshot);
    assert(
      !readFileSync(join(dirname(r.reportPath), live.filterScreenshot)).equals(
        readFileSync(join(dirname(r.reportPath), live.screenshot)),
      ),
    );
    assert.deepEqual(
      r.findings
        .filter((f) => f.id === 'ACTION-FILTER')
        .map((f) => f.boardId)
        .sort(),
      ['ignored', 'secret', 'wrong'],
    );
    const batch = reviewBatch(ws, r.proof!.runId);
    assert(batch.images.some((i) => i.action === 'west/filter'));
  },
);

test(
  'offscreen results require a real scroll, distinct evidence and a valid transition',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'reveal-outcome-'));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    for (const id of ['ordered', 'simultaneous', 'clipped', 'already', 'covered'])
      upsertBoard(root, {
        id,
        w: 390,
        h: 740,
        platform: 'ios',
        html:
          '<main data-mobile-layout="reflow"><button data-action="open" data-ue-id="open">Show</button><div class="list"><div style="height:1000px"></div><h2 data-ue-id="last" ' +
          (id === 'already' ? '' : 'hidden') +
          '>Last stop</h2></div><aside></aside></main>',
        css:
          'main{padding-top:60px}button{font-size:1rem;height:48px}.list{height:270px;overflow:' +
          (id === 'clipped' ? 'hidden' : 'auto') +
          '}h2{font-size:1rem}' +
          (id === 'covered' ? 'aside{position:fixed;z-index:4;inset:130px 0 0;background:white}' : ''),
        logicJs: 'onAction("open",(_,e)=>{boardRoot.querySelector("h2").hidden=false;e.textContent="Shown"})',
      });
    const ids = ['ordered', 'simultaneous', 'clipped', 'already', 'covered'];
    const checks = ids.map((boardId) => ({
      boardId,
      click: 'open',
      expect: [
        { ueId: 'open', text: 'Shown', change: 'updates' as const },
        { ueId: 'last', text: 'Last stop', change: 'appears' as const, reveal: boardId !== 'simultaneous' },
      ],
    }));
    const r = await runDesignProbe(root, { boardIds: ids, interactionChecks: checks });
    const steps = r.interactions!.filter((x) => x.mode === 'journey');
    assert.deepEqual(
      steps.filter((s) => s.passed).map((s) => s.boardId),
      ['ordered'],
      JSON.stringify(steps),
    );
    const shot = steps.find((x) => x.boardId === 'ordered')!;
    assert(shot.revealed?.[0]?.screenshot && shot.screenshot);
    const read = (f: string) => readFileSync(join(dirname(r.reportPath), f));
    assert(!read(shot.revealed[0].screenshot).equals(read(shot.screenshot)));
    assert.equal(r.review!.gaps.length, 0);
    assert.throws(() =>
      validateChecks([{ ...checks[0]!, roundTrip: { panel: 'p', close: 'c' } }], new Set(ids)),
    );
  },
);

test('a focus change can displace the filtered row between press and release', {
  skip: !findChromiumBinary(),
}, async (t) => {
  const ws = mkdtempSync(join(tmpdir(), 'filter-move-'));
  t.after(() => rmSync(ws, { force: true, recursive: true }));
  for (const id of ['shifted', 'still']) {
    upsertBoard(ws, {
      id, platform: 'web', w: 480, h: 720,
      html: '<input type="search" data-ue-id="query"><div data-ue-id="rooms">' +
        '<button data-ue-id="east" data-action="choose">East</button>' +
        '<button data-ue-id="west" data-action="choose">West</button></div>' +
        '<output data-ue-id="result">Pick one</output>',
      css: 'button,input{min-width:120px;min-height:48px}',
      logicJs: `const q=boardRoot.querySelector("input");
        q.oninput=()=>boardRoot.querySelector("button").hidden=true;
        q.onchange=()=>boardRoot.querySelector("input + div").style.paddingTop="${id==='shifted'?125:0}px";
        onAction("choose",()=>boardRoot.querySelector("output").textContent="Other");`,
    });
  }
  const r = await runDesignProbe(ws, {
    interactionChecks: ['shifted','still'].map(boardId=>({...step,boardId})),
  });
  const events = r.interactions!.filter((s) => s.mode === 'journey');
  const moved = events.find(s => s.boardId === 'shifted')!;
  assert.equal(moved.passed, false);
  assert.match(moved.detail, /lost the pointer.*125 CSS px/);
  assert(!moved.detail.includes(step.filter.text));
  assert(!events.find(s => s.boardId === 'still')!.detail.includes('lost the pointer'));
});

test(
  'a changed result count does not prove a selection after filtering',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'filter-time-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    upsertBoard(ws, {
      id: 'a',
      platform: 'web',
      w: 480,
      h: 640,
      html: '<input data-ue-id="query"><div data-ue-id="rooms"><button data-action="choose" data-ue-id="west">West</button><button data-action="choose" data-ue-id="east">East</button></div><p data-ue-id="count">Two rooms</p><p data-ue-id="result">Pick</p>',
      css: 'input,button{height:48px;width:120px}',
      logicJs: `const text=id=>boardRoot.querySelector('[data-ue-id="'+id+'"]');
      text('query').oninput=()=>{ text('east').hidden=true;text('count').textContent='One room'; };
      onAction('choose',()=>text('result').textContent='Room 2');`,
    });
    const r = await runDesignProbe(ws, {
      interactionChecks: [
        { ...step, expect: [...step.expect, { ueId: 'count', text: 'One room', change: 'updates' }] },
      ],
    });
    const result = r.interactions?.find((r) => r.mode === 'journey');
    assert.equal(result?.passed, false);
    assert.match(result!.detail, /already matched after filtering/);
    assert.ok(result!.filterScreenshot);
    assert.doesNotMatch(result!.detail, /One room/);
  },
);
