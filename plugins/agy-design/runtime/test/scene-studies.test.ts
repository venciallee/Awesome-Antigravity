import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { sceneStudy, listAvailablePacks, studioStudy } from '../src/packs/index.ts';
import { upsertBoard } from '../src/storage/workspace.ts';
import { ensureDesignWorkspace } from '../src/storage/topology.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
const pluginRoot = resolve(import.meta.dirname, '../..');
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'scene-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root);
  const srv = createDesignMcpServer({ defaultWorkspaceRoot: root });
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await srv.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name, arguments: { workspaceRoot: root, ...args } },
    });
    const reply = response?.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: Record<string, any>;
    };
    if (reply.isError) throw Error(reply.content[0]!.text);
    return reply.structuredContent;
  };
  return { root, call };
}

test('scenes are discovered without eager study content and unrelated guides stay unloaded', async (t) => {
  const { call, root } = setup(t);
  const initial = readFileSync(join(root, '.design', 'canvas.json'));
  const a = await call('design_list_packs', {});
  assert(!a.study);
  assert(!JSON.stringify(a).includes('routes'));
  const catalog = listAvailablePacks(pluginRoot, root).find((p) => p.id === 'art-direction')!;
  assert.deepEqual(catalog.scenes, [
    'mobile',
    'web',
    'reading',
    'collection',
    'poster',
    'xiaohongshu',
    'instagram',
    'game',
    'cg',
    'banana',
  ]);
  for (const scene of catalog.scenes!) {
    const { study } = await call('design_list_packs', { scene, taskKind: 'create' });
    assert(study.question && new Set(study.routes).size >= 2);
    const { study: edit } = await call('design_list_packs', { scene, taskKind: 'extend' });
    assert(!edit.routes && !edit.question && edit.preserve && edit.checks.length);
  }
  assert.deepEqual(initial, readFileSync(join(root, '.design', 'canvas.json')));
});

test('quality handbook exposes titles separately from bounded questions and evidence', async t => {
  const { call, root } = setup(t);
  const { quality: chapters } = await call('design_list_packs',{ quality:'index' });
  assert.equal(chapters.length,26);
  assert.equal(chapters[0].id,'01');
  const ids: string[] = [];
  for (const c of chapters) {
    assert.deepEqual(Object.keys(c),['id','name']);
    const { quality: titles } = await call('design_list_packs',{ quality:c.id });
    for (const row of titles) {
      assert.deepEqual(Object.keys(row),['id','title']);
      assert.ok(row.id.startsWith(c.id+'.') && row.title);
      ids.push(row.id);
    }
  }
  assert.equal(new Set(ids).size,189);
  for (let i=0;i<ids.length;i+=3) {
    const { quality } = await call('design_list_packs',{quality:ids.slice(i,i+3)});
    assert.deepEqual(quality.map((r:{id:string})=>r.id),ids.slice(i,i+3));
    for (const row of quality) assert.ok(row.title && row.goal && row.proof);
  }
  for (const quality of ['99','__proto__',[],['../file'],['00.01'],['11.04','11.04'],ids.slice(0,4),[null],'scene'])
    await assert.rejects(call('design_list_packs',{quality}));
  const before = readFileSync(join(root,'.design','canvas.json'));
  for (const scene of listAvailablePacks(pluginRoot,root).find(p=>p.id==='art-direction')!.scenes!) {
    const get = (taskKind:string) => call('design_list_packs',{scene,taskKind,quality:'scene'});
    const study = await get('create');
    assert.equal(study.quality.length,2);
    assert.deepEqual((await get('recompose')).quality,study.quality);
    for (const task of ['extend','review']) {
      const result = await get(task);
      assert(!result.study.routes);
      assert.notDeepEqual(result.quality,study.quality);
      assert.equal(result.quality.length,2);
    }
    const edit = await call('design_list_packs',{scene,taskKind:'edit'});
    assert(!edit.quality && !edit.study.focus && !edit.study.routes);
    const plain = await call('design_list_packs',{scene,taskKind:'create'});
    assert(!plain.quality && !JSON.stringify(plain).includes(study.quality[0].goal));
  }
  assert.deepEqual(readFileSync(join(root,'.design','canvas.json')),before);
});

