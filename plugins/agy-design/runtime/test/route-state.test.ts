import { replyText } from './reply-text.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { upsertBoard, copyBoard, readManifest, setBoardStatus } from '../src/storage/workspace.ts';
import { migrateTopologyToV2 } from '../src/storage/topology.ts';
import { themedManifest } from '../src/storage/theme-links.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { exportDesign } from '../src/export/index.ts';
import { RawCdpClient, findChromiumBinary } from '../src/export/cdp.ts';
const live = { skip: !findChromiumBinary() };
function create(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'paired-visits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shell = (content: string) =>
    '<main data-surface-mode="dark" data-flow-scope="gallery">' + content + '</main>';
  for (const [id, body] of [
    [
      'start',
      '<button data-ue-id="format" data-flow-choice="view:notes" aria-pressed="false">Notes</button><span data-ue-id="mode" data-flow-when="view:notes" hidden>Reading mode</span><p data-flow-when="hall:first">First room</p><p hidden data-ue-id="place" data-flow-when="hall:west">West room</p><button data-ue-id="open" data-flow-to="pick">Choose</button>',
    ],
    [
      'pick',
      '<h2 data-ue-id="heading">Rooms</h2><button data-ue-id="choose" data-flow-choice="hall:west" aria-pressed="false">West</button><span hidden data-flow-when="hall:west" data-ue-id="chosen">Selected room</span><button data-ue-id="back" data-flow-to="start">Return</button>',
    ],
  ] as const) {
    upsertBoard(dir, {
      id,
      html: shell(body),
      platform: 'web',
      w: 410,
      h: 720,
      css: 'main{color:white;background:black}main[data-surface-mode=light]{color:black;background:white}button{padding:14px}',
    });
  }
  return dir;
}
const destinations = (dir: string) =>
  Object.values(themedManifest(readManifest(dir)).edges).map((e) => [
    e.sourceBoardId,
    e.branches[0]?.targetBoardId,
  ]);
for (const v of [1, 2])
  test(
    'both orders of theme copy resolve by recorded identity, including after approval, format ' + v,
    async (t) => {
      const dir = create(t);
      if (v === 2) await migrateTopologyToV2(dir);
      const copies = [
        ['start', 'sun'],
        ['pick', 'square'],
      ];
      for (const [source, target] of v === 2 ? copies.reverse() : copies)
        copyBoard(dir, source!, target!, { targetTheme: 'light' });
      const result = Object.fromEntries(destinations(dir));
      assert.deepEqual(result, { start: 'pick', pick: 'start', sun: 'square', square: 'sun' });
      const raw = readManifest(dir);
      assert.equal(
        Object.values(raw.edges).find((e) => e.sourceBoardId === 'sun')!.branches[0]!.targetBoardId,
        'pick',
      );
      await setBoardStatus(dir, 'sun', 'approved');
      assert.equal(Object.fromEntries(destinations(dir)).sun, 'square');
    },
  );
test('give state restoration guidance only when the destination misses the expected content', live, async t => {
  const dir = create(t);
  const server = createDesignMcpServer({ defaultWorkspaceRoot: dir });
  for (const text of ['Missing name', 'Rooms']) {
    const journeys = [{ start: 'start', steps: [
      { click: 'open', to: 'pick', expect: [{ ueId: 'heading', text }] },
    ] }];
    const response = await server.handleMessage({ id: 1, jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'design_probe', arguments: { boardIds: ['start', 'pick'], journeys, layers: [3] } } });
    const result = response?.result as { content: {text: string}[]; structuredContent: { routes: {passed:boolean}[] } };
    assert.equal(result.structuredContent.routes[0]?.passed, text === 'Rooms');
    assert.equal(replyText(result.content).includes('state-family.md'), text !== 'Rooms');
  }
});

