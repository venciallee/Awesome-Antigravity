import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { saveDirection, decisionHash, readDirections } from '../src/storage/direction.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'action-emphasis-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root, { activePacks: [] });
  return root;
}

test('ordered step markers do not compete with status pills, but arbitrary numbers still count', {
  skip: !findChromiumBinary(),
}, async t => {
  const root = fixture(t);
  const samples = [
    ['steps', '<ol>', [1, 2, 3]],
    ['offset', '<ol start="7" reversed>', [7, 6, 5]],
    ['badges', '<ol>', ['New', 'Overdue', 'Late']],
    ['counts', '<ol>', [1, 2, 8]],
    ['plain', '<ul>', [1, 2, 3]],
  ] as const;
  for (const [id, tag, labels] of samples) {
    const rows = labels.map(n => '<li><span>' + n + '</span> Task detail</li>').join('');
    upsertBoard(root, {
      id, platform: 'ios', w: 390, h: 844,
      html: '<main><article data-ue-id="tasks">' + tag + rows + (id === 'plain' ? '</ul>' : '</ol>') + '</article></main>',
      css: 'li{list-style:none;line-height:32px}span{display:inline-block;padding:0 6px;background:#eee;color:#222;border-radius:99px;font:14px/22px system-ui}',
    });
  }
  const result = await runDesignProbe(root, { boardIds: samples.map(([id]) => id), layers: [1, 3] });
  assert.deepEqual(result.findings.filter(f => f.id === 'HIER-BADGE-01' && f.ueId === 'tasks')
    .map(f => f.boardId).sort(), ['badges', 'counts', 'plain']);
});

test('project guide exposes headings only on request, with bounded sections distinct from scalar tokens', async t => {
  const root = fixture(t);
  const file = join(root, 'DESIGN.md');
  const content = ['---','# Ignored','colors:', '  paper: "#000000"','---',
    '## State', 'one', '~~~', '### Example', '~~~', '## Actions','A'.repeat(1800),
    '## State', 'two', '## 颜色','other section'].join('\n');
  writeFileSync(file, content);
  const api = createDesignMcpServer({ defaultWorkspaceRoot:root });
  async function request(sections?: unknown, doc = 'project') {
    const raw = await api.handleMessage({ jsonrpc:'2.0', id:1, method:'tools/call',
      params: { name:'design_get_manifest', arguments:{workspaceRoot:root, view:'studio', designDocument:doc, designSections:sections} } });
    const result = raw?.result as {isError?:boolean; structuredContent:Record<string,any>};
    if(result.isError) throw Error('invalid');
    return result.structuredContent.designDocument;
  }
  const tokens = await request();
  assert.equal(tokens.tokens['colors.paper'], '#000000');
  assert(!JSON.stringify(tokens).includes('other section'));
  const index = await request('index');
  assert.deepEqual(index.headings.map((h:{heading:string}) => h.heading), ['State','Actions','State','颜色']);
  assert(!JSON.stringify(index).includes('other section'));
  const page = async(extra:Record<string,unknown>) => {
    const result = await api.handleMessage({jsonrpc:'2.0',id:2,method:'tools/call',
      params:{name:'design_get_manifest',arguments:{workspaceRoot:root,view:'studio',taskKind:'edit',
        designDocument:'project',designSections:[3],...extra}}});
    return (result?.result as {structuredContent:Record<string,unknown>}).structuredContent;
  };
  assert.deepEqual(Object.keys(await page({})),['designDocument']);
  const combined = await page({referenceFolder:'.'});
  assert(combined.referenceFiles && combined.designDocument);
  const selected = await request([3,2]);
  assert.equal(selected.sections[0].excerpt,'two');
  assert.equal(selected.sections[1].truncated,true);
  assert.equal(selected.sections[1].excerpt.length,1200);
  assert(!JSON.stringify(selected).includes('other section'));
  for (const bad of [[],[1,1],[0],[5],[1,2,3,4],true,'all']) await assert.rejects(request(bad));
  await assert.rejects(request([2],'observed'));
  writeFileSync(file, ['## Sizes', 'Text'.repeat(450), '', '| Toolbar | Size |', '|---|---|', '| Wide | 24 |', '', '| Row | Size |', '|---|---|', '| Tall | 42 |'].join('\n'));
  const tableIndex=await request('index');
  const table=tableIndex.headings.find((v:{heading:string})=>v.heading==='Sizes / Toolbar');
  assert(table.table);
  const note=(await request([table.id])).sections[0];
  assert.match(note.excerpt,/Wide/);
  assert.doesNotMatch(note.excerpt,/Tall/);
  rmSync(file);
  symlinkSync(join(root,'.design/tokens.json'),file);
  await assert.rejects(request('index'));
});