test('workspace scene additions, fallback, isolation, cycles and invalid data', (t) => {
  const { root } = setup(t),
    folder = join(root, '.design/packs/local');
  mkdirSync(join(folder, 'scenes'), { recursive: true });
  const pack = (parent: string) =>
    writeFileSync(
      join(folder, 'pack.json'),
      JSON.stringify({
        id: 'local',
        kind: 'aesthetic',
        extends: parent,
        scenes: ['exhibit', 'alias', 'bad'],
      }),
    );
  pack('art-direction');
  const body = {
    question: 'Where is the entrance?',
    routes: ['Lead with a map', 'Lead with the date'],
    preserve: 'Visitor route',
    checks: ['Read the destination'],
    script: 'not included',
  };
  writeFileSync(join(folder, 'scenes/exhibit.json'), JSON.stringify(body));
  const get = (key: string) => sceneStudy(pluginRoot, root, key, 'create', 'local');
  assert.equal(get('exhibit').source, 'workspace');
  assert(!('script' in get('exhibit')));
  assert.equal(get('mobile').pack, 'art-direction');
  const sceneFile = join(folder, 'scenes/exhibit.json');
  writeFileSync(sceneFile, JSON.stringify({ ...body, focus: { create: ['11.04'] } }));
  assert.deepEqual(get('exhibit').focus, ['11.04']);
  writeFileSync(sceneFile, JSON.stringify({ ...body, focus: { create: ['../file'] } }));
  assert.throws(() => get('exhibit'), /criterion/);
  writeFileSync(sceneFile, JSON.stringify(body));
  assert.throws(() => get('../mobile'));
  symlinkSync(join(folder, 'scenes/exhibit.json'), join(folder, 'scenes/alias.json'));
  assert.throws(() => get('alias'));
  writeFileSync(join(folder, 'scenes/bad.json'), JSON.stringify({ ...body, routes: ['Same', 'Same'] }));
  assert.throws(() => get('bad'));
  pack('local');
  assert.throws(() => get('mobile'), /Cyclic/);
});

test('role binding previews never modify the project and reject stale scope, CSS injection and manual edits', async (t) => {
  const { call, root } = setup(t);
  const theme = join(root, '.design/tokens.css'),
    before = readFileSync(theme, 'utf8');
  const roleTokens = [
    { role: 'base-ink', value: '#234436' },
    { role: 'title', value: '1.25rem' },
  ];
  const preview = await call('design_index_system', { roleTokens });
  assert.equal(preview.previewOnly, true);
  assert.equal(readFileSync(theme, 'utf8'), before);
  for (const role of ['../source', 'constructor', 'bad.name'])
    await assert.rejects(call('design_index_system', { roleTokens: [{ role, value: '12px' }] }));
  await assert.rejects(
    call('design_index_system', { roleTokens: [{ role: 't', value: 'red; } img{display:none' }] }),
  );
  const apply = (hash: string) =>
    call('design_index_system', { roleTokens, previewOnly: false, expectedHash: hash });
  upsertBoard(root, { id: 'page', platform: 'web', html: '<main>Text</main>' });
  await assert.rejects(apply(preview.previewHash), /preview/);
  const updated = await call('design_index_system', { roleTokens });
  assert(updated.affectedDrafts.includes('page'));
  assert.equal((await apply(updated.previewHash)).applied, 2);
  const after = readFileSync(theme, 'utf8');
  assert(after.includes('--ag-inherited-base-ink: #234436') && after.includes('--ag-color-ink:'));
  assert.equal(
    (await call('design_get_manifest', { view: 'studio', boardId: 'page' })).system.inherited.length,
    2,
  );
  const again = await call('design_index_system', { roleTokens });
  assert.equal((await apply(again.previewHash)).applied, 0);
  writeFileSync(theme, after + '\n.special{opacity:.5}');
  await assert.rejects(call('design_index_system', { roleTokens }), /manual/);
});

