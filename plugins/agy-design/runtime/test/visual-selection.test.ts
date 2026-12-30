import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  bundled,
  json,
  loadCases,
  search,
  next,
  learn,
  save,
  validate,
  consensus,
  checkRevision,
  compare,
  tally,
} from '../../evals/visual/core.mjs';

const cli = fileURLToPath(new URL('../../evals/visual.mjs', import.meta.url));
const spec = join(bundled, '../seed.json');
const cases = loadCases(spec);
function votes(actor = 'human', flip = false) {
  return {
    version: 1,
    actor,
    rows: cases.map(({ pair, hashes, task }) => ({
      pair,
      brief: task,
      order: flip ? [...hashes].reverse() : hashes,
      craft: hashes[0],
      task: hashes[0],
      why: 'Aligned scale',
    })),
  };
}

test('panel uses real neutral PNGs in opposite orders without revealing file names', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'visual-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'review');
  execFileSync(process.execPath, [cli, 'panel', spec, out]);
  const first = json(join(out, 'first/ballot.json'));
  const reverse = json(join(out, 'reverse/ballot.json'));
  assert.equal(first.rows.length, 3);
  assert.equal(first.rows[0].order[0], reverse.rows[0].order[1]);
  assert.deepEqual(readFileSync(join(out, 'first/1-1.png')), readFileSync(join(out, 'reverse/1-2.png')));
  const page = readFileSync(join(out, 'blind.html'), 'utf8');
  assert.doesNotMatch(page, /orbit\.png|<script src/i);
  assert.match(page, /data:image\/png;base64,/);
  assert.throws(() => execFileSync(process.execPath, [cli, 'panel', spec, out], { stdio: 'pipe' }));
  const report = join(dir, 'human.json'),
    file = join(dir, 'profile.json');
  save(report, votes());
  assert.throws(() => execFileSync(process.execPath, [cli, 'learn', spec, report, file], { stdio: 'pipe' }));
  assert.equal(existsSync(file), false);
  execFileSync(process.execPath, [cli, 'learn', spec, report, file, '--consent']);
  assert.deepEqual(json(file).votes, {});
});

test('stale reports, malformed votes, self labels and one-sided judging fail closed', () => {
  for (const bad of [{ pair: 'unknown' }, { craft: '1' }, { order: [] }, { why: ' ' }]) {
    const h = votes();
    Object.assign(h.rows[0], bad);
    assert.throws(() => validate(cases, h, 'human'));
  }
  assert.throws(() => validate(cases, votes('model'), 'human'));
  assert.throws(() => compare(cases, votes(), votes('model'), votes('model')));
  const reverse = votes('model', true);
  reverse.rows[0].task = 'neither';
  const result = compare(cases, votes(), votes('model'), reverse);
  assert.equal(result.overall.craft.agreed, 3);
  assert.equal(result.overall.task.stable, 2);
  assert.equal(result.groups.mobile.task.agreed, 0);
  assert.equal(consensus(cases, votes('model'), reverse)[0].stable, false);
  const h = votes();
  h.rows[0].task = 'tie';
  assert.deepEqual(tally(cases, h).mobile.task, { a: 0, b: 0, tie: 1, neither: 0 });
});

test('CLI uses both orders to gate promotion and maps results back to sources', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = join(dir, 'first.json'),
    reverse = join(dir, 'reverse.json');
  const a = votes('model'),
    b = votes('model', true);
  b.rows[1].craft = b.rows[1].order[0];
  save(first, a);
  save(reverse, b);
  const result = JSON.parse(
    execFileSync(process.execPath, [cli, 'route', spec, first, '0', reverse], { encoding: 'utf8' }),
  );
  assert.equal(result[0].craft, 'a');
  assert.equal(result[0].winner, cases[0].hashes[0]);
  assert.equal(result[1].decision, 'independent-review');
  assert.equal(result[1].winner, null);
  const repeated = join(dir, 'trials.json');
  const common = {
    a: join(bundled, 'folio.png'),
    b: join(bundled, 'folio-alt.png'),
    task: 'Compare',
    group: 'web',
  };
  save(repeated, [
    { id: 'one', ...common },
    { id: 'two', ...common },
  ]);
  assert.throws(() => loadCases(repeated), /Duplicate screenshot/);
});

test('rechecks preserve the original question and viewport, including on returned ballots', () => {
  const trial = { ...cases[0], hashes: [cases[0].hashes[1], 'new-render'] };
  assert.deepEqual(checkRevision(cases, [trial]), [trial]);
  assert.throws(() => checkRevision(cases, cases), /Missing new render/);
  assert.throws(() => checkRevision(cases, [{ ...trial, task: 'Change the venue' }]), /exact brief/);
  assert.throws(() => checkRevision(cases, [{ ...trial, pics: cases[1].pics }]), /viewport/);
  const v = votes('model');
  v.rows[0].brief = 'Different task';
  assert.throws(() => validate(cases, v, 'model'));
});

