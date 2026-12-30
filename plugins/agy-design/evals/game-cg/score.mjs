import { calibrationForms, calibrationReport } from './calibration.mjs';
import { readFileSync } from 'node:fs';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const suite = read('../game-cg-suite.json');
export const rubric = read('./anchors.json');
export const library = read('./library.json');
export const config = read('./profiles.json');

const check = (condition, message) => { if (!condition) throw new Error(message); };
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const round = n => n == null ? null : Math.round(n * 100) / 100;
const names = Object.keys(config.gates);
const human = new Set(['appeal', 'novel.3', 'novel.4']);
const silent = new Set(['audio', 'sound.1', 'sound.2']);
const excluded = (set, id, key) => set.has(id) || set.has(key);

// Both the quick review and the full rubric use the same per-brief evidence.
export function reviewChecks(task, supplied = {}) {
  const required = task.review.checks ?? {};
  check(supplied && typeof supplied === 'object' && !Array.isArray(supplied) &&
    Object.keys(supplied).every(key => Object.hasOwn(required, key)), 'Unknown check for ' + task.id);
  return Object.fromEntries(Object.entries(required).map(([key, label]) => {
    const item = Object.hasOwn(supplied, key) ? supplied[key] : { result: '?', evidence: '' };
    check(['+', '-', '?'].includes(item?.result) && typeof item.evidence === 'string',
      'Invalid check: ' + task.id + '.' + key);
    check(item.result === '?' || nonempty(item.evidence), 'Missing check evidence: ' + task.id + '.' + key);
    return [key, { label, result: item.result, evidence: item.evidence }];
  }));
}

export function checkedVerdict(verdict, checks) {
  const results = Object.values(checks).map(check => check.result);
  if (verdict === 'fail' || results.includes('-')) return 'fail';
  return verdict === 'unverified' || results.includes('?') ? 'unverified' : 'pass';
}

// '+' is a measured pass, '-' a reproduced failure, '?' a missing observation.
export function template(task) {
  const profile = config.profiles[task.id];
  const omit = new Set([...profile.omit, ...silent]);
  if (task.id !== 'C05') omit.add('iterate');
  const scores = {};
  for (const track of [...profile.tracks, 'agent']) {
    for (const d of rubric[track]) {
      const values = d.items.map((_, i) => excluded(omit, d.id, d.id + '.' + (i + 1)) ? 'na' : null);
      if (values.some(v => v !== 'na')) scores[d.id] = { values, evidence: '' };
    }
  }
  return {
    id: task.id, gates: Object.fromEntries(names.map(g => [g, '?'])), observation: '', scores,
    ...(task.review.checks ? { checks: reviewChecks(task) } : {}),
  };
}

export function blankReview() {
  return { version: config.version, run: '', cases: suite.cases.map(template) };
}

function scoreDimension(d, supplied, shape) {
  check(Array.isArray(supplied?.values) && supplied.values.length === d.items.length,
    'Expected four values for ' + d.id);
  const values = supplied.values;
  if (supplied.panel != null) {
    check(nonempty(supplied.panel), 'Provide a blind review record for ' + d.id);
  }
  const active = [];
  values.forEach((value, i) => {
    const key = d.id + '.' + (i + 1);
    if (shape.values[i] === 'na') {
      check(value === 'na', 'Not applicable: ' + key);
      return;
    }
    check(value === null || (Number.isInteger(value) && value >= 1 && value <= 5), 'Invalid score: ' + key);
    if (value !== null && excluded(human, d.id, key)) {
      check(nonempty(supplied.panel), 'Human evidence required: ' + key);
    }
    active.push(value);
  });
  const observed = active.filter(v => v !== null);
  check(!observed.length || nonempty(supplied.evidence), 'Missing evidence: ' + d.id);
  const score = mean(observed);
  return {
    id: d.id, title: d.title, level: d.level, values, evidence: supplied.evidence,
    panel: supplied.panel, score: round(score), observed: observed.length, possible: active.length,
  };
}

function scoreTrack(track, profile, row, shape, verdict) {
  const dimensions = [];
  let total = 0, observed = 0, points = 0;
  for (const d of rubric[track]) {
    if (!shape.scores[d.id]) continue;
    const metric = scoreDimension(d, row.scores[d.id] ?? shape.scores[d.id], shape.scores[d.id]);
    const weight = d.weight * (profile.focus.includes(d.id) ? 1.25 : 1);
    const unit = weight / d.items.length;
    total += unit * metric.possible;
    observed += unit * metric.observed;
    for (const v of metric.values) if (typeof v === 'number') points += unit * v;
    dimensions.push({ ...metric, weight });
  }
  const complete = total === observed;
  return {
    track, dimensions, coverage: round(observed / total),
    // Failure never turns into an eligible work score. Keep observed data for diagnosis.
    diagnosticMean: observed ? round(points / observed) : null,
    score: complete && (track === 'agent' || verdict === 'pass') ? round(points / total) : null,
    range: [1, 5].map(bound => round((points + (total - observed) * bound) / total)),
  };
}

