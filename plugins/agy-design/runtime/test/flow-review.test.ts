import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { bundled, json, loadFlows, loadProductFlows } from '../../evals/visual/core.mjs';
import { reviewPanel } from '../../evals/visual/model-review.mjs';
const permission = '--share-reviewed-inputs';
function sample(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'flow-selection-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const images = (alternate: string) => [
    { state: 'list', file: join(bundled, 'orbit.png') },
    { state: 'detail', file: join(bundled, alternate) },
  ];
  const row = {
    id: 'sample',
    task: 'Compare selection and confirmation',
    group: 'mobile',
    a: images('orbit.png'),
    b: images('orbit-alt.png'),
  };
  const load = (rows: unknown[]) => {
    const path = join(dir, 'case.json');
    writeFileSync(path, JSON.stringify(rows));
    return loadFlows(path);
  };
  return { dir, row, load };
}
test('flows require two aligned sequences. Retaining an unchanged start is allowed', (t) => {
  const { row, load } = sample(t);
  const p = load([row])[0];
  assert.notEqual(p.hashes[0], p.hashes[1]);
  assert.notEqual(load([{ ...row, task: 'Another question' }])[0].pair, p.pair);
  assert.throws(() => load([{ ...row, a: row.a.slice(1) }]), /2–4/);
  assert.throws(() => load([{ ...row, a: [...row.a].reverse() }]), /matching state/);
  assert.throws(() => load([{ ...row, a: row.b }]), /distinct flows/);
  assert.throws(() => load([row, { ...row, id: 'another', a: row.b, b: row.a }]), /duplicate/);
  assert.throws(
    () => load([{ ...row, a: [row.a[0], { state: 'detail', file: join(bundled, 'folio.png') }] }]),
    /viewport/,
  );
});
test('reverse the whole flow and withhold order-sensitive judgments on each dimension', (t) => {
  const { row, load, dir } = sample(t);
  const cases = load([row]);
  let sessions = 0;
  const mock = (cwd: string, _model: string, prompt: string) => {
    assert(!prompt.includes(dir) && !prompt.includes('orbit.png'));
    const [v] = JSON.parse(prompt.split('\n').at(-1)!);
    const seen = v.alternatives.flatMap((item: { frames: { state: string; file: string }[] }) => {
      assert.deepEqual(
        item.frames.map((f) => f.state),
        ['list', 'detail'],
      );
      return item.frames.map((f) => ({
        step_update: {
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'read_file',
          tool_info: { parameters: { Path: join(cwd, f.file) } },
        },
      }));
    });
    return [
      ...seen,
      {
        result: {
          status: 'SUCCESS',
          conversation_id: 'private-' + ++sessions,
          response: JSON.stringify([
            {
              index: 1,
              craft: 'tie',
              task: '1',
              continuity: sessions % 2 ? '2' : '1',
              why: 'Matching type across screens.',
            },
          ]),
        },
      },
    ];
  };
  const run = (id: string, fn = mock) => reviewPanel(cases, join(dir, id), 'reviewer', permission, fn);
  assert.throws(() => reviewPanel(cases, join(dir, 'denied'), 'reviewer', undefined, mock), /authorize/);
  assert.equal(sessions, 0);
  const [out] = run('result');
  assert.equal(out.stable, false);
  assert.equal(out.craft, 'tie');
  assert.equal(out.task, null);
  assert.equal(out.continuityStable, true);
  const original = json(join(dir, 'result/first.json')).rows[0],
    rev = json(join(dir, 'result/reverse.json')).rows[0];
  assert.equal(out.continuity, original.order[1]);
  assert.deepEqual(rev.frameHashes, [...original.frameHashes].reverse());
  assert.deepEqual(original.states, ['list', 'detail']);
  assert.throws(() => run('missing', (...args) => mock(...args).slice(1)), /Missing or changed/);
  assert.throws(
    () =>
      run('invalid', (...args) => {
        let events = mock(...args);
        events.at(-1).result.response = JSON.stringify([
          { index: 1, task: '1', craft: '2', why: 'Incomplete' },
        ]);
        return events;
      }),
    /Invalid vote/,
  );
  assert.throws(
    () =>
      run('altered', (...args) => {
        const events = mock(...args);
        writeFileSync(join(args[0], '1-1-2.png'), 'changed');
        return events;
      }),
    /Missing or changed/,
  );
});

test('reference stays fixed and is checked independently of other votes', (t) => {
  const { dir, row } = sample(t),
    file = join(dir, 'comparison.json');
  const prepare = (ref: unknown) => {
    writeFileSync(file, JSON.stringify([{ ...row, reference: ref }]));
    return loadProductFlows(file);
  };
  const cases = prepare(row.a);
  assert.notEqual(cases[0].pair, loadFlows(file)[0].pair);
  assert.notEqual(cases[0].pair, prepare(row.b)[0].pair);
  assert.throws(() => prepare(row.a.slice(0, 1)), /reference/);
  assert.throws(() => prepare([...row.a].reverse()), /reference state/);
  assert.throws(() => prepare([row.a[0], { state: 'detail', file: join(bundled, 'folio.png') }]), /viewport/);
  let n = 0;
  const run = (id: string, mode = 'ok') =>
    reviewPanel(cases, join(dir, id), 'mock', permission, (cwd: string, _m: string, prompt: string) => {
      const [item] = JSON.parse(prompt.split('\n').at(-1)!);
      assert.equal(item.reference[0].file, 'reference-1.png');
      assert.equal(item.reference[1].file, 'reference-2.png');
      const paths = [...item.alternatives.flatMap((v: any) => v.frames), ...item.reference].map((v) =>
        join(cwd, v.file),
      );
      if (mode === 'changed') writeFileSync(paths[4], 'changed');
      if (mode === 'omitted') paths.pop();
      const row = {
        index: 1,
        product: mode === 'missing' ? undefined : '1',
        task: 'tie',
        craft: 'tie',
        continuity: 'tie',
        why: 'Observed hierarchy.',
      };
      return [
        ...paths.map((Path) => ({
          step_update: {
            step_type: 'tool',
            state: 'DONE',
            tool_name: 'read_file',
            tool_info: { parameters: { Path } },
          },
        })),
        { result: { status: 'SUCCESS', conversation_id: 'case-' + ++n, response: JSON.stringify([row]) } },
      ];
    });
  const [out] = run('success');
  assert.deepEqual(out.referenceHashes, cases[0].referenceHashes);
  assert.equal(out.product, null);
  assert.equal(out.productStable, false);
  assert.equal(out.stable, false);
  assert.equal(out.craftStable, true);
  assert.throws(() => run('a', 'changed'), /Changed reference/);
  assert.throws(() => run('b', 'omitted'), /Missing or changed/);
  assert.throws(() => run('c', 'missing'), /Invalid vote/);
});
