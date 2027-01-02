import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { runDesignProbe } from '../src/eval/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { recentChecks } from '../src/eval/plan-history.ts';
import { requestsMobileReflow } from '../src/storage/html-patcher.ts';

test('a failed large-text startup keeps the entire journey in the denominator', {skip:!findChromiumBinary()}, async t => {
  const root = mkdtempSync(join(tmpdir(), 'incomplete-journey-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const boardId = 'agenda';
  upsertBoard(root, {
    id:boardId, platform:'ios', w:390, h:844,
    html:'<main data-mobile-layout="reflow"><button data-action="next" data-ue-id="next">Next</button><p data-ue-id="day">1</p></main>',
    css:'button,p{font:16px/1.5 system-ui;padding:14px}',
    logicJs:'onAction("next",()=>{const p=boardRoot.querySelector("p");p.textContent=String(Number(p.textContent)+1)})',
  });
  const result = await runDesignProbe(root, {
    boardIds:[boardId], saveDraft:true,
    interactionChecks:['2','3','4'].map((text,i)=>({
      boardId,click:'next',...(i===0?{narrowReplay:true}:{}),
      expect:[{ueId:'day',text,change:'updates' as const}],
    })),
  });
  assert.equal(result.proof!.declaredSteps,9);
  assert.match(result.summary, /Planned clicks: 6\/9 passed/);
  assert.ok(result.proof!.missing.includes('incomplete planned clicks'));
  assert.ok(result.review!.gaps.includes('Missing or substituted steps'));
  assert.equal(recentChecks(root,[boardId],[boardId])!.plans[0]!.plannedSteps,9);
});

test('phone reflow is explicit, scoped to the surface and independent of leading styles', () => {
  assert(
    requestsMobileReflow(
      '<style>h1{color:red}</style><!-- example --><main title="1 > 2" data-mobile-layout="reflow"></main>',
    ),
  );
  for (const html of [
    '<main title=\'data-mobile-layout="reflow"\'></main>',
    '<main><div data-mobile-layout="reflow"></div></main>',
    '<ag-ios-frame data-mobile-layout="reflow"></ag-ios-frame>',
    '<!-- <b data-mobile-layout="reflow"> --><main></main>',
  ])
    assert(!requestsMobileReflow(html));
});
test(
  'narrow acceptance checks layout width and measured text growth, keeps fit and scale evidence separate',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'phone-layout-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    for (const id of ['fixed', 'elastic', 'miniature', 'wide']) {
      upsertBoard(ws, {
        id,
        platform: id === 'wide' ? 'android' : 'ios',
        w: 390,
        h: 844,
        html:
          '<main ' +
          (id === 'miniature' ? '' : 'data-mobile-layout="reflow"') +
          '><h2>Pick a time</h2><button data-ue-id="choice">Choose a later time</button></main>',
        css:
          'main { width:' +
          (id === 'wide' ? '390px' : '100%') +
          '; } h2 {font: 1.2rem/1.3 system-ui} button { max-width:100%;padding:12px; font: ' +
          (id === 'fixed' ? '16px' : '1rem') +
          '/1.4 system-ui; }',
      });
    }
    const r = await runDesignProbe(ws, { layers: [3], saveDraft: true });
    const trials = r.viewports!.filter((x) => x.width === 320);
    assert.equal(trials.length, 6, r.summary);
    assert.equal(r.proof!.fit, 4);
    assert.equal(r.proof!.reflow, 18);
    assert(!r.proof!.missing.includes('browser views'));
    assert.equal(trials.filter((x) => x.boardId === 'elastic' && x.passed).length, 2, JSON.stringify(trials));
    const fixed = trials.find((x) => x.boardId === 'fixed' && x.textScale === 2)!;
    assert.equal(fixed.textSample?.scaled, 1);
    assert.equal(fixed.textSample?.sampled, 2);
    assert(fixed.issues.includes('VIEWPORT-TEXT-SCALE'));
    assert(trials.filter((x) => x.boardId === 'wide').every((x) => x.issues.includes('VIEWPORT-REFLOW')));
    assert.equal(new Set(trials.map((x) => x.screenshot)).size, 6);
    for (const x of trials) assert(readFileSync(join(dirname(r.reportPath), x.screenshot!)).length > 300);
  },
);

