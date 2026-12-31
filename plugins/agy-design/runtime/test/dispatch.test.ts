import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wrapBoardLogicController } from '../src/export/handoff.ts';
import { buildStandaloneOfflineHtml } from '../src/export/standalone-html.ts';
import { boardControllerScript } from '../src/compiler/preview.ts';
import { RawCdpClient, findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';

const html='<div data-action="other"><button data-action="save"><span>Item</span></button></div>';
const logic=`const calls=[];
boardRoot.dataset.calls='';
onAction('save',(_,el)=>{calls.push('save'); el.dataset.action='read'});
onAction('save',()=>calls.push('second'));
onAction('read',()=>calls.push('read'));
onAction('other',()=>calls.push('parent'));
onAction('*',()=>{calls.push('any');boardRoot.dataset.calls=calls.join(',')});`;
const browser={skip: !findChromiumBinary()};
test('preview, handoff and offline export route an event to its original, nearest action only',browser,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dispatch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const handoff=wrapBoardLogicController('one',logic).replace('export function','function');
  const offline=buildStandaloneOfflineHtml({title:'demo',rootDir:dir,boards:[
    {id:'one',title:'One',widthPx:480,heightPx:640,html,logicJs:logic},
  ]}).html;
  const client=new RawCdpClient({timeoutMs:20000});
  await client.launch();
  try {
    for(const [id,doc] of [
      ['preview','<main id="root">'+html+'</main>'+boardControllerScript(logic,'root')],
      ['handoff','<main data-board-id="one">'+html+'</main><script>'+handoff+';mountBoardController()</script>'],
      ['offline',offline],
    ] as const){
      await client.navigate('about:blank');
      await client.setContent(doc);
      await client.waitReady();
      const clicks=await client.evaluate<string[]>(`(()=>{
        const root=document.querySelector('[data-calls]');
        if(!root)return [];
        const child=root.querySelector('[data-action=save] span');
        child.click();const first=root.dataset.calls;
        child.click();return [first,root.dataset.calls];
      })()`);
      assert.deepEqual(clicks,['save,second,any','save,second,any,read,any'],id);
    }
  } finally {await client.close()}
});

test('a successful click or playback cannot certify a panel showing hidden sibling text',browser,async t=>{
  const root=mkdtempSync(join(tmpdir(),'hidden-text-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const id of ['good','bad','masked','later']){
    upsertBoard(root,{id,platform:'web',w:460,h:680,
      html:'<button data-action="go" data-ue-id="go">Open</button>'+
        '<main hidden><h2 data-ue-id="result">Selected</h2><article hidden data-ue-id="other">unrelated-secret-label</article></main>',
      css:'button{padding:16px}article{'+(id==='good'?'':'display:block;')+(id==='masked'?'position:absolute;top:2000px;':'')+'}',
      logicJs:'function reveal(){boardRoot.querySelector("main").hidden=false}onAction("go",reveal);window.onkeydown=reveal;'});
  }
  const result=await runDesignProbe(root,{layers:[1,3],
    interactionChecks:['good','bad','masked'].map(boardId=>({boardId,click:'go',expect:[{ueId:'result',text:'Selected'}]})),
    playbackChecks:[{boardId:'later',keyDown:'a',expect:{ueId:'result',text:'Selected'}}]});
  const issues=result.findings.filter(f=>f.id==='STATE-HIDDEN-TEXT');
  assert.deepEqual([...new Set(issues.map(i=>i.boardId))].sort(),['bad','later']);
  assert(issues.every(i=>i.ueId==='other'&&i.severity==='P1'));
  assert(!JSON.stringify(issues).includes('unrelated-secret-label'));
  assert.equal(result.passed,false);
});
