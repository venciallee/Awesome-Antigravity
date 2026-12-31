import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inlineReference } from '../src/storage/html-patcher.ts';
import { readManifest } from '../src/storage/topology.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { readDirections, saveDirection } from '../src/storage/direction.ts';
import { studioContext } from '../src/storage/studio-context.ts';
import type { ObservedStyles } from '../src/eval/rendered-styles.ts';
import { readingReferences, rowActionReferences, sourceStyles } from '../src/eval/reading-reference.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(),'reading-reference-'));
  t.after(()=>rmSync(root, {recursive:true,force:true}));
  ensureDesignWorkspace(root, {activePacks:[]});
  return root;
}

function paragraph(size:string, leading:string) {
  return '<p style="font-size:'+size+';line-height:'+leading+'">A sample paragraph for reading.</p>';
}

test('inline typography keeps role and leading together without copying source prose', ()=>{
  const hidden=paragraph('83px','2');
  const sample=inlineReference('<body><main><section hidden>'+hidden+'</section>'+
    '<div style="display:none"><article>'+hidden+'</article></div>'+
    '<aside aria-hidden="true">'+hidden+'</aside><template>'+hidden+'</template>'+
    '<!--'+hidden+'--><style>/* '+hidden+' */</style>'+
    '<h2 style="font-size:22px;line-height:1.2">A heading</h2>'+
    paragraph('16px','150%')+paragraph('16px','1.35')+paragraph('16px','150%')+
    '<p style="font-size:15px;line-height:var(--leading)">An exception</p>'+
    '<button style="font-size:1rem;line-height:1.4">Select</button></main></body>');
  assert.deepEqual(sample?.reading,[
    {kind:'paragraph',size:'16px',lineHeight:'150%'},
    {kind:'paragraph',size:'16px',lineHeight:'1.35'},
    {kind:'h2',size:'22px',lineHeight:'1.2'},
    {kind:'button',size:'1rem',lineHeight:'1.4'},
  ]);
  assert(!/heading|reading\.|Select|83px|exception/.test(JSON.stringify(sample)));
  assert.equal(inlineReference('<div style="font-size:16px"><p style="line-height:24px">Note</p></div>')?.reading,undefined);
});

test('a measured paragraph is independent from a frequent label style and scoped to the designated platform', {
  skip:!findChromiumBinary()
}, async t=>{
  const root=setup(t);
  for(const platform of ['ios','android'] as const) {
    upsertBoard(root,{id:platform+'-ref',platform,html:paragraph('16px',platform==='ios'?'27px':'1.5')});
    upsertBoard(root,{id:platform+'-target',platform,
      html:'<main>'+('<span>Part </span>'.repeat(45))+'<p>Visible paragraph on this screen.</p>'+
        '<div hidden><p style="font-size:50px">Offscreen</p></div></main>',
      css:'p{font-size:1rem;line-height:1.5}span{font-size:12px}'});
  }
  const references=['ios-ref','android-ref'],boardIds=['ios-target','android-target'];
  saveDirection(root,{id:'story',expectedRevision:0,cue:'Readable at rest',boardIds,references});
  const manifest=readManifest(root);
  const studio=studioContext(root,manifest,{taskKind:'extend',platforms:['ios','android']});
  assert.deepEqual(studio.referenceSet?.map(v=>v.examples[0]?.inline?.reading?.[0]?.lineHeight),['27px','1.5']);
  const r=await runDesignProbe(root,{boardIds,layers:[1,3]});
  assert.deepEqual(r.readingReview,[{boardId:'ios-target',platform:'ios',current:'16/24',reference:'16/27',from:['ios-ref']}]);
  const report=JSON.parse(readFileSync(r.reportPath,'utf8'));
  assert.deepEqual(report.observed['ios-target'].paragraphs,[{size:'16px',lineHeight:'24px',count:1}]);
  assert.deepEqual(report.readingReview,r.readingReview);
  assert(!JSON.stringify(report.readingReview).includes('paragraph on this screen'));
  const observed=new Map<string,ObservedStyles>(Object.entries(report.observed));
  const groups=readDirections(root).items;
  const inspect=()=>readingReferences(root,Object.values(readManifest(root).boards),groups,observed);
  upsertBoard(root,{id:'ios-ref',platform:'ios',html:paragraph('1rem','1.6')});
  assert.deepEqual(inspect(),[]);
  upsertBoard(root,{id:'ios-ref',platform:'ios',html:paragraph('15px','20px')+paragraph('14px','21px')});
  assert.deepEqual(inspect(),[]);
  upsertBoard(root,{id:'ios-ref',platform:'ios',html:paragraph('16px','150%')});
  assert.deepEqual(inspect(),[]);
});

function actionPair(height:number) {
  return '<div style="display:flex"><span>Private label</span>'+
    '<button style="height:'+height+'px;padding:0 13px;border-radius:8px;background:rgba(20,30,40,0.2);font-size:14px;font-weight:500">Private action</button></div>';
}

