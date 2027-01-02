import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { validateChecks } from '../src/eval/action-probes.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';

const context = [
  { ueId: 'station', text: 'North' },
  { ueId: 'status', text: 'Late' },
];
const value = { ueId: 'times', text: '18:45', reveal: true, change: 'appears' as const, alongside: context };
const step = { boardId: 'trip', click: 'open', expect: [value] };
test('an explicit reading context requires separate, unambiguous labels and a reveal', () => {
  const validate = (x: typeof value) => validateChecks([{ ...step, expect: [x] }], new Set(['trip']));
  validate(value);
  for (const x of [
    { ...value, reveal: false },
    { ...value, alongside: [] },
    { ...value, alongside: [...context, ...context] },
    { ...value, alongside: [{ ueId: 'times', text: 'A' }] },
  ])
    assert.throws(() => validate(x), /alongside/);
});
test(
  'a value remains meaningful at the far edge only when the station and status are readable with it',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'reading-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const board = (fixed: boolean) =>
      upsertBoard(root, {
        id: 'trip',
        platform: 'web',
        w: 340,
        h: 600,
        html: '<button data-action="open" data-ue-id="open">Schedule</button><section hidden><div><aside><b data-ue-id="station">North</b> <i data-ue-id="status">Late</i></aside><span data-ue-id="times">09:00 · 10:30 · 11:01 · 13:00 · 14:00 · 15:30 · 16:30 · 17:10 · 18:45</span></div></section>',
        css:
          'button{width:140px;height:50px}section{width:290px;overflow-x:auto}div{display:flex;white-space:pre;width:max-content;font:1rem/2 monospace}aside{flex:none;width:120px;background:white;z-index:1;' +
          (fixed ? 'position:sticky;left:0' : '') +
          '}',
        logicJs: 'onAction("open",()=>boardRoot.querySelector("section").hidden=false)',
      });
    board(false);
    const probe = await runDesignProbe(root, {
      boardIds: ['trip'],
      interactionChecks: [{ ...step, expect: [value, { ...value, text: '09:00' }] }],
      saveDraft: true,
    });
    const before = probe.interactions!.find((i) => i.mode === 'journey')!;
    assert.equal(before.passed, false);
    assert.deepEqual(
      before.revealed?.map((f) => f.context),
      ['lost', 'visible'],
    );
    assert.match(before.detail, /station/);
    assert.doesNotMatch(before.detail, /North|18:45/);
    const baselineRunId = probe.proof!.runId;
    assert.ok(inventory(root, baselineRunId).images.some((f) => f.file.includes('-reveal-2')));
    board(true);
    const repaired = await runDesignProbe(root, { baselineRunId, repeatBaseline: true, saveDraft: true });
    const after = repaired.interactions!.find((i) => i.mode === 'journey')!;
    assert.deepEqual(
      after.revealed?.map((f) => f.context),
      ['visible', 'visible'],
    );
    assert.equal(after.passed, true);
    assert.equal(repaired.proof!.planHash, probe.proof!.planHash);
    assert.ok(repaired.comparison!.improvements.some((k) => k.startsWith('reading/')));
    board(false);
    const broken = await runDesignProbe(root, { baselineRunId: repaired.proof!.runId, repeatBaseline: true });
    assert.ok(broken.comparison!.regressions.some((k) => k.startsWith('reading/')));
  },
);
