import { renderReport } from './game-cg/report.mjs';
import { runRubric } from './game-cg/score.mjs';
// Keep the generation brief separate from the reviewer-only exercises.
import { readFileSync } from 'node:fs';

const suite = JSON.parse(readFileSync(new URL('./game-cg-suite.json', import.meta.url), 'utf8'));

function getTask(id) {
  const task = suite.cases.find(item => item.id === id);
  if (!task) throw new Error('Unknown game/CG task: ' + id);
  return task;
}

export function gameCgPrompt(id, followUp = false, designer = false) {
  const task = getTask(id);
  if (followUp) {
    if (!task.followUp) throw new Error('No follow-up for ' + id);
    return task.followUp;
  }
  const mode = task.modality === 'game-animation' ? 'transition' : task.modality;
  const instruction = designer ? suite.instruction.replace(/^\/design /, '/design-cg ' + mode + ' ') : suite.instruction;
  return instruction + ' ' + task.style + '。' + task.prompt;
}

export function gameCgReport(rows) {
  if (!Array.isArray(rows)) throw new Error('Expected an array of reviews');
  const reviewed = new Map();
  for (const row of rows) {
    if (!row?.id || reviewed.has(row.id)) throw new Error('Missing or duplicate review ID');
    getTask(row.id);
    if (!['pass', 'fail', 'unverified'].includes(row.verdict) ||
        typeof row.evidence !== 'string' || !row.evidence.trim()) {
      throw new Error('Expected a verdict and evidence or blocker for ' + row.id);
    }
    reviewed.set(row.id, row);
  }
  const totals = { pass: 0, fail: 0, unverified: 0 };
  const byModality = {};
  const cases = suite.cases.map(({ id, modality, category }) => {
    const { verdict, evidence } = reviewed.get(id) ?? { verdict: 'unverified', evidence: 'No review' };
    const counts = byModality[modality] ??= { pass: 0, fail: 0, unverified: 0 };
    counts[verdict]++;
    totals[verdict]++;
    return { id, modality, category, verdict, evidence };
  });
  return { suiteName: suite.suiteName, totals, byModality, cases };
}

export function runGameCg(args) {
  if (args.length === 1) {
    console.log(JSON.stringify(suite.cases.map(({ id, modality, category }) => ({ id, modality, category })), null, 2));
    return;
  }
  if (args.length === 3 && ['--prompt', '--designer-prompt', '--follow-up'].includes(args[1])) {
    console.log(gameCgPrompt(args[2], args[1] === '--follow-up', args[1] === '--designer-prompt'));
    return;
  }
  if (args.length === 3 && args[1] === '--reviews') {
    const report = gameCgReport(JSON.parse(readFileSync(args[2], 'utf8')));
    console.log(JSON.stringify(report, null, 2));
    if (report.totals.fail || report.totals.unverified) process.exitCode = 1;
    return;
  }
  if (args.length === 3 && args[1] === '--html') {
    console.log(renderReport(JSON.parse(readFileSync(args[2], 'utf8'))));
    return;
  }
  console.log(JSON.stringify(runRubric(args.slice(1)), null, 2));
}
