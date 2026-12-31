import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { inheritance, validateBindings } from '../../evals/visual/inheritance.mjs';
const testColor = {
  role: 'item',
  count: 1,
  property: 'backgroundColor',
  variable: '--ag-color-accent',
  expect: 'follow',
};
test('color checks require an exact component contract', () => {
  validateBindings([testColor]);
  for (const edit of [
    { count: 0 },
    { property: 'cssText' },
    { expect: 'guess' },
    { variable: 'red' },
    { role: 'a,b' },
  ])
    assert.throws(() => validateBindings([{ ...testColor, ...edit }]));
  assert.throws(() => validateBindings([testColor, { ...testColor, expect: 'preserve' }]), /Repeated/);
});
test(
  'a matching literal, local shadow and missing variable do not prove inheritance',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'role-color-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, 'cases.json');
    const token = join(root, '.design', 'tokens.css');
    const board = 'exhibit';
    const source = {
      id: board,
      platform: 'web' as const,
      w: 390,
      h: 844,
      html: '<main><div data-design-role="item">Preview</div><div data-design-role="item" hidden>Duplicate</div><div data-design-role="literal">Literal</div><div data-design-role="shadow">Shadow</div></main>',
      css: 'div{padding:16px;background:var(--ag-color-accent)}[data-design-role=literal]{background:#D97757}[data-design-role=shadow]{--ag-color-accent:#D97757}',
    };
    upsertBoard(root, source);
    const saved = readFileSync(token);
    const run = await runDesignProbe(root, { boardIds: [board] });
    const tests = [
      testColor,
      { ...testColor, role: 'literal' },
      { ...testColor, role: 'shadow' },
      { ...testColor, variable: '--absent', expect: 'preserve' },
      { ...testColor, variable: '--ag-color-ink', expect: 'preserve' },
      { ...testColor, role: 'missing' },
    ];
    writeFileSync(
      file,
      JSON.stringify({ workspace: '.', boards: [{ board, runId: run.proof!.runId, tests }] }),
    );
    const report = await inheritance(file);
    assert.equal(report.verified, false);
    const [first, literal, shadow, missing, independent, empty] = report.results[0].checks;
    assert.deepEqual(first.current, literal.current);
    assert.deepEqual(first.current, shadow.current);
    assert.equal(first.status, 'verified');
    assert.equal(first.trials.length, 2);
    assert.equal(literal.status, 'mismatch');
    assert.equal(shadow.status, 'mismatch');
    assert.equal(missing.status, 'missing-source');
    assert.equal(independent.status, 'verified');
    assert.equal(empty.status, 'different-count');
    assert.deepEqual(readFileSync(token), saved);
    upsertBoard(root, { ...source, css: 'div{color:red}' });
    await assert.rejects(inheritance(file), /Stale/);
  },
);