test(
  'browser detects palette-only exploration, center crop loss and silent landmark removal',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    for (const id of ['first', 'second', 'different']) {
      const top = id === 'different' ? 200 : 40;
      upsertBoard(root, {
        id,
        platform: 'doc',
        w: 480,
        h: 720,
        exploration: true,
        html: '<article data-doc-type="poster" data-preview-crop="1:1"><strong data-ue-id="title" data-composition="title" data-crop-safe>Title</strong><div data-composition="subject">Subject</div></article>',
        css:
          'strong{position:absolute;top:' +
          top +
          'px;color:' +
          (id === 'second' ? 'red' : 'black') +
          '}div{position:absolute;top:300px}',
      });
    }
    const boardIds = ['first', 'second', 'different'];
    const a = await runDesignProbe(root, { boardIds, layers: [1, 3], saveDraft: true });
    assert.equal(a.findings.filter((f) => f.id === 'CROP-BOUNDARY').length, 2);
    assert.equal(a.findings.filter((f) => f.id === 'COMPOSITION-SIMILAR').length, 1);
    assert(a.compositions?.first?.textAndControlsPct !== undefined);
    upsertBoard(root, { id: 'second', html: '<article data-doc-type="poster">Title</article>' });
    const b = await runDesignProbe(root, { baselineRunId: a.proof!.runId, repeatBaseline: true });
    for (const id of ['CROP-REMOVED', 'COMPOSITION-CHANGED'])
      assert(b.findings.some((f) => f.boardId === 'second' && f.id === id));
  },
);

test('manual role values survive the first source index and the implicit scene mode respects existing boards', async (t) => {
  const { root, call } = setup(t);
  upsertBoard(root, { id: 'existing', html: '<main>Gallery</main>', platform: 'web' });
  const { study } = await call('design_list_packs', { scene: 'web' });
  assert(!study.routes);
  const roleTokens = [{ role: 'header-size', value: '1.25rem' }];
  const p = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, expectedHash: p.previewHash, previewOnly: false });
  const { updateSystem } = await import('../src/storage/design-system.ts');
  const palette = updateSystem(root, { code: { tokens: {}, css: ':root{--accent:#abc;}', guide: '' } });
  assert(palette.css.includes('--ag-inherited-header-size: 1.25rem;'));
  assert(!palette.css.includes('--ag-color-ink'));
  assert.equal((await call('design_index_system', { roleTokens })).changes[0].previous, '1.25rem');
});

test(
  'short separators that actually wrap are diagnosed without copying private text',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    for (const [id, width] of [
      ['short', 86],
      ['wide', 440],
    ] as const)
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 540,
        h: 400,
        html: '<main><span data-ue-id="line">Status · Confirmed</span></main>',
        css: 'span {display:block;width:' + width + 'px;font:16px/1.5 monospace}',
      });
    const r = await runDesignProbe(root, { layers: [1, 3] });
    const defects = r.findings.filter((f) => f.id === 'TYPE-SPLIT-LABEL');
    assert.equal(defects.length, 1);
    assert.equal(defects[0]!.boardId, 'short');
    assert(!JSON.stringify(r.compositions).includes('Confirmed'));
  },
);