test(
  'the narrow capture scrolls to the requested action and detects an overlay that blocks only enlarged text',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'phone-action-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    upsertBoard(ws, {
      id: 'time',
      platform: 'android',
      w: 412,
      h: 915,
      html: '<main data-mobile-layout="reflow"><div style="height:1100px"></div><button data-ue-id="next" data-action="book">Next</button><aside></aside></main>',
      css: 'main{height:100%;overflow:auto}button{display:block;font:1rem/1.2 sans-serif;padding:12px}aside{position:fixed;inset:auto 0 0;height:calc((var(--dt-scale,1) - 1)*100vh);background:#eee}',
      logicJs: 'onAction("book",(_,el)=>el.textContent="Done")',
    });
    const r = await runDesignProbe(ws, {
      layers: [3],
      interactionChecks: [{ boardId: 'time', click: 'next', expect: [{ ueId: 'next', text: 'Done' }] }],
    });
    const narrow = r.viewports!.filter((v) => v.width === 320);
    assert.equal(narrow[0]?.control?.reachable, true, JSON.stringify(narrow));
    assert.equal(narrow[1]?.control?.reachable, false);
    assert(narrow[1]?.issues.includes('VIEWPORT-REACH'));
    for (const v of narrow)
      assert(readFileSync(join(dirname(r.reportPath), v.control!.screenshot)).length > 300);
  },
);

test(
  'narrow actions replay a sequence on fresh previews and catch a hidden second step',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'narrow-sequence-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    const sample = (broken: boolean) =>
      upsertBoard(ws, {
        id: 'visit',
        platform: 'ios',
        w: 390,
        h: 844,
        html: '<main data-mobile-layout="reflow"><button data-action="open" data-ue-id="open">Show</button><section hidden><button data-action="pick" data-ue-id="pick">Pick</button></section><b data-ue-id="receipt">Free</b></main>',
        css:
          'main{padding-top:64px}button,b{font:1rem/1.5 system-ui;min-height:46px;min-width:72px}' +
          (broken
            ? '@media(max-width:340px){section::after{content:"";position:fixed;z-index:10;inset:0 0 auto;height:calc((var(--dt-scale,1) - 1)*100vh);background:#fff}}'
            : ''),
        logicJs:
          'onAction("open",()=>boardRoot.querySelector("section").hidden=false);onAction("pick",()=>boardRoot.querySelector("b").textContent="Booked")',
      });
    sample(false);
    const plan = [
      {
        boardId: 'visit',
        narrowReplay: true,
        click: 'open',
        expect: [{ ueId: 'pick', text: 'Pick', change: 'appears' as const }],
      },
      {
        boardId: 'visit',
        click: 'pick',
        expect: [{ ueId: 'receipt', text: 'Booked', change: 'updates' as const }],
      },
    ];
    const good = await runDesignProbe(ws, { interactionChecks: plan, saveDraft: true });
    const steps = good.interactions!.filter((x) => x.mode === 'journey');
    assert.deepEqual(
      steps.map((s) => s.narrowScale ?? 0),
      [0, 0, 1, 1, 2, 2],
    );
    assert(
      steps.every((s) => s.passed),
      JSON.stringify(steps),
    );
    assert.equal(new Set(steps.map((s) => s.screenshot)).size, 6);
    assert.equal(good.proof!.declaredSteps, 6);
    assert.equal(good.review!.gaps.length, 0);
    sample(true);
    const r = await runDesignProbe(ws, { baselineRunId: good.proof!.runId, repeatBaseline: true });
    const failure = r.interactions!.find((x) => x.narrowScale === 2 && x.click === 'pick')!;
    assert(!failure.passed, JSON.stringify(failure));
    assert(failure.screenshot);
    assert(r.interactions!.filter((x) => x.narrowScale !== 2).every((x) => x.passed));
    assert.equal(r.comparison?.status, 'regressed');
    assert.equal(r.review!.gaps.length, 0);
    await assert.rejects(
      runDesignProbe(ws, { interactionChecks: [plan[0]!, { ...plan[1]!, narrowReplay: true }] }),
      /first interactionCheck/,
    );
    upsertBoard(ws, { id: 'fixed', platform: 'ios', html: '<button data-ue-id="open">Show</button>' });
    await assert.rejects(
      runDesignProbe(ws, { boardIds: ['fixed'], interactionChecks: [{ ...plan[0]!, boardId: 'fixed' }] }),
      /reflowing/,
    );
  },
);

