import { replyText } from './reply-text.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'same-actions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const real = { skip: !findChromiumBinary() };
const board = (id: string, secondary = '') => ({
  id,
  label: id,
  platform: 'web' as const,
  w: 600,
  h: 440,
  html:
    '<main><button data-action="keep" data-ue-id="read">Read</button><output data-ue-id="result">Pending</output>' +
    secondary +
    '</main>',
  logicJs:
    'onAction("keep",()=>boardRoot.querySelector("output").textContent="Read");onAction("later",(_,el)=>el.textContent="Later")',
  css: 'button {font: 16px/24px system-ui; padding: 12px; min-width: 120px}',
});
const later = '<button data-ue-id="snooze" data-action="later">Remind</button>';
const check = { boardId: 'night', click: 'read', expect: [{ ueId: 'result', text: 'Read' }] };
const themes = [{ light: 'day', dark: 'night' }];

test(
  'a passing auto target cannot disappear, stay missing in the next baseline or be replaced by an unrelated success',
  real,
  async (t) => {
    const dir = workspace(t);
    upsertBoard(dir, board('night', later));
    const a = await runDesignProbe(dir, { saveDraft: true, interactionChecks: [check] });
    assert.equal(a.interactions?.find((i) => i.mode === 'auto')?.passed, true);
    upsertBoard(dir, board('night', later.replace('snooze', 'unrelated')));
    const b = await runDesignProbe(dir, { baselineRunId: a.proof!.runId, repeatBaseline: true });
    assert.equal(b.passed, false);
    assert.equal(b.comparison?.status, 'regressed');
    assert(b.comparison?.regressions.some((x) => x.includes('snooze')));
    assert(b.findings.some((x) => x.id === 'ACTION-LOST' && x.ueId === 'snooze'));
    assert.equal(b.actionCoverage?.retained, 0);
    assert.equal(b.actionCoverage?.expected, 1);
    assert.equal(b.actionCoverage?.added, 1);
    const unlinked = await runDesignProbe(dir, { interactionChecks: [check] });
    assert.match(unlinked.summary, /Prior coverage retained/);
    assert.equal(unlinked.passed,false);
    assert(unlinked.findings.some(f=>f.id==='ACTION-LOST' && f.ueId==='snooze'));
    assert.equal(unlinked.interactions!.length,b.interactions!.length);
    const different = await runDesignProbe(dir, { interactionChecks: [{...check,expect:[{ueId:'result',text:'Read',exact:true}]}] });
    assert(!different.actionCoverage?.lost.length);
    assert(different.scopeDifferences?.some(s=>s.changed.length===1&&s.missing.some(a=>a.click==='snooze')));
    assert(different.proof?.missing.includes('prior controls unverified for the same task'));
    assert.equal(different.passed,false);
    const samePlan = await runDesignProbe(dir, { interactionChecks:[check] });
    assert(samePlan.scopeDifferences?.some(s=>s.missing.some(a=>a.click==='snooze')));
    assert.equal(samePlan.passed,false);
    const c = await runDesignProbe(dir, { baselineRunId: b.proof!.runId, repeatBaseline: true });
    assert(c.findings.some((x) => x.id === 'ACTION-LOST' && x.ueId === 'snooze'));
    upsertBoard(dir, board('night', later));
    const recovered = await runDesignProbe(dir, { baselineRunId: a.proof!.runId, repeatBaseline: true });
    assert.equal(recovered.actionCoverage?.retained, 1);
    assert(!recovered.findings.some((x) => x.id === 'ACTION-LOST'));
  },
);

test(
  'a failed auto target converted to text is an evidence gap, never a repair, including an older saved report',
  real,
  async (t) => {
    const dir = workspace(t);
    upsertBoard(dir, board('night', '<button data-ue-id="remind" data-action="noop">Remind</button>'));
    const a = await runDesignProbe(dir, { saveDraft: true, interactionChecks: [check] });
    const file = JSON.parse(readFileSync(a.reportPath, 'utf8'));
    assert.equal(file.interactions.find((r: { mode: string }) => r.mode === 'auto').passed, false);
    delete file.automaticTargets;
    writeFileSync(a.reportPath, JSON.stringify(file));
    upsertBoard(dir, board('night', '<span data-ue-id="remind">Remind</span>'));
    const b = await runDesignProbe(dir, { baselineRunId: a.proof!.runId, repeatBaseline: true });
    assert.equal(b.passed, false);
    assert.equal(b.comparison?.status, 'incomparable');
    assert(b.comparison?.missing.some((x) => x.includes('remind')));
    assert(!b.comparison?.improvements.some((x) => x.includes('remind')));
    assert.match(b.summary, /0\/1 automatic targets retained/);
  },
);

