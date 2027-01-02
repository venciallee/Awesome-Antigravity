import { replyText } from './reply-text.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';

const available = { skip: !findChromiumBinary() };
const sample = 'Clouds over green hills';
const css = 'main{padding:12px}h2{display:block;width:18ch;font:20px/28px monospace;margin:0}button{min-width:118px;min-height:48px;font-size:16px}';

test('study compares line lengths while keeping real source, interactions and review evidence separate', available, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'text-rows-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const board = upsertBoard(dir,{
    id:'fiction',platform:'web',w:600,h:640,
    html:'<main><h2>'+sample+'</h2><button type="button" data-ue-id="select" data-action="choose">Choose</button><output data-ue-id="result">Empty</output></main>',
    css,logicJs:'onAction("choose",()=>boardRoot.querySelector("output").textContent="Selected")',
  }).board;
  const saved=readFileSync(join(dir,'.design',board.file));
  const server=createDesignMcpServer({defaultWorkspaceRoot:dir});
  const result=await server.handleMessage({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'design_probe',arguments:{workspaceRoot:dir,boardIds:['fiction'],interactionChecks:[
      {boardId:'fiction',click:'select',expect:[{ueId:'result',text:'Selected',change:'updates'}]},
    ]},
  }});
  const reply = result?.result as {structuredContent: Awaited<ReturnType<typeof runDesignProbe>>;content:{text:string}[]};
  const r=reply.structuredContent;
  const study=r.compositions?.fiction?.lineStudy;
  assert(study);
  assert.equal(study.width,600);
  const change=study.changes[0]!;
  assert.equal(change.kind,'heading');
  assert('after' in change);
  assert(Math.abs(change.before[0]!-change.before[1]!)>Math.abs(change.after[0]!-change.after[1]!));
  assert.equal(study.images.length,2);
  assert.notEqual(study.images[0]?.sha256, study.images[1]?.sha256);
  for (const shot of study.images) {
    assert(shot.file.startsWith('studies/'));
    const bytes=readFileSync(join(dirname(r.reportPath),shot.file));
    assert.equal(createHash('sha256').update(bytes).digest('hex'),shot.sha256);
    assert(!JSON.stringify(inventory(dir,r.proof!.runId)).includes(shot.file));
  }
  assert(!JSON.stringify(study).includes(sample));
  assert.match(replyText(reply.content),/temporary balanced wrap/);
  assert.deepEqual(readFileSync(join(dir,'.design',board.file)),saved);
  assert(r.interactions?.some(s=>s.click==='select' && s.passed));
});

test('a short Chinese heading can offer a word-boundary study without changing the source or disclosing text',available,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'line-phrase-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const phrase='沿着这条小路走到山的另一边';
  const {board}=upsertBoard(dir,{id:'walk',platform:'web',w:510,h:650,
    // Size the line with the actual font, including Linux fallback glyphs.
    // Only the hidden ruler contributes to the container's intrinsic width.
    html:'<div lang="zh"><span aria-hidden="true">'+phrase.slice(0,11)+'</span><h2>'+phrase+'</h2></div>',
    css:'div[lang="zh"]{width:max-content;font:20px/30px sans-serif}'+
      'div[lang="zh"]>span{display:block;height:0;visibility:hidden;white-space:nowrap}'+
      'h2{font:inherit;contain:inline-size;margin:0;word-break:keep-all;overflow-wrap:anywhere}'});
  const file=join(dir,'.design',board.file);
  const before=readFileSync(file);
  const result=await runDesignProbe(dir,{layers:[1,3]});
  const study=result.compositions?.walk?.lineStudy;
  assert(study);
  assert.equal(study.images.length,3);
  assert.equal(new Set(study.images.map(f=>f.sha256)).size,3);
  assert(!JSON.stringify(study).includes(phrase));
  assert.deepEqual(readFileSync(file),before);
});

test('narrow trials require reflow, visible text, a real improvement and unchanged control geometry', available, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'line-visibility-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const id of ['narrow','forced','hidden','moving','short']) {
    const markup = id==='forced'?'Clouds over green<br>hills':id==='short'?'Clouds':sample;
    upsertBoard(dir,{id,platform:'web',w:720,h:620,
      html:'<main><h2'+(id==='hidden'?' hidden':'')+'>'+markup+'</h2><button>More</button></main>',
      css:css+'[hidden]{display:none!important}'+
      (id==='narrow'?'@media(min-width:480px){h2{width:30ch}}':'')+
      (id==='moving'?'h2[style] + button { transform:translateY(12px) }':'')});
  }
  upsertBoard(dir,{id:'large',platform:'ios',w:390,h:844,
    html:'<main data-mobile-layout="reflow"><h2>'+sample+'</h2></main>',
    css:'main{padding:0 9px} h2{width:100%; font:0.875rem/1.5 monospace;margin:0}'});
  const r=await runDesignProbe(dir,{layers:[1,3]});
  assert.equal(r.compositions?.large?.lineStudy?.textScale,2);
  assert.equal(r.compositions?.narrow?.lineStudy?.width,390);
  for (const id of ['forced','hidden','moving','short']) assert.equal(r.compositions?.[id]?.lineStudy,undefined);
});
