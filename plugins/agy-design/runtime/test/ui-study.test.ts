import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { freeze, prompt, suite, verify, hash, validateTasks } from '../../evals/ui-study/plan.mjs';
import { frames, contains, decide, inventory, seal, stages } from '../../evals/ui-study/evidence.mjs';
import { compare, panel, pairs, readPanel, dimensions } from '../../evals/ui-study/review.mjs';
import { report, majority, signTest } from '../../evals/ui-study/report.mjs';
import { capture, offline } from '../../evals/ui-study/capture.mjs';
import { digest, json, save } from '../../evals/visual/core.mjs';
import { findChromiumBinary } from '../src/export/cdp.ts';

const config = {
  model: 'test',
  versions: ['one', 'two'],
  stage: 'first',
  budgetSeconds: 120,
  contract: 'Build a page',
};
const task = {
  ...suite[0],
  viewport: [1200, 800],
  narrow: [390, 844],
  expected: [['answer-a'], ['answer-b']],
  manual: 'hidden reference',
};
function observations() {
  return Object.fromEntries(
    stages.map((stage) => {
      const selected = ['changed', 'keyboard', 'narrow'].includes(stage) ? 1 : 0;
      return [
        stage,
        {
          text: task.expected[selected][0],
          overflow: 0,
          visible: true,
          reached: true,
          reachedByTab: true,
          buttons: task.actions.map((label: string, i: number) => ({
            label,
            pressed: String(i === selected),
            usable: true,
          })),
        },
      ];
    }),
  );
}

test('balanced assignment, distinct held-out prompts and frozen settings', () => {
  const plan = freeze(config);
  verify(plan);
  assert.equal(plan.jobs.length, 144);
  assert.equal(new Set(suite.map((t) => t.group)).size, 7);
  assert.equal(new Set(suite.map((t) => t.brief)).size, 24);
  for (const n of [1, 2, 3]) {
    const batch = plan.jobs.filter((j) => j.round === n);
    assert.equal(batch.filter((j, i) => i % 2 === 0 && j.side === 1).length, 12);
    for (let i = 0; i < batch.length; i += 2) assert.equal(batch[i].task, batch[i + 1].task);
  }
  const input = prompt(freeze(config, [task]), task.id);
  assert.ok(input.includes(task.brief) && !input.includes('answer-a') && !input.includes('hidden reference'));
  assert.throws(() => validateTasks([task, task]));
  assert.throws(() => freeze({ ...config, repetitions: 2 }));
  assert.throws(() => verify({ ...plan, model: 'changed' }));
  const detached = structuredClone(plan);
  detached.tasks[0].expected[0].push('changed answer');
  assert.throws(() => verify(detached));
});

test('visible outcomes differ from token substrings, hidden answers and stale selections', () => {
  assert.ok(contains('１２：００\n08:00', '12:00'));
  assert.ok(contains('高  3.2 公里', '3.2'));
  assert.ok(contains('装入 6 册', '6册'));
  assert.ok(!contains('148', '48') && !contains('3.2', '3') && !contains('03.2', '3.2'));
  assert.ok(!contains('500', '0'));
  const s = observations();
  assert.deepEqual(decide(task, s), []);
  s.reversed.text = 'answer-b';
  s.restored.visible = false;
  s.narrow.overflow = 55;
  s.changed.buttons[0].pressed = 'true';
  s.keyboard.reachedByTab = false;
  s.changed.reached = false;
  assert.deepEqual(decide(task, s), [
    'changed/target',
    'changed/control',
    'restored/result',
    'reversed/missing answer-a',
    'keyboard/focus',
    'narrow/overflow',
  ]);
  assert.throws(() => decide(task, {}));
  const still = observations();
  still.start.text = still.changed.text = 'answer-a answer-b';
  assert.ok(decide(task, still).includes('changed/unchanged result'));
});

test('offline input contract rejects partial or external content', () => {
  assert.equal(offline('<html><body>unfinished'), null);
  assert.equal(offline('<html><img src="https://example.com"></html>'), null);
  assert.match(offline('<!doctype html><html><head></head><body></body></html>'), /default-src 'none'/);
});