test(
  'matched themes share the input task across fresh browser documents and keep distinct colors',
  real,
  async (t) => {
    const dir = workspace(t);
    upsertBoard(dir, board('night'));
    upsertBoard(dir, { ...board('day'), css: board('day').css + 'button{color:navy;background:white}' });
    const server = createDesignMcpServer({ defaultWorkspaceRoot: dir });
    const invoke = async (args: Record<string, unknown>) => {
      const reply = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'design_probe', arguments: { workspaceRoot: dir, ...args } },
      });
      const result = reply?.result as {
        isError?: boolean;
        structuredContent: Awaited<ReturnType<typeof runDesignProbe>>;
        content: { text: string }[];
      };
      assert(!result.isError, result.content[0]?.text);
      return result.structuredContent;
    };
    const init = await invoke({
      interactionChecks: [check],
      themePairs: themes,
      saveDraft: true,
      evidenceProfile: 'prototype',
    });
    assert.deepEqual(
      init.interactions
        ?.filter((x) => x.mode === 'journey' && x.passed)
        .map((x) => x.boardId)
        .sort(),
      ['day', 'night'],
    );
    assert(!init.findings.some((x) => x.id.startsWith('THEME-')));
    const light = {
      ...board('day'),
      html: '<main><span data-ue-id="read">Read</span><output data-ue-id="result">Pending</output></main>',
      logicJs: '',
    };
    upsertBoard(dir, light);
    const after = await invoke({ baselineRunId: init.proof!.runId, repeatBaseline: true });
    assert.equal(after.interactions?.find((x) => x.boardId === 'day')?.passed, false);
    assert(after.findings.some((f) => f.id === 'THEME-ACTION-01'));
    assert.equal(after.proof?.planHash, init.proof?.planHash);
    assert.equal(after.comparison?.status, 'regressed');
    const weaker = await invoke({
      baselineRunId: init.proof!.runId,
      interactionChecks: [check, { ...check, boardId: 'day' }],
    });
    assert(weaker.comparison?.missing.includes('changed probe plan'));
  },
);

test('theme pair declarations reject unknown, incompatible and overlapping views and contradictory plans', async (t) => {
  const dir = workspace(t);
  upsertBoard(dir, board('night'));
  upsertBoard(dir, { ...board('day'), platform: 'ios' });
  await assert.rejects(runDesignProbe(dir, { layers: [1], themePairs: themes }), /same platform/);
  upsertBoard(dir, board('day'));
  await assert.rejects(
    runDesignProbe(dir, { layers: [1], themePairs: themes, boardIds: ['day'] }),
    /selected/,
  );
  await assert.rejects(runDesignProbe(dir, { layers: [1], themePairs: [...themes, ...themes] }), /once/);
  await assert.rejects(
    runDesignProbe(dir, {
      layers: [1],
      themePairs: themes,
      interactionChecks: [check, { ...check, boardId: 'day', click: 'other' }],
    }),
    /same ordered/,
  );
});

