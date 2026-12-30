import { renderReport } from '../../evals/game-cg/report.mjs';
import { calibrationForms, calibrationReport } from '../../evals/game-cg/calibration.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { blankReview, config, library, rubric, scoreReview } from '../../evals/game-cg/score.mjs';

const suite = JSON.parse(readFileSync(new URL('../../evals/game-cg-suite.json', import.meta.url), 'utf8'));
const ids = suite.cases.map(t => t.id);
const draft = () => {
  const review = blankReview();
  review.run = 'unit';
  for (const row of review.cases) row.observation = 'No replay';
  return review;
};

test('all 120 items have distinct anchors, examples and resolvable reference cards', () => {
  const refs = new Set(library.map(r => r.id));
  assert.equal(library.length, refs.size);
  for (const r of library) {
    assert.equal(new URL(r.url).protocol, 'https:');
    assert.ok(r.title && r.focus && r.exercise);
  }
  const keys = new Set();
  for (const section of Object.values(rubric)) {
    assert.equal(section.length, 10);
    assert.equal(section.reduce((sum, d) => sum + d.weight, 0), 100);
    for (const d of section) {
      keys.add(d.id);
      assert.equal(d.items.length, 4);
      assert.ok(d.refs.length >= 2 && d.refs.every(id => refs.has(id)));
      const pair = config.pairs[d.id];
      assert.ok(pair.negative && pair.positive && pair.negative !== pair.positive);
      for (const item of d.items) {
        const anchors = [item.poor, item.adequate, item.excellent];
        assert.ok(item.name && anchors.every(v => v.trim()));
        assert.equal(new Set(anchors).size, 3);
      }
    }
  }
  assert.equal(keys.size, 30);
  assert.deepEqual(Object.keys(config.profiles), ids);
  assert.equal(Object.keys(config.principles).length, 12);
  for (const item of Object.values(config.principles)) {
    const [dim, idx] = item.split('.');
    assert.ok(rubric.cg.find(d => d.id === dim).items[Number(idx) - 1]);
  }
  for (const [id, p] of Object.entries(config.profiles)) {
    const dims = p.tracks.flatMap(track => rubric[track].map(d => d.id));
    assert.deepEqual(p.tracks, id[0] === 'X' ? ['game', 'cg'] : [id[0] === 'G' ? 'game' : 'cg']);
    assert.ok(p.focus.every(k => dims.includes(k) && !p.omit.includes(k)));
    assert.ok(p.omit.every(k => dims.includes(k.split('.')[0])));
    assert.ok(p.refs.every(k => refs.has(k)));
  }
});

test('diagnostic scores cannot compensate a failed gate or missing evidence', () => {
  const r = draft();
  const g = r.cases[0];
  g.gates = { entry: '+', action: '-', contract: '?', recovery: '+' };
  g.scores.feel = { values: [5, 4, null, 3], evidence: 'Input trace at frame 8' };
  r.cases = [g];
  const report = scoreReview(r);
  assert.deepEqual(report.totals, { pass: 0, fail: 1, unverified: 16 });
  const game = report.cases[0].tracks[0];
  assert.equal(game.diagnosticMean, 4);
  assert.equal(game.score, null);
  assert.ok(game.range[0] < game.range[1] && game.coverage < 1);
  assert.equal(game.dimensions.find(d => d.id === 'feel').weight, 18.75);
  assert.equal(report.dimensions.game.find(d => d.id === 'feel').n, 1);
  assert.equal(report.dimensions.game.find(d => d.id === 'audio').possible, 0);
  assert.equal(report.cases.at(-1).tracks.length, 3);
  assert.equal(report.dimensions.agent.find(d => d.id === 'iterate').possible, 1);
});

test('only complete independent judgments unlock scores, X tasks count once', () => {
  const r = draft();
  for (const c of r.cases) {
    for (const k of Object.keys(c.gates)) c.gates[k] = '+';
    for (const item of Object.values(c.checks ?? {})) {
      item.result = '+';
      item.evidence = 'Simulated paired observation';
    }
    for (const item of Object.values(c.scores)) {
      item.panel = 'Simulated unit-test votes';
      item.evidence = 'Simulated unit-test observation';
      item.values = item.values.map(v => v === 'na' ? v : 3);
    }
  }
  const result = scoreReview(r);
  assert.equal(result.totals.pass, 17);
  assert.ok(result.cases.every(c => c.tracks.every(t => t.coverage === 1 && t.score === 3)));
  r.cases[0].gates.entry = '-';
  const [game, agent] = scoreReview(r).cases[0].tracks;
  assert.equal(game.score, null);
  assert.equal(agent.score, 3);
});