test('majorities use planned replicates and sign tests use tasks only', () => {
  assert.equal(majority(['baseline', 'baseline', 'candidate'], 3), 'baseline');
  assert.equal(majority(['candidate'], 3), 'unknown');
  assert.equal(majority(['baseline', 'candidate', 'tie'], 3), 'split');
  assert.equal(majority(['tie', 'neither', 'unknown'], 3), 'unknown');
  assert.equal(signTest(3, 1), 0.625);
  assert.equal(signTest(6, 0), 0.03125);
  assert.equal(signTest(0, 0), null);
  assert.equal(signTest(12, 12), 1);
  const plan = freeze(config, [task]);
  const rows = plan.jobs.map((j) => ({ ...j, status: 'missing' }));
  const r = report(plan, rows, []);
  assert.equal(r.coverage.missing, 3);
  assert.equal(r.arms[0].attempted, 0);
  assert.equal(r.dimensions.craft.totals.unknown, 1);
});

function trial() {
  const plan = freeze(config, [task]);
  const rows = plan.jobs.map((j) => ({ ...j, status: 'replayed', build: hash(j), stamp: hash([j]) }));
  const trials = pairs(plan, rows, 1);
  const make = (flip: boolean) => {
    const t = trials[0];
    const order = t.entries.map((e) => e.stamp);
    if (flip) order.reverse();
    return {
      version: 1,
      actor: 'model',
      reviewer: flip ? 'b' : 'a',
      rows: [
        {
          order,
          pair: t.pair,
          brief: t.brief,
          craft: t.entries[1].stamp,
          task: order[0],
          axes: (flip ? 'L' : 'R').repeat(9),
          manual: flip ? 'FP' : 'PF',
          why: 'The unit is visible.',
        },
      ],
    };
  };
  return { plan, rows, trials, make };
}

test('presentation reversal resolves axes independently and keeps controls separate', () => {
  const { plan, rows, trials, make } = trial();
  const first = make(false),
    second = make(true);
  const [decision] = compare(trials, first, second);
  assert.equal(decision.outcomes.craft, 'candidate');
  assert.equal(decision.outcomes.task, 'split');
  assert.deepEqual(decision.manual, ['P', 'F']);
  for (const d of dimensions) assert.equal(decision.outcomes[d], 'candidate');
  const controls = pairs(plan, rows, 1, 0);
  assert.deepEqual(
    controls[0].entries.map((e) => e.side),
    [0, 0],
  );
  assert.deepEqual(
    controls[0].entries.map((e) => e.round),
    [1, 2],
  );
  assert.equal(
    pairs(
      plan,
      rows.filter((r) => r.side === 0),
      1,
    )[0].reason,
    'unpaired',
  );
  assert.equal(
    pairs(
      plan,
      rows.map((r) => ({ ...r, build: 'same' })),
      1,
    )[0].reason,
    'duplicate',
  );
  second.rows[0].axes = '?????????';
  assert.equal(compare(trials, first, second)[0].outcomes.motion, 'unknown');
  assert.throws(() => compare(trials, first, first));
  assert.throws(() => compare(trials, first, { ...first, reviewer: 'c' }));
  for (const patch of [
    { brief: 'changed' },
    { pair: 'wrong' },
    { why: '' },
    { axes: 'LT' },
    { manual: 'XX' },
    { task: 'invalid' },
  ]) {
    const bad = make(true);
    Object.assign(bad.rows[0], patch);
    assert.throws(() => compare(trials, first, bad));
  }
});