test(
  'theme copy uses the same source, controller and IDs, handles nested modes and replays both outcomes',
  real,
  async (t) => {
    const root = workspace(t),
      s = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const night = board('night');
    const html = night.html.replace(
      '<main>',
      '<main data-surface-mode="dark"><figure data-surface-mode="dark">Photo</figure>',
    );
    upsertBoard(root, {
      ...night,
      html,
      css:
        night.css +
        'main[data-surface-mode="dark"]{background:#171829;color:white}main[data-surface-mode="light"]{background:white;color:#15152a}',
    });
    const result = await s.handleMessage({
      id: 1,
      method: 'tools/call',
      jsonrpc: '2.0',
      params: {
        name: 'design_copy_board',
        arguments: { sourceBoardId: 'night', newBoardId: 'day', workspaceRoot: root, targetTheme: 'light' },
      },
    });
    assert.equal((result?.result as any).structuredContent.board.themePair.sourceId, 'night');
    const read = (f: string) => readFileSync(join(root, '.design', f), 'utf8');
    assert.equal(read('boards/day.html'), read('boards/night.html').replace('mode="dark"', 'mode="light"'));
    assert.equal(read('logic/day.js'), read('logic/night.js'));
    assert.equal(read('boards/day.css'), read('boards/night.css'));
    const run = await runDesignProbe(root, { interactionChecks: [check], saveDraft: true });
    assert.deepEqual(
      run.interactions
        ?.filter((c) => c.passed)
        .map((c) => c.boardId)
        .sort(),
      ['day', 'night'],
    );
    assert(!run.findings.some((x) => x.id.startsWith('THEME-')));
    const report = JSON.parse(readFileSync(run.reportPath, 'utf8'));
    assert.deepEqual(report.themePairs, themes);
    upsertBoard(root, { id: 'day', html });
    const bad = await runDesignProbe(root, { baselineRunId: run.proof!.runId, repeatBaseline: true });
    assert(bad.findings.some((x) => x.id === 'THEME-MODE-01'));
    assert(bad.findings.some((x) => x.id === 'THEME-IDENTICAL-01'));
  },
);

test(
  'a toast cannot prove an unrelated result changed, and partial numbers do not match exact checks',
  real,
  async (t) => {
    const root = workspace(t);
    const card = board('night');
    const items = [
      { ueId: 'count', text: '2', change: 'updates' as const, exact: true },
      { ueId: 'details', text: 'Record', change: 'appears' as const },
      { ueId: 'other', text: 'Held', change: 'unchanged' as const },
    ];
    const html =
      card.html +
      '<div data-ue-id="count">0</div><aside hidden data-ue-id="details">Record</aside><span data-ue-id="other">Held</span>';
    for (const [id, action] of Object.entries({
      good: 'count.innerText="2";details.hidden=false',
      stale: 'count.innerText="2"',
      wrong: 'count.innerText="12";details.hidden=false',
      toast: 'details.hidden=false',
      side: 'count.innerText="2";details.hidden=false;other.innerText="Held too"',
    })) {
      upsertBoard(root, {
        ...card,
        id,
        html: id === 'toast' ? html.replace('>0<', '>2<') : html,
        logicJs:
          'onAction("keep",()=>{const count=boardRoot.querySelector("[data-ue-id=count]"),details=boardRoot.querySelector("aside"),other=boardRoot.querySelector("span");boardRoot.querySelector("output").innerText="Saved";' +
          action +
          '})',
      });
    }
    const r = await runDesignProbe(root, {
      interactionChecks: ['good', 'stale', 'wrong', 'toast', 'side'].map((boardId) => ({
        boardId,
        click: 'read',
        expect: items,
      })),
    });
    assert.deepEqual(
      r.interactions?.filter((x) => x.passed).map((x) => x.boardId),
      ['good'],
    );
    assert.equal(r.interactions?.filter((x) => !x.passed).length, 4);
  },
);

test('board comparison delivers the compiled instances, per-board styles and theme to the canvas', async (t) => {
  const dir = workspace(t);
  const { upsertComponent } = await import('../src/compiler/parts.ts');
  const { copyBoard } = await import('../src/storage/workspace.ts');
  const { normalizeServerDiffPair } = await import('../ui/engine/protocol-adapters.ts');
  upsertComponent(dir, { name: 'actionbar', html: '<nav>Read</nav>', css: 'nav{padding:12px}' });
  upsertBoard(dir, {
    ...board('night'),
    html: '<main data-surface-mode="dark"><ag-part src="actionbar" data-ue-id="bar"></ag-part></main>',
    css: 'main{background:#101010}main[data-surface-mode="light"]{background:white}',
  });
  copyBoard(dir, 'night', 'day', { targetTheme: 'light' });
  const s = createDesignMcpServer({ defaultWorkspaceRoot: dir });
  const msg = await s.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'design_app_get_diff_pair',
      arguments: { workspaceRoot: dir, mode: 'boards', boardId: 'night', compareBoardId: 'day' },
    },
  });
  const data = (msg?.result as any).structuredContent;
  const pair = normalizeServerDiffPair(data, { mode: 'boards', leftLabel: 'A', rightLabel: 'B' });
  assert.equal(pair.leftSurface?.mode, 'light');
  assert.equal(pair.rightSurface?.mode, 'dark');
  assert.match(pair.leftHtml!, /data-ag-part-def="actionbar"/);
  assert.match(pair.leftCss!, /padding:\s*12px/);
  assert.match(pair.rightCss!, /background:\s*#101010/);
  assert(!pair.rightHtml?.includes('onAction('));
});

