import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runBoards } from './browser.mjs';
import { replays } from './replay.mjs';
import { frameReport } from './report.mjs';
import { config, rubric } from './score.mjs';

const plugin = fileURLToPath(new URL('../../', import.meta.url));
const suite = JSON.parse(readFileSync(new URL('../game-cg-suite.json', import.meta.url), 'utf8'));

// Independent runtime checks on slices of the pilot. No aesthetic or agent scores.
export const checks = {
  G01: ['loop.2', 'One-second warning, boundary, damage cap and retry'],
  G02: ['ui.2', 'Component actions, visible beam, undo and reset'],
  G03: ['systems.2', 'Energy cap, losing route and repaired route'],
  G04: ['systems.2', 'Double refund and repeated settlement'],
  G05: ['feel.2', 'Short and long key holds, checkpoint recovery'],
  C01: ['animation.1', 'Light and heavy lift timing, replay pose'],
  C02: ['story.3', 'Frame seeking, discovery order and collection'],
  C03: ['continuity.1', 'Unique parcel on both sides of the cuts'],
  C04: ['camera.4', 'Focus transfer before light activation'],
  C05: ['physics.4', 'Rod length, relighting, scene persistence and two views'],
  X01: ['feel.4', 'Turn before landing and override after landing'],
  X02: ['motion.4', 'Miss, contact frame and single count per hit'],
  G06: ['motion.1', 'Planted forefoot, heel roll, stop and reset'],
  G07: ['loop.2', 'Mirrored gaze before head turn, wrong choice and retry'],
  C06: ['story.2', 'Partial and full blink, cheek and lid differences across takes'],
  C07: ['light.2', 'Locked silhouettes, moving highlight, blocker and shadow'],
  X03: ['physics.3', 'Opposed grip, cancellation, failed reach and recovery'],
};

export function checkCoverage() {
  const ids = Object.keys(checks);
  assert.equal(ids.length, 17);
  for (const set of [suite.cases.map(t => t.id), Object.keys(config.profiles), Object.keys(replays)]) {
    assert.deepEqual(set.sort(), [...ids].sort(), 'Incomplete game/CG runtime coverage');
  }
  for (const [id, [metric]] of Object.entries(checks)) {
    const [name, n] = metric.split('.');
    const dims = config.profiles[id].tracks.flatMap(track => rubric[track]);
    assert.ok(dims.find(d => d.id === name)?.items[Number(n) - 1], 'Missing criterion ' + metric);
  }
  return ids;
}

const expectedErrors = {
  G02: 'Expected state 1 1 dark, got 3 2 lit',
  G04: 'Expected state 3 0 0 0, got 4 0 0 0',
  C01: 'Missing, duplicate or obscured: .empty',
  X02: 'Expected state 0, got 1',
  G06: 'Support slipped relative to seam',
  G07: 'Pupils did not lead toward exit',
  C06: 'Only the mouth changed',
  C07: 'Shadow did not oppose light',
  X03: 'Lift without opposed contact',
};

const faults = {
  G02: ({ board }) => { board.logicJs = board.logicJs.replace("onAction('undo'", "onAction('other'"); },
  G04: ({ board }) => { board.logicJs = board.logicJs.replace('stock += tray', 'stock += 1'); },
  C01: ({ board }) => { board.css += '\n.scene ag-sprite { opacity: 0 !important; }'; },
  X02: ({ board }) => { board.logicJs = board.logicJs.replace('armed && t >= 500', 'armed && t >= 480'); },
  G06: ({ board }) => { board.logicJs = board.logicJs.replace('118 + dx', '118 + dx + (t === 150 ? 9 : 0)'); },
  G07: ({ board }) => { board.logicJs = board.logicJs.replace('goal * Math.min(12, t / 20)', '0'); },
  C06: ({ board }) => { board.logicJs = board.logicJs.replace('guarded ? 1 : 8', '0'); },
  C07: ({ board }) => { board.logicJs = board.logicJs.replace('x - direction * 32', 'x - 32'); },
  X03: ({ board }) => { board.logicJs = board.logicJs.replace('(time - 600) / 800', '(time - 250) / 800'); },
};

export function summarize(results, controls, baseline) {
  const ids = checkCoverage();
  assert.deepEqual(results.map(r => r.id), ids);
  assert.deepEqual(controls.map(r => r.id), Object.keys(faults));
  if (baseline) assert.deepEqual(baseline.map(r => r.id), ids);
  const failures = results.filter(r => r.passed !== true);
  const detected = new Set(controls.filter(r => r.passed === false && r.error === expectedErrors[r.id]).map(r => r.id));
  const missed = controls.filter(r => !detected.has(r.id));
  const passed = !failures.length && !missed.length;
  const changes = results.filter(r => r.changes && Object.values(r.changes).some(delta => delta > 0));
  const header = [
    '### AGY Design · Games and CG',
    '',
    `Browser checks **${ids.length - failures.length}/${ids.length}** · injected defects detected **${controls.length - missed.length}/${controls.length}**`,
    '',
    'Fixed board replays through the preview compiler. No live model or audience scores.',
    'The last column shows the largest frame change against the base runtime. Visual differences need review.',
    '',
    '| Case | Criterion | Check | Result | Max pixel change |',
    '|---|---|---|---|---|',
  ];
  for (const r of results) {
    const [metric, label] = checks[r.id];
    const change = r.changes ? (100 * Math.max(...Object.values(r.changes))).toFixed(2) + '%' : '—';
    header.push(`| ${r.id} | ${metric} | ${label} | ${r.passed ? 'Pass' : 'FAIL'} | ${change} |`);
  }
  if (changes.length) header.push('', 'Frames changed for: ' + changes.map(r => r.id).join(', '));
  if (failures.length) header.push('', 'Failed checks: ' + failures.map(r => r.id).join(', '));
  if (!baseline) header.push('', 'No baseline supplied. Only current behavior was checked.');
  if (baseline?.some(r => !r.passed)) header.push('', 'Base replay unavailable for some cases. Inspect report.json.');
  if (missed.length) header.push('', 'Missed defects or unexpected control failures: ' + missed.map(r => r.id).join(', '));
  header.push('', 'Download the game-cg artifact and open frames.html for paired examples, or report.json for measurements.', '');
  return { passed, results, controls, baseline, detected: [...detected], markdown: header.join('\n') };
}

async function main() {
  const { values } = parseArgs({ options: {
    output: { type: 'string' }, base: { type: 'string' }, 'summary-md': { type: 'string' },
  } });
  assert.ok(values.output, 'Pass --output DIR');
  const output = resolve(values.output);
  mkdirSync(output, { recursive: true });
  const ids = checkCoverage();
  const folder = join(output, 'base');
  const baseline = values.base ? await runBoards(resolve(values.base), folder, ids) : undefined;
  const reference = baseline && { folder, ids: new Set(baseline.filter(r => r.passed).map(r => r.id)) };
  const results = await runBoards(plugin, join(output, 'current'), ids, { reference });
  const controls = await runBoards(plugin, join(output, 'controls'), Object.keys(faults), { mutations: faults });
  const { markdown, ...report } = summarize(results, controls, baseline);
  writeFileSync(join(output, 'report.json'), JSON.stringify({ suite: suite.suiteName, ...report }, null, 2));
  writeFileSync(join(output, 'summary.md'), markdown);
  writeFileSync(join(output, 'frames.html'), frameReport(results, controls, new Set(report.detected)));
  if (values['summary-md']) appendFileSync(values['summary-md'], markdown);
  console.log(markdown);
  for (const result of results.filter(r => !r.passed)) console.error(result.id, result.error);
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