test(
  'choice balance is measured at render size and leaves intentional vertical and full rows alone',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    const group = (id: string, columns: string, last = '') =>
      '<div role="radiogroup" data-ue-id="' +
      id +
      '" style="display:grid;width:300px;grid-template-columns:' +
      columns +
      '">' +
      [1, 2, 3, 4]
        .map(
          (i) =>
            '<button role="radio" aria-checked="' +
            (i === 1) +
            '" style="height:34px;' +
            (i === 4 ? last : '') +
            '">Item ' +
            i +
            '</button>',
        )
        .join('') +
      '</div>';
    upsertBoard(root, {
      id: 'choices',
      w: 390,
      h: 844,
      platform: 'web',
      html:
        group('lone', 'repeat(3,1fr)') +
        group('pressed', 'repeat(3,1fr)')
          .replace('radiogroup', 'group')
          .replaceAll('role="radio" aria-checked', 'aria-pressed') +
        group('even', 'repeat(2,1fr)') +
        group('stack', '1fr') +
        group('span', 'repeat(3,1fr)', 'grid-column:1/-1') +
        group('hidden', 'repeat(3,1fr)', 'display:none'),
    });
    const r = await runDesignProbe(root, { boardIds: ['choices'] });
    assert.deepEqual(r.compositions?.choices?.stranded, [
      { group: 'lone', rows: [3, 1] },
      { group: 'pressed', rows: [3, 1] },
    ]);
    assert.equal(r.findings.filter((f) => f.id === 'COMPOSITION-CHOICES' && f.severity === 'P2').length, 2);
  },
);

test('reading and optional studies follow only cataloged platform families', (t) => {
  const { root } = setup(t);
  const extend = (platform: string, profiles: string[]) =>
    studioStudy(pluginRoot, root, { task: 'extend', platform, profiles }).study;
  assert.equal(extend('ios', ['collection'])?.scene, 'collection');
  assert.equal(extend('web', ['collection'])?.scene, 'collection');
  assert.equal(extend('3d', ['collection'])?.scene, 'cg');
  assert(!extend('android', ['collection'])?.routes);
  assert.equal(extend('android', ['reading'])?.scene, 'reading');
  assert.equal(extend('web', ['reading'])?.scene, 'reading');
  assert.equal(extend('game', ['reading'])?.scene, 'game');
  assert.equal(extend('ios', ['banana'])?.scene, 'mobile');
  assert.equal(extend('web', ['mobile', 'reading'])?.scene, 'reading');
  assert(!extend('ios', ['reading'])?.routes);
  const dir = join(root, '.design/packs/art-direction');
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(
    join(dir, 'pack.json'),
    JSON.stringify({
      id: 'art-direction',
      kind: 'aesthetic',
      scenes: ['room'],
      sceneFamilies: { room: ['mobile'] },
    }),
  );
  writeFileSync(
    join(dir, 'scenes/room.json'),
    JSON.stringify({ question: 'Which room?', routes: ['Map', 'List'], preserve: 'Door', checks: ['Entry'] }),
  );
  assert.equal(extend('ios', ['room'])?.scene, 'room');
  assert.equal(extend('web', ['room']), undefined);
});

test(
  'a safe scrolling list protects its own rows but not escaped or unsafe controls',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    for (const id of ['inside', 'fixed', 'bleed', 'hidden']) {
      const scroll = id === 'hidden' ? 'hidden' : 'auto';
      const pin = id === 'fixed' ? 'position:fixed;bottom:0;left:10px;' : '';
      upsertBoard(root, {
        id,
        w: 390,
        h: 844,
        platform: 'ios',
        html:
          '<section style="position:absolute;top:80px;left:0;width:360px;height:' +
          (id === 'bleed' ? 764 : 600) +
          'px;overflow-y:' +
          scroll +
          '">' +
          '<div style="height:780px"></div><button data-ue-id="more" style="' +
          pin +
          'height:48px;width:140px">More</button></section>',
      });
    }
    const r = await runDesignProbe(root, {
      boardIds: ['inside', 'fixed', 'bleed', 'hidden'],
      activePacks: ['apple-ios-base'],
    });
    assert.deepEqual(
      r.findings
        .filter((f) => f.id === 'IOS-SAFE-02')
        .map((f) => f.boardId)
        .sort(),
      ['bleed', 'fixed', 'hidden'],
    );
  },
);

