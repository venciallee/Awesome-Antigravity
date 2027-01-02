import { replyText } from './reply-text.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { currentProof, recordReview } from '../src/eval/proof.ts';
import { inventory, reviewBatch } from '../src/eval/review.ts';
import { tokenOrigin } from '../src/storage/design-system.ts';

const live = { skip: !findChromiumBinary() };
function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'render-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
  async function call(name: string, params: Record<string, unknown>) {
    const reply = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name, arguments: { workspaceRoot: root, ...params } },
    });
    const result = reply!.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: Record<string, any>;
    };
    if (result.isError) throw Error(replyText(result.content));
    return { message: replyText(result.content), data: result.structuredContent };
  }
  return { root, call };
}

test('an unchanged starter palette is identified without replacing project or local values', (t) => {
  const { root } = project(t);
  assert.equal(tokenOrigin(root), 'missing');
  upsertBoard(root, { id: 'one', platform: 'web', html: '<div>One</div>' });
  assert.equal(tokenOrigin(root), 'starter-values');
  const tokens = join(root, '.design', 'tokens.json');
  writeFileSync(tokens, '{"type":{"body":{"$value":"16px"}}}');
  assert.equal(tokenOrigin(root), 'local-unattributed');
  writeFileSync(tokens, 'bad data');
  assert.equal(tokenOrigin(root), 'invalid');
});

test(
  'review batches bind action, viewport and board images, without revealing technical verdicts',
  live,
  async (t) => {
    const { root, call } = project(t);
    upsertBoard(root, {
      id: 'notice',
      w: 390,
      h: 844,
      platform: 'ios',
      html: '<main data-mobile-layout="reflow"><button data-ue-id="change" data-action="set">Change time</button><output data-ue-id="time">Morning</output></main>',
      css: 'button,output {display:block; padding:12px;font:1rem/1.4 system-ui}',
      logicJs:
        'onAction("set",()=>{const o=boardRoot.querySelector("output");o.textContent=o.textContent==="Morning"?"Evening":"Morning"})',
    });
    const click = (text: string) => ({
      boardId: 'notice',
      click: 'change',
      expect: [{ ueId: 'time', text, exact: true, change: 'updates' }],
    });
    const { message, data } = await call('design_probe', {
      interactionChecks: [click('Evening'), click('Morning')],
      saveDraft: true,
      evidenceProfile: 'handoff',
    });
    const runId = data.proof.runId;
    assert.match(runId, /^run-\d+-[a-f0-9]+$/);
    assert.match(message, /7 captures in 2 batches/);
    assert.equal(inventory(root, runId).images.length, 7);
    const p1 = await call('design_get_manifest', { view: 'review', runId, batch: 1 }),
      p2 = await call('design_get_manifest', { view: 'review', runId, batch: 2 });
    assert.equal(p1.data.images.length, 6);
    assert.equal(p2.data.images.length, 1);
    assert.equal(p1.data.reviewHash, p2.data.reviewHash);
    assert.doesNotMatch(p1.message, /status|score|findings|suggested|rating|passed/);
    await assert.rejects(call('design_get_manifest', { view: 'review', runId, batch: 0 }), /batch/);
    await assert.rejects(call('design_get_manifest', { view: 'review', runId, batch: 3 }), /batch/);
    const receipt = { ...data.proof, kind: 'visual', note: 'Reviewed frames', status: 'passed' };
    assert.throws(() => recordReview(root, { ...receipt, reviewHash: 'wrong' }), /changed review/);
    const self=recordReview(root, receipt);
    assert(self.missing?.includes('independent visual review'));
    assert.equal(self.attestations?.selfReview?.reviewer,'author');
    assert.equal(self.attestations?.visual,undefined);
    const reviewed=recordReview(root,{...receipt,reviewer:'independent'});
    assert(!reviewed.missing?.includes('independent visual review'));
    assert.equal(reviewed.attestations?.visual?.reviewer,'independent');
    const step = join(root, p1.data.images[1].file);
    const bytes = readFileSync(step);
    writeFileSync(step, readFileSync(join(root, p1.data.images[2].file)));
    assert.throws(() => reviewBatch(root, runId, 2), /changed review/);
    assert.throws(() => recordReview(root, receipt), /changed review/);
    assert(currentProof(root, runId).missing?.includes('changed review captures'));
    writeFileSync(step, bytes);
    unlinkSync(join(root, p2.data.images[0].file));
    assert.throws(() => reviewBatch(root, runId), /changed review/);
    assert(inventory(root, runId).gaps.some((g) => g.includes('viewports/')));
    upsertBoard(root, { id: 'notice', platform: 'ios', html: '<main>Updated</main>' });
    await assert.rejects(call('design_get_manifest', { view: 'review', runId }), /Stale review/);
  },
);

