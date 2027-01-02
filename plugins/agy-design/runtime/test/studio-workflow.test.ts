import { replyText } from './reply-text.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { computeSourceHashes } from '../src/export/release.ts';
import { readManifest, upsertBoard, copyBoard, setBoardStatus } from '../src/storage/workspace.ts';
import { migrateTopologyToV2 } from '../src/storage/topology.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { recoverDraft } from '../src/eval/revisions.ts';

function setup(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'studio-loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await server.handleMessage({
      jsonrpc: '2.0',
      method: 'tools/call',
      id: 1,
      params: { name, arguments: { workspaceRoot: root, ...args } },
    });
    const r = response?.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: Record<string, any>;
    };
    if (r.isError) throw Error(replyText(r.content));
    return { text: replyText(r.content), data: r.structuredContent };
  };
  return { root, call };
}
const one = {
  id: 'river',
  label: 'River',
  w: 600,
  h: 380,
  platform: 'web' as const,
  html: '<main data-entity="entry"><h1 data-ue-id="title" data-fact="title">River</h1></main>',
  css: 'h1{font:32px system-ui}',
};
const two = { ...one, id: 'sky', label: 'Sky', css: 'h1{font:52px system-ui;color:purple;text-align:right}' };

for (const v of [1, 2])
  test(
    'v' + v + ' contextual handoff is compact in the textual tool result and isolates unselected studies',
    async (t) => {
      const { root, call } = setup(t);
      await call('design_open_canvas');
      if (v === 2) await migrateTopologyToV2(root);
      await call('design_upsert_board', { ...one, exploration: true });
      await call('design_upsert_board', { ...two, exploration: true });
      assert.deepEqual(Object.keys(computeSourceHashes(root).boards), []);
      assert.equal((await call('design_get_manifest', { view: 'studio' })).data.task, 'create');
      await assert.rejects(
        call('design_get_manifest', { view: 'studio', referenceBoardId: 'unknown' }),
        /Unknown/,
      );
      await call('design_promote_exploration', { explorationSlug: 'direction', boardId: one.id });
      await call('design_upsert_component', {
        name: 'navigation',
        html: '<nav data-design-role="navigation"><slot></slot></nav>',
        css: 'nav{background:var(--paper)}',
      });
      await call('design_upsert_component', {
        name: 'frame',
        html: '<header><ag-part src="navigation"></ag-part></header>',
      });
      await call('design_upsert_board', { ...one, html: '<ag-part src="frame"></ag-part>' + one.html });
      const ui = await call('design_get_manifest', { view: 'studio', taskKind: 'extend', platform: 'web' });
      const c = JSON.parse(ui.text);
      const branch = await call('design_branch_board', {
        sourceBoardId: 'river', newId: 'source-copy', exploration: true,
      });
      assert.equal(branch.data.board.zone, 'exploration');
      assert.equal(readManifest(root).boards.river?.zone, 'canonical');
      assert.equal(readManifest(root).boards['source-copy']?.zone, 'exploration');
      assert.equal(c.reference.id, 'river');
      assert.equal(c.directionRevision, 0);
      assert.deepEqual(
        c.reference.components.map((p: { name: string }) => p.name),
        ['frame', 'navigation'],
      );
      assert.deepEqual(c.reference.roles, ['navigation']);
      assert.deepEqual(c.reference.facts, ['title']);
      assert(!ui.text.includes('<header>'));
      assert(!ui.text.includes('Sky'));
      assert.deepEqual(Object.keys(computeSourceHashes(root).boards), ['river']);
      assert.equal(
        (await call('design_get_manifest', { view: 'studio', platform: 'ios', taskKind: 'extend' })).data
          .reference,
        undefined,
      );
      await assert.rejects(call('design_upsert_board', { ...one, exploration: true }), /new board ID/);
      assert.throws(() => copyBoard(root, 'sky', 'river'), /in use/);
      const p = await call('design_upsert_component', {
        name: 'navigation',
        html: '<nav></nav>',
        previewOnly: true,
      });
      assert(p.text.includes(p.data.baseHash) && p.text.includes('river'));
    },
  );

