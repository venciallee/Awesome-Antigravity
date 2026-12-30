import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { runDesignProbe } from '../src/eval/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { requestsMobileReflow } from '../src/storage/html-patcher.ts';

test('phone reflow is explicit, scoped to the surface and independent of leading styles', () => {
  assert(
    requestsMobileReflow(
      '<style>h1{color:red}</style><!-- example --><main title="1 > 2" data-mobile-layout="reflow"></main>',
    ),
  );
  for (const html of [
    '<main title=\'data-mobile-layout="reflow"\'></main>',
    '<main><div data-mobile-layout="reflow"></div></main>',
    '<ag-ios-frame data-mobile-layout="reflow"></ag-ios-frame>',
    '<!-- <b data-mobile-layout="reflow"> --><main></main>',
  ])
    assert(!requestsMobileReflow(html));
});
test(
  'narrow acceptance checks layout width and measured text growth, keeps fit and scale evidence separate',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'phone-layout-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    for (const id of ['fixed', 'elastic', 'miniature', 'wide']) {
      upsertBoard(ws, {
        id,
        platform: id === 'wide' ? 'android' : 'ios',
        w: 390,
        h: 844,
        html:
          '<main ' +
          (id === 'miniature' ? '' : 'data-mobile-layout="reflow"') +
          '><h2>Pick a time</h2><button data-ue-id="choice">Choose a later time</button></main>',
        css:
          'main { width:' +
          (id === 'wide' ? '390px' : '100%') +
          '; } h2 {font: 1.2rem/1.3 system-ui} button { max-width:100%;padding:12px; font: ' +
          (id === 'fixed' ? '16px' : '1rem') +
          '/1.4 system-ui; }',
      });
    }
    const r = await runDesignProbe(ws, { layers: [3], saveDraft: true });
    const trials = r.viewports!.filter((x) => x.width === 320);
    assert.equal(trials.length, 6, r.summary);
    assert.equal(r.proof!.fit, 4);
    assert.equal(r.proof!.reflow, 18);
    assert(!r.proof!.missing.includes('browser views'));
    assert.equal(trials.filter((x) => x.boardId === 'elastic' && x.passed).length, 2, JSON.stringify(trials));
    const fixed = trials.find((x) => x.boardId === 'fixed' && x.textScale === 2)!;
    assert.equal(fixed.textSample?.scaled, 1);
    assert.equal(fixed.textSample?.sampled, 2);
    assert(fixed.issues.includes('VIEWPORT-TEXT-SCALE'));
    assert(trials.filter((x) => x.boardId === 'wide').every((x) => x.issues.includes('VIEWPORT-REFLOW')));
    assert.equal(new Set(trials.map((x) => x.screenshot)).size, 6);
    for (const x of trials) assert(readFileSync(join(dirname(r.reportPath), x.screenshot!)).length > 300);
  },
);

test(
  'the narrow capture scrolls to the requested action and detects an overlay that blocks only enlarged text',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'phone-action-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    upsertBoard(ws, {
      id: 'time',
      platform: 'android',
      w: 412,
      h: 915,
      html: '<main data-mobile-layout="reflow"><div style="height:1100px"></div><button data-ue-id="next" data-action="book">Next</button><aside></aside></main>',
      css: 'main{height:100%;overflow:auto}button{display:block;font:1rem/1.2 sans-serif;padding:12px}aside{position:fixed;inset:auto 0 0;height:calc((var(--dt-scale,1) - 1)*100vh);background:#eee}',
      logicJs: 'onAction("book",(_,el)=>el.textContent="Done")',
    });
    const r = await runDesignProbe(ws, {
      layers: [3],
      interactionChecks: [{ boardId: 'time', click: 'next', expect: [{ ueId: 'next', text: 'Done' }] }],
    });
    const narrow = r.viewports!.filter((v) => v.width === 320);
    assert.equal(narrow[0]?.control?.reachable, true, JSON.stringify(narrow));
    assert.equal(narrow[1]?.control?.reachable, false);
    assert(narrow[1]?.issues.includes('VIEWPORT-REACH'));
    for (const v of narrow)
      assert(readFileSync(join(dirname(r.reportPath), v.control!.screenshot)).length > 300);
  },
);
