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

test('a safe scrolling list protects its own rows but not escaped or unsafe controls',
  { skip: !findChromiumBinary() }, async (t) => {
    const { root } = setup(t);
    for (const id of ['inside', 'fixed', 'bleed', 'hidden']) {
      const scroll = id === 'hidden' ? 'hidden' : 'auto';
      const pin = id === 'fixed' ? 'position:fixed;bottom:0;left:10px;' : '';
      upsertBoard(root, {
        id, w: 390, h: 844, platform: 'ios',
        html: '<section style="position:absolute;top:80px;left:0;width:360px;height:' +
          (id === 'bleed' ? 764 : 600) + 'px;overflow-y:' + scroll + '">' +
          '<div style="height:780px"></div><button data-ue-id="more" style="' +
          pin + 'height:48px;width:140px">More</button></section>',
      });
    }
    const r = await runDesignProbe(root, {
      boardIds: ['inside', 'fixed', 'bleed', 'hidden'], activePacks: ['apple-ios-base'],
    });
    assert.deepEqual(r.findings.filter((f) => f.id === 'IOS-SAFE-02').map((f) => f.boardId).sort(),
      ['bleed', 'fixed', 'hidden']);
  });
