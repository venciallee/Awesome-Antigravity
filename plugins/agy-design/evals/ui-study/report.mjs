import { check } from '../visual/core.mjs';
import { endpoints } from './review.mjs';

const groupBy = (rows, field) =>
  [...new Set(rows.map((r) => r[field]))].map((k) => [k, rows.filter((r) => r[field] === k)]);
const count = (rows, field) =>
  Object.fromEntries(groupBy(rows, field).map(([k, group]) => [k, group.length]));
const median = (values) => {
  const a = values.filter(Number.isFinite).sort((a, b) => a - b);
  const mid = Math.floor(a.length / 2);
  return a.length ? (a[mid] + a[a.length - 1 - mid]) / 2 : null;
};

// Conditional on decisive tasks only. Each task contributes at most one sign.
export function signTest(a, b) {
  const n = a + b;
  if (!n) return null;
  let term = 2 ** -n,
    total = term;
  for (let k = 1; k <= Math.min(a, b); k++) {
    term *= (n - k + 1) / k;
    total += term;
  }
  return Math.min(1, 2 * total);
}

export function majority(values, planned) {
  check(values.length <= planned, 'Extra repeats');
  for (const key of ['candidate', 'baseline', 'tie', 'neither']) {
    if (values.filter((v) => v === key).length > planned / 2) return key;
  }
  return values.length < planned || values.includes('unknown') ? 'unknown' : 'split';
}

function summarizeDecisions(tasks, decisions, planned) {
  const byTask = tasks.map(({ id, group }) => {
    const votes = decisions.filter((d) => d.task === id);
    const outcomes = Object.fromEntries(
      endpoints.map((k) => [
        k,
        majority(
          votes.map((r) => r.outcomes[k]),
          planned,
        ),
      ]),
    );
    return { id, group, reviewed: votes.length, outcomes };
  });
  const dimensions = Object.fromEntries(
    endpoints.map((k) => {
      const totals = count(
        byTask.map((t) => t.outcomes),
        k,
      );
      const baseline = totals.baseline || 0,
        candidate = totals.candidate || 0;
      const agrees = decisions.filter((d) => !['unknown', 'split'].includes(d.outcomes[k])).length;
      const positions = decisions.flatMap((d) =>
        d.review.map((r, i) => {
          if (!['baseline', 'candidate'].includes(r.data[k])) return 'other';
          return r.data[k] === ['baseline', 'candidate'][d.firstSide ^ i] ? 'left' : 'right';
        }),
      );
      return [
        k,
        {
          totals,
          pairedVotes: count(
            decisions.map((r) => r.outcomes),
            k,
          ),
          agrees,
          positions: count(
            positions.map((side) => ({ side })),
            'side',
          ),
          decisive: baseline + candidate,
          ...(k === 'task' || k === 'craft' ? { twoSidedP: signTest(baseline, candidate) } : {}),
        },
      ];
    }),
  );
  const groups = Object.fromEntries(
    groupBy(byTask, 'group').map(([key, group]) => [
      key,
      {
        tasks: group.length,
        craft: count(
          group.map((t) => t.outcomes),
          'craft',
        ),
        task: count(
          group.map((t) => t.outcomes),
          'task',
        ),
      },
    ]),
  );
  return { byTask, groups, dimensions };
}

export function report(plan, rows, panels) {
  const seen = new Set(),
    sessions = new Set(),
    comparisons = [],
    controls = [];
  for (const panel of panels) {
    const id = panel.round + '-' + panel.within;
    check(!seen.has(id), 'Duplicate panel');
    seen.add(id);
    for (const { reviewer } of panel.reviewers) {
      check(!sessions.has(reviewer), 'Repeated session ID');
      sessions.add(reviewer);
    }
    if (panel.within === null) comparisons.push(...panel.decisions);
    else
      controls.push({
        side: panel.within,
        round: panel.round,
        pairs: panel.decisions.length,
        votes: Object.fromEntries(
          endpoints.map((k) => [
            k,
            count(
              panel.decisions.map((d) => d.outcomes),
              k,
            ),
          ]),
        ),
      });
  }
  const n = plan.tasks.length * plan.repetitions;
  const arms = plan.versions.map((version, i) => {
    const arm = rows.filter((r) => r.side === i);
    check(arm.length === n, 'Missing inventory rows');
    const attempts = arm.filter((r) => r.attempt);
    const replayed = arm.filter((r) => r.status === 'replayed');
    const manual = comparisons.map((c) => ({ vote: c.manual[i] }));
    const tokenCounts = attempts.map((r) => r.attempt.usage?.total_tokens).filter(Number.isFinite);
    const perTask = groupBy(arm, 'task').map(([task, jobs]) => ({
      task,
      passed: jobs.filter((j) => j.pass).length,
      replayed: jobs.filter((j) => j.status === 'replayed').length,
    }));
    return {
      version,
      planned: n,
      attempted: attempts.length,
      status: count(arm, 'status'),
      replayed: replayed.length,
      passed: replayed.filter((r) => r.pass).length,
      manual: count(manual, 'vote'),
      checks: count(
        replayed.flatMap((r) =>
          [...new Set(r.errors.map((e) => e.split('/')[0]))].map((check) => ({ check })),
        ),
        'check',
      ),
      completeTasks: perTask.filter((t) => t.replayed === plan.repetitions).length,
      alwaysPassed: perTask.filter((t) => t.passed === plan.repetitions).length,
      duplicates: arm.filter((r) => r.duplicateOf).length,
      medianSeconds: median(attempts.map((r) => r.attempt.seconds)),
      tokensReported: tokenCounts.length,
      medianTokens: median(tokenCounts),
      totalTokens: tokenCounts.reduce((a, b) => a + b, 0),
      perTask,
    };
  });
  const review = summarizeDecisions(plan.tasks, comparisons, plan.repetitions);
  const missing = n - comparisons.length;
  return {
    lock: plan.lock,
    stage: plan.stage,
    model: plan.model,
    arms,
    coverage: {
      planned: n,
      reviewed: comparisons.length,
      missing,
      complete:
        !missing &&
        arms.every((a) => a.duplicates === 0) &&
        comparisons.every(
          (d) => !d.manual.includes('?') && !endpoints.some((k) => d.outcomes[k] === 'unknown'),
        ),
    },
    ...review,
    controls,
    panels: panels.map(({ decisions, ...meta }) => meta),
  };
}
