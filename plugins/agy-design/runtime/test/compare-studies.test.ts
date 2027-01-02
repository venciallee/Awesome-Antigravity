import { replyText } from './reply-text.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compareStudies, type Composition } from '../src/eval/composition.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { computeSourceHashes } from '../src/export/release.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import type { BoardEntry } from '../src/types.ts';

const board=(id:string):BoardEntry=>({
  id, label:id, x:0,y:0,w:450,h:600, file:'boards/'+id+'.html',
  contentHash:'test',zone:'exploration',platform:'web',renderMode:'shadow-static',
});
const point=(role:string,x:number,y:number,width=.15,height=.075)=>({role,x,y,width,height});
const frame=(...anchors:Composition['anchors']):Composition=>({
  anchors, truncated:false, invalidCrop:false, cropped:[], cropTargets:[], clippedTitles:[], stranded:[],
  textAndControlsPct:12,
});
const a=point('title',.1,.1),b=point('subject',.1,.4),c=point('action',.1,.8);
const same=frame(a,b,c), pair=[board('one'),board('two')], images={one:'one.png',two:'two.png'};
const compare=(other:Composition)=>compareStudies(pair,new Map([['one',same],['two',other]]),images)[0]!;

test('paired evidence distinguishes small shifts, changes of scale and rearrangement',()=>{
  assert.equal(compare(same).status,'similar');
  assert.equal(compare(frame({...a,x:.12},{...b,x:.14},c)).status,'similar');
  assert.equal(compare(frame(a,{...b,y:.3625,height:.15},c)).status,'rescaled');
  const different=compare(frame(a,{...b,x:.72,y:.1},c));
  assert.equal(different.status,'rearranged');
  assert(different.changes.some(r=>r.relativeTo==='subject'&&r.role==='title'&&r.from==='above'&&r.to==='left'));
  assert.deepEqual(different.shared,['action','subject','title']);
  const diagonal=compareStudies(pair,new Map([['one',frame(a,{...b,x:.4},c)],['two',frame({...a,x:.7},{...b,x:.4},c)]]),images)[0]!;
  assert.equal(diagonal.status,'rearranged');
  assert.equal(compare(frame(a,b,b,c)).status,'insufficient');
  assert.equal(compare(frame(a,{...b,x:1.05},c)).status,'insufficient');
  assert.equal(compare({...same,truncated:true}).status,'insufficient');
});

test('only same-size studies with verified shots and platform are comparable',()=>{
  const frames=new Map([['one',same],['two',same]]);
  for(const change of [{w:270},{platform:'ios' as const},{zone:'canonical' as const}])
    assert.deepEqual(compareStudies([board('one'),{...board('two'),...change}],frames,images),[]);
  assert.deepEqual(compareStudies(pair,frames,{one:'one.png'}),[]);
  const draft={...board('live'),zone:'canonical' as const,status:'draft' as const};
  const mixed=new Map([...frames,['live',same] as const]);
  const shown={...images,live:'live.png'};
  assert.equal(compareStudies([draft,board('one')],mixed,shown)[0]?.status,'similar');
  assert.equal(compareStudies([draft,...pair],mixed,shown).length,1);
  assert.deepEqual(compareStudies([draft,{...draft,id:'one'}],mixed,shown),[]);
});

test('one delivery stays separate from two rendered studies and preserves the observed layout changes', {
  skip:!findChromiumBinary(),
},async t=>{
  const root=mkdtempSync(join(tmpdir(),'layouts-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const server=createDesignMcpServer({defaultWorkspaceRoot:root});
  const call=async(name:string,args:Record<string,unknown>)=>{
    const res=await server.handleMessage({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:{...args,workspaceRoot:root}}});
    const r=res?.result as {isError?:boolean;content:{text:string}[];structuredContent:Record<string,any>};
    assert(!r.isError,r.content[0]?.text);
    return r;
  };
  await call('design_open_canvas',{});
  const scene=(taskKind:string)=>call('design_list_packs',{scene:'web',taskKind});
  assert.match((await scene('create')).structuredContent.exploration,/exploration:true/);
  for(const task of ['edit','review','extend'])assert.equal((await scene(task)).structuredContent.exploration,undefined);
  const html='<main><h1 data-composition="title">Field notes</h1><div data-composition="subject">Landscape</div><a data-composition="action">Read</a></main>';
  for(const id of ['one','two','final']){
    upsertBoard(root,{id,w:450,h:600,exploration:id!=='final',platform:'web',html,
      css:'main>*{position:absolute;left:16px;top:20px;margin:0}a{top:420px}div{background:navy;color:white;width:160px;height:80px;'+(id==='one'?'top:165px':'left:260px')+'}'});
  }
  const r=await call('design_probe',{boardIds:['one','two'],layers:[1,3]});
  assert.equal(r.structuredContent.studies.length,1);
  assert.equal(r.structuredContent.studies[0].status,'rearranged');
  assert.match(replyText(r.content),/Rendered alternatives/);
  assert.deepEqual(JSON.parse(readFileSync(r.structuredContent.reportPath,'utf8')).studies,r.structuredContent.studies);
  assert(!JSON.stringify(r.structuredContent.studies).includes('Field notes'));
  assert.deepEqual(Object.keys(computeSourceHashes(root).boards),['final']);
  assert.equal((await call('design_probe',{layers:[1]})).structuredContent.studies,undefined);
});