const cue = {id:'standard',expectedRevision:0,roles:['advance'],cue:'Follow the current action style'};
const compact = {role:'advance',fill:'neutral',width:'compact'};

test('treatment expectations inherit decision locks, scope and stale proof detection', t => {
  const root = fixture(t);
  upsertBoard(root, {id:'one',platform:'ios',html:'<main>Example</main>'});
  const before = decisionHash(root,['one']), other = decisionHash(root,['two']);
  for(const emphasis of [[{...compact,role:'other'}], [compact,compact], [compact,{...compact,platform:'ios'}],
    [{role:'advance'}],[{...compact,tone:'blue'}],[{...compact,fill:'clear',tone:'dark'}],[{...compact,width:'small'}],[{...compact,html:'example'}],Array(13).fill(compact)]) {
    assert.throws(()=>saveDirection(root,{...cue,emphasis}));
  }
  assert.equal(readDirections(root).revision,0);
  const options = {...cue,boardIds:['one'],emphasis:[compact]};
  saveDirection(root,{...options,previewOnly:true});
  assert.equal(decisionHash(root,['one']),before);
  saveDirection(root,options);
  const now = decisionHash(root,['one']);
  assert.notEqual(now,before);
  assert.equal(decisionHash(root,['two']),other);
  assert.throws(()=>saveDirection(root,{...options,emphasis:[]}),/changed/);
  assert.throws(()=>saveDirection(root,{...cue,roles:[],expectedRevision:1}));
  saveDirection(root,{...cue,expectedRevision:1,status:'chosen',userSelected:true});
  assert.deepEqual(readDirections(root).items[0]?.emphasis,[compact]);
  assert.throws(()=>saveDirection(root,{...cue,expectedRevision:2,emphasis:[]}),/selection/);
});

test('explicit width and fill are verified in actual opening, click and playback frames', {skip:!findChromiumBinary()}, async t => {
  const root=fixture(t);
  const ids=['base','open','later','hidden','gradient','failed','other','variant'];
  for (const id of ids) {
    const live = ['later','failed'].includes(id);
    upsertBoard(root,{id,platform:id==='other'?'android':'web',w:500,h:680,
      html:'<main><button data-ue-id="show" data-action="show">Show</button><section '+
        (live || id==='hidden'?'hidden':'')+'><p data-ue-id="state">Ready</p>'+
        '<button data-ue-id="go" data-design-role="advance" '+(id==='variant'?'data-variant="quiet"':'')+'>Example text</button></section></main>',
      css:'button{min-height:48px;min-width:48px}section button{width:'+(id==='base'?'85px':'94%')+
        ';background:'+(id==='gradient'?'linear-gradient(red,blue)':id==='base'?'#eeeeec':'#1d6aff')+'}',
      logicJs:'function show(){boardRoot.querySelector("section").hidden=false}onAction("show",show);window.onkeydown=show;'});
  }
  saveDirection(root,{...cue,boardIds:ids,status:'chosen',userSelected:true,emphasis:[{...compact,platform:'web'}]});
  const r=await runDesignProbe(root,{layers:[1,3],boardIds:ids,
    interactionChecks:['later','failed'].map(boardId=>({boardId,click:'show',expect:[{ueId:'state',text:boardId==='later'?'Ready':'Other'}]})),
    playbackChecks:[{boardId:'later',keyDown:'s',expect:{ueId:'state',text:'Ready'}}]});
  const issues=r.findings.filter(x=>x.id==='SYSTEM-EMPHASIS');
  assert.deepEqual([...new Set(issues.map(x=>x.boardId))].sort(),['gradient','later','open']);
  assert(issues.every(x=>x.severity==='P1' && !x.message.includes('Example text')));
  assert.match(issues.find(x=>x.boardId==='later')!.message,/steps\/.*accent vs neutral.*compact/);
  assert(r.playback![0]?.controls?.some(c=>c.fill==='accent'&&c.widthPct>70));
  assert(r.proof!.missing.some(m=>m.includes('gradient:emphasis:advance:fill')));
  assert(r.proof!.missing.some(m=>m.includes('failed:emphasis:advance')));
  assert(r.proof!.missing.some(m=>m.includes('hidden:emphasis:advance')));
  assert(!r.proof!.missing.some(m=>m.includes('other:emphasis')));
});

