import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { proposalCss } from '../src/eval/reflow-study.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

const live = { skip: !findChromiumBinary() };
test('CSS templates accept only bounded element IDs, positions and measurements', () => {
  const rows = { id: 'options', labelIndex: 1 };
  assert.match(proposalCss({ rows, bar: undefined }), /flex-shrink: 0/);
  assert.throws(() => proposalCss({ rows: { ...rows, id: '"] {} body {' }, bar: undefined }));
  assert.throws(() => proposalCss({ rows: { ...rows, labelIndex: 1.5 }, bar: undefined }));
  assert.throws(() => proposalCss({ rows, bar: { id: 'banner', limit: Infinity } }));
  assert.throws(() => proposalCss({ rows, bar: undefined }, { id: 'pane', px: -5 }));
  assert.match(
    proposalCss({ rows, bar: { id: 'banner', limit: 12 } }, { id: 'pane', px: 12 }),
    /padding-inline: 12px/,
  );
});
const boardId = 'departures';
const choices = ['East', 'West', 'South', 'North']
  .map((s) => '<article><span>' + s + '<br>First stop<br>Platform</span><strong>12</strong></article>')
  .join('');
function show(root: string, extra = '') {
  upsertBoard(root, {
    id: boardId,
    w: 390,
    h: 844,
    platform: 'ios',
    html:
      '<main data-mobile-layout="reflow"><button data-ue-id="start" data-action="show">Departures</button><section data-ue-id="list" hidden>' +
      choices +
      '</section><p data-ue-id="status">Closed</p></main>',
    css: 'button{padding:12px;font:1rem/1.5 sans-serif}section:not([hidden]){display:flex;flex-direction:column;overflow-y:auto;height:134px}article{display:flex;align-items:center;min-height:50px;font:1rem/1.3 sans-serif}article span{flex:1 1 0}p{font:1rem/1.4 sans-serif}',
    logicJs:
      'onAction("show",()=>{boardRoot.querySelector("section").hidden=false;boardRoot.querySelector("p").textContent="Open";' +
      extra +
      '})',
  });
}
const checks = [
  {
    boardId,
    click: 'start',
    narrowReplay: true,
    expect: [{ ueId: 'status', text: 'Open', change: 'updates' as const }],
  },
];
test(
  'an opt-in experiment can replay a crowded list without replacing evidence or changing source',
  live,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'read-trial-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    show(root);
    const base = await runDesignProbe(root, {
      boardIds: [boardId],
      interactionChecks: checks,
      saveDraft: true,
    });
    assert.equal(base.compositions?.[boardId]?.reflowStudy, undefined);
    assert.ok(base.findings.some((f) => f.id === 'STATE-ROW-OVERLAP'));
    const file = join(root, '.design', 'boards', boardId + '.css');
    const original = readFileSync(file);
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const reply = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'design_probe',
        arguments: {
          workspaceRoot: root,
          baselineRunId: base.proof!.runId,
          repeatBaseline: true,
          reflowStudy: true,
        },
      },
    });
    const result = reply!.result as {
      isError?: boolean;
      structuredContent: typeof base;
      content: { text: string }[];
    };
    assert.ok(!result.isError, result.content[0]?.text);
    const r = result.structuredContent;
    const study = r.compositions?.[boardId]?.reflowStudy;
    assert.ok(study, JSON.stringify(r.findings));
    assert.match(replyText(result.content), /Temporary layouts/);
    assert.equal(study.rows, 'list');
    assert.equal(study.checked, 1);
    assert.equal(study.step, 1);
    assert.equal(r.proof!.build, base.proof!.build);
    assert.equal(r.proof!.planHash, base.proof!.planHash);
    assert.equal(r.proof!.declaredSteps, 3);
    assert.equal(r.passed, false);
    assert.deepEqual(readFileSync(file), original);
    const inv = inventory(root, r.proof!.runId);
    assert.ok(inv.images.some((f) => f.sha256 === study.images[0]!.sha256));
    assert.ok(inv.images.every((f) => !f.file.startsWith('studies/')));
    const folder = dirname(r.reportPath!);
    for (const pic of study.images)
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(folder, pic.file)))
          .digest('hex'),
        pic.sha256,
      );
    assert.equal(
      createHash('sha256')
        .update(readFileSync(join(folder, study.cssFile)))
        .digest('hex'),
      study.cssHash,
    );
    assert.doesNotMatch(JSON.stringify(study), /Platform|First stop/);
  },
);
test('do not recommend a layout that changes the content or leaves a failed step', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'read-reject-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  show(
    root,
    'if(getComputedStyle(boardRoot.querySelector("article")).flexShrink==="0")boardRoot.querySelector("strong").textContent="99";',
  );
  const result = await runDesignProbe(root, { interactionChecks: checks, reflowStudy: true });
  assert.ok(result.findings.some((f) => f.id === 'STATE-ROW-OVERLAP'));
  assert.equal(result.compositions?.[boardId]?.reflowStudy, undefined);
  show(root);
  const broken = await runDesignProbe(root, {
    interactionChecks: [{ ...checks[0]!, expect: [{ ueId: 'status', text: 'Not present' }] }],
    reflowStudy: true,
  });
  assert.equal(broken.compositions?.[boardId]?.reflowStudy, undefined);
  assert.equal(broken.passed, false);
});