test(
  'the overflow report locates tracks and the actual failing image without exposing document text',
  live,
  async (t) => {
    const { root, call } = project(t);
    upsertBoard(root, {
      id: 'catalog',
      platform: 'doc',
      w: 1440,
      h: 900,
      html: '<article><div data-ue-id="samples"><div>First specimen</div><div>Second specimen</div></div></article>',
      css: 'article>div{display:grid;grid-template-columns:500px 500px;gap:20px}',
    });
    const { data, message } = await call('design_probe', { layers: [3] });
    const first = data.viewports[0];
    assert(!first.passed);
    assert.equal(first.overflow[0].columns, 2);
    assert.equal(first.overflow[0].id, 'samples');
    assert.equal(first.overflow[0].width, 1020);
    assert(message.includes('.design/.eval/' + data.proof.runId + '/' + first.screenshot));
    assert(!JSON.stringify(first.overflow).includes('First specimen'));
    assert(readFileSync(join(root, '.design', '.eval', data.proof.runId, first.screenshot)).length > 100);
  },
);

test('a clean fixed mockup does not pass as an interactive review', live, async (t) => {
  const { root } = project(t);
  upsertBoard(root, {
    id: 'poster',
    platform: 'web',
    w: 800,
    h: 900,
    html: '<main data-doc-type="poster">Gallery</main>',
  });
  const r = await runDesignProbe(root, { layers: [3] });
  assert(r.review?.gaps.includes('No explicit journey'));
  assert.equal(reviewBatch(root, r.proof!.runId).images.length, 1);
  assert.notEqual(inventory(root, r.proof!.runId).status, 'REVIEW_REQUIRED');
});

test(
  'studio shares measured reference surfaces and type only for the same verified build',
  live,
  async (t) => {
    const { root, call } = project(t);
    const id = 'schedule';
    const source = {
      id,
      platform: 'ios' as const,
      w: 390,
      h: 844,
      html: '<article data-design-role="slot"><span>Example label text</span></article>',
      css: 'article{background:#135729;color:#f1f1f1;border-radius:17px;padding:20px;font:500 17px/1.35 system-ui}',
    };
    upsertBoard(root, source);
    const run = await runDesignProbe(root, { layers: [1, 3] });
    const lookup = async () =>
      (
        await call('design_get_manifest', {
          view: 'studio',
          runId: run.proof!.runId,
          referenceBoardId: id,
          taskKind: 'extend',
        })
      ).data;
    const studio = await lookup();
    assert.equal(studio.system.tokenOrigin, 'starter-values');
    assert(
      studio.renderedReference.surfaces.some(
        (v: { role: string; radius: string; fill: string }) =>
          v.role === 'slot' && v.radius === '17px' && v.fill === 'rgb(19, 87, 41)',
      ),
    );
    assert(studio.renderedReference.type.some((v: { size: string }) => v.size === '17px'));
    assert(!JSON.stringify(studio.renderedReference).includes('Example label'));
    const png = join(root, run.images![id]!);
    const image = readFileSync(png);
    writeFileSync(png, 'wrong bytes');
    assert(!(await lookup()).renderedReference);
    writeFileSync(png, image);
    upsertBoard(root, { ...source, css: source.css.replace('17px', '19px') });
    assert(!(await lookup()).renderedReference);
  },
);