test('a compact action can fit a long label but still reports tone and stretched width', {skip:!findChromiumBinary()}, async t => {
  const root=fixture(t);
  const ids=['natural','stretch','dark'];
  for (const id of ids) upsertBoard(root,{
    id,platform:'web',w:400,h:560,
    html:'<main><button data-ue-id="go" data-design-role="advance">Continue editing</button></main>',
    css:'main{padding-top:60px;text-align:center}button{font:20px monospace;padding:10px 18px;border:none;width:'+
      (id==='stretch'?'65%':'auto')+';background:'+(id==='dark'?'#222':'#eee')+'}',
  });
  saveDirection(root,{...cue,boardIds:ids,emphasis:[{...compact,tone:'light'}]});
  const r=await runDesignProbe(root,{layers:[1,3],boardIds:ids});
  const issues=r.findings.filter(x=>x.id==='SYSTEM-EMPHASIS');
  assert.deepEqual(issues.map(x=>x.boardId).sort(),['dark','stretch']);
  assert.match(issues.find(x=>x.boardId==='dark')!.message,/tone dark vs light/);
  assert.match(issues.find(x=>x.boardId==='stretch')!.message,/width/);
  assert(!issues.some(x=>x.message.includes('Continue editing')));
  assert(r.proof!.missing.some(m=>m==='standard:dark:emphasis:advance:review'));
  assert(!r.proof!.missing.some(m=>m.startsWith('standard:natural:')));
  assert.notEqual(r.proof!.status,'passed');
});

test('printable playback keys edit only focused text fields and respect prevented input', {skip:!findChromiumBinary()}, async t => {
  const root=fixture(t);
  const ids=['query','blocked','secret','duplicate'];
  for(const id of ids) upsertBoard(root,{
    id,platform:'web',w:430,h:660,
    html:'<input type="'+(id==='secret'?'password':'search')+'" data-ue-id="entry"><p data-ue-id="state">Ready</p>',
    css:'input{width:220px;height:48px}',
    logicJs:`const input=boardRoot.querySelector('input'), label=boardRoot.querySelector('p');
      input.addEventListener('keydown',e=>{label.textContent='Pressed';${id==='blocked'?'e.preventDefault()':id==='duplicate'?'input.value+=e.key;':''}});
      input.addEventListener('input',()=>{label.textContent=input.value.length===1?'One':'Other'});`,
  });
  const result=await runDesignProbe(root,{layers:[1,3],boardIds:ids,
    playbackChecks:ids.flatMap(boardId=>[
      {boardId,click:'entry'}, {boardId,keyDown:'z'}, {boardId,keyUp:'z',expect:{ueId:'state',text:boardId==='query'?'One':boardId==='duplicate'?'Other':'Pressed'}},
    ])});
  assert.equal(result.playback?.length,12);
  assert.deepEqual(result.findings.filter(f=>f.id==='PLAYBACK-DOUBLE-INPUT').map(f=>f.boardId),['duplicate']);
  assert.deepEqual(result.playback?.filter(x=>!x.passed),[]);
});

test('on mobile a replacement under the pointer must still work after hover ends', {skip:!findChromiumBinary()}, async t=>{
  const root=fixture(t), ids=['next','hover-only','desktop'];
  for(const id of ids) upsertBoard(root,{
    id,platform:id==='desktop'?'web':'ios',w:390,h:844,
    html:'<main><button data-ue-id="first" data-action="swap">Begin</button>'+
      '<button hidden data-ue-id="second" data-design-role="advance">Ready</button></main>',
    css:'button{display:block;width:116px;height:48px;background:#f2f2f2;color:#161616;transition:background-color 120ms}button:hover{background:#1188ee}button[hidden]{display:none}',
    logicJs:'onAction("swap",(_,el)=>{el.hidden=true;const next=boardRoot.querySelector("[hidden][data-design-role]");next.hidden=false;'+
      (id==='hover-only'?'next.addEventListener("mouseleave",()=>{next.hidden=true})':'')+'})',
  });
  saveDirection(root,{...cue,boardIds:ids,emphasis:[{...compact,tone:'light'}]});
  const r=await runDesignProbe(root,{boardIds:ids,layers:[1,3],
    interactionChecks:ids.map(boardId=>({boardId,click:'first',expect:[{ueId:'second',text:'Ready',change:'appears'}]}))});
  const step=(id:string)=>r.interactions?.find(s=>s.mode==='journey'&&s.boardId===id);
  assert.equal(step('next')?.passed,true);
  assert.equal(step('next')?.controls?.find(c=>c.role==='advance')?.tone,'light');
  assert.equal(step('hover-only')?.passed,false);
  assert.equal(step('desktop')?.passed,true);
  assert.equal(step('desktop')?.controls?.some(c=>c.role==='advance')??false,false);
});