test(
  'label review catches a higher specificity reset, allows correct padding and unfilled text controls',
  real,
  async (t) => {
    const dir = workspace(t);
    const tile = {
      id: 'station',
      platform: 'web' as const,
      w: 720,
      h: 440,
      html: '<div class="screen"><button class="choice" data-ue-id="near">Select station</button><button data-ue-id="plain">More</button></div>',
      css: '.screen button{padding:0;border:0}.choice {padding:0 16px;background:#121212;color:white;border-radius:20px;height:40px}',
    };
    upsertBoard(dir, tile);
    const read = async () =>
      (await runDesignProbe(dir)).findings.filter((f) => f.id === 'CONTROL-LABEL-INSET');
    const found = await read();
    assert.deepEqual(
      found.map((f) => f.ueId),
      ['near'],
    );
    assert.match(found[0]!.message, /\.screen button/);
    upsertBoard(dir, { ...tile, css: tile.css.replace('.screen button', ':where(.screen button)') });
    assert.deepEqual(await read(), []);
    upsertBoard(dir, { ...tile, css: tile.css.replace('#121212', 'transparent') });
    assert.deepEqual(await read(), []);
  },
);

test('theme copy changes only the root attribute, never text in comments, labels or nested artwork', async () => {
  const { themeMarkup } = await import('../src/storage/html-patcher.ts');
  const prefix = '<!-- data-surface-mode="dark" --><main title=\'panel > data-surface-mode="dark"\' ';
  const suffix = '><article data-surface-mode="dark">Ink</article></main>';
  assert.equal(
    themeMarkup(prefix + 'data-surface-mode="dark"' + suffix, 'light'),
    prefix + 'data-surface-mode="light"' + suffix,
  );
  assert.throws(() => themeMarkup(prefix + suffix, 'light'), /opposite/);
  assert.throws(() => themeMarkup(prefix + 'data-surface-mode="dark"' + suffix, 'dark'), /opposite/);
});

for (const version of [1, 2])
  test('theme refresh on format ' + version + ' accepts only an untouched paired draft', async (t) => {
    const dir = workspace(t);
    const { copyBoard, setBoardStatus } = await import('../src/storage/workspace.ts');
    const { migrateTopologyToV2 } = await import('../src/storage/topology.ts');
    const origin = {
      ...board('night'),
      html: '<main data-surface-mode="dark"><button data-action="show">Show</button></main>',
    };
    upsertBoard(dir, origin);
    if (version === 2) await migrateTopologyToV2(dir);
    const request = { targetTheme: 'light' as const, refreshTheme: true };
    const refresh = () => copyBoard(dir, 'night', 'day', request);
    assert.throws(refresh, /pair/);
    const styled = copyBoard(dir, 'night', 'day', { targetTheme: 'light' });
    assert(styled.board.themePair?.copiedLayers?.html);
    upsertBoard(dir, {
      id: 'night',
      logicJs: 'onAction("show",(_,el)=>el.textContent="Shown")',
      css: 'main {padding:12px}',
    });
    const r = refresh();
    assert.notEqual(r.board.themePair?.copiedLayers?.css, styled.board.themePair?.copiedLayers?.css);
    assert.match(readFileSync(join(dir, '.design/boards/day.html'), 'utf8'), /data-surface-mode="light"/);
    assert.match(readFileSync(join(dir, '.design/logic/day.js'), 'utf8'), /Shown/);
    upsertBoard(dir, { id: 'night', html: origin.html.replace('Show', 'Open') });
    refresh();
    await setBoardStatus(dir, 'day', 'approved');
    assert.throws(refresh, /unlocked draft/);
    await setBoardStatus(dir, 'day', 'draft', { forceReopen: true, reason: 'Resume editing' });
    const css = join(dir, '.design/boards/day.css');
    writeFileSync(css, 'main { padding:24px }');
    assert.throws(refresh, /independent edits/);
    assert.equal(readFileSync(css, 'utf8'), 'main { padding:24px }');
  });