test('a long reading surface keeps the beginning and the end after a repair', live, async (t) => {
  const { root, call } = project(t);
  upsertBoard(root, {
    id: 'guide',
    w: 1210,
    h: 2500,
    platform: 'doc',
    html: '<article><h1>Guide</h1><div style="height:2400px"></div><footer>End of guide</footer></article>',
    css: 'article{font:16px/1.6 system-ui;width:100%}',
  });
  const { data, message } = await call('design_probe', { layers: [3] });
  const p = inventory(root, data.proof.runId);
  assert.equal(p.images.length, 11);
  assert.equal(new Set(p.images.map((i) => i.file)).size, 11);
  for (const v of data.viewports) {
    assert.equal(v.passed, true);
    assert.equal(v.pageEnd.reached, true);
    assert(message.includes(v.pageEnd.screenshot));
    const src = join(root, '.design', '.eval', data.proof.runId);
    assert.notDeepEqual(readFileSync(join(src, v.screenshot)), readFileSync(join(src, v.pageEnd.screenshot)));
  }
});

test(
  'a clipped descendant below the fold has a focused image and is distinct from an intentionally scrolling example',
  live,
  async (t) => {
    const { root, call } = project(t);
    for (const id of ['cut', 'scroll']) {
      upsertBoard(root, {
        id,
        w: 1220,
        h: 2180,
        platform: 'web',
        html: '<article><div style="height:1500px"></div><section data-ue-id="card"><span data-ue-id="line">Long enough to cross the boundary</span></section></article>',
        css:
          'section{max-width:100%;}span{font:16px/24px system-ui;white-space:nowrap}@container ag-board (max-width:340px){ section{width:150px;overflow:' +
          (id === 'cut' ? 'hidden' : 'auto') +
          '} }',
      });
    }
    const { data, message } = await call('design_probe', { layers: [3] });
    const at = data.viewports.filter((v: any) => v.cutLine);
    assert.equal(at.length, 1);
    const v = at[0];
    assert.equal(v.boardId, 'cut');
    assert.equal(v.width, 320);
    assert(v.issues.includes('VIEWPORT-TEXT-EDGE'));
    assert.equal(v.cutLine.container, 'card');
    assert.equal(v.cutLine.ueId, 'line');
    assert(message.includes(v.cutLine.screenshot));
    assert(inventory(root, data.proof.runId).images.some((i) => i.file === v.cutLine.screenshot));
  },
);

test(
  'the probe and thumbnail preserve the authored document theme even with opposite selectors in a preceding style block',
  live,
  async (t) => {
    const { root } = project(t);
    for (const mode of ['light', 'dark']) {
      upsertBoard(root, {
        id: mode,
        w: 380,
        h: 730,
        platform: 'ios',
        html: '<main data-surface-mode="' + mode + '" style="height:730px"></main>',
        css: 'body[data-surface-mode="light"] {background:#eee} body[data-surface-mode="dark"]{background:#222}',
      });
    }
    const r = await runDesignProbe(root, { layers: [1, 3], themePairs: [{ light: 'light', dark: 'dark' }] });
    const record = JSON.parse(readFileSync(r.reportPath, 'utf8'));
    assert.notEqual(record.evidence.light.screenshotSha256, record.evidence.dark.screenshotSha256);
    assert(record.observed.dark.surfaces.some((x: { fill: string }) => x.fill === 'rgb(34, 34, 34)'));
    assert(!record.findings.some((f: { id: string }) => f.id === 'THEME-IDENTICAL-01'));
    const a = readFileSync(join(root, '.design', 'snapshots', 'dark.png'));
    assert.deepEqual(a, readFileSync(join(root, r.images!.dark!)));
  },
);