test(
  'an actual rendered choice survives a fresh session and cannot reference edited, identical or missing evidence',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root, call } = setup(t);
    for (const board of [one, two]) await call('design_upsert_board', { ...board, exploration: true });
    const probe = () => call('design_probe', { boardIds: ['river', 'sky'] });
    const r = await probe();
    const direction = {
      id: 'lead',
      expectedRevision: 0,
      candidateRunId: r.data.proof.runId,
      references: ['sky'],
      reason: 'Opening on the headline leaves room for the primary action',
      cue: 'single dominant heading',
    };
    assert(r.text.includes(r.data.images.sky));
    await call('design_set_direction', direction);
    await call('design_promote_exploration', { explorationSlug: 'lead', boardId: 'sky' });
    assert.equal(readManifest(root).boards.sky?.zone, 'canonical');
    const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
    const result = await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'design_get_manifest',
        arguments: { view: 'studio', taskKind: 'extend', workspaceRoot: root },
      },
    });
    const next = JSON.parse((result?.result as any).content[0].text);
    assert.equal(next.reference.id, 'sky');
    assert.equal(next.decisions[0].cue, direction.cue);
    assert.equal(next.decisions[0].selection.reason, direction.reason);
    assert.equal(next.decisions[0].selection.runId, direction.candidateRunId);
    assert.equal(next.decisions[0].selection.mode, 'same-session');
    await call('design_upsert_board', { ...two, css: 'h1{color:green}' });
    await assert.rejects(
      call('design_set_direction', { ...direction, expectedRevision: 1 }),
      /current rendered/,
    );
    await call('design_upsert_board', { ...two, css: one.css });
    const twin = await probe();
    await assert.rejects(
      call('design_set_direction', {
        ...direction,
        expectedRevision: 1,
        candidateRunId: twin.data.proof.runId,
      }),
      /Identical/,
    );
    writeFileSync(join(root, twin.data.images.river), 'unrelated');
    await assert.rejects(
      call('design_set_direction', {
        ...direction,
        expectedRevision: 1,
        candidateRunId: twin.data.proof.runId,
      }),
      /current rendered/,
    );
  },
);

test(
  'revision evidence preserves scope and restores a checkpoint into a new draft without replacing the live board',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root, call } = setup(t);
    const home = { ...one, html: one.html + '<button data-ue-id="open" data-flow-to="sky">Read</button>' };
    const detail = {
      ...two,
      html: two.html + '<button data-ue-id="back" data-flow-to="river">Back</button>',
    };
    upsertBoard(root, home);
    upsertBoard(root, detail);
    const journeys = [
      {
        start: 'river',
        steps: [
          { click: 'open', to: 'sky', expect: [{ ueId: 'title', text: 'River' }] },
          { click: 'back', to: 'river', expect: [{ ueId: 'title', text: 'River' }] },
        ],
      },
    ];
    const first = await runDesignProbe(root, { journeys, saveDraft: true });
    const baselineRunId = first.proof!.runId;
    assert.deepEqual(
      first.routes!.map((r) => r.passed),
      [true, true],
    );
    upsertBoard(root, { ...detail, html: detail.html.replace('River', 'Forest') });
    const revision = await call('design_probe', { baselineRunId, repeatBaseline: true });
    assert.equal(revision.data.proof.planHash, first.proof!.planHash);
    await assert.rejects(
      call('design_probe', { repeatBaseline: true, baselineRunId, boardIds: ['sky'] }),
      /without overrides/,
    );
    const compact = await call('design_get_manifest', { view: 'studio', taskKind: 'extend' });
    assert.equal(compact.data.probe.canReplay, true);
    assert.equal(compact.data.probe.screenshots.sky, revision.data.images.sky);
    assert(revision.data.comparison.regressions.some((x: string) => x.includes('open')));
    assert.notEqual(revision.data.comparison.status, 'needs-visual-review');
    const weaker = await runDesignProbe(root, { baselineRunId });
    assert.equal(weaker.comparison?.status, 'incomparable');
    assert.equal(weaker.passed, false);
    assert.notEqual(weaker.proof?.status, 'passed');
    assert(weaker.proof?.missing.includes('baseline comparison incomparable'));
    assert(weaker.comparison?.missing.includes('changed probe plan'));
    const current = readFileSync(join(root, '.design/boards/sky.html'), 'utf8');
    await call('design_branch_board', { sourceBoardId: 'sky', newId: 'recovered', fromRunId: baselineRunId });
    assert.equal(readFileSync(join(root, '.design/boards/sky.html'), 'utf8'), current);
    const keep = await call('design_branch_board', {
      sourceBoardId: 'sky', newId: 'prior', fromRunId: baselineRunId, exploration: true,
    });
    assert.equal(keep.data.board.zone, 'exploration');
    assert(!Object.hasOwn(computeSourceHashes(root).boards, 'prior'));
    assert(Object.hasOwn(computeSourceHashes(root).boards, 'recovered'));
    assert.equal(readFileSync(join(root, '.design/boards/recovered.html'), 'utf8').trim(), detail.html);
    assert.throws(() => recoverDraft(root, baselineRunId, 'sky', 'river'), /in use/);
    writeFileSync(join(root, '.design/.eval', baselineRunId, 'sources/sky.json'), '{}');
    assert.throws(() => recoverDraft(root, baselineRunId, 'sky', 'other'), /changed/);
    await setBoardStatus(root, 'sky', 'approved');
    const pinned = await runDesignProbe(root, { saveDraft: true, boardIds: ['sky'], layers: [1] });
    assert.deepEqual(pinned.savedDrafts, []);
  },
);

