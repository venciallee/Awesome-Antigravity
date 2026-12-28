#!/usr/bin/env node
/** Offline review intake. Never infer design quality from successful rendering. */
import { readFileSync } from 'node:fs';
import { measureGait, measureWind } from './physics.mjs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const load = name => JSON.parse(readFileSync(new URL(name + '.json', import.meta.url), 'utf8'));
const candidates = load('candidate');
const rubric = load('rubrics');
const judge = load('judge');
const fixtures = load('pilot-fixtures');
const text = v => typeof v === 'string' && v.trim().length > 0;
const digest = v => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v);
const field = (object, path) => path.split('.').reduce((o, k) => o && Object.hasOwn(o, k) ? o[k] : undefined, object);

export function checkFixture(check, observed) {
  const [path, op, expected, tolerance] = check;
  const actual = field(observed, path);
  if (actual == null) return 'MISSING';
  switch (op) {
    case 'eq':
    case 'seqEq': return isDeepStrictEqual(actual, expected) ? 'PASS' : 'FAIL';
    case 'setEq':
      return Array.isArray(actual) && actual.length === expected.length &&
        new Set(actual).size === actual.length && expected.every(v => actual.includes(v)) ? 'PASS' : 'FAIL';
    case 'sameAs': {
      const reference = field(observed, expected);
      if (reference == null) return 'MISSING';
      return isDeepStrictEqual(actual, reference) ? 'PASS' : 'FAIL';
    }
    case 'approx': return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance ? 'PASS' : 'FAIL';
    case 'human':
      // A negative observation still requires review. Only an explicit,
      // trace-backed contradiction below can block a human judgement.
      return typeof expected === 'boolean' && typeof actual !== 'boolean' ? 'MISSING' : 'REVIEW';
    case 'review':
    case 'reviewAbove':
    case 'gtNoise':
    case 'ltNegativeNoise': return 'REVIEW';
    default: throw Error('Unknown comparison ' + op);
  }
}

export function assessCase(task, row) {
  const id = task.id;
  if (!row) return { id, status: 'NOT_RUN' };
  const result = { id, status: 'INCOMPLETE', missing: [], failed: [], review: [] };
  const { missing, failed, review } = result;
  if (row.suiteVersion !== candidates.version || row.caseId !== id) return { id, status: 'INVALID' };
  if (!text(row.runId) || !digest(row.buildId)) missing.push('run/build');
  const paths = new Set();
  const traces = new Set();
  for (const replay of row.replays ?? []) {
    if (replay.runId !== row.runId || replay.buildId !== row.buildId ||
        paths.has(replay.path) || traces.has(replay.traceDigest)) return { id, status: 'INVALID' };
    if (!digest(replay.traceDigest)) continue;
    paths.add(replay.path);
    traces.add(replay.traceDigest);
    if (replay.outcome === 'FAIL') failed.push(replay.path);
    else if (replay.outcome !== 'PASS') missing.push(replay.path);
  }
  for (const path of ['normal', 'interrupted', 'recovery']) if (!paths.has(path)) missing.push(path);
  if (task.level === 'R' && (!digest(row.worldTraceDigest) || !digest(row.controlTraceDigest) ||
      row.worldTraceDigest === row.controlTraceDigest)) missing.push('independent world and control traces');

  const observed = { ...row.observed };
  if (id === 'G03') {
    const wind = measureWind(row.windSamples, row.noiseFloor);
    if (wind) Object.assign(observed, wind);
    else missing.push('matched wind samples');
  }
  if (id === 'G20') {
    const gait = measureGait(row.walk, row.trot);
    if (gait) Object.assign(observed, gait);
    else missing.push('complete hoof contact cycles');
  }
  if (id === 'G28') {
    // The load counter can be correct while the payload still rides the boat.
    // Require an independent observation of both supports on the delivery run.
    const delivery = row.delivery;
    const trace = row.replays?.find(r => r.path === 'normal');
    if (!delivery || !digest(delivery.traceDigest) || delivery.traceDigest !== trace?.traceDigest ||
        delivery.bagId !== 'P' || delivery.carrierSeparated !== true) {
      missing.push('delivery after carrier separation');
    } else {
      for (const [key, expected] of [['onShore', true], ['onCarrier', false], ['transferContinuous', true]]) {
        if (typeof delivery[key] !== 'boolean') missing.push('delivery.' + key);
        else if (delivery[key] !== expected) failed.push('delivery.' + key);
        else review.push('delivery.' + key);
      }
    }
  }
  for (const check of fixtures.cases.find(item => item.id === id)?.checks ?? []) {
    const outcome = checkFixture(check, observed);
    if (outcome === 'MISSING') missing.push(check[0]);
    if (outcome === 'FAIL') failed.push(check[0]);
    if (outcome === 'REVIEW') review.push(check[0]);
  }
  for (const { id: key } of rubric.interactionGate.items) {
    const entries = (row.interactionChecks ?? []).filter(x => x.id === key);
    if (entries.length > 1) return { id, status: 'INVALID' };
    const entry = entries[0];
    if (entry?.status === 'NA' && text(entry.reason) && !['AC4','AC6'].includes(key)) continue;
    if (!entry || !Array.isArray(entry.evidenceIds) || !entry.evidenceIds.some(v => traces.has(v))) {
      missing.push(key);
    } else if (entry.status === 'FAIL') {
      if (entry.severity === 'minor') review.push(key);
      else failed.push(key);
    } else if (entry.status !== 'PASS') missing.push(key);
  }
  if (failed.length && !missing.includes('run/build') && traces.size) result.status = 'BLOCKED';
  else if (!missing.length) result.status = 'REVIEW_REQUIRED';
  return result;
}

export function intake(rows, pilot = false) {
  const tasks = candidates.cases.filter(task => !pilot || judge.pilot.includes(task.id));
  if (!Array.isArray(rows) || new Set(rows.map(r => r.caseId)).size !== rows.length ||
      rows.some(r => !tasks.some(task => task.id === r.caseId))) throw Error('Duplicate or unknown case ID');
  const results = tasks.map(task => assessCase(task, rows.find(r => r.caseId === task.id)));
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return { version: candidates.version, planned: tasks.length, counts, results };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const file = args.find(arg => arg !== '--pilot');
  const report = intake(file ? JSON.parse(readFileSync(file, 'utf8')) : [], args.includes('--pilot'));
  console.log(JSON.stringify(report, null, 2));
  if (report.counts.REVIEW_REQUIRED !== report.planned) process.exitCode = 1;
}
