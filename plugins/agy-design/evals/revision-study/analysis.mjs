import { check } from '../visual/core.mjs';
export const arms = ['A', 'B', 'C', 'D'];
export const dimensions = ['craft', 'task', 'delivery', 'color', 'type'];
const labels = ['before', 'after', 'tie', 'neither'];
export function assess(row, ballots = []) {
  check(['missing', 'keep', 'timeout', 'compared'].includes(row.status), 'Unknown status');
  const people = new Set();
  for (const vote of ballots) {
    check(
      vote.person && !people.has(vote.person) && dimensions.every((k) => labels.includes(vote[k])),
      'Duplicate or invalid ballot',
    );
    people.add(vote.person);
  }
  const counts = Object.fromEntries(
    dimensions.map((k) => [
      k,
      Object.fromEntries(labels.map((l) => [l, ballots.filter((v) => v[k] === l).length])),
    ]),
  );
  const { delivery, task } = counts,
    n = people.size;
  const status = row.regressions?.length
    ? 'regression'
    : row.status !== 'compared'
      ? row.status
      : !row.resolved
        ? 'unresolved'
        : n < 3
          ? 'missing-votes'
          : task.before > task.after || task.neither > n / 2
            ? 'task-loss'
            : delivery.after > n / 2
              ? 'success'
              : delivery.before > n / 2
                ? 'rejected'
                : 'no-majority';
  return {
    status,
    success: status === 'success',
    counts,
    n,
    eligible:
      status === 'success' && row.rechecked === true && row.independent === true && row.clear === true,
  };
}
export function swapped(first, second) {
  return Object.fromEntries(
    dimensions.map((k) => {
      const a = first[k],
        b = second[k];
      check(
        [a, b].every((v) => ['left', 'right', 'tie', 'neither'].includes(v)),
        'Missing order',
      );
      return [k, { left: 'right', right: 'left', tie: 'tie', neither: 'neither' }[a] === b ? a : 'unstable'];
    }),
  );
}
function rates(rows) {
  const counts = {};
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const n = rows.length;
  const reading = {};
  for (const side of ['before', 'after']) {
    const samples = rows.flatMap((r) => r.reading ?? []).filter((v) => v.side === side);
    reading[side] = {
      n: samples.length,
      accuracy: samples.length ? samples.filter((v) => v.correct).length / samples.length : null,
      meanMs: samples.length ? samples.reduce((s, v) => s + v.ms, 0) / samples.length : null,
    };
  }
  return {
    planned: n,
    counts,
    reading,
    successes: counts.success ?? 0,
    rate: n ? (counts.success ?? 0) / n : null,
    reviewMs: rows.reduce((s, r) => s + (r.reviewMs ?? 0), 0),
    elapsedMs: rows.reduce((s, r) => s + (r.elapsedMs ?? 0), 0),
  };
}
function interval(values) {
  if (values.length < 2) return null;
  let state = 719;
  const draw = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  const draws = Array.from({ length: 10000 }, () => {
    const sample = values.flatMap(() => values[Math.floor(draw() * values.length)]);
    return sample.reduce((s, x) => s + x, 0) / sample.length;
  }).sort((a, b) => a - b);
  return [draws[249], draws[9749]];
}
export function summarize(tasks, rows, mode, config) {
  const active = tasks.filter((t) => t.needsRevision),
    controls = tasks.filter((t) => !t.needsRevision);
  const get = (t, a) => rows[t.id]?.[a] ?? { status: 'missing', success: false };
  const byArm = Object.fromEntries(
    arms.map((a) => {
      const control = controls.map((t) => get(t, a));
      const modified = control.filter((x) => x.changed === true).length;
      const unknown = control.filter((x) => typeof x.changed !== 'boolean').length;
      return [
        a,
        {
          ...rates(active.map((t) => get(t, a))),
          controls: {
            planned: control.length,
            modified,
            unknown,
            rate: control.length && !unknown ? modified / control.length : null,
          },
        },
      ];
    }),
  );
  const deltas = {};
  for (const [a, b] of ['DA', 'BA', 'CA', 'DB', 'DC']) {
    const diff = (t) => Number(get(t, a).success) - Number(get(t, b).success);
    const delta = (list) => (list.length ? list.reduce((s, t) => s + diff(t), 0) / list.length : null);
    const perFamily = {};
    for (const f of new Set(active.map((t) => t.family))) {
      const group = active.filter((t) => t.family === f);
      perFamily[f] = { n: group.length, delta: delta(group) };
      if (mode === 'confirmation') {
        const clusters = new Map();
        for (const t of group) {
          if (!clusters.has(t.template)) clusters.set(t.template, []);
          clusters.get(t.template).push(diff(t));
        }
        const ci = interval([...clusters.values()]);
        perFamily[f].ci95 = ci;
        perFamily[f].clusters = clusters.size;
        perFamily[f].direction = !ci
          ? 'insufficient'
          : ci[0] > 0 && ci[0] >= config.minGain
            ? 'gain'
            : ci[1] < -config.harm
              ? 'harm'
              : 'inconclusive';
      }
    }
    deltas[a + '-' + b] = { n: active.length, delta: delta(active), perFamily };
  }
  return {
    mode,
    byArm,
    deltas,
    margins: mode === 'confirmation' ? { minGain: config.minGain, harm: config.harm } : undefined,
    scope: 'Planned tasks. Descriptive only. Missing evidence is a non-success. No auto-promotion.',
  };
}