test('studio pages inherited roles and prioritizes a reference binding beyond the initial sample', async (t) => {
  const { root, call } = setup(t);
  const roleTokens = Array.from({ length: 48 }, (_, i) => ({
    role: 'role-' + String(i).padStart(2, '0'),
    value: i + 1 + 'px',
  }));
  const css =
    roleTokens
      .slice(0, 30)
      .map((_, i) => '.a' + i + '{gap:var(--local-' + i + ')}')
      .join('') + 'main{padding:var(--ag-inherited-role-47)}';
  upsertBoard(root, { id: 'page', platform: 'web', html: '<main>Task</main>', css });
  const fetchPage = async (rolePage: number) =>
    (await call('design_get_manifest', { view: 'studio', boardId: 'page', rolePage })).system;
  const empty = await fetchPage(1);
  assert.deepEqual(empty.sample, []);
  assert.equal(empty.roleCount, 0);
  const a = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: a.previewHash });
  const one = await fetchPage(1),
    two = await fetchPage(2);
  assert.equal(one.inherited[0].role, 'role-47');
  assert.equal(one.rolePages, 2);
  assert.equal(one.inherited.length, 24);
  assert.equal(new Set([...one.inherited, ...two.inherited].map((x) => x.role)).size, 48);
  await assert.rejects(fetchPage(3), /rolePage/);
});

test('recompose retains the existing reference and loads a single study only on request', async (t) => {
  const { root, call } = setup(t);
  upsertBoard(root, { id: 'gallery', platform: 'web', html: '<main data-design-role="label">Prints</main>' });
  const request = { view: 'studio', boardId: 'gallery', scene: 'reading' };
  const previous = readFileSync(join(root, '.design', 'canvas.json'));
  const active = await call('design_get_manifest', { ...request, taskKind: 'recompose' });
  assert.equal(active.task, 'recompose');
  assert.equal(active.reference.id, 'gallery');
  assert.equal(active.referenceSet[0].examples[0].id, 'gallery');
  assert.equal(active.study.scene, 'reading');
  assert.equal(active.study.routes.length, 2);
  assert(active.study.preserve);
  for (const taskKind of ['extend', 'edit']) {
    const normal = await call('design_get_manifest', { ...request, taskKind });
    assert.equal(normal.study.routes, undefined);
  }
  const fallback = await call('design_get_manifest', {
    view: 'studio',
    boardId: 'gallery',
    taskKind: 'recompose',
  });
  assert.equal(fallback.study.scene, 'web');
  assert.deepEqual(readFileSync(join(root, '.design', 'canvas.json')), previous);
});

test(
  'an editable heading cut off before focus is distinct from ordinary native scrolling',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root } = setup(t);
    const value = 'Unpublished feature title with a long ending';
    const field = (
      id: string,
      extra: string,
      styled = 'font-weight:650;font-size:22px;',
      type = 'text',
      text = value,
    ) =>
      '<input type="' +
      type +
      '" data-ue-id="' +
      id +
      '" style="display:block;width:165px;height:52px;' +
      styled +
      '" value="' +
      text +
      '" ' +
      extra +
      '>';
    upsertBoard(root, {
      id: 'editor',
      w: 390,
      h: 844,
      platform: 'ios',
      html: [
        field('large', ''),
        field('title', 'data-composition="title"', 'font-size:16px;'),
        field('normal', '', 'font-size:16px;'),
        field('private', '', undefined, 'password'),
        field('hidden', 'hidden', 'display:none;'),
        field('intentional', '', 'font-size:22px;font-weight:700;text-overflow:ellipsis;'),
        field('fits', '', undefined, 'text', 'Short'),
      ].join(''),
    });
    const report = await runDesignProbe(root, { boardIds: ['editor'] });
    const warnings = report.findings.filter((f) => f.id === 'TYPE-EDITABLE-TITLE');
    assert.deepEqual(warnings.map((f) => f.ueId).sort(), ['large', 'title']);
    assert(!JSON.stringify([warnings, report.compositions]).includes(value));
  },
);

