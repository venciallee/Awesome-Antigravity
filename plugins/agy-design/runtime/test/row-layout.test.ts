import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';

test('authored row measurements group visible siblings and preserve the real line count', {
  skip: !findChromiumBinary(),
}, async t => {
  const root=mkdtempSync(join(tmpdir(),'row-observation-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const server=createDesignMcpServer({defaultWorkspaceRoot:root});
  async function probe(id:string) {
    const msg=await server.handleMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{
      name:'design_probe',arguments:{workspaceRoot:root,boardIds:[id],layers:[1,3]},
    }});
    const r=msg?.result as {isError?:boolean; content:{text:string}[];structuredContent:Record<string,any>};
    assert(!r.isError,r.content[0]?.text);
    const latest=JSON.parse(readFileSync(join(root,'.design/.eval/latest.json'),'utf8'));
    return {rows:latest.compositions[id]?.rowGroups,summary:replyText(r.content)};
  }
  const item=(id:string,extra='')=>`<article data-design-role="item" data-ue-id="${id}">
    <div><div>First <b>choice</b></div><div>Sample <span>123</span>${extra}</div></div>
    <button data-ue-id="more-${id}">Show</button></article>`;
  const css=`
    main {padding:22px}
    article {display:flex;justify-content:space-between;align-items:center;gap:10px;
      padding:8px 10px;margin-bottom:8px;font:16px/20px sans-serif;}
    button {width:64px;min-height:44px;flex:none}
    article > div {min-width:0}
    [hidden] {display:none!important}
  `;
  upsertBoard(root,{id:'reading',platform:'web',w:520,h:680,
    html:'<main data-ue-id="list">'+item('one','<br>private-example')+item('two')+
      '<div hidden>'+item('hidden')+'</div></main>',css:css+
    'button{box-sizing:border-box;background:#ccc;padding:0;border-block:4px solid transparent;background-clip:padding-box}'+
    '[data-ue-id=more-two]{padding-block:3px;background-clip:content-box}'});
  const {rows,summary}=await probe('reading');
  assert.equal(rows?.length,1);
  assert.equal(rows[0].group,'list');
  assert.deepEqual(rows[0].rows.map((x:{id:string;lines:number})=>[x.id,x.lines]),[['one',3],['two',2]]);
  assert.equal(rows[0].rows[0].height-rows[0].rows[1].height,16);
  assert.equal(rows[0].rows[0].actionWidth,64);
  assert.equal(rows[0].rows[0].actionHeight,44);
  assert.equal(rows[0].rows[0].fillHeight,36);
  assert.equal(rows[0].rows[1].fillHeight,30);
  assert.match(summary,/box height 44 fill 36/);
  assert.match(summary,/Review compact rows/);
  assert.doesNotMatch(JSON.stringify(rows),/private-example|Sample|Show/);
  assert.doesNotMatch(summary.split('\n').find(line=>line.startsWith('Review compact rows'))!,/private-example/);

  upsertBoard(root,{id:'different',platform:'web',w:600,h:720,
    html:'<main>'+item('first')+item('second')+'<section>'+item('only','<br>Second line')+'</section>'+
      '<section class="grid">'+item('left','<br>Different')+item('right')+'</section></main>',
    css:css+'main{direction:rtl}.grid{display:grid;grid-template-columns:1fr 1fr}'});
  const rtl=await probe('different');
  assert.equal(rtl.rows?.length,1);
  assert.deepEqual(rtl.rows[0].rows.map((r:{id:string})=>r.id),['first','second']);
  assert.doesNotMatch(rtl.summary,/Review compact rows/);
  upsertBoard(root,{id:'menu',platform:'web',w:480,h:640,css:css+
    'article > button:only-child{display:flex;width:100%;justify-content:space-between}i{display:block;width:22px;height:22px;pointer-events:none}',
    html:'<main>'+item('first')+'<article data-design-role="item"><button><span>Choice</span><i aria-hidden="true"></i></button></article></main>'});
  const menu=await probe('menu');
  assert.deepEqual(menu.rows[0].rows.map((r:{treatment:string})=>r.treatment),['control','indicator']);
  assert.equal(menu.rows[0].rows[1].actionWidth,22);
  assert.match(menu.summary,/Review compact rows/);
  upsertBoard(root,{id:'wrap',platform:'web',w:500,h:680,
    html:'<main>'+item('first')+'<article data-design-role="item"><button data-ue-id="single"><span>abcdefghijklmn</span></button></article></main>',
    css:css+'button[data-ue-id=single]{width:100%}button span{display:block;font:18px/24px monospace;width:13.1ch;overflow-wrap:anywhere}'});
  const wrap=await probe('wrap');
  assert.equal(wrap.rows[0].rows[1].treatment,'row');
  assert.equal(wrap.rows[0].rows[1].actionWidth,0);
  assert.equal(wrap.rows[0].rows[1].shortTail,true);
  assert.match(wrap.summary,/short final fragment/);
  assert.doesNotMatch(JSON.stringify(wrap.rows),/abcdef/);
});

test('a static-only probe cannot supply a measured group', async t=>{
  const root=mkdtempSync(join(tmpdir(),'row-static-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  upsertBoard(root,{id:'static',platform:'web',html:'<article>Unmeasured</article>'});
  const {runDesignProbe}=await import('../src/eval/index.ts');
  const result=await runDesignProbe(root,{boardIds:['static'],layers:[1]});
  assert.equal(result.compositions?.static?.rowGroups,undefined);
});
