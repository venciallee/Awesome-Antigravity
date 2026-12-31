import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { save, check, digest } from '../visual/core.mjs';
import { capture, targets } from './replay.mjs';
export const hash = (x) => digest(JSON.stringify(x));
export function validate(tasks, mode) {
  check(
    ['debug', 'pilot', 'confirmation'].includes(mode) && Array.isArray(tasks) && tasks.length > 0,
    'Invalid design',
  );
  if (mode === 'pilot') check(tasks.length === 24, 'Use 24 planned tasks');
  for (const field of ['source', 'id', 'board'])
    check(new Set(tasks.map((t) => hash(t[field]))).size === tasks.length, 'Duplicate ' + field);
  const seen = new Set();
  for (const t of tasks) {
    const src = hash([t.board.html, t.board.css, t.board.logicJs]);
    check(!seen.has(src), 'Repeated source under different ID');
    seen.add(src);
    check(
      /^[a-z][a-z0-9-]{0,42}$/.test(t.id) &&
        ['diff', 'log', 'list'].includes(t.family) &&
        [t.source, t.product, t.template, t.task, t.question, t.answer, t.board.id].every(
          (x) => typeof x === 'string' && x.trim(),
        ) &&
        typeof t.needsRevision === 'boolean' &&
        t.interactionChecks?.length &&
        t.board.w >= 320 &&
        t.board.h > 0,
      'Invalid task',
    );
    if (mode !== 'debug') {
      check(t.unseen === true && t.confirmed === true && !t.synthetic, 'Unconfirmed or seen material');
      const fields = ['scroller', 'identity', 'sign', 'text'];
      check(
        t.peers?.length &&
          t.peers.some((p) => fields.every((k) => p[k] === targets(t)[k])) &&
          t.peers.every((p) =>
            fields.every((k) => typeof p[k] === 'string' && /^[a-zA-Z0-9_-]+$/.test(p[k])),
          ),
        'List all reading rows including focus',
      );
    }
  }
  if (mode !== 'debug')
    for (const f of ['diff', 'log', 'list'])
      for (const b of [true, false])
        check(
          tasks.some((t) => t.family === f && t.needsRevision === b),
          'Missing family or control',
        );
}
export async function baseline(dir, tasks, mode) {
  validate(tasks, mode);
  mkdirSync(dir, { mode: 0o700 });
  save(join(dir, 'tasks.json'), { mode, tasks });
  const rows = [];
  for (const t of tasks) {
    const p = join(dir, t.id);
    mkdirSync(p);
    try {
      const b = await capture(join(p, 'original'), t, p);
      const resolved = b.frames.every((f) => f.pass);
      rows.push({
        id: t.id,
        hash: hash(b),
        asExpected: resolved !== t.needsRevision,
        findings: b.findings,
        missing: b.missing,
      });
    } catch (e) {
      rows.push({ id: t.id, error: e.message });
    }
    console.log(JSON.stringify(rows.at(-1)));
  }
  save(join(dir, 'baseline.json'), { mode, inputs: hash(tasks), rows });
}