test('probe exposes counts for findings past the inline and structured limits', async (t) => {
  const { root, call } = setup(t);
  const boardIds = Array.from({ length: 44 }, (_, i) => 'catalog-' + i);
  for (const id of boardIds)
    upsertBoard(root, {
      id,
      platform: 'web',
      w: 390,
      h: 844,
      html: '<main><button>Submit</button></main>',
      css: 'main{color:#345678;background:#ccc;font-size:16px;padding:5px 9px;gap:3px;border-radius:19px}',
    });
  const r = await call('design_probe', { boardIds, layers: [] });
  const raw = JSON.parse(readFileSync(r.reportPath, 'utf8'));
  assert(raw.findings.length > 40);
  assert.equal(r.findings.length, 40);
  assert.equal(
    Object.values(r.findingTotals).reduce((a: number, b: number) => a + b, 0),
    raw.findings.length,
  );
  assert.equal(r.findingTotals['L1-TOK-DTAR'], 44);
});

test('adopt matching scoped role aliases without restyling other appearances or overwriting changed drafts', async (t) => {
  const { root, call } = setup(t);
  const roleTokens = [
    { role: 'ink', value: '#234436' },
    { role: 'space', value: '16px' },
  ];
  const proposal = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: proposal.previewHash });
  const source =
    '.paper[data-surface-mode="light"] {--label:var(--ag-inherited-ink,#234436);--edge:var(--ag-inherited-space)}' +
    '.paper[data-surface-mode="dark"] {--label:var(--ag-inherited-ink, #fff)}' +
    '.repeated{--edge:var(--ag-inherited-space)}.other{--edge:var(--ag-inherited-space)}\n';
  const css =
    '.paper[data-surface-mode="light"] {--label:#234436; --edge: 16px; --accent:#234436;}' +
    '.paper[data-surface-mode="dark"] {--label: #234436}' +
    '.repeated{--edge:16px}.repeated{--edge:16px}' +
    '@media (max-width:400px){.other{--edge:16px}}' +
    '.note{content:".other{--edge:16px}"}\n';
  const html = '<main class="paper" data-surface-mode="light">A</main>';
  for (const [id, layer] of [
    ['guide', source],
    ['page', css],
  ] as const)
    upsertBoard(root, { id, html, css: layer, platform: 'web' });
  const file = join(root, '.design/boards/page.css');
  const args = { id: 'page', inheritRolesFrom: 'guide' };
  const propose = () => call('design_upsert_board', args);
  const apply = (hash: string) => call('design_upsert_board', { ...args, expectedRoleHash: hash });
  const preview = await propose();
  assert.deepEqual(
    preview.changes.map((v: { property: string }) => v.property),
    ['--label', '--edge'],
  );
  assert.equal(readFileSync(file, 'utf8'), css);
  await assert.rejects(call('design_upsert_board', { ...args, html }), /separately/);
  await assert.rejects(
    call('design_upsert_board', { id: 'page', expectedRoleHash: preview.previewHash }),
    /separately/,
  );
  writeFileSync(file, css + '/* changed */');
  await assert.rejects(apply(preview.previewHash), /changed/);
  writeFileSync(file, css);
  const ref = join(root, '.design/boards/guide.css');
  writeFileSync(ref, source + '/* changed */');
  await assert.rejects(apply(preview.previewHash), /changed/);
  writeFileSync(ref, source);
  await apply(preview.previewHash);
  assert.equal(
    readFileSync(file, 'utf8'),
    css
      .replace('--label:#234436', '--label:var(--ag-inherited-ink, #234436)')
      .replace('--edge: 16px', '--edge: var(--ag-inherited-space, 16px)'),
  );
  assert.deepEqual((await propose()).changes, []);
  assert.equal(readFileSync(ref, 'utf8'), source);
  upsertBoard(root, { id: 'mobile', platform: 'ios', html, css });
  await assert.rejects(call('design_upsert_board', { ...args, id: 'mobile' }), /same platform/);
  await call('design_copy_board', { sourceBoardId: 'page', newBoardId: 'night', targetTheme: 'dark' });
  await assert.rejects(call('design_upsert_board', { ...args, id: 'night' }), /unlocked source/);
});

