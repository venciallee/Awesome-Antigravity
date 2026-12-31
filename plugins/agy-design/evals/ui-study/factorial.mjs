// The host supplies a model session per job. Keep this private plan separate from the panel.
import { randomBytes, randomInt } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, digest, json, save } from '../visual/core.mjs';
import { validateTasks, hash, suite } from './plan.mjs';

const text = (value) => typeof value === 'string' && value.trim() && value.length <= 256;
const shuffle = (items) => {
  const pool = [...items],
    out = [];
  while (pool.length) out.push(pool.splice(randomInt(pool.length), 1)[0]);
  return out;
};
const axes = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1],
];
function media(task, dir) {
  return (task.media ?? []).map((name) => {
    check(
      typeof name === 'string' && /^[a-zA-Z0-9_-]+\.(png|jpe?g|webp|svg|mp4|webm|woff2)$/i.test(name),
      'Invalid local media name',
    );
    const file = join(dir, name),
      stat = lstatSync(file);
    check(
      stat.isFile() && stat.size > 0 && stat.size <= 64 * 1024 * 1024,
      'Expected a local file up to 64 MiB',
    );
    return { name, sha256: digest(readFileSync(file)) };
  });
}

export function freezeMatrix(config, tasks, dir) {
  validateTasks(tasks);
  const { models, skills, runtimes, budgetSeconds, contract } = config;
  for (const axis of [models, skills, runtimes])
    check(
      Array.isArray(axis) && axis.length > 0 && axis.every(text) && new Set(axis).size === axis.length,
      'Use unique model and snapshot identifiers',
    );
  check(
    models.length <= 12 && skills.length === 2 && runtimes.length === 2,
    'Expected two Skill and two runtime snapshots',
  );
  check(
    Number.isInteger(budgetSeconds) && budgetSeconds > 0 && typeof contract === 'string' && contract.trim(),
    'Missing author contract or budget',
  );
  const mediaByTask = Object.fromEntries(tasks.map((t) => [t.id, media(t, dir)]));
  const jobs = [];
  for (const model of models) {
    // Independent order of execution and presentation. Rotate a fresh permutation every four tasks.
    let seats = [];
    for (const [i, task] of shuffle(tasks).entries()) {
      if (i % 4 === 0) seats = shuffle(axes);
      for (const pair of shuffle(axes)) {
        const [s, r] = pair;
        jobs.push({
          id: randomBytes(12).toString('hex'),
          task: task.id,
          model,
          skill: skills[s],
          runtime: runtimes[r],
          slot: 1 + ((seats.indexOf(pair) + i) % 4),
        });
      }
    }
  }
  const body = { models, skills, runtimes, budgetSeconds, contract, tasks, mediaByTask, jobs };
  return { ...body, lock: hash(body) };
}

export function jobInput(plan, dir, id) {
  const { lock, ...body } = plan;
  check(lock === hash(body), 'Plan changed');
  const job = plan.jobs.find((j) => j.id === id);
  check(job, 'Unknown job');
  const task = plan.tasks.find((t) => t.id === job.task);
  const assets = media(task, dir);
  check(hash(assets) === hash(plan.mediaByTask[task.id]), 'Media changed');
  // Only the author section belongs in the model context. Never include checks, slots, or labels.
  const { brief, viewport, narrow, actions } = task;
  return {
    id,
    lock,
    model: job.model,
    skill: job.skill,
    runtime: job.runtime,
    budgetSeconds: plan.budgetSeconds,
    author: { contract: plan.contract, brief, viewport, narrow, actions, assets },
  };
}

export function inventoryMatrix(plan, dir, records) {
  const rows = new Map(records.map((r) => [r.id, r]));
  check(
    rows.size === records.length && records.every((r) => plan.jobs.some((j) => j.id === r.id)),
    'Unknown or repeated job',
  );
  const sessions = new Set();
  return plan.jobs.map((j) => {
    const expected = jobInput(plan, dir, j.id),
      row = rows.get(j.id);
    if (!row) return { ...j, result: 'missing' };
    check(
      row.inputHash === hash(expected) &&
        row.model === j.model &&
        row.skill === j.skill &&
        row.runtime === j.runtime,
      'Wrong input, snapshot or model',
    );
    check(text(row.session) && !sessions.has(row.session), 'One fresh session per job');
    sessions.add(row.session);
    check(['failed', 'generated', 'verified'].includes(row.result), 'Unknown outcome');
    if (row.result !== 'failed') check(/^[0-9a-f]{64}$/.test(row.sourceHash), 'Missing source digest');
    if (row.result === 'verified')
      check(
        row.proof?.status === 'passed' &&
          row.proof.declaredSteps >= 2 &&
          row.proof.build &&
          row.proof.planHash,
        'Missing replay evidence',
      );
    return { ...j, result: row.result };
  });
}

export function matrixCommand(root, args) {
  const [op, first, second] = args;
  const file = join(root, 'matrix.json');
  if (op === 'freeze') {
    const plan = freezeMatrix(json(first), second ? json(second) : suite, root);
    save(file, plan);
    return { lock: plan.lock, jobs: plan.jobs.map((j) => j.id) };
  }
  const plan = json(file);
  if (op === 'input') {
    const input = jobInput(plan, root, first);
    return { ...input, inputHash: hash(input) };
  }
  check(op === 'inventory', 'Expected freeze, input or inventory');
  return inventoryMatrix(plan, root, json(first));
}
