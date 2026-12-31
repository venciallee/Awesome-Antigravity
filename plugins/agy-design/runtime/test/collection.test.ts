import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { measureList } from '../src/eval/collection.ts';
import { visibleBounds } from '../src/eval/geometry.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { reviewBatch } from '../src/eval/review.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

const browser = { skip: !findChromiumBinary() };
const labels = ['Green room', 'West balcony', 'Blue studio'];
const facts = labels.map((t) => '<span>' + t + '</span>').join('');
const card = '<aside>' + facts + '</aside>';
const rows =
  '<ul>' +
  labels
    .concat(['Front desk', 'Back hall'])
    .map((t) => '<li>' + t + '</li>')
    .join('') +
  '</ul>';
const css =
  'body,ul{margin:0;padding:0}aside{display:flex;height:60px;align-items:center;gap:10px}li{height:60px;list-style:none}section{height:240px;overflow:auto}';

test(
  'only an entirely repeated, visible and non-interactive group can produce a visual trial',
  browser,
  async () => {
    const c = new RawCdpClient({ width: 400, height: 420 });
    const script = '(' + measureList.toString() + ')(' + visibleBounds.toString() + ')';
    const load = async (content: string) => {
      await c.navigate('about:blank');
      await c.setContent(
        '<!doctype html><body><style>' + css + '</style><section>' + content + '</section></body>',
      );
      return c.evaluate<ReturnType<typeof measureList>>(script);
    };
    try {
      await c.launch();
      const result = await load(card + rows);
      assert.equal(result?.summaryMatches, 3);
      assert.equal(result?.complete, 3);
      assert.equal(result?.rows, 5);
      assert(!JSON.stringify(result).includes(labels[0]!));
      assert.equal(await c.evaluate("getComputedStyle(document.querySelector('aside')).display"), 'flex');
      for (const content of [
        card.replace('Blue studio', 'New room') + rows,
        card.replace('aside', 'aside aria-live="polite"') + rows,
        card.replace('span', 'span tabindex="0"') + rows,
        card.replace('span', 'span data-action="open"') + rows,
        card.replace('span', 'span hidden') + rows,
        card + rows.replace('Front desk', 'Green room'),
        card + rows.replace('<li>Blue studio', '<li hidden>Blue studio'),
        card.replace('aside', 'aside style="display:none"') + rows,
        card.replace('aside', 'aside style="height:10px;overflow:hidden"') + rows,
        '<style>aside:before{content:"Important"}</style>' + card + rows,
        '<div style="position:fixed;inset:0;background:white;z-index:5"></div>' + card + rows,
        '<main>' + card + '</main><main>' + rows + '</main>',
        rows + card,
      ])
        assert.equal(await load(content), null, content.slice(0, 80));
    } finally {
      await c.close();
    }
  },
);

test(
  'a local comparison never edits the draft, replaces the real shot or contributes to acceptance',
  browser,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'collection-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const id = 'venues';
    upsertBoard(root, {
      id,
      platform: 'web',
      w: 400,
      h: 420,
      html:
        '<section>' +
        card +
        rows +
        '</section><button data-ue-id="save" data-action="save">Save</button><output data-ue-id="result">Open</output>',
      css,
      logicJs: `onAction('save',()=>{const visible=boardRoot.querySelector('aside').getBoundingClientRect().height>0;boardRoot.querySelector('output').textContent=visible?'Summary available':'Missing'})`,
    });
    const file = join(root, '.design/boards/venues.html'),
      before = readFileSync(file, 'utf8');
    const r = await runDesignProbe(root, {
      boardIds: [id],
      layers: [1, 3],
      interactionChecks: [
        { boardId: id, click: 'save', expect: [{ ueId: 'result', text: 'Summary available' }] },
      ],
    });
    const study = r.compositions?.[id]?.listStudy;
    assert(study);
    assert.equal(study.original.complete, 3);
    assert.equal(study.compact.complete, 4);
    assert.equal(study.original.firstY - study.compact.firstY, 60);
    assert.equal(study.images.length, 2);
    for (const shot of study.images) {
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(root, '.design/.eval', r.proof!.runId, shot.file)))
          .digest('hex'),
        shot.sha256,
      );
    }
    assert.notEqual(study.images[0]!.sha256, study.images[1]!.sha256);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.ok(r.interactions?.some((x) => x.click === 'save' && x.passed && x.mode === 'journey'));
    const batch = reviewBatch(root, r.proof!.runId);
    assert(batch.images.some((x) => x.file.includes('/shots/')));
    assert(!batch.images.some((x) => x.file.includes('/studies/')));
  },
);

test('a height increase counts additional rows separately from detail in shared rows', browser, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'row-content-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root, { activePacks: [] });
  const ids = ['more', 'detail', 'different'];
  for (const id of ids)
    upsertBoard(root, {
      id,
      platform: 'web',
      w: 480,
      h: 560,
      html:
        '<button data-ue-id="expand" data-action="expand" aria-expanded="false">Expand</button>' +
        '<section data-ue-id="results">' +
        Array.from(
          { length: 5 },
          (_, i) =>
            '<button class="row" data-ue-id="entry-' +
            i +
            '" data-action="choose">Room ' +
            i +
            ' <span>Seats available</span></button>',
        ).join('') +
        '</section><output>Pick a room</output>',
      css:
        'button{height:60px;width:100%;display:block}section{height:120px;overflow:auto}.row span{display:none}' +
        (id === 'detail' ? 'section.open span{display:inline}' : ''),
      logicJs: `onAction('expand',(_,e)=>{
   e.textContent='Close';e.setAttribute('aria-expanded','true');
   const s=boardRoot.querySelector('section');s.style.height='300px';s.className='open';
   if('${id}'==='different')s.querySelectorAll('button').forEach(item=>item.dataset.ueId+='-new');
 });onAction('choose',(_,el)=>boardRoot.querySelector('output').textContent=el.innerText)`,
    });
  const result = await runDesignProbe(root, {
    boardIds: ids,
    layers: [3],
    interactionChecks: ids.map((boardId) => ({
      boardId,
      click: 'expand',
      expect: [{ ueId: 'expand', text: 'Close' }],
      resize: { ueId: 'results', axis: 'height', minDelta: 140 },
    })),
  });
  const count = (id: string) => {
    const r = result.interactions!.find((s) => s.boardId === id && s.mode === 'journey');
    assert.ok(r?.passed, r?.detail);
    return r.expansion;
  };
  assert.deepEqual(count('more'), { before: 2, after: 5, shared: 2, addedDetail: 0 });
  assert.deepEqual(count('detail'), { before: 2, after: 5, shared: 2, addedDetail: 2 });
  assert.deepEqual(count('different'), { before: 2, after: 5, shared: 0, addedDetail: 0 });
});
