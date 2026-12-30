import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { check, digest, json } from '../visual/core.mjs';
import { randomInt } from 'node:crypto';

export const suite = json(new URL('cases.json', import.meta.url));
export const standard = json(new URL('standard.json', import.meta.url));
export const hash = (value) => digest(JSON.stringify(value));
export const key = (s) => typeof s === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(s);
const text = (s) => typeof s === 'string' && s.trim().length > 0;
export function validateTasks(tasks) {
  check(Array.isArray(tasks) && tasks.length > 0 && tasks.length <= 100, 'Expected 1–100 tasks');
  const seen = new Set();
  for (const t of tasks) {
    check(key(t.id) && key(t.group) && !seen.has(t.id), 'Invalid or duplicate task ID');
    seen.add(t.id);
    check([t.brief, t.question, t.manual].every(text), 'Missing task or review question');
    for (const v of [t.viewport, t.narrow]) {
      check(
        Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && n >= 240 && n <= 4096),
        'Invalid viewport',
      );
    }
    check(t.narrow[0] < t.viewport[0], 'Need distinct widths');
    check(
      t.actions?.length === 2 && t.actions.every(text) && t.actions[0] !== t.actions[1],
      'Need two distinct actions',
    );
    check(
      t.expected?.length === 2 &&
        t.expected.every((a) => Array.isArray(a) && a.length && a.every(text)) &&
        t.expected.every((a, i) => a.some((x) => !t.expected[1 - i].includes(x))),
      'Need discriminating checks in both states',
    );
  }
}

export function freeze(config, tasks = suite) {
  validateTasks(tasks);
  const { model, versions, budgetSeconds, repetitions = standard.repetitions, stage, contract } = config;
  check(
    [model, contract].every(text) && ['first', 'repair'].includes(stage),
    'Provide model, generation contract and stage',
  );
  check(
    Array.isArray(versions) && versions.length === 2 && versions.every(text),
    'Expected baseline and candidate revisions',
  );
  check(
    Number.isInteger(budgetSeconds) && budgetSeconds > 0 && [1, 3, 5].includes(repetitions),
    'Invalid budget or repetitions',
  );
  const jobs = [];
  for (let round = 1; round <= repetitions; round++) {
    const pending = [...tasks];
    const parity = randomInt(2);
    while (pending.length) {
      const task = pending.splice(randomInt(pending.length), 1)[0];
      const sides = (pending.length + parity) % 2 ? [0, 1] : [1, 0];
      for (const side of sides)
        jobs.push({ id: task.id + '-' + round + '-' + side, task: task.id, round, side });
    }
  }
  const body = { model, versions, budgetSeconds, repetitions, stage, contract, tasks, standard, jobs };
  return { ...body, lock: hash(body) };
}

export function verify(plan) {
  const { lock, ...body } = plan;
  check(hash(body) === lock && hash(plan.standard) === hash(standard), 'Changed plan or standard');
  validateTasks(plan.tasks);
  const ids = new Set(plan.jobs.map((j) => j.id));
  check(
    ids.size === plan.jobs.length && ids.size === plan.tasks.length * plan.repetitions * 2,
    'Invalid job count',
  );
  for (const j of plan.jobs) {
    check(
      plan.tasks.some((t) => t.id === j.task) &&
        [0, 1].includes(j.side) &&
        Number.isInteger(j.round) &&
        j.round >= 1 &&
        j.round <= plan.repetitions &&
        j.id === j.task + '-' + j.round + '-' + j.side,
      'Corrupt job',
    );
  }
}

export function prompt(plan, id) {
  verify(plan);
  const task = plan.tasks.find((t) => t.id === id);
  check(task, 'Unknown task');
  return [
    plan.contract,
    task.brief,
    '视口 ' +
      task.viewport.join('×') +
      '，窄屏 ' +
      task.narrow.join('×') +
      '。按钮依次为「' +
      task.actions.join('」「') +
      '」。',
  ].join('\n');
}

export function generationInput(plan, id, pluginRoot) {
  const brief = prompt(plan, id);
  const mobile = plan.tasks.find((t) => t.id === id).group === 'mobile';
  const refs = [
    'design-studio/SKILL',
    'design-studio/references/taste',
    'design-studio/references/ui-direction',
  ];
  if (existsSync(join(pluginRoot, 'skills/design-studio/references/ui-craft.md')))
    refs.push('design-studio/references/ui-craft');
  refs.push(
    ...(mobile
      ? ['design-mobile-ue/SKILL']
      : ['design-web-proto/SKILL', 'design-web-proto/references/frontend-aesthetics']),
  );
  // This offline harness has no tools. Keep its full-book treatment stable
  // when the interactive skill moves optional sections behind links.
  if (mobile) {
    for (const name of ['mobile-review', 'device-frames']) {
      const ref = 'design-mobile-ue/references/' + name;
      if (existsSync(join(pluginRoot, 'skills', ref + '.md'))) refs.push(ref);
    }
  }
  const book = refs.map((f) => readFileSync(join(pluginRoot, 'skills', f + '.md'), 'utf8')).join('\n');
  const intro =
    '仅依据以下随题提供的设计 Skill 进行单次创作。外部实验宿主负责工程封装、浏览器回放和评审。不要访问工具或文件，也不需要提问。内部比较不同构图后交付一个作品，以文末的具体实验任务及交付约束为准。';
  return { skills: hash(book), input: intro + '\n' + book + '\n任务\n' + brief };
}