test(
  'narrow clipping reports measured constraints, no private copy and a reachable repair location',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'clipped-constraints-'));
    t.after(() => rmSync(ws, { force: true, recursive: true }));
    for (const id of ['label', 'list', 'good'])
      upsertBoard(ws, {
        id,
        platform: 'android',
        w: 390,
        h: 844,
        html:
          '<main data-mobile-layout="reflow">' +
          (id === 'label'
            ? '<h1 data-ue-id="head">Unpublished exhibition name</h1>'
            : '<section data-ue-id="first"><button data-ue-id="find">Unpublished exhibition name</button></section><article>Region</article>') +
          '</main>',
        css:
          'main{height:210px;display:flex;flex-direction:column;overflow-y:auto}h1{font:700 1.5rem/1.3 system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}button{font:1rem/1.2 system-ui;min-height:68px}article{flex:none;height:200px;font:1rem/1.3 system-ui}section{overflow:hidden;border:1px solid;' +
          (id === 'good' ? 'flex:none;' : '') +
          '}',
      });
    const r = await runDesignProbe(ws);
    const clip = (id: string) =>
      r.viewports!.find((v) => v.boardId === id && v.width === 320 && v.textScale === 2)?.clip;
    assert(clip('label')?.nowrap && clip('label')?.overX);
    const list = clip('list')!;
    assert(list.scrollParent && list.columnShrink && list.overY);
    assert(list.scrollH > list.clientH);
    assert.equal(list.control, 'find');
    assert(!JSON.stringify(list).includes('Unpublished'));
    assert.equal(clip('good'), undefined);
  },
);

test(
  'nested iOS pack surfaces inherit the test scale, but fixed author type is still detectable',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'nested-type-'));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    for (const id of ['native', 'pinned'])
      upsertBoard(root, {
        id,
        platform: 'ios',
        w: 390,
        h: 844,
        html: '<main data-mobile-layout="reflow" data-platform="ios"><p data-ue-id="copy">Tickets</p><div data-platform="ios"><span>Regular</span></div></main>',
        css:
          'p,span{font-size:var(--fs-body,12px);line-height:1.3}' +
          (id === 'pinned' ? '[data-platform="ios"] p{font-size:17px}' : ''),
      });
    const r = await runDesignProbe(root, { activePacks: ['apple-ios-base'], layers: [3] });
    const large = (id: string) => r.viewports!.find((v) => v.boardId === id && v.textScale === 2)!;
    assert.deepEqual([large('native').textSample?.scaled, large('native').textSample?.sampled], [2, 2]);
    assert.equal(large('pinned').textSample?.scaled, 1);
    assert(large('pinned').issues.includes('VIEWPORT-TEXT-SCALE'));
  },
);

test('compact width media queries follow the board width in the editor', async () => {
  const { rewriteCssForShadowDom } = await import('../src/compiler/index.ts');
  assert.match(
    rewriteCssForShadowDom('@media(max-width:340px){button{padding:4px}}'),
    /@container ag-board \(max-width:340px\)/,
  );
  assert.match(
    rewriteCssForShadowDom('@media (prefers-reduced-motion: reduce){*{transition:none}}'),
    /@media \(prefers-reduced-motion: reduce\)/,
  );
});

test(
  'entry visibility is measured before scrolling and stays separate from reachability',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'opening-'));
    t.after(() => rmSync(ws, { recursive: true, force: true }));
    for (const id of ['journey', 'landmark', 'overlay']) {
      upsertBoard(ws, {
        id,
        platform: 'web',
        w: 1280,
        h: 900,
        html: '<main><div data-composition="action" hidden><button>Skip</button></div><div data-composition="action"><button data-ue-id="choose">Choose</button></div><div class="art"></div><button data-ue-id="later" data-action="show">Later</button><aside></aside></main>',
        css:
          '[hidden]{display:none}button{display:block;padding:14px;font:1rem/1.4 system-ui}.art{height:1100px}' +
          (id === 'overlay' ? 'aside{position:fixed;inset:0 0 auto;height:90px;background:#333}' : ''),
        logicJs: 'onAction("show",(_,el)=>el.textContent="Ready")',
      });
    }
    const result = await runDesignProbe(ws, {
      layers: [3],
      saveDraft: true,
      interactionChecks: [
        {
          boardId: 'journey',
          click: 'later',
          narrowReplay: true,
          expect: [{ ueId: 'later', text: 'Ready' }],
        },
      ],
    });
    const view = (id: string) => result.viewports!.find((v) => v.boardId === id && v.width === 390)!;
    assert.equal(view('landmark').entry?.id, 'choose');
    assert.equal(view('landmark').entry?.state, 'visible');
    assert.equal(view('overlay').entry?.state, 'obstructed');
    assert.equal(view('journey').entry?.id, 'later');
    assert.equal(view('journey').entry?.state, 'below');
    assert(view('journey').screenshot);
    const narrow = result.viewports!.find(
      (v) => v.boardId === 'journey' && v.width === 320 && v.textScale === 2,
    )!;
    assert.equal(narrow.entry?.state, 'below');
    assert.equal(narrow.control?.reachable, true);
    assert(
      result.interactions!.some(
        (v) => v.boardId === 'journey' && v.mode === 'journey' && v.narrowScale === 2 && v.passed,
      ),
    );
  },
);

