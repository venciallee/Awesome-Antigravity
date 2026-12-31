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
import { readingReferences } from '../src/eval/reading-reference.ts';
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
