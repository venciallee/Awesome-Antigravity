import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { json, save, png, check } from '../visual/core.mjs';
import { revisionEvidence } from '../visual/revision.mjs';
import { hash, baseline } from './baseline.mjs';
import { fixtures } from './fixtures.mjs';
import { capture, pair } from './replay.mjs';
import { apply, execute, freeze, packet } from './protocol.mjs';
import { assess, arms, summarize, swapped } from './analysis.mjs';
import { votes, issue, receive } from './ballot.mjs';

export function study(dir) {
  const plan = json(join(dir, 'lock.json'));
  const baseline = json(join(dir, 'baseline.json'));
  const { tasks, mode } = json(join(dir, 'tasks.json'));
  const fingerprint = json(join(dir, 'started.json')).fingerprint;
  check(
    hash(plan) === fingerprint &&
      plan.baseline === hash(baseline) &&
      baseline.inputs === hash(tasks) &&
      mode === plan.mode,
    'Changed experiment',
  );
  return { tasks, mode, plan, baseline, dir, fingerprint };
}
function loadImages(root, items) {
  return items.map((f) => {
    const pic = png(join(root, f.file ?? f.name));
    check(pic.hash === (f.sha256 ?? f.hash), 'Changed evidence');
    return pic;
  });
}
export function inspect(s, t, arm) {
  check(arms.includes(arm), 'Unknown arm');
  const base = join(s.dir, t.id),
    out = join(base, arm);
  const file = join(out, 'result.json');
  if (!existsSync(file)) return { status: 'missing' };
  const { changed, elapsedMs, reviewMs, status, reason, fingerprint, edges } = json(file);
  const row = { changed, elapsedMs, reviewMs, status, reason };
  if (status !== 'compared') return row;
  check(changed === true, 'Comparison missing edit receipt');
  const note = json(join(base, 'reviews.json'))['AC'.includes(arm) ? 'plain' : 'examples'];
  const attempt = json(join(out, 'attempt.json'));
  check(
    attempt.fingerprint === s.fingerprint &&
      attempt.input === hash(packet(t, note, arm, s.plan.config.editor)),
    'Changed editing conditions',
  );
  const before = json(join(base, 'edges.json')),
    after = json(join(out, 'edges.json'));
  const { record, root, fingerprint: actual } = revisionEvidence(join(out, 'pair.json'));
  check(
    s.baseline.rows.find((r) => r.id === t.id).hash === hash(before) &&
      hash(after) === edges &&
      fingerprint === actual &&
      record.before === before.build &&
      record.after === after.build &&
      record.planHash === before.planHash &&
      record.planHash === after.planHash &&
      record.baselineRunId === before.runId &&
      record.runId === after.runId &&
      root === resolve(out, 'workspace'),
    'Changed build or replay',
  );
  const flow = record.selections[0];
  const pics = ['a', 'b'].map((k, i) => [
    ...loadImages(root, flow[k]),
    ...loadImages(i ? out : base, (i ? after : before).frames),
  ]);
  check(
    pics[0].length === 6 &&
      pics[1].length === 6 &&
      pics[0].every((p, i) => p.w === pics[1][i].w && p.h === pics[1][i].h),
    'Mismatched states',
  );
  check(
    pics[0].some((p, i) => p.hash !== pics[1][i].hash),
    'No visible change',
  );
  const regressions = [...record.regressions];
  if (record.unresolved.some(([board, id]) => id.startsWith('ACTION-') || id.startsWith('FLOW-')))
    regressions.push('unresolved behavior');
  if (
    json(join(root, '.design', '.eval', after.runId, 'report.json')).findings.some((f) => f.severity === 'P0')
  )
    regressions.push('critical failure');
  for (const [i, f] of before.frames.entries()) {
    const g = after.frames[i];
    check(f.name === g.name && f.scale === g.scale && f.edge === g.edge, 'Different state');
    if (hash(f.content) !== hash(g.content)) regressions.push('content ' + g.name);
    check(f.checked.length === g.checked.length, 'Missing peer evidence');
    for (const [j, p] of f.checked.entries()) {
      const q = g.checked[j];
      if (
        q.id !== p.id ||
        hash(q.content) !== hash(p.content) ||
        (p.labels && !q.labels) ||
        q.missing > p.missing
      )
        regressions.push('peer ' + p.id + ' ' + g.name);
    }
    for (const k of ['identity', 'symbol', 'value', 'userReachable'])
      if (f[k] && !g[k]) regressions.push(k + ' ' + g.name);
  }
  const stamp = hash([s.fingerprint, t.id, arm, fingerprint, edges]);
  const retest = join(out, 'retest');
  let rechecked = false;
  if (existsSync(retest)) {
    const b = json(join(retest, 'edges.json'));
    const r = revisionEvidence(join(retest, 'pair.json')).record;
    loadImages(retest, b.frames);
    check(
      b.build === after.build &&
        r.after === b.build &&
        r.before === before.build &&
        b.runId !== after.runId &&
        r.runId === b.runId &&
        r.planHash === after.planHash &&
        b.planHash === r.planHash,
      'Invalid recheck',
    );
    regressions.push(...r.regressions);
    if (!b.frames.every((f) => f.pass) || r.probe === 'failed') regressions.push('failed replay');
    rechecked = hash(b.frames) === hash(after.frames) && !r.unresolved.length && r.probe === 'passed';
  }
  return {
    ...row,
    stamp,
    regressions,
    rechecked,
    clear: record.probe === 'passed' && !record.unresolved.length,
    resolved: after.frames.every((f) => f.pass),
    unresolved: record.unresolved,
    entry: {
      id: t.id,
      task: t.task,
      question: t.question,
      stamp,
      arm,
      states: ['Overview', 'Details', '100% · Start', '100% · End', '200% · Start', '200% · End'],
      pics: pics.map((side) => side.map((p) => p.url)),
    },
  };
}
export async function retest(s, id, arm) {
  const t = s.tasks.find((t) => t.id === id);
  const result = inspect(s, t, arm);
  check(result.entry, 'Missing comparison');
  const base = join(s.dir, id),
    out = join(base, arm),
    where = join(out, 'retest');
  const root = resolve(out, 'workspace');
  const note = json(join(base, 'reviews.json'))['AC'.includes(arm) ? 'plain' : 'examples'];
  const candidate = apply(t, note, json(join(out, 'changes.json')));
  const before = json(join(base, 'edges.json'));
  mkdirSync(where);
  const after = await capture(root, candidate, where, before.runId, true);
  pair(root, t, where, before, after);
  return inspect(s, t, arm).rechecked;
}
export function report(s) {
  const submitted = votes(s.dir);
  const rows = {};
  for (const t of s.tasks) {
    rows[t.id] = {};
    for (const arm of arms) {
      try {
        const { entry, ...r } = inspect(s, t, arm);
        const all = submitted.filter((v) => v.id === t.id && v.arm === arm);
        check(
          all.every((v) => v.stamp === r.stamp),
          'Ballot for different evidence',
        );
        const panel = all.filter((v) => v.kind === 'panel');
        const reviews = all.filter((v) => v.kind === 'confirm');
        const independent =
          reviews.length > 0 &&
          reviews.every((v) => v.delivery === 'after' && v.task !== 'before' && v.task !== 'neither');
        const reading = all
          .filter((v) => v.kind === 'reading')
          .map((v) => ({ side: v.side, correct: v.answer.trim() === t.answer.trim(), ms: v.ms }));
        const scored = assess({ ...r, independent }, panel);
        rows[t.id][arm] = {
          ...r,
          ...scored,
          independent,
          reading,
          eligible: scored.eligible && t.needsRevision && s.mode !== 'debug',
        };
      } catch (e) {
        rows[t.id][arm] = { status: 'missing', reason: e.message, success: false, eligible: false };
      }
    }
  }
  return { ...summarize(s.tasks, rows, s.mode, s.plan.config), rows };
}
async function main([cmd, location, ...args]) {
  const dir = resolve(location);
  const [a, b, c, d] = args;
  switch (cmd) {
    case 'debug':
      return baseline(dir, fixtures(), 'debug');
    case 'baseline':
      return baseline(dir, json(a), b);
    case 'freeze':
      return freeze(dir, json(a), b ? json(b) : []);
    case 'run':
      return execute(dir, a, b);
    case 'receive':
      return receive(dir, json(a));
    case 'swap':
      return swapped(json(a), json(b));
    case 'report':
      return report(study(dir));
    case 'retest':
      return retest(study(dir), a, b);
    case 'issue': {
      const s = study(dir);
      const entries = json(c).map(
        ([id, arm]) =>
          inspect(
            s,
            s.tasks.find((t) => t.id === id),
            arm,
          ).entry,
      );
      return issue(dir, a, b, entries, d);
    }
    default:
      throw Error('Read the revision study protocol before choosing a command');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await main(process.argv.slice(2));
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
}