function scoreCase(task, input) {
  const shape = template(task);
  const row = input ?? { ...shape, observation: 'No evidence supplied' };
  check(nonempty(row.observation), 'Missing gate evidence or blocker: ' + task.id);
  check(row.gates && Object.keys(row.gates).length === names.length &&
    names.every(k => ['+', '-', '?'].includes(row.gates[k])), 'Invalid gates: ' + task.id);
  check(row.scores && typeof row.scores === 'object' && !Array.isArray(row.scores),
    'Missing score map: ' + task.id);
  for (const [key, item] of Object.entries(row.scores)) {
    check(Object.hasOwn(shape.scores, key) && item != null, 'Invalid or inactive dimension: ' + key);
  }
  const flags = Object.values(row.gates);
  const checks = reviewChecks(task, row.checks);
  const gateVerdict = flags.includes('-') ? 'fail' : flags.includes('?') ? 'unverified' : 'pass';
  const verdict = checkedVerdict(gateVerdict, checks);
  const p = config.profiles[task.id];
  return {
    id: task.id, profile: p.title, gates: row.gates, checks, verdict, observation: row.observation,
    tracks: [...p.tracks, 'agent'].map(track => scoreTrack(track, p, row, shape, verdict)),
  };
}

function summarize(cases, track, dimension) {
  const rows = cases.flatMap(c => {
    const d = c.tracks.find(t => t.track === track)?.dimensions.find(x => x.id === dimension.id);
    return d ? [{ task: c.id, ...d }] : [];
  });
  const measured = rows.filter(r => r.observed);
  const items = dimension.items.map(({ name }, i) => {
    const active = rows.filter(r => r.values[i] !== 'na');
    const samples = active.map(r => r.values[i]).filter(v => v != null);
    return { name, mean: round(mean(samples)), n: samples.length, possible: active.length };
  });
  return {
    id: dimension.id, title: dimension.title, level: dimension.level,
    mean: round(mean(measured.map(r => mean(r.values.filter(Number.isInteger))))),
    n: measured.length, possible: rows.length, observed: rows.reduce((n, d) => n + d.observed, 0),
    applicable: rows.reduce((n, d) => n + d.possible, 0), items,
    low: measured.filter(r => r.score < 3).map(r => r.task),
  };
}

export function scoreReview(input) {
  check([1, config.version].includes(input?.version) && nonempty(input.run) && Array.isArray(input.cases),
    'Expected a versioned review with a run label and cases');
  const provided = new Map();
  for (const row of input.cases) {
    const task = suite.cases.find(t => t.id === row?.id);
    check(task && !provided.has(row.id), 'Unknown or duplicate task');
    if (input.version === 1) check(!task.review.checks,
      'Use a v2 review for ' + row.id);
    provided.set(row.id, row);
  }
  const cases = suite.cases.map(task => scoreCase(task, provided.get(task.id)));
  const totals = { pass: 0, fail: 0, unverified: 0 };
  for (const c of cases) totals[c.verdict]++;
  const dimensions = Object.fromEntries(Object.entries(rubric).map(([track, dims]) =>
    [track, dims.map(d => summarize(cases, track, d))]));
  return { version: config.version, inputVersion: input.version, suite: suite.suiteName, run: input.run, totals, dimensions, cases };
}

export function runRubric(args) {
  const [command, file] = args;
  if (args.length === 1 && command === '--pairs') return calibrationForms(config.pairs);
  if (args.length === 2 && command === '--calibrate') {
    return calibrationReport(config.pairs, JSON.parse(readFileSync(file, 'utf8')));
  }
  if (args.length === 1 && command === '--rubric') return { rubric, library, config };
  if (args.length === 1 && command === '--template') return blankReview();
  if (args.length === 2 && command === '--score') {
    const report = scoreReview(JSON.parse(readFileSync(file, 'utf8')));
    if (report.totals.fail || report.totals.unverified) process.exitCode = 1;
    return report;
  }
  throw new Error('Use --game-cg --rubric | --template | --score FILE | --html FILE | --pairs | --calibrate FILE');
}
