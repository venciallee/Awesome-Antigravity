import { check, json, digest, png } from './core.mjs';
import { dirname, resolve } from 'node:path';

const dimensions = ['craft', 'task', 'continuity', 'delivery', 'color', 'type', 'composition', 'reading'];
const hash = (x) => digest(JSON.stringify(x));
function selection(value, ids) {
  if (value === undefined || value === null) return null;
  if (value === 'tie' || value === 'neither') return value;
  check(
    Array.isArray(value) &&
      value.length &&
      new Set(value).size === value.length &&
      value.every((v) => ids.includes(v)),
    'Invalid selection. Use neither for explicit rejection.',
  );
  return [...value].sort();
}
function measure(h, m, r) {
  if (!h || !m) return { status: 'missing' };
  if (r && hash(m) !== hash(r)) return { status: 'unstable' };
  const appointed = Array.isArray(h) ? h : [],
    predicted = Array.isArray(m) ? m : [];
  const shared = predicted.filter((x) => appointed.includes(x));
  return {
    status: r ? 'reversed' : 'single',
    exact: hash(h) === hash(m),
    shared: shared.length,
    againstNeither: h === 'neither' && predicted.length > 0,
    extra: h === 'tie' ? [] : predicted.filter((x) => !appointed.includes(x)),
    missed: m === 'tie' ? [] : appointed.filter((x) => !predicted.includes(x)),
    human: h,
    model: m,
  };
}
function summary(rows) {
  const result = {};
  for (const k of dimensions) {
    const all = rows.map((r) => r.axes[k]).filter(Boolean);
    if (!all.length) continue;
    const n = all.filter((r) => r.exact !== undefined);
    result[k] = {
      planned: all.length,
      missing: all.filter((v) => v.status === 'missing').length,
      unstable: all.filter((v) => v.status === 'unstable').length,
      single: n.filter((v) => v.status === 'single').length,
      reversed: n.filter((v) => v.status === 'reversed').length,
      exact: n.filter((v) => v.exact).length,
      overlap: n.filter((v) => v.shared > 0).length,
      extraSelections: n.reduce((a, v) => a + v.extra.length, 0),
      missedSelections: n.reduce((a, v) => a + v.missed.length, 0),
      selectedAfterRejection: n.filter((v) => v.againstNeither).length,
    };
  }
  return result;
}
export function calibration({ model, role, trials, blind = false }, base) {
  check(
    ['user', 'designer'].includes(role) &&
      typeof model === 'string' &&
      model.trim() &&
      Array.isArray(trials) &&
      trials.length,
    'Keep one model version and one human reviewer role per comparison',
  );
  const seen = new Set(),
    sources = new Set();
  const rows = trials.map(({ id, group, options, human, first, reverse, states }) => {
    check(
      typeof id === 'string' &&
        id &&
        typeof group === 'string' &&
        group &&
        !seen.has(id) &&
        Array.isArray(options) &&
        options.length >= 2 &&
        options.length <= 12,
      'Invalid or duplicate task',
    );
    seen.add(id);
    check(
      Array.isArray(states) &&
        states.length &&
        new Set(states).size === states.length &&
        states.every((s) => typeof s === 'string' && s),
      'Expected ordered state labels',
    );
    const choices = options.map(({ id, frames }) => {
      check(
        typeof id === 'string' && id && Array.isArray(frames) && frames.length === states.length,
        'Match states',
      );
      const frameset = frames.map(({ file, sha256 }) => {
        const pic = png(resolve(base, file));
        check(sha256 === pic.hash, 'Changed calibration frame');
        return [pic.hash, pic.w, pic.h];
      });
      const key = hash(frameset);
      check(!sources.has(key), 'Repeated design sequence');
      sources.add(key);
      return { id, frameset };
    });
    const ids = choices.map((c) => c.id);
    check(
      new Set(ids).size === ids.length &&
        choices.every((c) =>
          c.frameset.every(
            (f, i) => f[1] === choices[0].frameset[i][1] && f[2] === choices[0].frameset[i][2],
          ),
        ),
      'Mismatched presentation',
    );
    const order = (v) => Array.isArray(v) && v.length === ids.length && ids.every((k) => v.includes(k));
    check(
      order(first.order) &&
        (!reverse || (order(reverse.order) && first.order.every((x, i) => x === reverse.order.at(-1 - i)))),
      'Missing or invalid order',
    );
    const axes = {};
    for (const k of dimensions) {
      if (![human, first.votes, reverse?.votes].some((v) => v && Object.hasOwn(v, k))) continue;
      const h = selection(human[k], ids),
        a = selection(first.votes[k], ids),
        b = selection(reverse?.votes[k], ids);
      axes[k] = reverse && !b ? { status: 'missing' } : measure(h, a, b);
    }
    check(Object.keys(axes).length, 'No known dimensions');
    return { id, group, frameSet: hash([states, choices]), axes, firstOrder: first.order };
  });
  const positions = {};
  for (const r of rows)
    for (const [k, v] of Object.entries(r.axes)) {
      if (!Array.isArray(v.model)) continue;
      const counts = ((positions[k] ??= {})[r.firstOrder.length] ??= r.firstOrder.map(() => 0));
      for (const id of v.model) counts[r.firstOrder.indexOf(id)]++;
    }
  return {
    model,
    role,
    blind: blind === true,
    positions,
    overall: summary(rows),
    groups: Object.fromEntries(
      [...new Set(rows.map((r) => r.group))].map((g) => [g, summary(rows.filter((r) => r.group === g))]),
    ),
    rows,
    scope:
      'Retrospective selection agreement per task. Single passes do not establish order stability. No preference profile or design approval.',
  };
}
export function calibrate(file) {
  return calibration(json(file), dirname(file));
}
