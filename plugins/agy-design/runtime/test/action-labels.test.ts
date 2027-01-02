import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RawCdpClient, findChromiumBinary } from '../src/export/cdp.ts';
import { frameFindings } from '../src/eval/frame-facts.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
const live = { skip: !findChromiumBinary() };

test('report one-grapheme lines only for exposed horizontal labels', live, async () => {
  const c = new RawCdpClient();
  try {
    await c.launch();
    const render = async (extra: string, label = '查看车次') => {
      await c.setContent(
        '<!doctype html><meta charset="utf-8"><style>button{display:block;box-sizing:content-box;font:20px/1.5 sans-serif;padding:10px;width:22px;overflow-wrap:anywhere;' +
          extra +
          '}</style><button data-ue-id="open"><span>' +
          label +
          '</span></button>',
      );
      return (await frameFindings(c, 'screen', 'example.png')).filter((f) => f.id === 'STATE-LABEL-WRAP');
    };
    const rows = await render('');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.ueId, 'open');
    assert.equal(rows[0]!.severity, 'P2');
    assert.doesNotMatch(JSON.stringify(rows), /查看车次/);
    assert.match(rows[0]!.message, /4 lines/);
    assert.equal((await render('width:50px')).length, 0);
    assert.equal((await render('writing-mode:vertical-rl')).length, 0);
    assert.equal((await render('visibility:hidden')).length, 0);
    assert.equal((await render('position:fixed;top:2500px')).length, 0);
    assert.equal((await render('', '查看<br>车次')).length, 0);
    assert.equal((await render('font:16px/1.5 monospace;width:11px', 'áb́ć')).length, 1);
  } finally {
    await c.close();
  }
});
test('retain the visual symptom and its screenshot when a check also fails', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'action-labels-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  upsertBoard(root, {
    id: 'screen',
    w: 360,
    h: 640,
    platform: 'web',
    html: '<button data-ue-id="open" data-action="open">Show</button><div class="details" hidden><button data-ue-id="choice">查看车次</button></div>',
    css: 'button{min-height:44px;padding:10px;font:20px/1.5 sans-serif}.details button{box-sizing:content-box;width:22px;overflow-wrap:anywhere}',
    logicJs: 'onAction("open",()=>boardRoot.querySelector(".details").hidden=false)',
  });
  const run = await runDesignProbe(root, {
    boardIds: ['screen'],
    interactionChecks: [{ boardId: 'screen', click: 'open', expect: [{ ueId: 'missing', text: 'Absent' }] }],
  });
  const event = run.interactions!.find((v) => v.mode === 'journey')!;
  assert.equal(event.passed, false);
  assert.ok(event.screenshot);
  const issue = run.review!.highlights!.find((x) => x.id === 'STATE-LABEL-WRAP');
  assert.ok(issue?.message.includes(event.screenshot!), JSON.stringify([event, run.review?.highlights]));
  assert.ok(run.findings.some((f) => f.id === 'ACTION-EXPECT'));
});

test('distinguishes text crossing adjacent flex rows from a healthy scrolling list', live, async () => {
  const c = new RawCdpClient();
  try {
    await c.launch();
    const inspect = async (extra: string) => {
      const item = '<button><span>First line<br>Next line<br>Last line</span></button>';
      await c.setContent(
        '<!doctype html><style>section{display:flex;flex-direction:column;height:98px;overflow-y:auto;width:280px}button{display:flex;align-items:center;min-height:46px;overflow:visible;text-align:left;font:18px/24px sans-serif;' +
          extra +
          '}</style><section data-ue-id="list">' +
          item.repeat(5) +
          '</section>',
      );
      return (await frameFindings(c, 'gallery', 'step.png')).filter((f) => f.id === 'STATE-ROW-OVERLAP');
    };
    const issues = await inspect('');
    assert.equal(issues[0]?.ueId, 'list');
    assert.doesNotMatch(JSON.stringify(issues), /First line/);
    assert.equal((await inspect('flex-shrink:0')).length, 0);
    assert.equal((await inspect('overflow:hidden')).length, 0);
  } finally {
    await c.close();
  }
});
