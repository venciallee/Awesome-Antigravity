import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { assess, swapped, summarize } from '../../evals/revision-study/analysis.mjs';
import { issue, decode, receive } from '../../evals/revision-study/ballot.mjs';
import { validate, baseline } from '../../evals/revision-study/baseline.mjs';
import {
  experts,
  rank,
  feedback,
  packet,
  apply,
  freeze,
  execute,
} from '../../evals/revision-study/protocol.mjs';
import { study, report, inspect, retest } from '../../evals/revision-study/study.mjs';
import { fixtures } from '../../evals/revision-study/fixtures.mjs';
import { withBrowser } from '../../evals/revision-study/replay.mjs';
import { json, digest } from '../../evals/visual/core.mjs';
import { findChromiumBinary } from '../src/export/cdp.ts';

const tasks = fixtures(),
  t = tasks[0];
const votes = ['one', 'two', 'three'].map((person) => ({
  person,
  delivery: 'after',
  task: 'tie',
  craft: 'after',
  color: 'before',
  type: 'after',
}));
const row = { resolved: true, status: 'compared', clear: true };
test('delivery majority requires independent people, goal, task and behavior', () => {
  assert.equal(assess(row, votes).success, true);
  assert.equal(assess(row, votes).eligible, false);
  assert.equal(assess({ ...row, rechecked: true, independent: true }, votes).eligible, true);
  assert.throws(() => assess(row, [...votes, votes[0]]), /Duplicate/);
  assert.equal(assess(row, votes.slice(1)).status, 'missing-votes');
  assert.equal(
    assess(
      row,
      votes.map((v) => ({ ...v, delivery: 'tie' })),
    ).status,
    'no-majority',
  );
  assert.equal(assess({ ...row, resolved: false }, votes).status, 'unresolved');
  assert.equal(assess({ ...row, regressions: ['open'] }, votes).status, 'regression');
  assert.equal(
    assess(
      row,
      votes.map((v) => ({ ...v, task: 'before' })),
    ).status,
    'task-loss',
  );
  assert.throws(() => assess({ status: 'success' }, votes));
});
test('unstable model order stays separate by dimension', () => {
  const f = { delivery: 'left', task: 'tie', craft: 'right', color: 'neither', type: 'left' };
  assert.deepEqual(swapped(f, { ...f, delivery: 'right' }), {
    delivery: 'left',
    task: 'tie',
    craft: 'unstable',
    color: 'neither',
    type: 'unstable',
  });
});
test('planned denominator keeps timeouts and missing tasks, controls have unknown outcomes', () => {
  validate(tasks, 'debug');
  assert.throws(() => validate(tasks, 'pilot'), /Unconfirmed/);
  assert.throws(() => validate([t, t], 'debug'), /Duplicate/);
  const r = summarize(
    tasks,
    { [t.id]: { A: { status: 'timeout', success: false }, D: { status: 'success', success: true } } },
    'pilot',
    {},
  );
  assert.equal(r.byArm.A.planned, 18);
  assert.equal(r.byArm.A.counts.timeout, 1);
  assert.equal(r.byArm.A.counts.missing, 17);
  assert.equal(r.byArm.A.controls.unknown, 6);
  assert.equal(r.byArm.D.controls.rate, null);
  assert.equal(r.deltas['D-A'].delta, 1 / 18);
  assert.equal(Object.keys(r.deltas).length, 5);
  assert.equal(r.deltas['D-A'].perFamily.diff.ci95, undefined);
  assert.equal(summarize(tasks, {}, 'confirmation', {}).deltas['D-A'].perFamily.diff.ci95, null);
});
test('joint retrieval refuses leakage and unknown provenance', () => {
  const r = {
    origin: 'human',
    approved: true,
    source: 'else',
    product: 'demo',
    template: t.template,
    task: t.task,
    comment: 'Example',
    screenId: 'demo',
    annotationId: 'demo',
    attribution: 'mock',
  };
  assert.throws(() => experts([r], tasks, new Set()), /overlaps/);
  assert.equal(
    experts(
      [
        { ...r, origin: 'both' },
        { ...r, approved: false },
      ],
      tasks,
      new Set(),
    ).length,
    0,
  );
  assert.throws(() => experts([{ ...r, annotationId: 'other' }], tasks, new Set()), /Unmatched/);
  const a = { ...r, vector: [10], id: 'example' };
  assert.equal(
    rank(t.task, [10], [a, a, { ...a, id: 'dark', vector: [245] }, { ...a, id: 'foreign', task: 'Travel' }], {
      task: 0.3,
      image: 0.5,
    }).length,
    1,
  );
});
test('same wording, localized binding only, no out-of-scope CSS', () => {
  const input = {
    decision: 'edit',
    observation: 'Symbol lost',
    consequence: 'Unclear row',
    preserve: 'Text',
    verify: 'Read end',
    state: 'end',
    ids: ['key-3'],
  };
  const frames = [{ name: 'end', bounds: { 'key-3': [2, 3, 4, 5] } }];
  const note = feedback(t, frames, input);
  const plain = packet(t, note, 'A', 'm');
  const { bindings, ...located } = packet(t, note, 'C', 'm');
  assert.deepEqual(plain, located);
  assert.equal(bindings[0].id, 'key-3');
  assert.throws(() => feedback(t, frames, { ...input, ids: ['other'] }));
  assert.throws(() => feedback(t, frames, { ...input, observation: 'key-3' }));
  for (const [id, value] of [
    ['other', '0'],
    ['key-3', '0;} *{display:none'],
    ['key-3', 'url(x)'],
  ])
    assert.throws(() => apply(t, note, [{ id, property: 'left', value }]));
});
test('key is private and a participant cannot submit twice or re-review', (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'panel-'));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'vote.html');
  const entry = {
    arm: 'D',
    stamp: 'hidden-fingerprint',
    id: 'secret-source',
    task: 'Read',
    states: ['test'],
    pics: [['a'], ['b']],
  };
  const token = issue(dir, 'seat-1', 'panel', [entry], out);
  const html = readFileSync(out, 'utf8');
  assert.doesNotMatch(html, /secret-source|hidden-fingerprint/);
  const key = json(join(dir, 'keys', token + '.json'));
  const reply = {
    token,
    answers: [
      {
        ticket: key.map[0].ticket,
        first: { craft: '0', task: '1', delivery: '2' },
        second: { color: '3', type: '2' },
      },
    ],
  };
  assert.equal(decode(key, reply)[0].delivery, 'tie');
  assert.throws(() => decode(key, { token, answers: [{ ...reply.answers[0], first: {} }] }));
  receive(dir, reply);
  assert.throws(() => receive(dir, reply), /exist/);
  assert.throws(() => issue(dir, 'seat-1', 'confirm', [entry], out), /Separate/);
});
test(
  'offline replay rejects single-row patch, missing cases, repeat attempt and stale images',
  { skip: !findChromiumBinary() },
  async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'study-'));
    ctx.after(() => rmSync(dir, { recursive: true, force: true }));
    const out = join(dir, 'run'),
      file = join(dir, 'stub.mjs');
    const stub = `import fs from 'node:fs'
 const q=JSON.parse(fs.readFileSync(0))
 const result=q.frames?{decision:'edit',observation:'Index missing',consequence:'Cannot identify',preserve:'Value',verify:'Read end',state:'1-end.png',ids:['key-3','mark-3']}:
 {changes:['key-3','mark-3'].flatMap((id,i)=>['position','left','z-index'].map((property,n)=>({id,property,repeat:!!q.bindings,value:['sticky',i?'2em':'0','2'][n]})))}
 console.log(JSON.stringify({model:q.model,...result}))`;
    writeFileSync(file, stub);
    await baseline(out, [t], 'debug');
    const lock = await freeze(out, {
      editor: 'test-edit',
      reviewer: 'test-review',
      timeoutMs: 5000,
      task: 0.2,
      image: 0.6,
      adapterHash: digest(stub),
    });
    await assert.rejects(execute(out, 'wrong', file), /Changed/);
    await execute(out, lock, file);
    await assert.rejects(execute(out, lock, file), /exist/);
    const s = study(out);
    const results = report(s).rows[t.id];
    assert.equal(results.A.status, 'unresolved');
    assert.equal(results.B.reason, 'missing-experts');
    assert.equal(results.C.status, 'missing-votes');
    assert.equal(results.D.reason, 'missing-experts');
    assert.equal(await retest(s, t.id, 'C'), true);
    const html = join(dir, 'panel.html');
    issue(out, 'seat-1', 'panel', [inspect(s, t, 'C').entry], html);
    await withBrowser(async (c) => {
      await c.setContent(readFileSync(html, 'utf8'));
      assert.equal(await c.evaluate("document.querySelectorAll('fieldset').length"), 3);
      await c.evaluate(
        "document.querySelectorAll('input[value=\"0\"]').forEach(x=>x.click()); document.getElementById('go').click();true",
      );
      assert.equal(await c.evaluate("document.querySelectorAll('fieldset').length"), 2);
      assert.equal(await c.evaluate("document.querySelector('[name=craft]')===null"), true);
    });
    writeFileSync(join(out, t.id, 'C', '2-end.png'), 'changed');
    assert.equal(report(s).rows[t.id].C.status, 'missing');
  },
);
