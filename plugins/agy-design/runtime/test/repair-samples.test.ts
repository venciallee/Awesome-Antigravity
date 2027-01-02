import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { repairSamples } from '../src/eval/repair.ts';
import type { InteractionResult } from '../src/eval/action-probes.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

test('failed visibility reports the shared scroll window and omits independent results and user copy', {
  skip: !findChromiumBinary(),
}, async t=>{
  const root=mkdtempSync(join(tmpdir(),'reading-window-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  ensureDesignWorkspace(root);
  upsertBoard(root,{id:'choices',platform:'web',w:600,h:700,
    html:'<main><button data-ue-id="start" data-action="select">Choose</button>'+
      '<section><div data-ue-id="first">First</div><div data-ue-id="other">Second</div></section>'+
      '<output data-ue-id="result">Pending</output></main>',
    css:'section{height:130px;overflow-y:auto}section div{height:480px}button{min-height:48px}',
    logicJs:'onAction("select",()=>boardRoot.querySelector("output").textContent="Synthetic example")'});
  const server=createDesignMcpServer({defaultWorkspaceRoot:root});
  const response=await server.handleMessage({id:1,jsonrpc:'2.0',method:'tools/call',params:{
    name:'design_probe',arguments:{boardIds:['choices'],layers:[3],interactionChecks:[{
      boardId:'choices',click:'start',expect:[
        {ueId:'other',text:'Second'},{ueId:'first',text:'First'},
        {ueId:'result',text:'Synthetic example',change:'updates'},
      ],
    }]},
  }});
  const r=response?.result as {content:{text:string}[];structuredContent:{interactions:InteractionResult[]}};
  const sample=r.structuredContent.interactions[0]!;
  assert.equal(sample.passed,false);
  assert.deepEqual(sample.repair?.readingWindow,{targets:2,span:960,available:130,clippedBy:'container'});
  assert(!JSON.stringify(sample.repair).includes('Synthetic example'));
  assert.match(replyText(r.content),/full result boxes/);
  assert.match(replyText(r.content),/replay-recipes\.md/);
  assert.doesNotMatch(replyText(r.content),/layout-scale\.md/);
  const verified=await server.handleMessage({id:2,jsonrpc:'2.0',method:'tools/call',params:{
    name:'design_probe',arguments:{boardIds:['choices'],layers:[3],interactionChecks:[{
      boardId:'choices',click:'start',expect:[{ueId:'result',text:'Synthetic example',change:'updates'}],
    }]},
  }});
  const ok=verified?.result as {content:{text:string}[];structuredContent:{interactions:InteractionResult[]}};
  assert.ok(ok.structuredContent.interactions.some(s=>s.mode==='journey'&&s.passed));
  assert.doesNotMatch(replyText(ok.content),/replay-recipes\.md|layout-scale\.md/);
});

test('the paired success must match the board and occurrence; keep distinct failure kinds and scales', () => {
  const step: InteractionResult = {
    boardId: 'x',
    click: 'save',
    mode: 'journey',
    passed: true,
    screenshot: 'one.png',
    detail: '',
  };
  const trouble: InteractionResult = {
    ...step,
    passed: false,
    narrowScale: 1,
    repair: { target: 'notice', kind: 'outside', viewport: [320, 740], trigger: [], result: [] },
    screenshot: 'fail.png',
  };
  const samples = repairSamples(
    [
      { ...step, boardId: 'y' },
      { ...step, mode: 'auto' },
      step,
      { ...step, screenshot: 'two.png' },
      { ...step, narrowScale: 1, returnScreenshot: 'back.png' },
      trouble,
      ...Array.from({ length: 8 }, () => trouble),
      { ...trouble, narrowScale: 2, screenshot: 'large.png' },
      { ...trouble, boardId: 'z', repair: { ...trouble.repair!, kind: 'covered' } },
    ],
    'run/',
  );
  assert.equal(samples.length, 6);
  assert.equal(samples[0]!.previous, 'run/back.png');
  assert.equal(samples[0]!.passing, 'run/two.png');
  assert.equal(samples[1]!.board, 'z');
  assert.equal(samples[1]!.passing, undefined);
  assert.equal(samples[2]!.image, 'run/large.png');
  assert.equal(samples[2]!.passing, 'run/one.png');
  assert.equal(samples[3]!.passing, undefined);
});

test(
  'browser keeps the original failed expectations and exposes measurements without copying the displayed value',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'repair-probe-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root, { activePacks: [] });
    const ids = ['outside', 'covered', 'removed', 'before'];
    for (const id of ids)
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 700,
        h: 540,
        html: '<main data-mobile-layout="reflow"><button data-action="edit" data-ue-id="edit">Change</button><div data-ue-id="summary">Internal-Example <span>Detail</span></div><aside></aside></main>',
        css:
          'button,div{font:1rem/1.4 sans-serif;display:block;padding:10px}aside{display:none}@media(max-width:350px){' +
          (id === 'outside'
            ? 'main.changed div{margin-top:1200px}'
            : id === 'before'
              ? 'main:not(.changed) div{margin-top:1200px}'
              : id === 'covered'
                ? 'main.changed aside{display:block;position:fixed;inset:0;background:white}'
                : 'main.changed span{display:none}') +
          '}',
        logicJs:
          "onAction('edit',()=>{boardRoot.querySelector('main').className='changed';boardRoot.querySelector('button').textContent='Updated'})",
      });
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const response = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'design_probe',
        arguments: {
          workspaceRoot: root,
          boardIds: ids,
          layers: [3],
          saveDraft: true,
          interactionChecks: ids.map((boardId) => ({
            boardId,
            click: 'edit',
            narrowReplay: true,
            expect: [{ ueId: 'summary', text: 'Internal-Example', change: 'unchanged' }],
          })),
        },
      },
    });
    const { content, structuredContent: r } = response!.result as {
      content: { text: string }[];
      structuredContent: { interactions: InteractionResult[]; proof: { runId: string }; passed: boolean };
    };
    assert.equal(r.passed, false);
    const steps = r.interactions.filter((s) => s.mode === 'journey');
    assert.equal(steps.length, 12);
    assert.equal(steps.filter((s) => s.passed).length, 4, JSON.stringify(steps));
    const sample = (boardId: string) =>
      steps.find((s) => s.boardId === boardId && s.narrowScale === 2)!.repair!;
    assert.equal(sample('removed').kind, 'retained');
    assert.equal(sample('removed').extra, 'removed');
    assert.equal(sample('covered').kind, 'covered');
    assert.equal(sample('before').kind, 'absent-before');
    assert.equal(sample('outside').kind, 'outside');
    assert(sample('outside').result[1]! >= 740);
    assert(sample('before').before![1]! >= 740);
    assert.deepEqual(sample('outside').viewport, [320, 740]);
    const group = repairSamples(steps, '.design/.eval/' + r.proof.runId + '/');
    assert.deepEqual(
      new Set(group.map((s) => s.repair.kind)),
      new Set(['outside', 'retained', 'covered', 'absent-before']),
    );
    for (const s of group) {
      assert(s.passing && existsSync(join(root, s.passing)));
      assert(existsSync(join(root, s.image)));
    }
    assert(!JSON.stringify(group).includes('Internal-Example'));
    assert.match(replyText(content), /Compare action failures/);
    assert.match(replyText(content), /two consecutive changes/);
    assert.match(replyText(content), /surrounding text/);
  },
);