test('lifecycle writes require current canvas revisions and preserve implemented inputs', async (t) => {
  const { call, root } = setup(t);
  await call('design_open_canvas');
  const saved = await call('design_upsert_board', { ...one, exploration: true });
  await assert.rejects(call('design_set_board_status', { boardId: one.id, status: 'approved' }), /Promote/);
  await assert.rejects(
    call('design_promote_exploration', {
      boardId: one.id,
      explorationSlug: 'sample',
      expectedRev: saved.data.rev - 1,
    }),
    /changed/,
  );
  const promoted = await call('design_promote_exploration', {
    boardId: one.id,
    explorationSlug: 'sample',
    expectedRev: saved.data.rev,
  });
  assert.equal(promoted.data.board.zone, 'canonical');
  await assert.rejects(
    call('design_set_board_status', { boardId: one.id, status: 'approved', expectedRev: saved.data.rev }),
    /changed/,
  );
  const ok = await call('design_set_board_status', {
    boardId: one.id,
    status: 'approved',
    expectedRev: promoted.data.rev,
  });
  const before = readManifest(root).boards[one.id]!.approvedBuild;
  await call('design_set_board_status', { boardId: one.id, status: 'implemented', expectedRev: ok.data.rev });
  assert.ok(before);
  assert.equal(readManifest(root).boards[one.id]!.approvedBuild, before);
  assert.throws(() => upsertBoard(root, one), /frozen/);
  const fork = await call('design_branch_board', { sourceBoardId: one.id, newId: 'revision' });
  assert(!fork.data.board.locked);
  assert.equal(fork.data.board.status, 'draft');
});
test(
  'imported type styles retain local fallbacks and following declarations in the actual DOM',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { sanitizeClaudeHtmlForAgy } = await import('../src/import/claude-design.ts');
    const { RawCdpClient } = await import('../src/export/cdp.ts');
    const source =
      '<main style="font-family:Inter,system-ui,sans-serif;font-size:15px;line-height:1.38"><button style="font-family:Inter,sans-serif;font-size:19px;line-height:23px">Example</button><p style="font-family:Newsreader;font-size:17px">Local</p></main>';
    const html = sanitizeClaudeHtmlForAgy(source, { preserveFontStack: true }).html;
    const c = new RawCdpClient({ width: 412, height: 850, timeoutMs: 15000 });
    try {
      await c.launch();
      await c.setContent('<!doctype html><html><body>' + html + '</body></html>');
      const props = await c.evaluate<string[]>(
        '["main","button","p"].map(sel=>{const el=document.querySelector(sel);const cs=getComputedStyle(el);return [el.attributes.length,cs.fontFamily,cs.fontSize,cs.lineHeight].join("|")})',
      );
      assert.match(props[0]!, /^1\|Inter, system-ui, sans-serif\|15px\|20\.7px$/);
      assert.match(props[1]!, /^1\|Inter, sans-serif\|19px\|23px$/);
      assert.match(props[2]!, /^1\|.*Songti SC.*\|17px\|/);
    } finally {
      await c.close();
    }
  },
);