test('manual, conditional, replaced or unrelated destinations do not auto-pair', (t) => {
  const dir = create(t);
  copyBoard(dir, 'start', 'sun', { targetTheme: 'light' });
  copyBoard(dir, 'pick', 'square', { targetTheme: 'light' });
  for (const change of ['manual', 'conditional', 'replaced', 'hidden', 'ambiguous', 'locked', 'source']) {
    const raw = readManifest(dir),
      edge = Object.values(raw.edges).find((e) => e.sourceBoardId === 'sun')!;
    if (change === 'manual') edge.inferred = false;
    if (change === 'conditional') edge.branches[0]!.condition = 'condition';
    if (change === 'replaced') raw.boards.pick!.uid = 'replacement';
    if (change === 'hidden') raw.boards.square!.hidden = true;
    if (change === 'locked') raw.boards.sun!.locked = true;
    if (change === 'source')
      Object.values(raw.edges).find((e) => e.sourceBoardId === 'start')!.branches[0]!.targetBoardId = 'other';
    if (change === 'ambiguous') raw.boards.second = { ...raw.boards.square!, id: 'second' };
    assert.equal(themedManifest(raw).edges[edge.id]!.branches[0]!.targetBoardId, 'pick', change);
  }
});
test(
  'select a non-default format and room, then check both after returning in both themes',
  live,
  async (t) => {
    const dir = create(t);
    const server = createDesignMcpServer({ defaultWorkspaceRoot: dir });
    for (const [sourceBoardId, newBoardId] of [
      ['start', 'sun'],
      ['pick', 'square'],
    ]) {
      const r = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'design_copy_board',
          arguments: { workspaceRoot: dir, sourceBoardId, newBoardId, targetTheme: 'light' },
        },
      });
      assert(!(r?.result as any)?.isError);
    }
    assert(readFileSync(join(dir, '.design/previews/sun.html'), 'utf8').includes('["open","square"]'));
    const journeys = [
      ['start', 'pick'],
      ['sun', 'square'],
    ].map(([start, to]) => ({
      start: start!,
      steps: [
        { click: 'format', to: start!, expect: [{ ueId: 'mode', text: 'Reading mode' }] },
        { click: 'open', to: to!, expect: [{ ueId: 'heading', text: 'Rooms' }] },
        { click: 'choose', to: to!, expect: [{ ueId: 'chosen', text: 'Selected room' }] },
        {
          click: 'back',
          to: start!,
          expect: [
            { ueId: 'place', text: 'West room' },
            { ueId: 'mode', text: 'Reading mode' },
          ],
        },
      ],
    }));
    const run = await runDesignProbe(dir, { journeys, layers: [3] });
    assert.equal(run.routes?.filter((v) => v.passed).length, 8, JSON.stringify(run.routes));
    const client = new RawCdpClient({ width: 540, height: 800 });
    try {
      await client.launch();
      await client.send('Network.enable');
      await client.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
      const visit = async (bundle: boolean) => {
        for (const [id, next] of [
          ['format', 'sun'],
          ['open', 'square'],
          ['choose', 'square'],
          ['back', 'sun'],
        ]) {
          const sel = bundle ? '.agy-board.is-active' : '#ag-preview-root';
          await client.evaluate(`document.querySelector('${sel} [data-ue-id="${id}"]').click();true`);
          await new Promise((r) => setTimeout(r, 150));
          const now = await client.evaluate(`document.querySelector('${sel}').dataset.boardId`);
          assert.equal(now, next);
        }
        const text = await client.evaluate<string>(
          bundle ? "document.querySelector('.agy-board.is-active').innerText" : 'document.body.innerText',
        );
        assert.match(text, /West room/);
        assert.match(text, /Reading mode/);
      };
      await client.navigate(pathToFileURL(join(dir, '.design/previews/sun.html')).href);
      await visit(false);
      const url = await client.evaluate<string>('location.href');
      assert(!url.includes('West') && !url.includes('Reading'));
      const res = await exportDesign(dir, { format: 'standalone-html' });

      const html = readFileSync(res.outputPath, 'utf8');
      const match = html.match(/data-board-id="sun"[^>]+data-index="(\d+)"/);
      assert(match);
      await client.navigate(pathToFileURL(res.outputPath).href + '#slide-' + (Number(match[1]) + 1));
      await visit(true);
    } finally {
      await client.close();
    }
  },
);

test(
  'a fresh scope cannot inherit unrelated options, typed input, disabled choices or arbitrary fragments',
  live,
  async (t) => {
    const dir = create(t);
    const { compileStandaloneBoardPreviewHtml } = await import('../src/export/board-preview.ts');
    const { fileURLToPath } = await import('node:url');
    const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));
    upsertBoard(dir, {
      id: 'scope',
      platform: 'web',
      w: 420,
      h: 710,
      html: `<main data-flow-scope="visible">
  <button id="a" aria-pressed="true" data-flow-choice="theme:plain">Plain</button>
  <button id="b" aria-pressed="false" data-flow-choice="theme:bold">Bold</button>
  <button id="disabled" aria-disabled="true" data-flow-choice="theme:extra">Disabled</button>
  <input id="field" value="note" data-flow-choice="theme:field">
  <p data-flow-when="theme:plain" id="one">First</p><p data-flow-when="theme:bold" id="two" hidden>Second</p>
  <button data-flow-to="pick" data-ue-id="leave" id="out">Go</button>
 </main>`,
    });
    const html = compileStandaloneBoardPreviewHtml(dir, 'scope', { pluginRoot }).html;
    const client = new RawCdpClient({ width: 420, height: 710 });
    try {
      await client.launch();
      for (const fragment of [
        '#agy-choice/other/theme:bold',
        '#agy-choice/visible/theme:unknown',
        '#agy-choice/visible/theme:bold/theme:plain',
        '#agy-choice/visible/theme:bad%2Fdata',
      ]) {
        await client.navigate('about:blank');
        await client.evaluate('history.replaceState(null,"",' + JSON.stringify(fragment) + ')');
        await client.setContent(html);
        assert.deepEqual(
          await client.evaluate(
            '[document.getElementById("a").getAttribute("aria-pressed"),document.getElementById("two").hidden]',
          ),
          ['true', true],
        );
      }
      const fragment = await client.evaluate(
        `(()=>{let result;document.addEventListener('agy:navigate',e=>{e.preventDefault();result=e.choices});document.getElementById('b').click();document.getElementById('disabled').click();document.getElementById('field').value='private text';document.getElementById('field').click();document.getElementById('out').click();return result})()`,
      );
      assert.equal(fragment, '#agy-choice/visible/theme:bold');
    } finally {
      await client.close();
    }
  },
);