test('boxless ancestors do not crop a result or its expansion, but their scroll parent still can', {
  skip: !findChromiumBinary(),
}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'result-window-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const ids = ['flat', 'expanded', 'boxed', 'outer'];
  for (const id of ids) {
    upsertBoard(root,{
      id,platform:'web',w:520,h:620,
      html:'<main><button data-ue-id="show" data-action="test">Next</button>'+
        '<section><aside><div data-ue-id="notice">Before</div></aside></section></main>',
      css:'button{height:50px}aside{display:contents;overflow:hidden;position:relative}div{height:50px}' +
        (id==='boxed'?'aside{display:block;height:12px}':'') +
        (id==='outer'?'section{height:12px;overflow:hidden}aside{position:absolute}':''),
      logicJs:'onAction("test",()=>{const el=boardRoot.querySelector("div");el.textContent="After";el.style.height="130px";})',
    });
  }
  const server = createDesignMcpServer({defaultWorkspaceRoot:root});
  const response = await server.handleMessage({id:1,jsonrpc:'2.0',method:'tools/call',params:{
    name:'design_probe',arguments:{workspaceRoot:root,boardIds:ids,layers:[1,3],
      interactionChecks:ids.map(boardId=>({boardId,click:'show',expect:[{ueId:'notice',text:'After'}],
        ...(boardId==='expanded'?{resize:{ueId:'notice',axis:'height',minDelta:64}}:{})})),
    },
  }});
  const result=response?.result as {structuredContent:{interactions:InteractionResult[]}};
  const steps=result.structuredContent.interactions.filter(s=>s.mode==='journey');
  assert.deepEqual(ids.map(id=>steps.find(s=>s.boardId===id)?.passed),[true,true,false,false],
    JSON.stringify(steps.map(s=>[s.boardId,s.detail])));
});
