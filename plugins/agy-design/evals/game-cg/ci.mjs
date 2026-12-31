import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runBoards } from './browser.mjs';
import { replays } from './replay.mjs';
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
  G06: ['motion.1', 'Paw position relative to ground during stance and swing'],
  G07: ['ui.3', 'Gaze before turn, wrong door and recovery'],
  C01: ['animation.1', 'Light and heavy lift timing, replay pose'],
  C02: ['story.3', 'Frame seeking, discovery order and collection'],
  C03: ['continuity.1', 'Unique parcel on both sides of the cuts'],
  C04: ['camera.4', 'Focus transfer before light activation'],
  C05: ['physics.4', 'Rod length, relighting, scene persistence and two views'],
  C06: ['animation.1', 'Brow leads shoulder motion and release'],
  C07: ['light.2', 'Reflected cup, fixed key, flag and changed light'],
  C08: ['physics.4', 'Snell angles, transmission and total internal reflection'],
  C09: ['model.4', 'Independent changes to geometry and sampling'],
  X01: ['feel.4', 'Turn before landing and override after landing'],
  X02: ['motion.4', 'Miss, contact frame and single count per hit'],
  X03: ['physics.3', 'Cancel before and after grasp, reacquire once'],
};

export function checkCoverage() {
  const ids = Object.keys(checks);
  assert.equal(ids.length, 19);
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
  G06: 'Planted paw slid',
  G07: 'Gaze did not lead',
  C06: 'Reaction order changed',
  C07: 'Reflection did not follow cup',
  C08: 'Expected state TIR, got 28.13',
  C09: 'Sampling did not change edge coverage',
  X03: 'Lost grip',
};

const faults = {
  G02: ({ board }) => { board.logicJs = board.logicJs.replace("onAction('undo'", "onAction('other'"); },
  G04: ({ board }) => { board.logicJs = board.logicJs.replace('stock += tray', 'stock += 1'); },
  C01: ({ board }) => { board.css += '\n.scene ag-sprite { opacity: 0 !important; }'; },
  X02: ({ board }) => { board.logicJs = board.logicJs.replace('armed && t >= 500', 'armed && t >= 480'); },
  G06: ({ board }) => { board.logicJs = board.logicJs.replace('94 + swing', '94 + travel + swing'); },
  G07: ({ board }) => { board.logicJs = board.logicJs.replace('t - 400', 't - 40'); },
  C06: ({ board }) => { board.logicJs = board.logicJs.replace('t - 260', 't - 20'); },
  C07: ({ board }) => { board.logicJs = board.logicJs.replace('b = (x-cup)', 'b = (x+2)').replace('(x-cup)**2','(x+2)**2'); },
  C08: ({ board }) => { board.logicJs = board.logicJs.replace('ray(45,1.5,1)', 'ray(45,1,1.5)'); },
  C09: ({ board }) => { board.logicJs = board.logicJs.replace('scale===1?4:1', 'scale===1?1:1'); },
  X03: ({ board }) => { board.logicJs = board.logicJs.replace('110-lift', '110-lift/2'); },
};

export function summarize(results, controls, baseline) {
  const ids = checkCoverage();
  assert.deepEqual(results.map(r => r.id), ids);
  assert.deepEqual(controls.map(r => r.id), Object.keys(faults));
  if (baseline) assert.deepEqual(baseline.map(r => r.id), ids);
  const failures = results.filter(r => !r.passed);
  const missed = controls.filter(r => r.passed || r.error !== expectedErrors[r.id]);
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
  header.push('', 'Download the game-cg artifact for frame pairs, errors and per-frame pixel changes.', '');
  return { passed, results, controls, baseline, markdown: header.join('\n') };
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
