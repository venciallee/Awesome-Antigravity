import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { reviewHighlights } from '../src/eval/index.ts';
import { rowChanges } from '../src/eval/row-changes.ts';

test('row observations match identity and group, never list position or ambiguous items', () => {
  const row = (id: string, height=60, lines=2, treatment='control') =>
    ({id,height,lines,treatment,actionWidth:65,textToAction:140});
  const sample = (rows:ReturnType<typeof row>[], group='items') => [{group,role:'entry',rows}];
  const before=sample([row('alpha'),row('beta')]);
  const after=sample([row('beta'),row('alpha',80,3)]);
  const compare=(a:typeof before,b:typeof before)=>rowChanges(a,b,'draft','step.png');
  const changed=compare(before,after);
  assert.equal(changed.length,1);
  assert.equal(changed[0]?.ueId,'alpha');
  assert.match(changed[0]!.message,/2 to 3 text lines, 60 to 80px high/);
  assert.equal(changed[0]?.severity,'P2');
  for (const other of [
    sample([row('alpha',80,2)]), sample([row('alpha',60,3)]),
    sample([row('alpha',80,3)],'other'),sample([row('other',80,3)]),
    sample([row('alpha',80,3),row('alpha')]),
  ]) assert.deepEqual(compare(before,other),[]);
  assert.deepEqual(compare(sample([row('alpha'),row('alpha')]),after),[]);
  assert.match(compare(before,sample([row('alpha',60,2,'row')]))[0]!.message,/control to row/);
});

test('live observations reference only captured successful frames, without copying content', {
  skip:!findChromiumBinary(),
},async t=>{
  const root=mkdtempSync(join(tmpdir(),'row-state-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const render=(id:string)=>`<article data-ue-id="${id}" data-design-role="item">
    <div><div>Label</div><div>Ready</div><div class="more" hidden>extra-private-copy</div></div>
    <button type="button" data-action="run" data-ue-id="run-${id}">Apply</button></article>`;
  const html='<main data-ue-id="items">'+render('left')+render('right')+'</main><p data-ue-id="status">Waiting</p>';
  const css='main{padding:16px}article{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;font:16px/20px sans-serif}button{width:65px;height:44px}';
  const logicJs=`function update(){
    boardRoot.querySelector('.more').hidden=false;
    boardRoot.querySelector('p').textContent='Done';
  }
  onAction('run',update); window.addEventListener('keydown',update);`;
  for (const id of ['one','miss'])upsertBoard(root,{id,platform:'web',w:520,h:660,html,css,logicJs});
  const server=createDesignMcpServer({defaultWorkspaceRoot:root});
  const expect=(text:string)=>({ueId:'status',text});
  const response=await server.handleMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'design_probe',arguments:{workspaceRoot:root,layers:[1,3],boardIds:['one','miss'],
      interactionChecks:['one','miss'].map(boardId=>({boardId,click:'run-left',
        expect:[expect(boardId==='one'?'Done':'Absent')]})),
      playbackChecks:['one','miss'].map(boardId=>({boardId,keyDown:'a',
        expect:expect(boardId==='one'?'Done':'Absent')})),
    }}});
  const r=response?.result as {content:{text:string}[];structuredContent: {
    findings:{id:string;message:string;boardId:string;ueId:string}[];
    interactions:{screenshot?:string;passed:boolean}[];playback:{screenshot:string;passed:boolean}[]}};
  const issues=r.structuredContent.findings.filter(x=>x.id==='ROW-STATE-CHANGE');
  assert.equal(issues.length,2,JSON.stringify(issues));
  assert(issues.every(x=>x.boardId==='one'&&x.ueId==='left'));
  const good=[...r.structuredContent.interactions,...r.structuredContent.playback].filter(x=>x.passed&&x.screenshot);
  assert(issues.every(x=>good.some(step=>x.message.includes(step.screenshot!))));
  assert.match(replyText(r.content),/ROW-STATE-CHANGE one\/left/);
  assert.doesNotMatch(JSON.stringify(issues),/extra-private-copy/);
});

test('a crowded report still surfaces bounded action state evidence without displacing errors', () => {
  const errors = Array.from({length:44},(_,i)=>({id:'ACTION-BLOCKED',severity:'P0' as const,boardId:'one',message:String(i)}));
  const rows = Array.from({length:6},(_,i)=>({id:'ROW-STATE-CHANGE',severity:'P2' as const,boardId:'one',message:'step-'+i}));
  const raw=[...errors,...rows];
  const highlights=reviewHighlights(raw);
  assert.deepEqual(highlights,rows.slice(0,4));
  assert.deepEqual(raw.slice(0,44),errors);
  assert.equal(raw.length,50);
  const other={...rows[0]!,boardId:'two'};
  const mixed=reviewHighlights([...raw,other]);
  assert.deepEqual(mixed,[rows[0],other,rows[1],rows[2]]);
});
