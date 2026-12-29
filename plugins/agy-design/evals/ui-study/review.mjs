import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ballot, check, digest, json, save } from '../visual/core.mjs';
import { hash, standard } from './plan.mjs';
import { frames, inventory, local } from './evidence.mjs';

export const dimensions = Object.keys(standard.dimensions);
export const endpoints = [...standard.outcomes, ...dimensions];
const votes = ['baseline', 'candidate', 'tie', 'neither', 'unknown'];

// Compare the same repetition, never the best render. Within-arm comparisons
// between the first two repeats measure natural variation separately.
export function pairs(plan, rows, round, within = null) {
  check(Number.isInteger(round) && round >= 1 && round <= plan.repetitions, 'Bad repetition');
  check(within === null || ([0, 1].includes(within) && round < plan.repetitions), 'Bad control');
  const byId = new Map(rows.map((r) => [r.id, r]));
  return plan.jobs
    .filter((j) => j.round === round && j.side === 0)
    .map((j) => {
      const task = plan.tasks.find((t) => t.id === j.task);
      const entries =
        within === null
          ? [byId.get(j.id), byId.get(task.id + '-' + round + '-1')]
          : [round, round + 1].map((n) => byId.get(task.id + '-' + n + '-' + within));
      const id = task.id + '-' + round + (within === null ? '' : '-control-' + within);
      if (!entries.every((e) => e?.status === 'replayed')) return { id, task, reason: 'unpaired' };
      if (entries[0].build === entries[1].build) return { id, task, reason: 'duplicate' };
      const brief = [task.brief, task.question, task.manual].join(' ');
      return { id, task, brief, entries, pair: hash([plan.lock, id, brief, ...entries.map((r) => r.stamp)]) };
    });
}

function observations(record) {
  const { samples, middleMs } = record;
  const button = (s) => (s ? s.buttons[1] : null);
  return {
    middleMs,
    rest: button(samples.start),
    hover: button(samples.hover),
    held: button(samples.held),
    changed: button(samples.changed),
    keyboard: button(samples.keyboard),
    reducedRunning: samples.reduced.running,
    reverseStarted: samples.reversing.text,
    reverseEnded: samples.reversed.text,
  };
}

// Keep evidence and mapping separate. Neither ballot contains arm names,
// original filenames, commands, timings of generation or detector results.
export function panel(plan, root, out, round, within = null) {
  const trials = pairs(plan, inventory(plan, root), round, within);
  const decks = ballot(
    trials.filter((t) => !t.reason).map((t) => ({ pair: t.pair, task: t.brief, pics: t.entries })),
  );
  check(decks.length, 'No distinct pairs to judge');
  mkdirSync(out, { mode: 0o700 });
  save(join(out, 'index.json'), {
    lock: plan.lock,
    round,
    within,
    skipped: trials.filter((t) => t.reason).map((t) => [t.id, t.reason]),
  });
  for (const pass of ['first', 'reverse']) {
    const dir = join(out, pass);
    mkdirSync(dir, { mode: 0o700 });
    const rows = decks.map(({ pair, task, images }, index) => {
      const shown = pass === 'first' ? images : [...images].reverse();
      const order = shown.map((entry, j) => {
        const prefix = join(dir, index + 1 + '-' + (j + 1));
        for (const frame of frames) {
          const data = readFileSync(local(join(root, entry.id, frame + '.png')));
          check(digest(data) === entry.record.frames[frame], 'Frame changed');
          save(prefix + '-' + frame + '.png', data);
        }
        save(prefix + '.json', observations(entry.record));
        return entry.stamp;
      });
      return { pair, brief: task, order, craft: null, task: null, axes: null, manual: null, why: '' };
    });
    save(join(dir, 'ballot.json'), { version: 1, actor: 'model', reviewer: null, rows });
    save(join(dir, 'standard.json'), standard);
  }
}

