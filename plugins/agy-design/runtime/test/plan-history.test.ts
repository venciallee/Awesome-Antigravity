import { replyText } from './reply-text.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { ensureDesignWorkspace, sha256Hex } from '../src/storage/topology.ts';
import { recentChecks } from '../src/eval/plan-history.ts';
import { runDesignProbe } from '../src/eval/index.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'panel-plans-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root, { activePacks: [] });
  const dir = join(root, '.design', '.eval');
  const call = async (name: string, args: Record<string, unknown>) => {
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const response = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { workspaceRoot: root, ...args } },
    });
    const reply = response?.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: Record<string, any>;
    };
    if (reply.isError) throw Error(reply.content[0]!.text);
    return reply;
  };
  return { root, dir, call };
}

test('saved checks retain the latest distinct plans and never surface other inputs', (t) => {
  const { root, dir } = fixture(t);
  function add(
    n: number,
    click: string,
    options: { board?: string; corrupt?: boolean; layers?: number[] } = {},
  ) {
    const runId = 'run-' + n,
      folder = join(dir, runId);
    mkdirSync(folder, { recursive: true });
    const boardId = options.board ?? 'rooms',
      check = { boardId, click, expect: [{ ueId: 'total', text: 'private example' }] };
    const replay = {
      interactionChecks: [check],
      journeys: [],
      playbackChecks: [],
      activePacks: [],
      layers: options.layers ?? [1, 3],
      evidenceProfile: 'draft',
    };
    const planHash = sha256Hex(JSON.stringify(Object.values(replay)));
    const report = {
      proof: { runId, planHash, boardIds: [boardId], build: 'current', status: 'failed' },
      replay,
      interactions: [
        { boardId, mode: 'auto', click: 'test', passed: true },
        { boardId, mode: 'journey', click, narrowScale: 2, passed: false },
      ],
      findings: [],
      playback: [],
      routes: [],
    };
    if (options.corrupt) check.expect[0]!.text = 'changed';
    writeFileSync(join(folder, 'report.json'), JSON.stringify(report));
  }
  add(9, 'east');
  add(11, 'west');
  add(15, 'east');
  add(16, 'outside', { board: 'separate' });
  add(18, 'changed', { corrupt: true });
  add(20, 'legacy', { layers: [1, 2, 3] });
  symlinkSync(join(dir, 'run-15'), join(dir, 'run-22'), 'dir');
  const visible = () => recentChecks(root, ['rooms'], ['rooms', 'separate'], 'current');
  const result = visible()!;
  assert.deepEqual(
    result.plans.map((p) => p.runId),
    ['run-15', 'run-11'],
  );
  assert(result.partial);
  assert.equal(result.plans[0]!.checkedSteps, 1);
  assert.equal(result.plans[0]!.failedSteps, 1);
  assert.equal(result.plans[0]!.matchesBuild, true);
  assert.equal(result.plans[0]!.firstFailure?.scale, 2);
  assert(!JSON.stringify(result).includes('private example'));
  assert(!JSON.stringify(result).includes('outside'));
  assert.equal(recentChecks(root, ['rooms'], ['rooms'], 'new')!.plans[0]!.matchesBuild, false);
  for (let i = 23; i <= 30; i++) add(i, 'item-' + i);
  const truncated = visible()!;
  assert.equal(truncated.plans.length, 6);
  assert(truncated.partial);
  assert.equal(truncated.plans[0]!.runId, 'run-30');
});

test('author gets the previous button ID after a whole-board replacement or HTML patch', async t=>{
  const { call } = fixture(t);
  const a = await call('design_upsert_board',{id:'panel',html:'<button aria-label="Synthetic label">Act</button>'});
  assert(!a.content[0]!.text.includes('FLOW-BUTTON-CHANGE'));
  const b = await call('design_upsert_board',{id:'panel',html:'<button data-ue-id="second" aria-label="Synthetic label">Act</button>'});
  assert(b.content[0]!.text.includes('possible rename to second'));
  assert(!b.content[0]!.text.includes('Synthetic label'));
  const css = await call('design_upsert_board',{id:'panel',css:'button { color: navy }'});
  assert(!css.content[0]!.text.includes('FLOW-BUTTON-CHANGE'));
  const c = await call('design_patch_board',{boardId:'panel',html:'<span>Act</span>'});
  assert(c.content[0]!.text.includes('FLOW-BUTTON-CHANGE'));
  assert(c.structuredContent.interactionWarnings.some((w:any)=>w.message.includes('second')));
});

