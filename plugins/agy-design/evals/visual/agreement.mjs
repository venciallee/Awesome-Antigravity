import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { check, json, png, validate } from './core.mjs';

// Reconstruct judgments from the records, never trust a precomputed winner.
// Session hashes establish distinct local records, not independent people.
export function agreement(cases, folders, seenSessions = new Set()) {
  check(folders.length >= 2, 'Supply at least two review directories');
  const flow = !!cases[0]?.states;
  check(cases.length && cases.every((q) => !!q.states === flow), 'Separate still and flow panels');
  const dimensions = flow ? ['craft', 'task', 'continuity'] : ['craft', 'task'];
  const models = new Set(),
    pending = new Set();
  const runs = folders.map((folder) => {
    const reports = ['first', 'reverse'].map((pass) => json(join(folder, pass + '.json')));
    const model = reports[0].model;
    check(
      typeof model === 'string' &&
        /^[a-z0-9][a-z0-9._-]{0,79}$/.test(model) &&
        !models.has(model) &&
        reports[1].model === model,
      'Each directory needs a different model ID and both orders from that model',
    );
    models.add(model);
    const passes = reports.map((report, index) => {
      const pass = index ? 'reverse' : 'first';
      const rows = validate(cases, report, 'model');
      check(
        Array.isArray(report.sessions) && report.sessions.length === cases.length,
        'Missing review sessions',
      );
      return rows.map((row, i) => {
        const key = pass + '-' + (i + 1),
          detail = json(join(folder, key + '.json')),
          trial = cases[i];
        check(
          row.pair === report.rows[i].pair &&
            isDeepStrictEqual(detail.rows, [row]) &&
            detail.session === report.sessions[i] &&
            typeof detail.session === 'string' &&
            /^[a-f0-9]{64}$/.test(detail.session),
          'Changed or missing review record',
        );
        check(!pending.has(detail.session) && !seenSessions.has(detail.session), 'A session was reused');
        pending.add(detail.session);
        if (flow) {
          check(
            isDeepStrictEqual(trial.states, row.states) &&
              [...trial.hashes, 'tie', 'neither'].includes(row.continuity),
            'Changed states or missing continuity vote',
          );
        }
        const frames = row.order.map((id, j) => {
          const item = trial.pics[trial.hashes.indexOf(id)];
          return (item.frames ?? [item]).map((p, k) => {
            const name = '1-' + (j + 1) + (flow ? '-' + (k + 1) : '') + '.png';
            check(png(join(folder, key, name)).hash === p.hash, 'Changed reviewer image');
            return p.hash;
          });
        });
        check(!flow || isDeepStrictEqual(row.frameHashes, frames), 'Changed frame order');
        const side = (v) => (v === trial.hashes[0] ? 'a' : v === trial.hashes[1] ? 'b' : v);
        return {
          session: detail.session,
          order: row.order.map(side),
          choices: Object.fromEntries(dimensions.map((k) => [k, side(row[k])])),
          why: row.why,
        };
      });
    });
    return { model, passes };
  });
  const trials = cases.map((trial, i) => {
    const reviews = runs.map(({ model, passes }) => {
      const first = passes[0][i],
        reverse = passes[1][i];
      check(first.order[0] === reverse.order[1], 'Expected opposite orders');
      return { model, first, reverse };
    });
    const decisions = Object.fromEntries(
      dimensions.map((k) => {
        const values = reviews.map((r) => r.first.choices[k]);
        const unstable = reviews.some((r) => r.first.choices[k] !== r.reverse.choices[k]);
        return [
          k,
          unstable ? 'order-sensitive' : new Set(values).size === 1 ? values[0] : 'model-disagreement',
        ];
      }),
    );
    return { id: trial.id, group: trial.group, pair: trial.pair, decisions, reviews };
  });
  for (const s of pending) seenSessions.add(s);
  return { version: 1, actor: 'model', models: [...models], sessions: pending.size, trials };
}