test('a trailing action preserves its declared style without requiring line height or returning copy',()=>{
  const valid=actionPair(33);
  const sample=inlineReference(valid+valid);
  assert.deepEqual(sample?.trailingButtons,[{height:'33px',radius:'8px',size:'14px',weight:'500',inset:'13px'}]);
  assert.equal(sample?.reading,undefined);
  assert.doesNotMatch(JSON.stringify(sample),/Private/);
  for (const other of [
    '<template>'+valid+'</template>', '<div hidden>'+valid+'</div>', '<!--'+valid+'-->',
    valid.replace('display:flex','display:flex;flex-direction:column'),
    valid.replace('33px','var(--unknown)'),valid.replace('0.2','0'),
    valid.replace('Private action','<svg></svg>'),
    valid.replace('Private action','<span>Private action</span>'),
    valid.replace('</div>','<span>After</span></div>'),
    valid.replace('<span>Private label</span>',''),
    valid.replace('height:', 'min-height:'),
    valid.replace('font-weight:500','font-weight:500;background-clip:padding-box'),
  ]) assert.equal(inlineReference(other)?.trailingButtons,undefined,other);
});

test('only designated same-platform row action drift is reported, with the hit box kept distinct',{
  skip:!findChromiumBinary()
},async t=>{
  const root=setup(t);
  const row='<article data-design-role="option"><span>Information</span><button>Choose</button></article>';
  const css='article{height:62px;display:flex;align-items:center;justify-content:space-between}button{width:90px;height:48px;box-sizing:border-box;background:#abc;border:0;border-radius:12px}';
  for(const platform of ['ios','android'] as const){
    upsertBoard(root,{id:platform+'-ref',platform,html:actionPair(platform==='ios'?34:40)});
    upsertBoard(root,{id:platform+'-target',platform,w:390,h:844,html:'<main>'+row.repeat(3)+'</main>',
      css:css+(platform==='ios'?'button{border-block:7px solid transparent;background-clip:padding-box}':'')});
  }
  const references=['ios-ref','android-ref'],boardIds=['ios-target','android-target'];
  saveDirection(root,{id:'view',expectedRevision:0,cue:'Compare alternatives',boardIds,references});
  const manifest=readManifest(root);
  const studio=studioContext(root,manifest,{taskKind:'extend',platforms:['ios','android'],referenceBoardId:'ios-ref'});
  assert.match(studio.referencePolicy!,/trailingButtons/);
  const r=await runDesignProbe(root,{boardIds,layers:[1,3]});
  assert.equal(r.rowActionReview?.length,1);
  const review=r.rowActionReview![0]!;
  assert.equal(review.boardId,'android-target');
  assert.equal(review.reference,40);
  assert.equal(review.basis,'inline');
  assert.deepEqual(review.from,['android-ref']);
  assert.deepEqual(review.rows.map(v=>[v.fill,v.box]),[[48,48],[48,48],[48,48]]);
  const report=JSON.parse(readFileSync(r.reportPath,'utf8'));
  assert.deepEqual(report.rowActionReview,JSON.parse(JSON.stringify(r.rowActionReview)));
  assert.doesNotMatch(JSON.stringify(review),/Private|Choose|Information/);
  const groups=readDirections(root).items;
  const layouts=new Map(Object.entries(r.compositions!));
  const inspect=()=>rowActionReferences(Object.values(readManifest(root).boards),groups,sourceStyles(root),layouts);
  upsertBoard(root,{id:'android-ref',platform:'android',html:actionPair(32)+actionPair(40)});
  assert.deepEqual(inspect(),[]);
  upsertBoard(root,{id:'android-ref',platform:'android',html:actionPair(48)});
  assert.deepEqual(inspect(),[]);
  const rendered=structuredClone(layouts.get('ios-target')!);
  layouts.set('android-ref',rendered);
  assert.equal(inspect()[0]?.basis,'rendered');
  assert.equal(inspect()[0]?.reference,34);
  rendered.rowGroups![0]!.rows[1]!.fillHeight=30;
  assert.deepEqual(inspect(),[]);
  rendered.rowGroups![0]!.role='unrelated';
  assert.deepEqual(inspect(),[]);
});

test('keep peer and stacked actions out of the trailing row samples',()=>{
  const action=(fill:string,ink:string)=>'<button style="height:42px;border-radius:11px;font-size:15px;background:'+fill+';color:'+ink+'">Private choice</button>';
  const pair=(a:string,b:string)=>'<div style="display:flex">'+a+b+'</div>';
  const stack=(a:string)=>'<div style="display:flex;flex-direction:column"><p>Private state</p>'+a+'</div>';
  const soft=action('rgba(64,80,90,0.12)','#334455');
  const strong=action('#eef1f4','#102030');
  const sample=inlineReference(pair(soft,strong)+stack(strong)+stack(soft));
  assert.equal(sample?.trailingButtons,undefined);
  assert.deepEqual(sample?.actionGroups?.map(g=>[g.layout,g.buttons.map(b=>[b.fill,b.ink])]),[
    ['peers',[['rgba(64,80,90,0.12)','#334455'],['#eef1f4','#102030']]],
    ['stack',[['#eef1f4','#102030']]],
    ['stack',[['rgba(64,80,90,0.12)','#334455']]],
  ]);
  assert.doesNotMatch(JSON.stringify(sample),/Private/);
  assert.equal(inlineReference('<section hidden>'+pair(soft,strong)+'</section>')?.actionGroups,undefined);
  assert.equal(inlineReference(pair('<button>Alternative</button>',strong))?.trailingButtons,undefined);
  assert.equal(inlineReference(pair(soft,action('var(--fill)','#eee')))?.actionGroups,undefined);
  assert.doesNotMatch(JSON.stringify(inlineReference(stack(action('#abc','var(--private)')))),/private/i);
  assert.equal(inlineReference(pair('<button style="flex:1"><span>Details</span></button>',soft))?.trailingButtons?.[0]?.height,'42px');
  assert.equal(inlineReference(stack(strong).repeat(12))?.actionGroups?.length,1);
});