test('evidence inventory refuses stale builds, altered budgets and symlinks', () => {
  const plan = freeze({ ...config, repetitions: 1 }, [task]);
  const dir = mkdtempSync(join(tmpdir(), 'ui-study-'));
  try {
    const job = plan.jobs[0];
    const run = join(dir, job.id);
    mkdirSync(run);
    const a = {
      job: job.id,
      lock: plan.lock,
      version: plan.versions[job.side],
      model: plan.model,
      status: 'returned',
      seconds: 12,
      skills: hash('text'),
    };
    save(join(run, 'attempt.json'), a);
    save(join(run, 'raw.txt'), 'content');
    assert.equal(inventory(plan, dir)[0].status, 'unverified');
    seal(run, a, { status: 'invalid', build: digest('content') });
    assert.equal(inventory(plan, dir)[0].status, 'invalid');
    writeFileSync(join(run, 'raw.txt'), 'altered');
    assert.throws(() => inventory(plan, dir), /Stale/);
    writeFileSync(join(run, 'attempt.json'), JSON.stringify({ ...a, seconds: 999 }));
    assert.throws(() => inventory(plan, dir), /attempt/);
    writeFileSync(join(run, 'attempt.json'), JSON.stringify({ ...a, status: 'timeout' }));
    assert.equal(inventory(plan, dir)[0].status, 'timeout');
    symlinkSync(run, join(dir, plan.jobs[1].id), 'dir');
    assert.throws(() => inventory(plan, dir), /regular/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'isolated browser, reversed panel, and evidence binding from source to verdict',
  { skip: !findChromiumBinary() },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'study-test-'));
    try {
      const plan = freeze({ ...config, repetitions: 1 }, [task]);
      for (const j of plan.jobs) {
        const dir = join(root, j.id);
        mkdirSync(dir);
        save(join(dir, 'attempt.json'), {
          job: j.id,
          lock: plan.lock,
          version: plan.versions[j.side],
          seconds: 2,
          model: plan.model,
          skills: hash('skills'),
          status: 'returned',
        });
        const markup = `<!doctype html><html><head><style>body{background:${j.side ? '#ccc' : '#fff'}}</style></head><body>
          <button id="a" aria-pressed="true">${task.actions[0]}</button>
          <button id="b" aria-pressed="false">${task.actions[1]}</button>
          <div id="result">answer-a</div>
          <script>document.onclick=e=>{
            for(const b of document.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===e.target));
            document.getElementById('result').textContent='answer-'+e.target.id;
          };</script></body></html>`;
        save(join(dir, 'raw.txt'), markup);
        await capture(plan, root, j.id);
        await assert.rejects(capture(plan, root, j.id), /Frozen/);
      }
      const rows = inventory(plan, root);
      assert.deepEqual(
        rows.map((r) => r.errors),
        [[], []],
      );
      const out = join(root, 'panel');
      panel(plan, root, out, 1);
      for (const pass of ['first', 'reverse']) {
        const packet = json(join(out, pass, 'ballot.json'));
        packet.reviewer = pass;
        const r = packet.rows[0];
        assert.ok(!Object.hasOwn(r, 'expected'));
        Object.assign(r, {
          craft: 'tie',
          task: 'tie',
          axes: 'T'.repeat(9),
          manual: 'PP',
          why: 'Matching labels',
        });
        save(join(out, pass, 'review.json'), packet);
      }
      const p = readPanel(plan, rows, out);
      assert.equal(report(plan, rows, [p]).dimensions.task.totals.tie, 1);
      assert.throws(() => report(plan, rows, [p, p]), /Duplicate/);
      writeFileSync(join(out, 'reverse', '1-2-narrow.png'), 'stale');
      assert.throws(() => readPanel(plan, rows, out), /Changed picture/);
      writeFileSync(join(root, rows[0].id, 'middle.png'), 'bad');
      assert.throws(() => inventory(plan, root), /Invalid or oversized PNG/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('factorial trials keep task media fixed, hold out answers and block duplicate sessions',async t=>{
 const {freezeMatrix,jobInput,inventoryMatrix}=await import('../../evals/ui-study/factorial.mjs');
 const dir=mkdtempSync(join(tmpdir(),'factorial-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const image=join(dir,'cover.svg');writeFileSync(image,'<svg/>');
 const tasks=suite.slice(0,4).map(t=>({...t,media:['cover.svg']}));
 const matrix=freezeMatrix({...config,models:['model-a','model-b'],skills:['s1','s2'],runtimes:['r1','r2']},tasks,dir);
 assert.equal(matrix.jobs.length,32);
 const rows=matrix.jobs.map(job=>{
   const input=jobInput(matrix,dir,job.id);
   assert(!('expected' in input.author||'slot' in input.author||'manual' in input.author));
   const peers=matrix.jobs.filter(j=>j.model===job.model&&j.skill===job.skill&&j.runtime===job.runtime);
   assert.equal(new Set(peers.map(j=>j.slot)).size,4);
   return {...job,inputHash:hash(input),session:job.id,result:'generated',sourceHash:hash('sample')};
 });
 assert.equal(inventoryMatrix(matrix,dir,rows.slice(1))[0].result,'missing');
 assert.throws(()=>inventoryMatrix(matrix,dir,rows.map(r=>({...r,session:'same'}))),/fresh session/);
 assert.throws(()=>inventoryMatrix(matrix,dir,rows.map(r=>({...r,result:'verified'}))),/evidence/);
 writeFileSync(image,'<svg width="8"/>');
 assert.throws(()=>jobInput(matrix,dir,rows[0].id),/Media changed/);
});