function interpret(trial, row) {
  const stamps = trial.entries.map((e) => e.stamp);
  check(
    row.pair === trial.pair &&
      row.brief === trial.brief &&
      Array.isArray(row.order) &&
      row.order.length === 2 &&
      stamps.every((s) => row.order.includes(s)),
    'Changed trial',
  );
  check(typeof row.why === 'string' && row.why.trim() && row.why.length <= 2000, 'Give visible evidence');
  check(
    typeof row.axes === 'string' && row.axes.length === dimensions.length && /^[LRTN?]+$/.test(row.axes),
    'Invalid diagnostic vote',
  );
  check(typeof row.manual === 'string' && /^[PF?]{2}$/.test(row.manual), 'Missing manual check');
  function side(x) {
    if (x === stamps[0] || x === stamps[1]) return votes[stamps.indexOf(x)];
    check(votes.slice(2).includes(x), 'Vote must identify a shown artifact or an explicit non-win');
    return x;
  }
  const data = { craft: side(row.craft), task: side(row.task) };
  for (const [i, d] of dimensions.entries())
    data[d] = side({ L: row.order[0], R: row.order[1], T: 'tie', N: 'neither', '?': 'unknown' }[row.axes[i]]);
  return { data, manual: stamps.map((h) => row.manual[row.order.indexOf(h)]), why: row.why };
}

export function compare(trials, first, second) {
  const eligible = trials.filter((t) => !t.reason);
  for (const review of [first, second]) {
    check(
      review.version === 1 &&
        ['model', 'human'].includes(review.actor) &&
        typeof review.reviewer === 'string' &&
        review.reviewer.trim() &&
        Array.isArray(review.rows) &&
        review.rows.length === eligible.length,
      'Incomplete ballot',
    );
  }
  check(first.reviewer !== second.reviewer, 'Use distinct review sessions');
  return eligible.map((t, i) => {
    const left = first.rows[i],
      right = second.rows[i];
    const a = interpret(t, left),
      b = interpret(t, right);
    check(left.order[0] === right.order[1], 'Order must be reversed');
    const outcomes = {};
    for (const d of endpoints)
      outcomes[d] = [a.data[d], b.data[d]].includes('unknown')
        ? 'unknown'
        : a.data[d] === b.data[d]
          ? a.data[d]
          : 'split';
    return {
      id: t.id,
      group: t.task.group,
      task: t.task.id,
      outcomes,
      review: [a, b],
      manual: a.manual.map((m, j) => (m === b.manual[j] ? m : '?')),
      firstSide: left.order[0] === t.entries[0].stamp ? 0 : 1,
    };
  });
}

export function readPanel(plan, rows, out) {
  const { lock, round, within } = json(local(join(out, 'index.json')));
  check(lock === plan.lock, 'Different experiment');
  const trials = pairs(plan, rows, round, within);
  const available = trials.filter((t) => !t.reason);
  const reports = ['first', 'reverse'].map((pass) => {
    const folder = local(join(out, pass), true);
    const source = json(local(join(folder, 'ballot.json')));
    const report = json(local(join(folder, 'review.json')));
    check(hash(json(local(join(folder, 'standard.json')))) === hash(standard), 'Changed standard');
    check(source.rows.length === available.length, 'Panel coverage changed');
    for (const [i, t] of available.entries()) {
      const order = source.rows[i].order;
      check(hash(order) === hash(report.rows[i]?.order), 'Presentation order changed');
      for (const [j, stamp] of order.entries()) {
        const entry = t.entries.find((e) => e.stamp === stamp);
        const prefix = join(folder, i + 1 + '-' + (j + 1));
        check(
          entry && hash(json(local(prefix + '.json'))) === hash(observations(entry.record)),
          'Changed observations',
        );
        for (const frame of frames)
          check(
            digest(readFileSync(local(prefix + '-' + frame + '.png'))) === entry.record.frames[frame],
            'Changed picture',
          );
      }
    }
    return report;
  });
  return {
    round,
    within,
    reviewers: reports.map((r) => ({ actor: r.actor, reviewer: r.reviewer })),
    decisions: compare(trials, ...reports),
    skipped: trials.filter((t) => t.reason).map((t) => [t.id, t.reason]),
  };
}
