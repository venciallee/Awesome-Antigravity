import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { agreement } from '../../evals/visual/agreement.mjs';
import { reviewPanel } from '../../evals/visual/model-review.mjs';
import { bundled, json, loadFlows, loadCases, png } from '../../evals/visual/core.mjs';

for (const flow of [true, false]) {
  test(
    'independent model opinions keep disagreement distinct from order effects ' + (flow ? 'flow' : 'still'),
    (t) => {
      const root = mkdtempSync(join(tmpdir(), 'agreement-'));
      t.after(() => rmSync(root, { force: true, recursive: true }));
      const path = join(root, 'manifest.json');
      const first = join(bundled, 'orbit.png'),
        second = join(bundled, 'orbit-alt.png');
      const seq = (file: string) =>
        flow
          ? [
              { state: 'home', file: first },
              { state: 'detail', file },
            ]
          : file;
      writeFileSync(
        path,
        JSON.stringify([
          { id: 'museum', group: 'web', task: 'Compare room legibility', a: seq(first), b: seq(second) },
        ]),
      );
      const cases = (flow ? loadFlows : loadCases)(path);
      let serial = 0;
      function review(id: string, model: string, conflict = false) {
        const dest = join(root, id);
        reviewPanel(
          cases,
          dest,
          model,
          '--share-reviewed-inputs',
          (cwd: string, _: string, prompt: string) => {
            const input = JSON.parse(prompt.split('\n').at(-1)!)[0];
            const files: string[] = flow
              ? input.alternatives.flatMap((p: { frames: { file: string }[] }) => p.frames.map((t) => t.file))
              : input.files;
            const a = png(join(cwd, files[flow ? 1 : 0]!)).hash === png(first).hash ? '1' : '2';
            const choice = {
              index: 1,
              task: conflict ? '1' : a,
              craft: conflict ? 'neither' : a,
              continuity: 'tie',
              why: 'Both have visible labels.',
            };
            return [
              ...files.map((file) => ({
                step_update: {
                  step_type: 'tool',
                  state: 'DONE',
                  tool_name: 'read_file',
                  tool_info: { parameters: { Path: file } },
                },
              })),
              {
                result: {
                  conversation_id: 'session-' + ++serial,
                  status: 'SUCCESS',
                  response: JSON.stringify([choice]),
                },
              },
            ];
          },
        );
        return dest;
      }
      const a = review('one', 'model-one'),
        b = review('two', 'model-two', true),
        c = review('three', 'model-three');
      assert.throws(() => agreement(cases, [a]), /at least two/);
      assert.throws(() => agreement(cases, [a, a]), /different model/);
      const result = agreement(cases, [a, b]);
      assert.equal(result.sessions, 4);
      assert.equal(result.trials[0].decisions.task, 'order-sensitive');
      assert.equal(result.trials[0].decisions.craft, 'model-disagreement');
      assert.equal(result.trials[0].decisions.continuity, flow ? 'tie' : undefined);
      assert.equal(agreement(cases, [a, c]).trials[0].decisions.craft, 'a');
      const seen = new Set<string>();
      agreement(cases, [a, c], seen);
      assert.throws(() => agreement(cases, [b, c], seen), /reused/);
      assert.equal(seen.size, 4);
      const record = join(c, 'first-1.json');
      const original = json(record);
      writeFileSync(
        record,
        JSON.stringify({ ...original, rows: [{ ...original.rows[0], task: 'neither' }] }),
      );
      assert.throws(() => agreement(cases, [a, c]), /Changed/);
      writeFileSync(record, JSON.stringify(original));
      const image = join(c, 'first-1', flow ? '1-1-2.png' : '1-1.png');
      copyFileSync(png(image).hash === png(first).hash ? second : first, image);
      assert.throws(() => agreement(cases, [a, c]), /reviewer image/);
    },
  );
}