test(
  'a one-time decision has a unique trigger and must become unavailable in both themes',
  real,
  async (t) => {
    const root = workspace(t);
    const create = (id: string, kind: string) =>
      upsertBoard(root, {
        id,
        w: 390,
        h: 844,
        platform: 'ios',
        html:
          '<main data-surface-mode="' +
          (id === 'day' ? 'light' : 'dark') +
          '"><button data-ue-id="send" data-intent="reserve.seat" data-action="reserve">Book</button>' +
          (kind === 'duplicate'
            ? '<button data-ue-id="other" data-intent="reserve.seat" data-action="reserve">Confirm</button>'
            : '') +
          '<output data-ue-id="receipt">Available</output></main>',
        css: 'main{background:' + (id === 'day' ? 'white' : '#eee') + '}button{padding:16px}',
        logicJs:
          'onAction("reserve",(_,el)=>{boardRoot.querySelector("output").textContent="Booked";' +
          (kind === 'stale'
            ? ''
            : kind === 'late'
              ? 'el.disabled=true;setTimeout(()=>el.disabled=false,320)'
              : 'el.disabled=true') +
          '})',
      });
    const step = {
      boardId: 'night',
      click: 'send',
      singleUseIntent: 'reserve.seat',
      expect: [{ ueId: 'receipt', text: 'Booked', change: 'updates' as const, exact: true }],
    };
    create('night', 'ok');
    create('day', 'duplicate');
    const args = { themePairs: themes, interactionChecks: [step], layers: [3] as Array<3>, saveDraft: true };
    await assert.rejects(
      runDesignProbe(root, {
        ...args,
        interactionChecks: [step, { ...step, boardId: 'day', singleUseIntent: undefined }],
      }),
      /same ordered/,
    );
    const first = await runDesignProbe(root, args);
    assert(first.interactions!.some((s) => s.boardId === 'night' && s.mode === 'journey' && s.passed));
    assert(first.findings.some((f) => f.id === 'ACTION-INTENT' && f.message.includes('exactly one')));
    create('night', 'late');
    create('day', 'stale');
    const replay = await runDesignProbe(root, { baselineRunId: first.proof!.runId, repeatBaseline: true });
    assert.equal(
      replay.findings.filter((f) => f.id === 'ACTION-INTENT' && f.message.includes('remains')).length,
      2,
    );
  },
);

test(
  'an unrelated hidden action cannot be exposed by a CSS display override on initial load or after a successful click',
  real,
  async (t) => {
    const root = workspace(t);
    for (const id of ['always', 'after', 'safe']) {
      upsertBoard(root, {
        ...board(id),
        html: '<main><button data-ue-id="read" data-action="show">Read</button><output data-ue-id="result">Pending</output><section hidden><button data-ue-id="discard">Discard</button></section></main>',
        css:
          (id === 'always'
            ? 'section'
            : id === 'after'
              ? 'main.open section'
              : 'main.open section:not([hidden])') + '{display:flex}',
        logicJs:
          'onAction("show",()=>{boardRoot.querySelector("main").classList.add("open");boardRoot.querySelector("output").textContent="Read"})',
      });
    }
    const server=createDesignMcpServer({defaultWorkspaceRoot:root});
    const reply=await server.handleMessage({
      jsonrpc:'2.0', id:1, method:'tools/call',
      params:{name:'design_probe', arguments:{
        workspaceRoot:root, layers:[3], interactionChecks:['after','safe'].map(boardId=>({...check,boardId})),
      }},
    });
    const payload=reply!.result as {content:{text:string}[]; structuredContent:Awaited<ReturnType<typeof runDesignProbe>>};
    const result=payload.structuredContent;
    const screenshot=result.interactions!.find(i=>i.boardId==='after'&&i.click==='read')?.screenshot;
    assert.ok(screenshot);
    const file='.design/.eval/'+result.proof!.runId+'/'+screenshot;
    assert(replyText(payload.content).includes(file));
    assert(readFileSync(join(root,file)).length>300);
    assert(
      result.findings.some((f) => f.id === 'ACTION-HIDDEN' && f.boardId === 'always' && f.ueId === 'discard'),
    );
    assert(
      result.findings.some(
        (f) => f.id === 'ACTION-HIDDEN' && f.boardId === 'after' && f.message.includes('discard'),
      ),
    );
    assert(!result.findings.some((f) => f.id === 'ACTION-HIDDEN' && f.boardId === 'safe'));
    assert(result.interactions!.some((i) => i.boardId === 'safe' && i.click === 'read' && i.passed));
  },
);
