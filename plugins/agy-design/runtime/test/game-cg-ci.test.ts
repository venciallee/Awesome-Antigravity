import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCoverage, summarize } from '../../evals/game-cg/ci.mjs';
import { createScene } from '../../evals/game-cg/scenes.mjs';
import { frameReport } from '../../evals/game-cg/report.mjs';

const controls = [
  { id: 'G02', passed: false, error: 'Expected state 1 1 dark, got 3 2 lit' },
  { id: 'G04', passed: false, error: 'Expected state 3 0 0 0, got 4 0 0 0' },
  { id: 'C01', passed: false, error: 'Missing, duplicate or obscured: .empty' },
  { id: 'X02', passed: false, error: 'Expected state 0, got 1' },
  { id: 'G06', passed: false, error: 'Support slipped relative to seam' },
  { id: 'G07', passed: false, error: 'Pupils did not lead toward exit' },
  { id: 'C06', passed: false, error: 'Only the mouth changed' },
  { id: 'C07', passed: false, error: 'Shadow did not oppose light' },
  { id: 'X03', passed: false, error: 'Lift without opposed contact' },
];
const results = checkCoverage().map(id => ({ id, passed: true }));

test('each pilot ID has a unique board, replay and scoring criterion', () => {
  const boards = checkCoverage().map(id => createScene(id).board);
  assert.equal(new Set(boards.map(board => board.id)).size, 17);
  for (const board of boards) {
    assert.ok(board.html && board.logicJs && board.css);
    if (board.id.startsWith('c')) assert.match(board.html, /ag-motion-stage/);
  }
});

test('visual changes are reported separately from behavioral regression', () => {
  const observed = results.map((r, i) => i ? r : { ...r, changes: { frame: 0.1 } });
  const result = summarize(observed, controls, results);
  assert.ok(result.passed);
  assert.match(result.markdown, /10\.00%/);
  assert.match(result.markdown, /Frames changed for: G01/);
  assert.ok(!summarize([{ id: 'G01', passed: false }, ...results.slice(1)], controls).passed);
});

test('an incomplete replay, escaped mutation or unrelated failure cannot pass', () => {
  assert.throws(() => summarize(results.slice(1), controls));
  assert.throws(() => summarize(results, controls.slice(1)));
  assert.throws(() => summarize(results, controls, []));
  for (const replacement of [{ passed: true }, { error: 'CDP timeout' }]) {
    const altered = [{ ...controls[0], ...replacement }, ...controls.slice(1)];
    assert.equal(summarize(results, altered).passed, false);
  }
});

test('paired examples only label faults confirmed by the expected failure', () => {
  const { detected } = summarize(results, controls);
  assert.equal(detected.length, 9);
  const html = frameReport(results, controls, new Set(detected));
  assert.equal(html.match(/<img /g)?.length, 10);
  for (const dir of ['current', 'controls']) assert.ok(html.includes(dir + '/G06-support-150.png'));
  const broken = controls.map(c => c.id === 'G06' ? { ...c, error: '<script>crash</script>' } : c);
  const failed = frameReport(results, broken, new Set(summarize(results, broken).detected));
  assert.ok(!failed.includes('G06-support-150.png'));
  assert.match(failed, /&lt;script&gt;crash/);
});
