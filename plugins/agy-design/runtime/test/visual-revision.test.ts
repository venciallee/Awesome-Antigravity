import { issueRevision, tallyRevision } from '../../evals/visual/revision-panel.mjs';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync, mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { bundled, json, png } from '../../evals/visual/core.mjs';
import { critique } from '../../evals/visual/critique.mjs';
import { reviewRevision, revisionPreference } from '../../evals/visual/revision.mjs';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { ensureDesignWorkspace } from '../src/storage/topology.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const share = '--share-reviewed-inputs';
const read = (file: string) => ({
  step_update: {
    step_type: 'tool',
    state: 'DONE',
    tool_name: 'read_file',
    tool_info: { parameters: { Path: file } },
  },
});
const reply = (value: unknown, n = 1) => ({
  result: { status: 'SUCCESS', conversation_id: 'session-' + n, response: JSON.stringify(value) },
});
test('standalone critique reads only the current work and cannot certify the design', (t) => {
  const dir = setup(t),
    file = join(dir, 'brief.json');
  writeFileSync(
    file,
    JSON.stringify({
      task: 'Find the start',
      frames: [{ state: 'cover', file: join(bundled, 'orbit.png') }],
    }),
  );
  const response = {
    observations: [{ index: 1, visible: 'Light focal point.' }],
    preserve: 'One main action.',
    priority: 'Competing elements.',
    alternatives: ['Lead with image.', 'Lead with title.'],
    verify: 'Test the transition.',
    approval: 'passed',
  };
  let called = 0;
  const run = (
    id: string,
    access?: string,
    alter?: (where: string) => void,
    messages: unknown[] = [read('1.png'), reply(response)],
  ) =>
    critique(file, join(dir, id), 'reviewer', access, (where: string, _model: string, p: string) => {
      called++;
      assert(!p.includes(dir) && !p.includes('orbit.png'));
      alter?.(where);
      return messages;
    });
  assert.throws(() => run('no'), /authorize/);
  assert.equal(called, 0);
  assert.throws(() => run('missing', share, undefined, [reply(response)]), /Missing/);
  assert.throws(() => run('changed', share, (d) => writeFileSync(join(d, '1.png'), 'altered')), /Changed/);
  assert.throws(
    () =>
      run('repeated', share, undefined, [
        read('1.png'),
        reply({ ...response, alternatives: ['same', 'same '] }),
      ]),
    /Repeated/,
  );
  const r = run('valid', share);
  assert.equal(r.feedback.observations[0].state, 'cover');
  assert(!('approval' in r.feedback));
  assert.deepEqual(json(join(dir, 'valid', 'critique.json')), r);
});
test('separate review dimensions and never prefer a revision over a known regression', () => {
  const result = (a: string | null, b: string | null, c: string | null, failed = false) =>
    revisionPreference([{ id: 'a', hashes: ['x', 'y'] }], [{ id: 'a', craft: a, task: b, continuity: c }], {
      regressions: failed ? ['tap'] : [],
    }).decision;
  assert.equal(result('y', 'y', 'y', true), 'repair-regression');
  assert.equal(result('y', 'x', 'tie'), 'reconcile');
  assert.equal(result('x', 'tie', 'x'), 'prefer-before');
  assert.equal(result('y', null, 'tie'), 'inconclusive');
  assert.equal(result('y', 'tie', 'y'), 'prefer-after');
  assert.equal(result('tie', 'tie', 'tie'), 'tie');
  assert.equal(result('y', 'neither', 'y'), 'recompose');
  assert.throws(() => result('foreign', 'y', 'tie'), /choice/);
});
test(
  'revision panel is pinned to the selected states of a live replay and rejects stale work',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = setup(t);
    ensureDesignWorkspace(root);
    const build = (color: string) =>
      upsertBoard(root, {
        id: 'collection',
        w: 390,
        h: 844,
        platform: 'web',
        html: '<button data-ue-id="enter" data-action="enter">Open</button><p data-ue-id="name" hidden>Gallery</p>',
        css: 'p{color:' + color + ';font-size:28px}button{width:120px;height:48px}',
        logicJs: 'onAction("enter",()=>{boardRoot.querySelector("p").hidden=false})',
      });
    build('#112233');
    const baseline = await runDesignProbe(root, {
      boardIds: ['collection'],
      saveDraft: true,
      interactionChecks: [
        {
          boardId: 'collection',
          click: 'enter',
          expect: [{ ueId: 'name', text: 'Gallery', change: 'appears' }],
        },
      ],
    });
    const baselineRunId = baseline.proof!.runId;
    build('#646812');
    const now = await runDesignProbe(root, { baselineRunId, repeatBaseline: true });
    const file = join(root, 'selection.json'),
      flow = {
        id: 'visit',
        task: 'Inspect the exhibit',
        group: 'web',
        frames: [
          { board: 'collection', state: 'intro' },
          { board: 'collection', state: 'open', phase: 'action', step: 1 },
        ],
      };
    const store = () =>
      writeFileSync(
        file,
        JSON.stringify({ workspace: '.', baselineRunId, runId: now.proof!.runId, flows: [flow] }),
      );
    store();
    const p = reviewRevision(file);
    assert.equal(p.declaredSteps, 1);
    assert(p.selections[0].a[1].file.includes('/steps/'));
    const folder = join(root, 'anonymous'),
      ballotFile = join(root, 'review.html');
    const issued = issueRevision(file, folder, 'seat-1', ballotFile);
    assert.equal(issued.fingerprint, p.fingerprint);
    const html = readFileSync(ballotFile, 'utf8');
    assert.ok(html.includes('data:image/png;base64,'));
    for (const hidden of [p.fingerprint, baselineRunId, now.proof!.runId, root, 'seat-1', 'steps/'])
      assert.ok(!html.includes(hidden));
    const assignment = json(join(folder, 'keys', readdirSync(join(folder, 'keys'))[0]!));
    const { ticket, swap } = assignment.map[0];
    const response = join(root, 'ballot.json');
    writeFileSync(
      response,
      JSON.stringify({
        token: assignment.token,
        answers: [
          {
            ticket,
            first: { craft: '0', task: '2', delivery: '3' },
            second: { color: '1', type: '2' },
          },
        ],
      }),
    );
    const tally = tallyRevision(file, folder, [response]);
    assert.equal(tally.reviewers, 1);
    assert.equal(tally.counts[0]!.totals.craft[swap ? 'after' : 'before'], 1);
    assert.equal(tally.counts[0]!.totals.delivery.neither, 1);
    assert.equal(tally.counts[0]!.totals.task.tie, 1);
    assert.equal(tally.counts[0]!.totals.color[swap ? 'before' : 'after'], 1);
    assert.throws(() => tallyRevision(file, folder, [response, response]), /Duplicate/);
    assert.throws(() => issueRevision(file, folder, 'seat-1', join(root, 'duplicate.html')), /Separate/);
    let calls = 0;
    const check = (hash: string, out: string, onRead?: () => void) =>
      reviewRevision(
        file,
        join(root, out),
        'reviewer',
        share,
        hash,
        (_dir: string, _model: string, prompt: string) => {
          calls++;
          assert(!prompt.includes('collection') && !prompt.includes('steps/') && !prompt.includes(root));
          onRead?.();
          return [
            read('1-1-1.png'),
            read('1-1-2.png'),
            read('1-2-1.png'),
            read('1-2-2.png'),
            reply(
              [{ index: 1, craft: 'tie', task: 'tie', continuity: 'tie', why: 'Similar layout.' }],
              calls,
            ),
          ];
        },
      );
    flow.task = 'Changed brief';
    store();
    assert.throws(() => tallyRevision(file, folder, [response]), /match this revision/);
    assert.throws(() => check(p.fingerprint, 'no'), /fingerprint/);
    assert.equal(calls, 0);
    flow.task = 'Inspect the exhibit';
    store();
    assert.equal(check(p.fingerprint, 'ok').decision, 'tie');
    const feedback = json(join(root, 'ok/feedback.json'));
    const first = feedback.review[0];
    assert.equal(feedback.fingerprint, p.fingerprint);
    assert.deepEqual(first.opinions[0].presentation, [...first.opinions[1].presentation].reverse());
    assert(!JSON.stringify(feedback).includes(root));
    for (const [i, side] of ['a', 'b'].entries())
      assert.deepEqual(
        first.files[i].map((file: string) => png(join(root, 'ok', file)).hash),
        p.selections[0][side].map((item: { sha256: string }) => item.sha256),
      );
    assert(!existsSync(join(root, '.design', '.eval', now.proof!.runId, 'reviews.json')));
    assert.throws(() => check(p.fingerprint, 'stale', () => build('#440088')), /Stale/);
    assert(!existsSync(join(root, 'stale', 'revision.json')));
  },
);