test(
  'imported content preserves authored wrapping at native size while retaining narrow-preview fallbacks',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    const { importFromClaudeDesign } = await import('../src/import/claude-design.ts');
    const { compileStandaloneBoardPreviewHtml } = await import('../src/export/board-preview.ts');
    const { RawCdpClient } = await import('../src/export/cdp.ts');
    const { fileURLToPath } = await import('node:url');
    const input = mkdtempSync(join(tmpdir(), 'source-layout-'));
    t.after(() => rmSync(input, { recursive: true, force: true }));
    writeFileSync(
      join(input, 'canvas.json'),
      JSON.stringify({ artboards: [{ file: 'example.dc.html', w: 1260, h: 800 }] }),
    );
    writeFileSync(
      join(input, 'example.dc.html'),
      '<main><p style="line-height:1.6;font-family:Inter,system-ui,sans-serif">Sample <code>identifier</code>。</p></main>',
    );
    const r = await importFromClaudeDesign(root, { sourcePath: input });
    const id = r.boards[0]!.boardId;
    const board = readManifest(root).boards[id]!;
    assert(board.tags?.includes('source-layout'));
    assert.equal(board.frameChrome, 'none');
    const doc = compileStandaloneBoardPreviewHtml(root, id, {
      pluginRoot: fileURLToPath(new URL('../../', import.meta.url)),
    });
    const c = new RawCdpClient({ width: 1260, height: 800, timeoutMs: 18000 });
    try {
      await c.launch();
      for (const [width, expected] of [
        [1260, 'normal'],
        [498, 'anywhere'],
      ] as const) {
        await c.setViewport(width, 800, 1, false);
        await c.setContent(doc.html);
        assert.equal(
          await c.evaluate('getComputedStyle(document.querySelector("p")).overflowWrap'),
          expected,
        );
      }
    } finally {
      await c.close();
    }
  },
);

test('focused code lookup returns bounded navigation hints only and never applies a design system', async (t) => {
  const { root, call } = setup(t);
  upsertBoard(root, {
    ...one,
    html: '<main data-state="reserved"><button data-intent="change-time" data-action="edit">Reschedule</button></main>',
  });
  const studio = await call('design_get_manifest', { view: 'studio', boardId: one.id, taskKind: 'extend' });
  assert.deepEqual(studio.data.reference.actions, ['change-time', 'edit']);
  assert.deepEqual(studio.data.reference.states, ['reserved']);
  const design = join(root, '.design');
  const before = readdirSync(design).sort();
  for (const name of ['Hours.swift', 'Hours.kt'])
    writeFileSync(
      join(root, name),
      '// timesAvailable\nlet timesAvailable = false // implementation details\nif(timesAvailable){}\nselection.timesAvailable = false\nrender(timesAvailable)',
    );
  mkdirSync(join(root, 'vendor'));
  writeFileSync(join(root, 'vendor', 'Hidden.kt'), 'timesAvailable');
  writeFileSync(join(root, '.hidden.swift'), 'timesAvailable');
  symlinkSync(join(root, 'Hours.kt'), join(root, 'alias.kt'));
  writeFileSync(join(root, 'large.kt'), 'timesAvailable'.repeat(50000));
  for (let n = 0; n < 18; n++) writeFileSync(join(root, 'extra' + n + '.tsx'), 'timesAvailable');
  const args = { previewOnly: true, focusTerms: ['times_available'] };
  const result = await call('design_index_system', args);
  assert.equal(result.data.locations.length, 12);
  assert.equal(result.data.omitted, 8);
  assert.equal(result.data.skipped, 1);
  assert(!result.text.includes(root));
  assert(!result.text.includes('implementation details'));
  assert(!/alias|Hidden|hidden/.test(result.text));
  for (const p of ['Hours.kt', 'Hours.swift'])
    assert.deepEqual(result.data.locations.find((r: { path: string }) => r.path === p).lines, [
      ['timesavailable', 2, 3, 4, 5],
    ]);
  assert.deepEqual(readdirSync(design).sort(), before);
  await assert.rejects(call('design_index_system', { ...args, codeRoot: root }), /no codeRoot/);
  await assert.rejects(call('design_index_system', { ...args, previewOnly: false }), /previewOnly/);
  for (const focusTerms of [[], ['.*'], ['a'], Array(9).fill('choice')])
    await assert.rejects(call('design_index_system', { ...args, focusTerms }));
});