test('invalid, ungrounded and misapplied ratings are rejected', () => {
  const r = draft();
  const g = r.cases[0];
  for (const bad of [-1, 0, 6, 2.5, '5', 'na']) {
    g.scores.loop.values[0] = bad;
    assert.throws(() => scoreReview(r), /Invalid score/);
  }
  g.scores.loop.values[0] = 3;
  assert.throws(() => scoreReview(r), /Missing evidence/);
  g.scores.loop.evidence = 'Recorded';
  g.scores.appeal.values[1] = 3;
  assert.throws(() => scoreReview(r), /Human evidence/);
  g.scores.appeal.values[1] = null;
  g.scores.audio = g.scores.loop;
  assert.throws(() => scoreReview(r), /inactive/);
  delete g.scores.audio;
  g.scores.level.values[3] = 1;
  assert.throws(() => scoreReview(r), /Not applicable/);
  assert.throws(() => scoreReview({ ...r, cases: [g, g] }), /duplicate/);
  assert.throws(() => scoreReview({ ...r, cases: [{ ...g, id: 'XX' }] }), /Unknown/);
});

test('calibration measures agreement and swapped-order stability separately', () => {
  const packet = calibrationForms(config.pairs, () => 0.4);
  const evaluate = () => calibrationReport(config.pairs, packet);
  assert.deepEqual(evaluate(), { total: 60, answered: 0, correct: 0, complete: 0, consistent: 0 });
  for (const row of packet.forms.flat()) row.choice = 'A';
  assert.deepEqual(evaluate(), { total: 60, answered: 60, correct: 30, complete: 30, consistent: 0 });
  for (const row of packet.forms.flat()) row.choice = packet.key[row.id].expected;
  assert.deepEqual(evaluate(), { total: 60, answered: 60, correct: 60, complete: 30, consistent: 30 });
  packet.forms[0][0].choice = 'tie';
  assert.equal(evaluate().consistent, 29);
  packet.forms[0][0].A = 'changed';
  assert.throws(evaluate, /Invalid/);
});

test('HTML report escapes review text and includes score detail and sources', () => {
  const input = draft();
  input.cases[0].observation = '<script>example</script>';
  const html = renderReport(input);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(html.match(/id="dim-/g).length, 30);
  assert.equal(html.match(/<article id="ref-/g).length, library.length);
  assert.ok(html.includes('17 未验证'));
});

test('v1 observations retain the original gates and never grant coverage of new exercises', () => {
  const old = draft();
  old.version = 1;
  assert.throws(() => scoreReview(old), /v2 review/);
  old.cases = old.cases.slice(0, 12);
  for (const c of old.cases) for (const key of Object.keys(c.gates)) c.gates[key] = '+';
  const result = scoreReview(old);
  assert.deepEqual(result.totals, { pass: 12, fail: 0, unverified: 5 });
  assert.equal(result.inputVersion, 1);
  assert.equal(result.version, 2);
  assert.match(renderReport(old), /导入了旧版记录/);
});

test('case-specific evidence gates the detailed score even with full rubric marks', () => {
  const input = draft();
  const row = input.cases.find(c => c.id === 'C06');
  const read = () => scoreReview(input).cases.find(c => c.id === row.id);
  for (const key of Object.keys(row.gates)) row.gates[key] = '+';
  for (const item of Object.values(row.scores)) {
    item.values = item.values.map(value => value === 'na' ? value : 5);
    item.evidence = 'Fixture';
  }
  assert.equal(read().verdict, 'unverified');
  assert.equal(read().tracks[0].score, null);
  for (const item of Object.values(row.checks)) {
    item.result = '+';
    item.evidence = '<script>mock</script>';
  }
  assert.equal(read().tracks[0].score, 5);
  assert.match(renderReport(input), /&lt;script&gt;mock/);
  row.checks.eyes.result = '-';
  assert.equal(read().verdict, 'fail');
  assert.equal(read().tracks[0].score, null);
  assert.equal(read().tracks[1].score, 5);
  row.checks.eyes.result = 'maybe';
  assert.throws(read, /Invalid check/);
  delete row.checks.eyes;
  assert.equal(read().verdict, 'unverified');
  row.checks.extra = {};
  assert.throws(read, /Unknown check/);
});