test(
  'the same rendered role across linked boards reveals palette drift without a direction',
  live,
  async (t) => {
    const dir = create(t);
    const add = (id: string, fill: string, next: string, attrs = '', theme = 'dark') =>
      upsertBoard(dir, {
        id,
        platform: 'web',
        w: 420,
        h: 740,
        html:
          '<main data-surface-mode="' +
          theme +
          '"><button data-design-role="commit" data-ue-id="go" ' +
          attrs +
          (next ? ' data-flow-to="' + next + '"' : '') +
          '>Submit</button></main>',
        css: 'button {color:white;background-color:' + fill + ';padding:16px}',
      });
    add('base', '#123456', 'bridge');
    add('bridge', '#173384', 'next', 'data-variant="quiet"');
    add('next', '#173384', 'other');
    add('other', '#223344', 'day', 'aria-pressed="true"');
    add('day', '#123456', '', '', 'light');
    add('unrelated', '#284422', '');
    const boards = ['base', 'bridge', 'next', 'other', 'day', 'unrelated'];
    const initial = await runDesignProbe(dir, { boardIds: boards });
    const issues = initial.findings.filter((f) => f.id === 'SYSTEM-FLOW-COLOR');
    assert.equal(issues.length, 1, JSON.stringify(issues));
    assert.match(issues[0]!.message, /rgb\(18, 52, 86\)/);
    assert.match(issues[0]!.message, /rgb\(23, 51, 132\)/);
    add('next', '#123456', 'other');
    const after = await runDesignProbe(dir, { boardIds: boards });
    assert(!after.findings.some((f) => f.id === 'SYSTEM-FLOW-COLOR'));
  },
);

test('journey diagnostics identify missing boards and malformed outcomes without disclosing expected text', async () => {
  const { validateJourneys } = await import('../src/eval/continuity.ts');
  const selection = new Set(['start']);
  const trip = {
    start: 'start',
    steps: [{ click: 'open', to: 'picker', expect: [{ ueId: 'current', text: 'Example' }] }],
  };
  assert.throws(() => validateJourneys([trip], selection), /Missing journey boards: picker.*boardIds/);
  assert.deepEqual([...selection], ['start']);
  selection.add('picker');
  assert.doesNotThrow(() => validateJourneys([trip], selection));
  assert.throws(
    () => validateJourneys([{ ...trip, steps: Array(65).fill(trip.steps[0]) }], selection),
    /64 steps/,
  );
  trip.steps[0]!.expect[0]!.ueId = '';
  assert.throws(
    () => validateJourneys([trip], selection),
    (e: Error) => e.message.includes('steps[0]') && !e.message.includes('Example'),
  );
});

test('a hidden route needs the actual reveal, correct tap and confirmed destination', live, async (t) => {
  const dir = create(t);
  upsertBoard(dir, {
    id: 'panel',
    platform: 'web',
    w: 390,
    h: 844,
    html: '<button data-ue-id="show" data-action="open">Open</button><section hidden><button data-ue-id="choice" data-flow-to="pick">Change room</button></section>',
    logicJs: 'onAction("open",()=>boardRoot.querySelector("section").hidden=false)',
  });
  const open = { click: 'show', to: 'panel', expect: [{ ueId: 'choice', text: 'Change room' }] };
  const go = { click: 'choice', to: 'pick', expect: [{ ueId: 'heading', text: 'Rooms' }] };
  const run = (steps: (typeof open)[]) =>
    runDesignProbe(dir, { boardIds: ['panel', 'pick'], journeys: [{ start: 'panel', steps }] });
  const missing = (r: Awaited<ReturnType<typeof run>>) =>
    r.findings.some((f) => f.id === 'L3-FLOW-MISSING' && f.boardId === 'panel');
  assert(missing(await run([open])));
  assert(missing(await run([go])));
  assert(missing(await run([open, { ...go, expect: [{ ueId: 'heading', text: 'Wrong destination' }] }])));
  const good = await run([open, go]);
  assert.equal(good.routes?.[1]?.afterLocalAction, 'show');
  assert(!missing(good));
});

