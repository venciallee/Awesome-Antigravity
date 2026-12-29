import { readFileSync, lstatSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { check, digest, json, png, save } from '../visual/core.mjs';
import { hash, verify } from './plan.mjs';

export const frames = ['start', 'held', 'middle', 'changed', 'restored', 'narrow'];
export const stages = ['start', 'changed', 'restored', 'reversed', 'keyboard', 'narrow'];
export function local(path, directory = false) {
  const st = lstatSync(path);
  check(
    directory ? st.isDirectory() : st.isFile() && st.size <= 2 ** 20,
    'Expected a regular local artifact',
  );
  return path;
}

export function normalized(text) {
  return text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

// A bounded substring check is evidence for visible fields only. Never
// substitute this for the task's manual relationship/meaning check.
export function contains(text, value) {
  const wanted = normalized(value);
  const fragment = wanted
    .split(/([0-9]+)/)
    .filter(Boolean)
    .map((s) => s.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&'))
    .join('\\s*');
  // Preserve boundaries between fields such as "12:00\n08:00".
  return new RegExp(
    (/^\d/.test(wanted) ? '(?<![\\d.])' : '') + fragment + (/\d$/.test(wanted) ? '(?![\\d.])' : ''),
  ).test(text.normalize('NFKC').toLowerCase());
}

export function decide(task, samples) {
  const errors = [];
  for (const stage of stages) {
    const sample = samples[stage];
    const side = ['changed', 'keyboard', 'narrow'].includes(stage) ? 1 : 0;
    check(
      sample &&
        typeof sample.text === 'string' &&
        typeof sample.visible === 'boolean' &&
        Number.isFinite(sample.overflow) &&
        sample.overflow >= 0 &&
        Array.isArray(sample.buttons) &&
        sample.buttons.length === 2,
      'Incomplete state ' + stage,
    );
    if (['changed', 'restored', 'reversed', 'narrow'].includes(stage) && !sample.reached)
      errors.push(stage + '/target');
    if (!sample.visible) errors.push(stage + '/result');
    if (sample.overflow > 1) errors.push(stage + '/overflow');
    if (
      !sample.buttons.every(
        (b, i) =>
          b.pressed === String(i === side) &&
          b.usable &&
          normalized(b.label).includes(normalized(task.actions[i])),
      )
    )
      errors.push(stage + '/control');
    if (stage === 'keyboard' && !sample.reachedByTab) errors.push(stage + '/focus');
    for (const token of task.expected[side]) {
      if (!contains(sample.text, token)) errors.push(stage + '/missing ' + token);
    }
  }
  if (normalized(samples.start.text) === normalized(samples.changed.text))
    errors.push('changed/unchanged result');
  return errors;
}

export function checkAttempt(plan, job, attempt) {
  check(
    attempt.lock === plan.lock &&
      attempt.job === job.id &&
      attempt.version === plan.versions[job.side] &&
      attempt.model === plan.model &&
      typeof attempt.skills === 'string' &&
      /^[a-f0-9]{64}$/.test(attempt.skills) &&
      Number.isFinite(attempt.seconds) &&
      attempt.seconds >= 0 &&
      ['returned', 'timeout', 'quota', 'error'].includes(attempt.status) &&
      (attempt.status !== 'returned' || attempt.seconds <= plan.budgetSeconds),
    'Wrong or incomplete attempt ' + job.id,
  );
}

export function seal(dir, attempt, data) {
  const record = { attempt: hash(attempt), ...data };
  save(join(dir, 'evidence.json'), { ...record, digest: hash(record) });
}

export function inventory(plan, root) {
  verify(plan);
  const fingerprints = new Map();
  const builds = new Map();
  return plan.jobs.map((job) => {
    const dir = join(root, job.id);
    const task = plan.tasks.find((t) => t.id === job.task);
    if (!existsSync(dir)) return { ...job, status: 'missing' };
    local(dir, true);
    if (!existsSync(join(dir, 'attempt.json'))) return { ...job, status: 'missing' };
    const attempt = json(local(join(dir, 'attempt.json')));
    checkAttempt(plan, job, attempt);
    const key = job.side + '/' + task.group;
    check(
      !fingerprints.has(key) || fingerprints.get(key) === attempt.skills,
      'Skill input changed ' + job.id,
    );
    fingerprints.set(key, attempt.skills);
    const row = { ...job, attempt, status: attempt.status };
    if (attempt.status !== 'returned') return row;
    const raw = readFileSync(local(join(dir, 'raw.txt')));
    const build = digest(raw);
    if (builds.has(build)) row.duplicateOf = builds.get(build);
    else builds.set(build, job.id);
    if (!existsSync(join(dir, 'evidence.json'))) return { ...row, status: 'unverified' };
    const { digest: stamp, ...record } = json(local(join(dir, 'evidence.json')));
    check(
      hash(record) === stamp && record.attempt === hash(attempt) && record.build === build,
      'Stale evidence ' + job.id,
    );
    if (record.status === 'invalid' || record.status === 'blocked') return { ...row, status: record.status };
    check(record.status === 'replayed', 'Invalid status');
    for (const frame of frames) {
      const { w, h, hash: actual } = png(join(dir, frame + '.png'));
      const [width, height] = frame === 'narrow' ? task.narrow : task.viewport;
      check(
        width === w && height === h && actual === record.frames[frame],
        'Wrong frame ' + job.id + '/' + frame,
      );
    }
    const errors = decide(task, record.samples);
    if (record.exceptions?.length) errors.push('exception');
    return { ...row, status: 'replayed', stamp, build, errors, pass: errors.length === 0, record };
  });
}
