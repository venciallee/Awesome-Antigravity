import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runDesignProbe } from '../src/eval/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { look, perceive } from '../src/eval/perception.ts';
import { calibration } from '../../evals/visual/calibration.mjs';
import { matchReferences, inspect, compareSurface } from '../../evals/visual/inspect.mjs';
import { png, bundled } from '../../evals/visual/core.mjs';
const live = { skip: !findChromiumBinary() };
const file = 'orbit.png',
  asset = png(join(bundled, file));
const query = {
  task: 'read',
  state: 'open',
  theme: 'dark',
  platform: 'web',
  textScale: 1,
  width: asset.w,
  height: asset.h,
};
const ref = {
  ...query,
  approved: true,
  kind: 'project',
  file,
  sha256: asset.hash,
  source: 'Example',
  strength: 'One signal',
  limit: 'No action proof',
};
test('state comparison respects counts, component state order, locale and missing evidence', () => {
  const required = [
    { role: 'entry', count: 2, states: ['saved', 'new'], fullyVisible: true },
    { role: 'submit', count: 0 },
  ];
  const roles = [
    { role: 'entry', state: 'saved', complete: true },
    { role: 'entry', state: 'new', complete: true },
  ];
  assert.equal(compareSurface(required, { roles }).status, 'matched');
  assert.equal(compareSurface(required, { roles: roles.slice().reverse() }).status, 'mismatch');
  assert.equal(compareSurface(required, { roles: [...roles, { role: 'submit' }] }).status, 'mismatch');
  assert.equal(compareSurface(required, { roles, incomplete: true }).status, 'unverified');
  assert.equal(compareSurface(required, undefined).status, 'unverified');
  assert.equal(compareSurface(undefined, undefined).status, 'unspecified');
  assert.throws(() => compareSurface([{ role: 'entry', count: 0 }], { roles }));
  assert.throws(() => compareSurface([{ role: 'entry', count: 2, states: ['new'] }], { roles }));
  assert.equal(
    matchReferences({ ...query, locale: 'en' }, [{ ...ref, locale: 'fr' }], bundled, 'other').length,
    0,
  );
  assert.equal(matchReferences({ ...query, locale: 'en' }, [ref], bundled, 'other').length, 0);
  assert.equal(
    matchReferences({ ...query, locale: 'en' }, [{ ...ref, locale: 'en' }], bundled, 'other').length,
    1,
  );
  roles[1]!.complete = false;
  assert.equal(compareSurface(required, { roles }).status, 'mismatch');
  assert.equal(compareSurface([{ role: 'entry', count: 2 }], { roles }).status, 'matched');
});