test('matching colors do not mask a copied literal when a project role changes', live, async (t) => {
  const dir = create(t);
  const server = createDesignMcpServer({ defaultWorkspaceRoot: dir });
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name, arguments: { workspaceRoot: dir, ...args } },
    });
    const reply = result.result as { isError: boolean; content: { text: string }[]; structuredContent: any };
    if (reply.isError) throw Error(reply.content[0]!.text);
    return reply.structuredContent;
  };
  const roleTokens = [{ role: 'highlight', value: '#661144' }],
    proposal = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: proposal.previewHash });
  for (const id of ['list', 'selection'])
    upsertBoard(dir, {
      id,
      w: 390,
      h: 844,
      platform: 'web',
      html:
        '<main class="page" data-surface-mode="light"><button data-ue-id="go" data-design-role="confirm" ' +
        (id === 'list' ? 'data-flow-to="selection"' : '') +
        '>Confirm</button></main>',
      css:
        '.page{--main:' +
        (id === 'list' ? 'var(--ag-inherited-highlight,#661144)' : '#661144') +
        '}button{color:white;background:var(--main);padding:18px}',
    });
  const options = { boardIds: ['list', 'selection'] };
  const first = await runDesignProbe(dir, options);
  assert(!first.findings.some((f) => f.id === 'SYSTEM-FLOW-COLOR'));
  assert.equal(first.findings.filter((f) => f.id === 'SYSTEM-FLOW-BINDING').length, 1);
  const preview = await call('design_upsert_board', { id: 'selection', inheritRolesFrom: 'list' });
  await call('design_upsert_board', {
    id: 'selection',
    inheritRolesFrom: 'list',
    expectedRoleHash: preview.previewHash,
  });
  const second = await runDesignProbe(dir, options);
  assert(!second.findings.some((f) => f.id.startsWith('SYSTEM-FLOW-')));
  const report = JSON.parse(readFileSync(second.reportPath, 'utf8'));
  assert.deepEqual(report.observed.selection.rolePaint, [
    { role: 'confirm', id: 'go', text: false, fill: true },
  ]);
  assert(report.observed.selection.surfaces.some((s: { fill: string }) => s.fill === 'rgb(102, 17, 68)'));
});

test('journey evidence requires the requested words in view even when the container is visible', live, async t => {
  const dir = create(t);
  const cases = [
    ['split', '<span>West</span> <b>room</b>', true],
    ['substring', 'West room Annex', true],
    ['whole', 'West room Annex', false],
    ['clipped', 'Current<div style="margin-top:160px">West room</div>', false],
    ['covered', '<span>West room</span><i style="position:absolute;inset:0 auto auto 0;width:120px;height:26px;background:white"></i>', false],
    ['transparent', '<span style="color:transparent">West room</span>', false],
    ['colored', '<span style="color:rgba(255,0,0,0)">West room</span>', false],
    ['br', 'West<br>room', true],
    ['pointer', '<span style="pointer-events:none">West room</span>', true],
    ['caps', '<span style="text-transform:uppercase">West room</span>', true],
    ['later', '<span style="opacity:0">West room</span> <span>West room</span>', true],
  ] as const;
  upsertBoard(dir, {id:'hub', w:390,h:844,platform:'ios',
    html:'<main>'+cases.map(([id]) => '<button data-ue-id="go-'+id+'" data-flow-to="'+id+'">Open</button>').join('')+'</main>'});
  for (const [id, content] of cases) {
    upsertBoard(dir, {id, w:390,h:844,platform:'ios',
      html:'<main><section data-ue-id="result">'+content+'</section></main>',
      css:'main{padding:36px 18px}section{height:100px;position:relative;overflow:hidden;font:16px/24px system-ui}'});
  }
  const run=await runDesignProbe(dir, {
    layers:[3], boardIds:['hub', ...cases.map(([id])=>id)],
    journeys:cases.map(([id])=>({start:'hub',steps:[{click:'go-'+id,to:id,expect:[{ueId:'result',text:id==='caps'?'WEST ROOM':'West room',exact:['whole','split','caps','br'].includes(id)}]}]}))
  });
  assert.deepEqual(run.routes?.map(s=>[s.to,s.passed]),cases.map(([id,,passed])=>[id,passed]));
  assert.ok(!JSON.stringify(run.routes).includes('West room'));
});