test('probe creation refuses unsupported layers before an unreplayable report is written', async (t) => {
  const { root, call } = fixture(t);
  await assert.rejects(runDesignProbe(root, { layers: [1, 2, 3] as any }), /Unsupported probe layer/);
  await assert.rejects(call('design_probe', { layers: [2] }), /layer|enum/);
  await assert.rejects(call('design_probe', { layers: '3' }), /layer|array/);
});

test(
  'reopening the board recovers both working and failing workflows and leaves their evidence intact',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root, dir, call } = fixture(t);
    const save = (word: string) =>
      upsertBoard(root, {
        id: 'gallery',
        platform: 'web',
        w: 640,
        h: 480,
        html: '<button data-ue-id="open" data-action="visit">Visit</button><output data-ue-id="show">Closed</output>',
        css: 'button{min-height:48px;min-width:120px}',
        logicJs: `onAction('visit',()=>boardRoot.querySelector("output").textContent="${word}")`,
      });
    save('Open');
    upsertBoard(root, { id: 'separate', platform: 'web', html: '<p>Other work</p>' });
    const plan = (text: string) => ({
      boardIds: ['gallery'],
      saveDraft: true,
      interactionChecks: [{ boardId: 'gallery', click: 'open', expect: [{ ueId: 'show', text }] }],
    });
    const first = await call('design_probe', plan('Reserved'));
    const second = await call('design_probe', plan('Open'));
    const id = first.structuredContent.proof.runId;
    assert.equal(second.structuredContent.recentChecks.plans.length, 2);
    assert.equal(second.structuredContent.scopeDifferences[0].changed[0].click, 'open');
    assert.equal(second.structuredContent.scopeDifferences[0].missing.length, 0);
    assert(!JSON.stringify(second.structuredContent.scopeDifferences).includes('Reserved'));
    assert(replyText(second.content).includes(id));
    const latest = join(dir, 'latest.json'),
      prior = readFileSync(latest);
    const read = (boardId: string) =>
      call('design_get_manifest', { boardId, view: 'studio', taskKind: 'edit' });
    const a = (await read('gallery')).structuredContent.recentChecks;
    assert.equal(a.plans.find((p: any) => p.runId === id).failedSteps, 1);
    assert.equal(a.plans[0].failedSteps, 0);
    assert(!JSON.stringify(a).includes('Reserved'));
    assert.equal((await read('separate')).structuredContent.recentChecks, undefined);
    save('Reserved');
    assert((await read('gallery')).structuredContent.recentChecks.plans.every((p: any) => !p.matchesBuild));
    assert.deepEqual(readFileSync(latest), prior);
    const replay = await call('design_probe', { baselineRunId: id, repeatBaseline: true });
    assert(replay.structuredContent.interactions.some((s: any) => s.mode === 'journey' && s.passed));
    assert.equal(replay.structuredContent.recentChecks.plans.length, 2);
    assert.equal(replay.structuredContent.recentChecks.plans.filter((p: any) => p.matchesBuild).length, 1);
    const last = JSON.parse(readFileSync(latest, 'utf8'));
    last.replay.interactionChecks[0].expect[0].text = 'Tampered';
    writeFileSync(join(dir, last.runId, 'report.json'), JSON.stringify(last));
    const changed = (await read('gallery')).structuredContent;
    assert.equal(changed.probe.canReplay, false);
    assert(changed.recentChecks.partial);
    assert(!changed.recentChecks.plans.some((p: any) => p.runId === last.runId));
  },
);