test('layout observations separate families and units, then bind one source with a stale-safe preview', async (t) => {
  const { root, call } = setup(t);
  const css = [
    '.row {padding: 0 8px 0 8px; gap:8px; border-radius:8px;font-size: 1rem}',
    '.notes {font-size:8px; margin:0.5rem; border-radius:2px}',
    '@media (max-width: 400px){.row{padding-inline:8px 0; font-size:1rem; top:8px}}',
    '.safe{--custom: fn(x;gap:8px;);margin:calc(8px + 1vw)}',
    '.tag::before {content:";padding:8px;"}',
    '@keyframes pulse {to {margin:8px}}',
    '/* .hidden{gap:8px} */',
  ].join('\n');
  for (const id of ['one', 'two']) upsertBoard(root, { id, html: '<main>River</main>', css });
  const file = join(root, '.design/boards/one.css'),
    original = readFileSync(file, 'utf8');
  const measure = { measureScale: ['one', 'two'], previewOnly: true };
  const result = await call('design_index_system', measure);
  const repeated = result.repeated.find((r) => r.family === 'space' && r.value === '8px');
  assert.deepEqual(repeated, { family: 'space', value: '8px', uses: 8, boards: 2 });
  assert.equal(result.repeated.filter((r) => r.value === '8px').length, 3);
  assert.equal(readFileSync(file, 'utf8'), original);
  await assert.rejects(call('design_index_system', { measureScale: ['one', 'two'] }));
  await assert.rejects(call('design_index_system', { ...measure, measureScale: ['one', 'one'] }));
  await assert.rejects(call('design_index_system', { ...measure, focusTerms: ['example'] }));
  const roleTokens = [
    { role: 'spacing', value: '8px' },
    { role: 'reading', value: '1rem' },
    { role: 'paint', value: '#333333' },
  ];
  const preview = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: preview.previewHash });
  const step = {
    id: 'one',
    scaleBindings: [
      { family: 'space', role: 'spacing' },
      { family: 'type', role: 'reading' },
    ],
  };
  const before = await call('design_upsert_board', step);
  assert.deepEqual(
    before.changes.map((r) => r.uses),
    [4, 2],
  );
  assert.equal(readFileSync(file, 'utf8'), original);
  for (const invalid of [
    { scaleBindings: [{ family: 'type', role: 'paint' }] },
    { scaleBindings: [{ family: 'type', role: 'missing' }] },
    { scaleBindings: [step.scaleBindings[0], step.scaleBindings[0]] },
    { html: '<div></div>' },
    { inheritRolesFrom: 'two' },
    { expectedRoleHash: '0'.repeat(64) },
  ])
    await assert.rejects(call('design_upsert_board', { ...step, ...invalid }));
  writeFileSync(file, original + '\n');
  await assert.rejects(
    call('design_upsert_board', { ...step, expectedRoleHash: before.previewHash }),
    /changed/,
  );
  const next = await call('design_upsert_board', step);
  await call('design_upsert_board', { ...step, expectedRoleHash: next.previewHash });
  const bound = readFileSync(file, 'utf8');
  assert.equal(bound.split('var(--ag-inherited-spacing, 8px)').length - 1, 4);
  assert.equal(bound.split('var(--ag-inherited-reading, 1rem)').length - 1, 2);
  assert.ok(bound.includes('border-radius:8px;') && bound.includes('font-size:8px; margin:0.5rem;'));
  assert.ok(bound.includes('top:8px') && bound.includes('content:";padding:8px;"'));
  assert.equal(readFileSync(join(root, '.design/boards/two.css'), 'utf8'), original);
  assert.deepEqual((await call('design_upsert_board', step)).changes, []);
  upsertBoard(root, { id: 'two', css: css + '\n.row{--ag-inherited-spacing:14px}' });
  await assert.rejects(call('design_upsert_board', { ...step, id: 'two' }), /shadowed/);
});