test(
  'narrow replay flags a reversed trigger and result, but allows a wrapped row',
  { skip: !findChromiumBinary() },
  async (t) => {
    const ws = mkdtempSync(join(tmpdir(), 'reading-order-'));
    t.after(() => rmSync(ws, { recursive: true, force: true }));
    const boardIds = ['reverse', 'wrap', 'stable'];
    for (const id of boardIds) {
      upsertBoard(ws, {
        id,
        platform: 'android',
        w: 390,
        h: 844,
        html: '<main data-mobile-layout="reflow"><div><button data-ue-id="save" data-action="commit">Save</button><span data-ue-id="value">Draft</span></div></main>',
        css:
          'main{container-type:inline-size}div{display:flex;flex-direction:' +
          (id === 'wrap' ? 'row' : 'column') +
          ';gap:10px}button,span{font:1rem/1.4 sans-serif;padding:12px}@container (max-width:15rem){div{flex-direction:' +
          (id === 'stable' ? 'column' : 'column-reverse') +
          '}}',
        logicJs: 'onAction("commit",(_,el)=>{el.disabled=true;boardRoot.querySelector("span").textContent="Saved"})',
      });
    }
    const r = await runDesignProbe(ws, {
      boardIds,
      layers: [3],
      saveDraft: true,
      interactionChecks: boardIds.map((boardId) => ({
        boardId,
        click: 'save',
        narrowReplay: true,
        expect: [{ ueId: 'value', text: 'Saved' }],
      })),
    });
    const findings = r.findings.filter((f) => f.id === 'ACTION-READING-ORDER');
    assert.deepEqual(
      findings.map((f) => f.boardId),
      ['reverse'],
    );
    assert.equal(findings[0]!.severity, 'P2');
    const pair = r.interactions!.filter((s) => s.boardId === 'reverse' && s.narrowScale);
    assert.equal(pair.length, 2);
    assert(pair.every((s) => s.passed && s.screenshot && findings[0]!.message.includes(s.screenshot)));
  },
);

test('an explicit first-view requirement survives replay without mistaking a later reachable control for a visible one', {
  skip:!findChromiumBinary()
}, async t=>{
  const root = mkdtempSync(join(tmpdir(), 'on-entry-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id='list';
  function place(height:string){
    upsertBoard(root,{id,platform:'ios',w:390,h:844,
      html:'<main data-mobile-layout="reflow"><button data-ue-id="tools" data-action="tools">Tools</button>'+
        '<div></div><button data-ue-id="read" data-action="open">View</button><output data-ue-id="result">Initial</output></main>',
      css:'main{height:100dvh;overflow:auto;padding:60px 16px}button,output{display:block;min-height:48px;font:1rem/1.3 system-ui}div{height:'+height+'}',
      logicJs:'onAction("tools",(_,el)=>el.textContent="Used");onAction("open",()=>boardRoot.querySelector("output").textContent="Opened")',
    });
  }
  const step={boardId:id,click:'read',narrowReplay:true,requireOnEntry:['tools','read'],expect:[{ueId:'result',text:'Opened'}]};
  place('22rem');
  const r=await runDesignProbe(root,{interactionChecks:[step],saveDraft:true});
  const steps=r.interactions!.filter(i=>i.mode==='journey');
  assert.equal(steps.length,3);
  assert.ok(steps.every(s=>s.passed));
  assert.equal(steps[0]!.opening!.controls.length,2);
  assert.equal(steps[1]!.opening!.controls[1]!.state,'visible');
  assert.notEqual(steps[2]!.opening!.controls[1]!.state,'visible');
  assert.equal(r.passed,false);
  assert.ok(r.findings.some(f=>f.id==='ACTION-ENTRY'&&f.ueId==='read'));
  const base=r.proof!.runId;
  const {inventory}=await import('../src/eval/review.ts');
  const report=inventory(root,base);
  assert.equal(report.images.filter(i=>i.file.endsWith('-opening.png')).length,3);
  assert.equal(report.digest,r.proof!.reviewHash);
  place('6rem');
  const next=await runDesignProbe(root,{baselineRunId:base,repeatBaseline:true});
  assert.equal(next.proof!.planHash,r.proof!.planHash);
  assert.ok(next.interactions!.filter(i=>i.mode==='journey').every(s=>s.opening?.controls.every(c=>c.state==='visible')));
  assert.ok(!next.findings.some(f=>f.id==='ACTION-ENTRY'));
  assert.deepEqual(next.comparison?.missing,[]);
  const {validateChecks}=await import('../src/eval/action-probes.ts');
  const boards=new Set([id]);
  for(const requireOnEntry of [[],['read','read'],[''],Array.from({length:9},(_,i)=>String(i))])
    assert.throws(()=>validateChecks([{...step,requireOnEntry}],boards),/requireOnEntry/);
  assert.throws(()=>validateChecks([step,{...step,narrowReplay:undefined}],boards),/requireOnEntry/);
});