test('reference folders are opt-in and limited to one visible project directory', async t=>{
 const {root,call}=setup(t);
 upsertBoard(root,one);
 const folder=join(root,'art');
 mkdirSync(folder);mkdirSync(join(folder,'nested'));mkdirSync(join(root,'.private'));
 writeFileSync(join(root,'start.PNG'),'SENSITIVE_IMAGE_DATA');
 writeFileSync(join(folder,'print.jpg'),'SENSITIVE_IMAGE_DATA');
 writeFileSync(join(folder,'.hidden.jpg'),'');
 writeFileSync(join(folder,'notes.txt'),'');
 writeFileSync(join(folder,'nested','sample.png'),'');
 symlinkSync(folder,join(root,'shortcut'),'dir');
 symlinkSync(join(root,'start.PNG'),join(folder,'linked.png'));
 const inspect=(referenceFolder?:string)=>call('design_get_manifest',{view:'studio',referenceFolder});
 assert(!(await inspect()).data.referenceFiles);
 assert.deepEqual((await inspect('.')).data.referenceFiles.files,['start.PNG']);
 const a=await inspect('art');
 assert.deepEqual(a.data.referenceFiles,{files:['art/print.jpg'],partial:false});
 assert(!a.text.includes('SENSITIVE_IMAGE_DATA'));
 for(const path of ['shortcut','../art','.private','art/../art','/tmp','art\\nested'])await assert.rejects(inspect(path));
 for(let i=0;i<18;i++)writeFileSync(join(folder,i+'.webp'),'');
 const limited=(await inspect('art')).data.referenceFiles;
 assert(limited.partial);assert.equal(limited.files.length,16);
});

test(
  'a matching draft does not silently inherit a choice scoped only to explorations',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root, call } = setup(t);
    const html =
      '<main><h1 data-design-role="title" data-ue-id="heading">Rooms</h1><p data-design-role="price" data-ue-id="price">Rate</p></main>';
    for (const b of [one, two]) await call('design_upsert_board', { ...b, html, exploration: true });
    const candidate = await call('design_probe', { boardIds: ['river', 'sky'] });
    const choice = {
      id: 'room',
      cue: 'typographic title',
      references: ['sky'],
      roles: ['title', 'price'],
      candidateRunId: candidate.data.proof.runId,
      reason: 'Larger heading for quick recognition',
      expectedRevision: 0,
    };
    await assert.rejects(
      call('design_set_direction', { ...choice, boardIds: ['future'] }),
      /Create the delivery drafts/,
    );
    const saved = await call('design_set_direction', { ...choice, boardIds: ['sky'] });
    assert.match(saved.text, /Only exploration/);
    for (const id of ['main', 'other'])
      await call('design_upsert_board', {
        ...one,
        id,
        html: id === 'main' ? html : html.replace('price', 'secondary'),
      });
    const probe = () => runDesignProbe(root, { boardIds: ['main', 'other'], layers: [1, 3] });
    const before = await probe();
    assert.deepEqual(
      before.findings.filter((f) => f.id === 'DIRECTION-SCOPE').map((f) => f.boardId),
      ['main'],
    );
    const file = join(root, '.design/directions.json'),
      read = () => JSON.parse(readFileSync(file, 'utf8')).items[0];
    assert.deepEqual(read().boardIds, ['sky']);
    const update = {
      id: choice.id,
      cue: choice.cue,
      expectedRevision: saved.data.revision,
      boardIds: ['main'],
    };
    await call('design_set_direction', update);
    assert.deepEqual(read().references, ['sky']);
    assert.equal(read().comparison.runId, choice.candidateRunId);
    assert(!(await probe()).findings.some((f) => f.id === 'DIRECTION-SCOPE'));
  },
);
