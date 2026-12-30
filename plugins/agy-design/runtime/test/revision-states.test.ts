import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { pairedReviewBatch, reviewBatch } from '../src/eval/review.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { pairedChecks } from '../src/eval/action-coverage.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
const browser = { skip: !findChromiumBinary() };
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'revision-pair-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
  const save = (tone: string, label = 'Guide') =>
    upsertBoard(root, {
      id: 'exhibit',
      platform: 'web',
      w: 440,
      h: 620,
      html:
        '<button data-ue-id="view" data-action="open">Read</button><div data-ue-id="sheet" hidden><h2>' +
        label +
        '</h2><article data-ue-id="item">Plate 7</article><button data-ue-id="done" data-action="dismiss">Close</button></div>',
      css:
        'button{font-size:18px;min-height:50px} article{width:190px;height:120px;padding:10px;color:white;background:' +
        tone +
        '}',
      logicJs:
        'const sheet=boardRoot.querySelector("div[data-ue-id=sheet]"); onAction("open",()=>{sheet.hidden=false});onAction("dismiss",()=>{sheet.hidden=true});',
    });
  const check = {
    boardId: 'exhibit',
    click: 'view',
    roundTrip: { panel: 'sheet', close: 'done' },
    expect: [{ ueId: 'item', text: 'Plate 7', change: 'appears' as const }],
    preserveVisual: 'item',
  };
  const plan = { interactionChecks: [check, check], saveDraft: true };
  const page = async (baselineRunId: string, runId: string, batch = 1) => {
    const r = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'design_get_manifest',
        arguments: { view: 'review', baselineRunId, runId, batch, workspaceRoot: root },
      },
    });
    const result = r?.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: ReturnType<typeof pairedReviewBatch>;
    };
    if (result.isError) throw Error(result.content[0]!.text);
    return result.structuredContent;
  };
  return { root, save, plan, page };
}
test(
  'only a detail changes, paired review separates repeated visits and returns even when the initial view matches',
  browser,
  async (t) => {
    const { root, save, plan, page } = setup(t);
    save('#143534');
    const a = await runDesignProbe(root, plan);
    const baselineRunId = a.proof!.runId;
    const repeat = await runDesignProbe(root, { baselineRunId, repeatBaseline: true });
    assert.equal(repeat.comparison?.status, 'unchanged');
    assert.equal(repeat.comparison?.states?.preserved, 2);
    save('#143534', 'Index');
    const b = await runDesignProbe(root, { baselineRunId, repeatBaseline: true });
    const current = b.proof!.runId;
    assert.equal(b.comparison?.status, 'needs-visual-review', JSON.stringify(b.comparison));
    assert.equal(b.comparison?.states?.preserved, 2);
    assert.equal(b.comparison?.states?.changed, 2);
    const first = await page(baselineRunId, current);
    assert.equal(first.pairs.length, 3);
    const all = [...first.pairs];
    for (let batch = 2; batch <= first.batches; batch++) {
      const other = await page(baselineRunId, current, batch);
      assert.equal(other.comparisonHash, first.comparisonHash);
      all.push(...other.pairs);
    }
    assert.deepEqual(
      all.filter((p) => p.changed).map((p) => [p.phase, p.step]),
      [
        ['action', 1],
        ['action', 2],
      ],
    );
    assert.deepEqual(
      all.filter((p) => p.phase === 'return').map((p) => p.step),
      [1, 2],
    );
    assert.equal(all.find((p) => p.phase === 'board')?.changed, false);
    assert(!/findings|approved|regressed|passed/.test(JSON.stringify(first)));
    assert.throws(() => pairedReviewBatch(root, current, current), /two runs/);
    assert.throws(() => pairedReviewBatch(root, current, baselineRunId, 99), /batch/);
    const image = join(root, first.pairs.find((p) => p.phase === 'region')!.before.file);
    const original = readFileSync(image);
    writeFileSync(image, Buffer.concat([original, Buffer.from('changed')]));
    await assert.rejects(page(baselineRunId, current), /changed review/);
    writeFileSync(image, original);
    save('#663455');
    await assert.rejects(page(baselineRunId, current), /stale/i);
    const c = await runDesignProbe(root, { baselineRunId, repeatBaseline: true });
    assert.equal(c.comparison?.status, 'regressed');
    assert(c.comparison?.regressions.some((s) => s.includes('preserved region')));
    assert.equal(c.passed, false);
    assert.equal(c.proof?.status, 'failed');
    assert(reviewBatch(root, c.proof!.runId).images.length > 0);
  },
);
test('a missing required region and a changed plan cannot certify preservation', browser, async (t) => {
  const { root, save, plan, page } = setup(t);
  save('#123456');
  const a = await runDesignProbe(root, plan);
  const baselineRunId = a.proof!.runId;
  const b = await runDesignProbe(root, {
    interactionChecks: [{ ...plan.interactionChecks[0]!, preserveVisual: 'absent' }],
    baselineRunId,
  });
  assert(b.findings.some((f) => f.id === 'ACTION-REGION'));
  assert.equal(b.passed, false);
  await assert.rejects(page(baselineRunId, b.proof!.runId), /same plan/);
});
test('preservation IDs participate in theme and request validation', () => {
  const check = { boardId: 'a', click: 'go', expect: [{ ueId: 'value', text: 'Selected' }] };
  assert.throws(() => validateChecks([{ ...check, preserveVisual: ' ' }], new Set(['a'])));
  const views = ['a', 'b'].map((id) => ({ id, w: 400, h: 800, platform: 'web' })) as Parameters<
    typeof pairedChecks
  >[2];
  assert.throws(
    () =>
      pairedChecks(
        [{ dark: 'a', light: 'b' }],
        [check, { ...check, boardId: 'b', preserveVisual: 'mark' }],
        views,
      ),
    /same ordered/,
  );
});