test('layout inventory cannot count a theme twin or a locked source as another draft', async (t) => {
  const { root, call } = setup(t);
  const css = 'main{gap:8px}';
  upsertBoard(root, {
    id: 'day',
    platform: 'ios',
    html: '<main data-surface-mode="light">Sample</main>',
    css,
  });
  await call('design_copy_board', { sourceBoardId: 'day', newBoardId: 'night', targetTheme: 'dark' });
  const measure = () => call('design_index_system', { measureScale: ['day', 'night'], previewOnly: true });
  await assert.rejects(measure(), /copies/);
  const path = join(root, '.design/canvas.json');
  const canvas = JSON.parse(readFileSync(path, 'utf8'));
  canvas.boards.day.locked = true;
  writeFileSync(path, JSON.stringify(canvas));
  await assert.rejects(
    call('design_upsert_board', { id: 'day', scaleBindings: [{ family: 'space', role: 'inset' }] }),
    /unlocked/,
  );
});

test('project roles keep literal alpha and reject invalid channels, names and trailing tokens', async (t) => {
  const { root, call } = setup(t);
  const color = 'rgba(51, 96, 151, 0.145)';
  const roleTokens = [
    { role: 'shade', value: color },
    { role: 'fill', value: 'rgb(0,255,1)' },
  ];
  for (const value of [
    'rgb(-1,0,0)',
    'rgb(256,0,0)',
    'rgba(5,1,0,2)',
    'rgba(5,1,0,-1)',
    'rgb(0,2,3,.3)',
    'rgba(0,1,2)',
    'rgba(1,2,3,.2);color:red',
    'rgba(var(--r),2,3,.3)',
    'rgb(0,1,2) url(x)',
  ]) {
    await assert.rejects(
      call('design_index_system', { roleTokens: [roleTokens[0], { role: 'layer', value }] }),
      /roleTokens\[1\].value/,
    );
  }
  await assert.rejects(
    call('design_index_system', { roleTokens: [{ role: 'bad.role', value: color }] }),
    /roleTokens\[0\].role/,
  );
  const preview = await call('design_index_system', { roleTokens });
  await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: preview.previewHash });
  assert(
    readFileSync(join(root, '.design/tokens.css'), 'utf8').includes('--ag-inherited-shade: ' + color + ';'),
  );
  assert.equal(
    (await call('design_index_system', { roleTokens })).changes.find(
      (c: { role: string }) => c.role === 'shade',
    ).previous,
    color,
  );
});

test(
  'alpha fills transfer between boards and respond to a browser palette change',
  { skip: !findChromiumBinary() },
  async (t) => {
    const { root, call } = setup(t),
      value = 'rgba(18, 64, 126, 0.42)',
      roleTokens = [{ role: 'wash', value }];
    const preview = await call('design_index_system', { roleTokens });
    await call('design_index_system', { roleTokens, previewOnly: false, expectedHash: preview.previewHash });
    for (const id of ['first', 'second']) {
      upsertBoard(root, {
        id,
        platform: 'web',
        w: 400,
        h: 600,
        html:
          '<main class="page"><button data-ue-id="open" data-design-role="pick" ' +
          (id === 'first' ? 'data-flow-to="second"' : '') +
          '>Open</button></main>',
        css:
          '.page{--wash:' +
          (id === 'first' ? 'var(--ag-inherited-wash, ' + value + ')' : value) +
          '}button{background:var(--wash);padding:18px}',
      });
    }
    const p = await call('design_upsert_board', { id: 'second', inheritRolesFrom: 'first' });
    assert.equal(p.changes.length, 1);
    await call('design_upsert_board', {
      id: 'second',
      inheritRolesFrom: 'first',
      expectedRoleHash: p.previewHash,
    });
    const result = await runDesignProbe(root, { boardIds: ['first', 'second'] });
    const observed = JSON.parse(readFileSync(result.reportPath, 'utf8')).observed;
    for (const id of ['first', 'second'])
      assert.deepEqual(observed[id].rolePaint, [{ role: 'pick', id: 'open', text: false, fill: true }]);
  },
);
