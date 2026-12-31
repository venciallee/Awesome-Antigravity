import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';

test(
  'adjacent widths expose a repeated jump, separately from the verified inventory',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'width-check-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const ids = ['columns', 'fluid', 'different', 'subset'];
    for (const id of ids) {
      const row =
        '<article data-design-role="appointment"><span>A longer description with some trailing text</span><small>Morning</small></article>';
      upsertBoard(root, {
        id,
        platform: 'ios',
        w: 390,
        h: 844,
        html: '<main data-mobile-layout="reflow">' + row.repeat(3) + '</main>',
        css:
          'main{width:100%}article{display:flex;align-items:center;height:52px}span{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;width:100px}' +
          (id === 'fluid'
            ? ''
            : '@media(max-width:351px){article' +
              (id === 'subset' ? ':first-child' : '') +
              '{height:96px}span{white-space:normal;width:100%}' +
              (id === 'different' ? 'small{display:none}' : '') +
              '}'),
      });
    }
    const r = await runDesignProbe(root, { boardIds: ids, saveDraft: true });
    const record = r.compositions?.columns?.widthStudy;
    assert.ok(record);
    assert.equal(record.changed, 3);
    assert.equal(record.extra, 132);
    assert.deepEqual(
      record.frames.map((f) => [f.width, f.truncated]),
      [
        [351, 0],
        [352, 3],
      ],
    );
    for (const frame of record.frames) {
      const bytes = readFileSync(join(dirname(r.reportPath!), frame.file));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), frame.sha256);
      assert.equal(bytes.readUInt32BE(16), frame.width);
    }
    assert.doesNotMatch(JSON.stringify(record), /Morning|longer description/);
    assert.ok(!inventory(root, r.proof!.runId).images.some((img) => img.file.includes('studies/')));
    for (const id of ids.slice(1)) assert.equal(r.compositions?.[id]?.widthStudy, undefined, id);
  },
);

test(
  'keep exact copy checks and identify constrained content on a vertical flex axis',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'vertical-flow-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const boardId = 'agenda';
    upsertBoard(root, {
      id: boardId,
      platform: 'ios',
      w: 390,
      h: 844,
      html: '<main data-mobile-layout="reflow"><div class="item" data-ue-id="body"><span data-ue-id="label">Line A<br>Line B<br>Line C</span></div><button data-ue-id="show" data-action="show">View</button><p hidden data-ue-id="name">New arrival</p></main>',
      css: 'main{display:flex;flex-direction:column;padding:16px}.item{min-height:44px;flex:1 1 0px;font:16px/22px system-ui}button{font:16px/22px system-ui;height:44px;text-align:left;padding:0}p{text-transform:uppercase}',
      logicJs: 'onAction("show",()=>boardRoot.querySelector("p").hidden=false)',
    });
    const run = await runDesignProbe(root, {
      boardIds: [boardId],
      interactionChecks: [
        { boardId, click: 'show', expect: [{ ueId: 'name', text: 'New arrival', exact: true }] },
      ],
    });
    assert.ok(
      run.interactions?.some(
        (s) => !s.passed && s.detail.includes('case differs') && !s.detail.includes('New arrival'),
      ),
    );
    assert.ok(
      run.findings.some(
        (f) =>
          f.id === 'VIEWPORT-OVERLAP' &&
          f.message.includes('zero flex basis') &&
          f.fixHint?.includes('flex-basis:auto'),
      ),
      JSON.stringify(run.findings.filter((f) => f.id === 'VIEWPORT-OVERLAP')),
    );
  },
);