test('a lost action can be diagnosed locally without a delivery vote or a passing comparison', {
  skip:!findChromiumBinary()
},async t=>{
  const root=setup(t);
  ensureDesignWorkspace(root);
  const board={id:'catalog',platform:'web' as const,w:520,h:510,
    css:'button{padding:12px}main{padding:18px}',logicJs:'onAction("read",()=>boardRoot.querySelector("output").textContent="Complete");onAction("undo",(_,e)=>e.textContent="Restored")'};
  const html='<main><button data-ue-id="read" data-action="read">Open</button><output data-ue-id="status">Pending</output></main>';
  upsertBoard(root,{...board,html:html+'<button data-ue-id="undo" data-action="undo">Undo</button>'});
  const base=await runDesignProbe(root,{saveDraft:true,boardIds:['catalog'],interactionChecks:[
    {boardId:'catalog',click:'read',expect:[{ueId:'status',text:'Complete'}]}]});
  const baselineRunId=base.proof!.runId;
  upsertBoard(root,{...board,html});
  const current=await runDesignProbe(root,{baselineRunId,repeatBaseline:true});
  assert.equal(current.comparison?.status,'regressed');
  const plan={workspace:'.',baselineRunId,runId:current.proof!.runId,flows:[{id:'visit',group:'web',task:'Locate the result',frames:[
    {board:'catalog',state:'List'},{board:'catalog',state:'Detail',phase:'action',step:1,target:'read'}]}]};
  const file=join(root,'plan.json'),folder=join(root,'assign'),page=join(root,'blind.html');
  const save=(extra:object)=>writeFileSync(file,JSON.stringify({...plan,...extra}));
  save({});
  assert.throws(()=>issueRevision(file,folder,'seat-1',page),/review evidence/);
  save({diagnostic:true});
  assert.throws(()=>reviewRevision(file),/review evidence|diagnostic/i);
  const packet=issueRevision(file,folder,'seat-1',page);
  assert.equal(packet.diagnostic,true);
  assert.equal(packet.blocked,true);
  assert.ok(packet.regressions.includes('catalog/auto/undo'));
  const source=readFileSync(page,'utf8');
  assert.ok(!source.includes('catalog/auto/undo')&&!source.includes(plan.runId));
  const key=json(join(folder,'keys',readdirSync(join(folder,'keys'))[0]!));
  const vote=join(root,'vote.json');
  const {ticket,swap}=key.map[0],after=String(1-swap);
  writeFileSync(vote,JSON.stringify({token:key.token,answers:[{ticket,first:{craft:after,task:after},second:{color:after,type:after}}]}));
  const forged = json(vote);
  forged.answers[0].first.delivery=after;
  const invalid=join(root,'invalid.json');
  writeFileSync(invalid,JSON.stringify(forged));
  assert.throws(()=>tallyRevision(file,folder,[invalid]),/delivery vote/);
  const result=tallyRevision(file,folder,[vote]);
  assert.equal(result.counts[0]!.totals.craft.after,1);
  assert.equal(result.counts[0]!.totals.delivery,undefined);
  assert.equal(result.blocked,true);
  assert.ok(result.regressions.includes('catalog/auto/undo'));
  assert.throws(()=>reviewRevision(file),/review evidence|diagnostic/i);
  save({});
  assert.throws(()=>tallyRevision(file,folder,[vote]));
  save({diagnostic:true});
  writeFileSync(join(root,'.design','.eval',baselineRunId,'shots','catalog.png'),'altered');
  assert.throws(()=>tallyRevision(file,folder,[vote]),/evidence|capture|image/i);
  assert.ok(!existsSync(join(root,'.design','.eval',plan.runId,'reviews.json')));
});