test(
  'studio gives authors only the verified source path of the requested saved board',
  browser,
  async (t) => {
    const { root, save, plan } = setup(t);
    save('#153524');
    const first = await runDesignProbe(root, plan);
    const runId = first.proof!.runId;
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const author = async () => {
      const reply = await server.handleMessage({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          name: 'design_get_manifest',
          arguments: { workspaceRoot: root, view: 'studio', taskKind: 'edit', boardId: 'exhibit', runId },
        },
      });
      const r = reply?.result as { structuredContent: { probe: { draftSource?: { file: string } } } };
      return r.structuredContent.probe.draftSource?.file;
    };
    save('#222222', 'Different');
    const file = await author();
    assert.equal(file, '.design/.eval/' + runId + '/sources/exhibit.json');
    assert(!JSON.stringify(reviewBatch(root, runId)).includes('sources/'));
    writeFileSync(join(root, file!), '{}');
    assert.equal(await author(), undefined);
  },
);

test(
  'a rotating trigger child settles before a screenshot and the next ordered click',
  browser,
  async (t) => {
    const { root } = setup(t);
    upsertBoard(root, {
      id: 'menu',
      platform: 'web',
      w: 440,
      h: 620,
      html: '<button data-ue-id="open" data-action="show" aria-expanded="false">More<span>+</span></button><p data-ue-id="status">Closed</p><button disabled data-ue-id="pick" data-action="pick">Choose</button>',
      css: 'button{padding:12px}span{display:inline-block;transition:transform 440ms}button[aria-expanded=true] span{transform:rotate(90deg)}',
      logicJs: `const mark=boardRoot.querySelector('span'),status=boardRoot.querySelector('p');
 mark.addEventListener('transitionend',()=>{boardRoot.querySelector('[data-action=pick]').disabled=false});
 onAction('show',(_,el)=>{el.setAttribute('aria-expanded','true');status.textContent='Ready'});
 onAction('pick',()=>{status.textContent='Chosen'})`,
    });
    const r = await runDesignProbe(root, {
      layers: [3],
      boardIds: ['menu'],
      interactionChecks: [
        ['open', 'Ready'],
        ['pick', 'Chosen'],
      ].map(([click, text]) => ({
        boardId: 'menu',
        click: click!,
        expect: [{ ueId: 'status', text: text! }],
      })),
    });
    assert.equal(
      r.interactions?.filter((v) => v.mode === 'journey' && v.passed).length,
      2,
      JSON.stringify(r.interactions),
    );
  },
);