test('repeatable width trial preserves content and actions and stays outside evidence', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'paired-trial-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ids = ['travel', 'shrinking'];
  for (const id of ids) {
    const row =
      '<article data-design-role=trip><div><button>Airport</button><button>Pick</button></div></article>';
    upsertBoard(root, {
      id,
      platform: 'ios',
      w: 390,
      h: 844,
      html: '<main data-mobile-layout=reflow data-ue-id=routes>' + row.repeat(3) + '</main>',
      css:
        'main{width:100%;height:252px;overflow-y:auto}article>div{display:flex;gap:6px}button{font:1rem/1.2 sans-serif;min-height:44px}button:first-child{flex:1 1 auto}' +
        '@media(max-width:347px){article>div{flex-direction:column}' +
        (id === 'shrinking' ? '' : 'button{align-self:center}') +
        '}',
      logicJs: 'const pane=boardRoot.querySelector("main");pane.scrollTop=pane.scrollHeight;',
    });
  }
  const r = await runDesignProbe(root, { boardIds: ids, saveDraft: true, reflowStudy: true });
  const fit = r.compositions?.travel?.widthStudy?.fit;
  assert.ok(fit, JSON.stringify(r.compositions?.travel?.widthStudy));
  assert.deepEqual(
    fit.changes.map((c) => [c.width, c.textScale]),
    [
      [347, 1],
      [348, 1],
      [320, 1],
      [390, 1],
      [320, 2],
    ],
  );
  assert.equal(fit.changes[0]?.shorter, 3);
  assert.deepEqual(fit.changes[0]?.fullyVisibleRows, [2, 3]);
  assert.deepEqual(fit.changes[0]?.firstRowClippedPx, [30, 0]);
  assert.ok(fit.changes.every((c) => c.gained >= 0));
  const dir = dirname(r.reportPath!);
  for (const { file, sha256 } of [...fit.frames, { file: fit.cssFile, sha256: fit.cssHash }])
    assert.equal(
      createHash('sha256')
        .update(readFileSync(join(dir, file)))
        .digest('hex'),
      sha256,
    );
  assert.ok(inventory(root, r.proof!.runId).images.every((f) => !f.file.startsWith('studies/')));
  for (const id of ids.slice(1)) {
    assert.ok(r.compositions?.[id]?.widthStudy, id);
    assert.equal(r.compositions?.[id]?.widthStudy?.fit, undefined, id);
  }
});
