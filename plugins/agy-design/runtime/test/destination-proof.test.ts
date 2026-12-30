import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
import { pairedChecks } from '../src/eval/action-coverage.ts';
import { inventory } from '../src/eval/review.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

const example = {
  boardId: 'page',
  click: 'inspect',
  roundTrip: { panel: 'details', close: 'dismiss' },
  expect: [{ ueId: 'details', text: 'Lot 17' }],
};
const live = { skip: !findChromiumBinary() };
test('a temporary panel cannot consume its opener or substitute an action across themes', () => {
  const boards = new Set(['page']);
  for (const roundTrip of [
    { panel: '', close: 'dismiss' },
    { panel: 'details', close: 'inspect' },
    { panel: 'a', close: 'a' },
  ])
    assert.throws(() => validateChecks([{ ...example, roundTrip }], boards), /roundTrip/);
  assert.throws(() => validateChecks([{ ...example, singleUseIntent: 'pay' }], boards), /roundTrip/);
  const pair = [{ light: 'page', dark: 'night' }];
  const surface = ['page', 'night'].map((id) => ({ id, platform: 'web', w: 480, h: 720 })) as Parameters<
    typeof pairedChecks
  >[2];
  assert.deepEqual(pairedChecks(pair, [example], surface)[1]?.roundTrip, example.roundTrip);
  assert.throws(
    () =>
      pairedChecks(
        pair,
        [example, { ...example, boardId: 'night', roundTrip: { panel: 'other', close: 'dismiss' } }],
        surface,
      ),
    /same ordered/,
  );
});

test(
  'a verified panel requires content, a real close action and the original reachable opener',
  live,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'panel-trips-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root);
    const options = [
      'valid',
      'notice',
      'stuck',
      'shifted',
      'hidden',
      'covered',
      'unrelated',
      'clipped',
      'label',
    ];
    for (const id of options) {
      const detail =
        id === 'notice'
          ? '<span role="status">Lot 17</span>'
          : id === 'unrelated' || id === 'label'
            ? 'No items'
            : '<span class="record">Lot 17</span>';
      const css =
        'button{min-height:48px;padding:8px}section{position:fixed;inset:0;background:white}' +
        (id === 'covered'
          ? '.record{position:relative}.record::after{content:"";position:fixed;inset:0;background:black;pointer-events:auto}'
          : '') +
        (id === 'clipped' ? '.record{display:block;position:absolute;top:1300px}' : '');
      const html =
        '<main><button data-action="open" data-ue-id="inspect">Inspect</button><section hidden data-ue-id="details">' +
        detail +
        '<button data-action="close" data-ue-id="dismiss">' +
        (id === 'label' ? 'Lot 17' : 'Done') +
        '</button>' +
        (id === 'covered' ? '<div style="position:absolute;inset:0;background:black"></div>' : '') +
        '</section><output data-ue-id="outside">Lot 17</output></main>';
      const logicJs = `const panel=boardRoot.querySelector('section');
  onAction("open",()=>{panel.hidden=false});
  onAction("close",()=>{${id === 'stuck' ? '' : 'panel.hidden=true;'}${id === 'shifted' ? "boardRoot.querySelector('button').style.marginLeft='80px'" : id === 'hidden' ? "boardRoot.querySelector('button').hidden=true" : ''}})`;
      upsertBoard(root, { id, platform: 'web', w: 480, h: 720, css, html, logicJs });
    }
    const result = await runDesignProbe(root, {
      layers: [3],
      boardIds: options,
      saveDraft: true,
      interactionChecks: options.map((boardId) => ({ ...example, boardId })),
    });
    const journeys = result.interactions!.filter((r) => r.mode === 'journey');
    assert.deepEqual(
      journeys.filter((r) => r.passed).map((r) => r.boardId),
      ['valid'],
      JSON.stringify(journeys),
    );
    const ok = journeys.find((r) => r.boardId === 'valid')!;
    assert.equal(ok.effect, 'round-trip');
    assert.match(result.summary, /Verified detail round trips: 1\./);
    assert(ok.returnScreenshot && ok.screenshot);
    const report = JSON.parse(readFileSync(result.reportPath, 'utf8'));
    const images = inventory(root, report.runId).images;
    for (const file of [ok.screenshot, ok.returnScreenshot])
      assert(images.some((img) => img.file === file));
    assert(result.findings.some((f) => f.id === 'ACTION-RETURN' && f.boardId === 'shifted'));
    assert(result.findings.some((f) => f.id === 'ACTION-DESTINATION' && f.boardId === 'notice'));
  },
);

test('notifications and presses remain observable without claiming a destination', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'effect-probe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root);
  upsertBoard(root, {
    id: 'page',
    platform: 'web',
    w: 480,
    h: 720,
    html: '<button data-action="feedback" data-ue-id="note">Copy</button><p role="status"></p><button aria-pressed="false" data-action="toggle" data-ue-id="like">Like</button><button data-ue-id="insert" data-action="add">Add</button><article></article>',
    logicJs: `onAction('feedback',()=>boardRoot.querySelector('p').innerText='Copied');
 onAction('toggle',(_,el)=>el.setAttribute('aria-pressed','true'));
 onAction('add',()=>boardRoot.querySelector('article').textContent='New record');`,
  });
  const reply = await createDesignMcpServer({ defaultWorkspaceRoot: root }).handleMessage({
    id: 1,
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { name: 'design_probe', arguments: { workspaceRoot: root, layers: [3] } },
  });
  const r = reply?.result as {
    content: { text: string }[];
    structuredContent: { interactions: { click: string; effect?: string; passed: boolean }[] };
  };
  assert.match(r.content[0]!.text, /Limited to feedback or a control change: 2\./);
  assert.match(r.content[0]!.text, /feedback-only \/ note/);
  assert.match(r.content[0]!.text, /control-only \/ like/);
  assert(r.structuredContent.interactions.every((x) => x.passed));
  assert.equal(r.structuredContent.interactions.find((x) => x.click === 'insert')?.effect, undefined);
});