test('revisions retain tradeoffs and cap retries', () => {
  const row = votes().rows[0];
  assert.equal(next(row, 0), 'shortlist');
  assert.equal(next({ ...row, craft: 'tie', task: 'tie' }, 0), 'undecided');
  assert.equal(next({ ...row, craft: 'neither' }, 0), 'regenerate');
  assert.equal(next({ ...row, task: row.order[1] }, 1), 'synthesize');
  assert.equal(next({ ...row, craft: 'neither' }, 2), 'stop');
  assert.throws(() => next(row, -1));
});

test('only attributed, aligned human votes affect relevant retrieval, once per image pair', () => {
  const trials = cases.map((c) => ({ ...c, refs: ['field', 'orbit'] }));
  const h = votes();
  h.rows[1].craft = 'neither';
  h.rows[2].task = 'tie';
  const profile = learn(trials, h, bundled);
  assert.equal(profile.pairs.length, 1);
  assert.deepEqual(learn(trials, h, bundled, profile), profile);
  assert.throws(() => learn(trials, votes('model'), bundled));
  assert.ok(!JSON.stringify(profile).includes('Aligned'));
  assert.throws(() => learn(trials, h, bundled, { ...profile, pairs: ['not-a-digest'] }));
  assert.equal(
    learn(trials.slice(0, 1), { ...h, rows: h.rows.slice(0, 1) }, bundled, profile).pairs.length,
    1,
  );
  assert.equal(search('mobile')[0].id, 'orbit');
  assert.equal(search('mobile', bundled, profile)[0].id, 'field');
  assert.equal(search('mobile night', bundled, profile)[0].id, 'orbit');
  assert.deepEqual(search('unknown', bundled, profile), []);
  assert.equal(search('图表')[0].id, 'delta');
});

test('model panels require opt-in and real reads, refuse session reuse, and withhold position-sensitive winners', async (t) => {
  const { reviewPanel } = await import('../../evals/visual/model-review.mjs');
  const root = mkdtempSync(join(tmpdir(), 'study-votes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const approval = '--share-reviewed-inputs';
  let count = 0;
  function mock(dir: string, _model: string, prompt: string) {
    count++;
    assert(!prompt.includes(root) && !prompt.includes('orbit.png'));
    const items = JSON.parse(prompt.split('\n').at(-1)!);
    const seen = items.flatMap((row: any) =>
      row.files.map((f: string) => ({
        step_update: {
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: { parameters: { Path: join(dir, f) } },
        },
      })),
    );
    const response = JSON.stringify(
      items.map(({ index }: { index: number }) => ({
        index,
        craft: '1',
        task: 'tie',
        why: 'A stable baseline.',
      })),
    );
    return [...seen, { result: { status: 'SUCCESS', conversation_id: String(count), response } }];
  }
  assert.throws(() => reviewPanel(cases, join(root, 'none'), 'sample', undefined, mock), /authorize/);
  assert.equal(count, 0);
  const a = reviewPanel(cases, join(root, 'accepted'), 'sample', approval, mock);
  assert.equal(count, cases.length * 2);
  assert(a.every((r: any) => !r.stable && r.taskStable && r.craft === null && r.task === 'tie'));
  const skip = (...args: Parameters<typeof mock>) => mock(...args).slice(1);
  assert.throws(
    () => reviewPanel(cases, join(root, 'missing'), 'sample', approval, skip),
    /Missing or changed/,
  );
  const reused = (...args: Parameters<typeof mock>) => {
    count = 0;
    return mock(...args);
  };
  assert.throws(() => reviewPanel(cases, join(root, 'reused'), 'sample', approval, reused), /new session/);
});

test('stateful comparisons reject different decisions and bind the reviewed state to the ballot', t=>{
 const root=mkdtempSync(join(tmpdir(),'visual-state-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const trial=json(spec)[0];
 const stateCase=(file:string,states:string[])=>{
 const location=join(root,file+'.json');
 save(location,[{...trial,a:join(bundled,'..',trial.a),b:join(bundled,'..',trial.b),states}]);
 return loadCases(location);
 };
 assert.throws(()=>stateCase('mixed',['pending','confirmed']),/same task state/);
 const ready=stateCase('ready',['pending','pending']),done=stateCase('done',['confirmed','confirmed']);
 assert.notEqual(ready[0].pair,done[0].pair);
 assert.throws(()=>checkRevision(ready,done),/exact brief/);
});