test('references require permission, state, task, device, theme and actual dimensions', () => {
  const match = (r: object) => matchReferences(query, [r], bundled, 'other');
  assert.equal(match(ref).length, 1);
  for (const key of Object.keys(query)) assert.equal(match({ ...ref, [key]: 'different' }).length, 0);
  assert.equal(match({ ...ref, approved: false }).length, 0);
  assert.equal(matchReferences(query, [ref], bundled, asset.hash).length, 0);
  assert.throws(() => match({ ...ref, sha256: 'changed' }));
  assert.throws(() => match({ ...ref, limit: '' }));
});
test('selections preserve disagreement, missing votes, multi-select, ties and role boundaries', () => {
  const frames = (n: number) => [{ file: 's' + n, sha256: '' }];
  const opts = ['a', 'b'].map((id, i) => ({ id, frames: frames(i) }));
  const votes = { craft: ['b', 'a'], task: ['a'], delivery: ['b'], type: 'tie', color: ['a'] };
  const trial = {
    id: 'read',
    group: 'test',
    states: ['start'],
    human: { craft: ['a', 'b'], task: ['a'], delivery: 'neither', type: 'tie' },
    first: { order: ['a', 'b'], votes },
    reverse: { order: ['b', 'a'], votes: { ...votes, task: ['b'] } },
    options: opts,
  };
  const run = () => calibration({ model: 'demo', role: 'user', trials: [trial] }, bundled);
  for (const [i, n] of [file, 'field.png'].entries())
    opts[i]!.frames = [{ file: n, sha256: png(join(bundled, n)).hash }];
  const result = run();
  assert.equal(result.overall.craft.exact, 1);
  assert.equal(result.overall.task.unstable, 1);
  assert.equal(result.overall.type.exact, 1);
  assert.equal(result.overall.color.missing, 1);
  assert.equal(result.overall.delivery.selectedAfterRejection, 1);
  assert.equal(result.blind, false);
  trial.reverse.order = ['a', 'b'];
  assert.throws(run, /order/);
  trial.reverse.order = ['b', 'a'];
  opts[0]!.frames[0]!.sha256 = 'changed';
  assert.throws(run, /Changed/);
});
test(
  'probe look attaches a single frozen frame at four perceptual scales and refuses stale facts',
  live,
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'look-'));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const board = {
      id: 'example',
      platform: 'web' as const,
      w: 320,
      h: 740,
      html: '<main><button data-ue-id="read" data-design-role="command" data-state="ready">Sensitive sample</button><div hidden data-design-role="hidden"></div><section data-ue-id="track"><span>Text</span></section><div style="margin-top:900px" data-design-role="command" data-state="new">Offscreen</div></main>',
      css: 'main{min-height:740px;background:#234567}section{width:200px;overflow-x:auto}span{display:block;width:350px;font:12px/18px monospace}',
    };
    upsertBoard(root, board);
    const r = await runDesignProbe(root, { boardIds: [board.id] });
    const id = r.proof!.runId;
    const result = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'design_get_manifest',
        arguments: { workspaceRoot: root, view: 'review', boardId: board.id, runId: id, look: true },
      },
    });
    const response = result!.result as {
      isError?: boolean;
      content: { type: string; text?: string; data?: string }[];
    };
    assert.ok(!response.isError, response.content[0]?.text);
    assert.equal(response.content.filter((c) => c.type === 'image').length, 4);
    const packet = JSON.parse(response.content[0]!.text!);
    assert.deepEqual(packet.marks.viewport, [320, 740]);
    assert.equal(packet.outline[0].id, 'read');
    assert.deepEqual(packet.surface.roles, [
      { role: 'command', state: 'ready', complete: true },
      { role: 'command', state: 'new', complete: false },
    ]);
    assert.equal(packet.reading.tracks.find((r: { id: string }) => r.id === 'track').travel, 150);
    assert.equal(packet.reading.bands.length, 6);
    assert.equal(packet.pictures[0].width, 320);
    assert.equal(packet.color.swatches[0].hex, '#234567');
    assert.ok(packet.color.swatches[0].area > 90);
    assert.ok(!response.content[0]!.text!.includes('Sensitive sample'));
    const dir = join(root, '.design', '.eval', id);
    const path = join(dir, 'report.json'),
      original = readFileSync(path),
      report = JSON.parse(original.toString());
    report.observations.example.marks.controls = 500;
    writeFileSync(path, JSON.stringify(report));
    await assert.rejects(look(root, id, board.id), /changed/);
    writeFileSync(path, original);
    upsertBoard(root, { ...board, html: '<p>Later</p>' });
    await assert.rejects(look(root, id, board.id), /Stale/);
  },
);
test('blank preview and runtime errors are surfaced without copying console data', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'empty-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  upsertBoard(root, {
    id: 'blank',
    platform: 'web',
    w: 320,
    h: 480,
    html: '<div></div><script>console.error("private-log")</script>',
  });
  const run = await runDesignProbe(root, { boardIds: ['blank'] });
  const { packet } = await look(root, run.proof!.runId, 'blank');
  assert.ok(packet.marks.reasons.includes('content not confirmed'));
  assert.ok(packet.marks.reasons.includes('runtime errors'));
  assert.ok(!JSON.stringify(packet).includes('private-log'));
});
test('standalone image cannot certify startup or supply a mismatched viewport', live, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'archive-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, 'brief.json');
  const capture = { file: join(bundled, file), sha256: asset.hash };
  writeFileSync(path, JSON.stringify({ query, capture }));
  const r = await inspect(path, join(root, 'out'));
  assert.equal(r.coverage, 'missing');
  const html = readFileSync(join(root, 'out', 'index.html'), 'utf8');
  assert.ok(html.includes('subject-blur.png') && html.includes('没有同条件参照') && !html.includes(root));
  assert.equal(r.subject.marks, undefined);
  await assert.rejects(perceive(readFileSync(capture.file), asset.w + 1, asset.h), /match/);
});
