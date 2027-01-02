import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  upsertBoard,
  setBoardStatus,
  readManifest,
  editBoardLayer,
  branchBoard,
  applyOps,
} from '../src/storage/workspace.ts';
import { migrateTopologyToV2 } from '../src/storage/topology.ts';
import { layerHashes } from '../src/storage/source-edit.ts';
import { upsertComponent } from '../src/compiler/parts.ts';
import { compileStandaloneBoardPreviewHtml } from '../src/export/board-preview.ts';
import { createDesignRelease, checkDeliverableStaleness } from '../src/export/release.ts';
import { indexDesignSystem } from '../src/indexer/index.ts';
import { initUeSpecFromTemplate } from '../src/spec-template/index.ts';
import { designContext, saveDirection } from '../src/storage/direction.ts';
import { currentProof, recordReview } from '../src/eval/proof.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { importFromClaudeDesign } from '../src/import/claude-design.ts';
const pluginRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixture = (t: { after: (fn: () => void) => void }) => {
  const root = mkdtempSync(join(tmpdir(), 'studio-study-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const draft = {
  id: 'shelf',
  platform: 'web' as const,
  w: 600,
  h: 350,
  html: '<main><button data-ue-id="read" data-action="open">See</button></main>',
  css: 'button{color:red}',
  logicJs: 'onAction("open",()=>boardRoot.dataset.item="old")',
};
const render = (w: string, id = draft.id) => compileStandaloneBoardPreviewHtml(w, id, { pluginRoot }).html;
for (const version of [1, 2])
  test('v' + version + ' tracks all three source layers and resolved dependencies', async (t) => {
    const w = fixture(t);
    upsertBoard(w, draft);
    if (version === 2) await migrateTopologyToV2(w);
    for (const [layer, find, replace] of [
      ['html', 'See', 'Show'],
      ['css', 'red', 'blue'],
      ['logicJs', 'old', 'new'],
    ] as const) {
      const tag = layer;
      await createDesignRelease(w, { tag });
      assert.equal((await checkDeliverableStaleness(w, { tag })).status, 'fresh');
      const expectedHash = layerHashes(w, readManifest(w).boards.shelf!)[layer]!;
      editBoardLayer(w, 'shelf', { layer, expectedHash, replacements: [{ find, replace }] });
      assert.equal((await checkDeliverableStaleness(w, { tag })).status, 'stale');
      assert.throws(
        () => editBoardLayer(w, 'shelf', { layer, expectedHash, replacements: [{ find, replace }] }),
        /changed/,
      );
    }
    const img = join(w, '.design/assets/stamp.svg');
    writeFileSync(img, '<svg/>');
    upsertBoard(w, { ...draft, html: '<img src="../assets/stamp.svg">' });
    await createDesignRelease(w, { tag: 'asset' });
    upsertComponent(w, { name: 'new-part', html: '<b>New</b>', css: 'button{color:orange}' });
    assert.equal((await checkDeliverableStaleness(w, { tag: 'asset' })).status, 'fresh');
    assert(!render(w).includes('color:orange'));
    writeFileSync(img, '<svg width="40"/>');
    assert.equal((await checkDeliverableStaleness(w, { tag: 'asset' })).status, 'stale');
  });
test('component preview includes nested consumers without a cache; approved versions remain reproducible', async (t) => {
  const w = fixture(t);
  upsertComponent(w, { name: 'tag', html: '<b>October</b>', css: 'b{color:green}' });
  upsertComponent(w, { name: 'header', html: '<ag-part src="tag"></ag-part>' });
  for (const id of ['shelf', 'list'])
    upsertBoard(w, { ...draft, id, html: '<ag-part src="header"></ag-part>' });
  await setBoardStatus(w, 'shelf', 'approved');
  const before = render(w);
  assert.match(before, /October/);
  assert.match(before, /color:green/);
  rmSync(join(w, '.design/.cache'), { recursive: true, force: true });
  const input = { name: 'tag', html: '<b>November</b>', css: 'b{color:blue}' };
  const preview = upsertComponent(w, { ...input, previewOnly: true });
  assert.deepEqual(preview.dependentBoardIds, ['list']);
  assert.match(render(w, 'list'), /October/);
  upsertComponent(w, { ...input, expectedHash: preview.baseHash });
  assert.throws(() => upsertComponent(w, { ...input, expectedHash: preview.baseHash }), /changed/);
  assert.match(render(w, 'list'), /November/);
  assert.equal(render(w), before);
  assert.throws(() => upsertBoard(w, draft), /approved/);
  await branchBoard(w, 'shelf', { newId: 'new-shelf' });
  assert.match(render(w, 'new-shelf'), /November/);
});
test('code and project inputs are independent of ordering; persisted directions require current revision', async (t) => {
  const code = fixture(t);
  writeFileSync(join(code, 'style.css'), ':root { --app-ink: #553311; --color-accent: #FF5511; }');
  const outputs = [];
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const w = fixture(t);
    for (const mode of order)
      if (mode)
        await initUeSpecFromTemplate(pluginRoot, w, {
          templateId: 'mobile-ios',
          brandAccent: '#1155DD',
          createSpecBoard: false,
        });
      else await indexDesignSystem(w, { codeRoot: code });
    const css = readFileSync(join(w, '.design/tokens.css'), 'utf8');
    outputs.push(css);
    applyOps(w, [{ type: 'token.set', tokenPath: 'color.accent', value: '#994422' }]);
    await indexDesignSystem(w, { codeRoot: code });
    const live = readFileSync(join(w, '.design/tokens.css'), 'utf8');
    assert.match(live, /--color-accent: #994422/);
    assert.match(live, /--ag-color-accent: #994422/);
    assert.match(css, /#553311/i);
    assert.match(css, /#1155dd/i);
    const p = {
      expectedRevision: 0,
      id: 'catalog',
      cue: 'keep label near item',
      preserve: ['type'],
      status: 'chosen',
    };
    assert.throws(() => saveDirection(w, p), /selection/);
    saveDirection(w, { ...p, userSelected: true });
    assert.throws(() => saveDirection(w, p), /changed/);
    assert.equal(designContext(w, readManifest(w)).decisions[0]?.cue, p.cue);
  }
  assert.equal(outputs[0], outputs[1]);
});
test('native and incremental manifests resolve relative links and fragments, including repeat imports', async (t) => {
  const w = fixture(t),
    input = fixture(t);
  mkdirSync(join(input, 'one'));
  mkdirSync(join(input, 'two'));
  const files = ['one/index.dc.html', 'two/index.dc.html'];
  writeFileSync(
    join(input, files[0]!),
    '<main><a href="../two/index.dc.html#news">Other</a><a href="missing.dc.html">Missing</a></main>',
  );
  writeFileSync(join(input, files[1]!), '<h1 id="news">Target</h1>');
  for (const data of [
    { artboards: files.map((file) => ({ file })) },
    { v: 3, boards: Object.fromEntries(files.map((f) => [f, {}])), order: files },
  ]) {
    writeFileSync(join(input, 'canvas.json'), JSON.stringify(data));
    const result = await importFromClaudeDesign(w, { sourcePath: input, fetchRemoteAssets: false });
    assert.equal(result.links?.mapped, 1);
    assert.equal(result.links?.unresolved, 1);
    const m = readManifest(w);
    assert.equal(Object.keys(m.boards).length, 2);
    const target = result.boards[1]!.boardId;
    assert.ok(render(w, result.boards[0]!.boardId).includes(target + '.html#news'));
    assert.ok(existsSync(join(w, '.design/previews', target + '.html')));
    assert.equal(Object.values(m.edges)[0]?.branches[0]?.targetBoardId, target);
    assert.equal(Object.keys(m.edges).length, 1);
  }
});
test(
  'actual journeys and role comparisons require visible destinations; a receipt cannot follow a changed build',
  { skip: !findChromiumBinary() },
  async (t) => {
    const w = fixture(t);
    const row = (id: string, to: string, value: string, color: string) =>
      upsertBoard(w, {
        ...draft,
        id,
        html:
          '<main data-surface-mode="light" data-entity="issue"><h1 data-ue-id="title">' +
          id +
          '</h1><span data-fact="remaining">' +
          value +
          '</span><button data-ue-id="go" data-design-role="inspect" data-flow-to="' +
          to +
          '">Review</button></main>',
        css: 'main{--site-ink:' + (color === 'red' ? '#111' : '#222') +
          ';--site-accent:' + (color === 'red' ? '#f00' : '#00f') +
          ';--site-edge:' + (id === 'shelf' ? '#fff' : 'rgb(255 255 255)') +
          '}button{color:' + color + ';height:48px}',
        logicJs: '',
      });
    row('shelf', 'detail', '4', 'red');
    row('detail', 'shelf', '8', 'blue');
    saveDirection(w, {
      id: 'main',
      expectedRevision: 0,
      cue: 'check number',
      status: 'chosen',
      userSelected: true,
      roles: ['inspect'],
      boardIds: ['shelf', 'detail'],
    });
    const steps = ['detail', 'shelf'].map((to) => ({
      to,
      click: 'go',
      expect: [{ ueId: 'title', text: to }],
    }));
    const r = await runDesignProbe(w, { journeys: [{ start: 'shelf', steps }], evidenceProfile: 'handoff' });
    assert.deepEqual(
      r.routes?.map((x) => x.passed),
      [true, true],
      JSON.stringify(r.routes),
    );
    assert(r.findings.some((f) => f.id === 'SYSTEM-ROLE-01'));
    const palette = r.findings.filter((f) => f.id === 'SYSTEM-PALETTE-01');
    assert.equal(palette.length, 2);
    assert.ok(palette.some(f => f.message.includes('--site-accent')));
    assert.ok(palette.some(f => f.message.includes('--site-ink')));
    assert(r.findings.some((f) => f.id === 'FLOW-FACT-01'));
    const p = r.proof!;
    assert.equal(
      recordReview(w, { ...p, kind: 'visual', status: 'passed', note: 'Reviewed' }).status,
      'failed',
    );
    row('detail', 'shelf', '4', 'red');
    assert.equal(currentProof(w, p.runId).status, 'stale');
    assert.throws(
      () => recordReview(w, { ...p, kind: 'visual', status: 'passed', note: 'Reviewed' }),
      /stale/,
    );
    const test = await runDesignProbe(w, {
      journeys: [{ start: 'shelf', steps: [{ ...steps[0]!, to: 'shelf' }] }],
    });
    assert.equal(test.routes?.[0]?.passed, false);
    assert(!test.findings.some(f => f.id === 'SYSTEM-PALETTE-01'));
    assert(!test.findings.some((f) => f.id === 'SYSTEM-ROLE-01' || f.id === 'FLOW-FACT-01'));
  },
);
test('offscreen feedback cannot pass an action assertion', { skip: !findChromiumBinary() }, async (t) => {
  const w = fixture(t);
  upsertBoard(w, {
    ...draft,
    html: draft.html + '<div data-ue-id="note" style="position:absolute;top:1300px">Later</div>',
    logicJs: 'onAction("open",()=>boardRoot.querySelector("button").textContent="Updated")',
  });
  const res = await runDesignProbe(w, {
    interactionChecks: [{ boardId: 'shelf', click: 'read', expect: [{ ueId: 'note', text: 'Later' }] }],
  });
  assert.equal(res.interactions?.[0]?.passed, false);
});

test(
  'viewport measurements separate phone bezels from overflowing content',
  { skip: !findChromiumBinary() },
  async (t) => {
    const w = fixture(t);
    for (const [platform, device] of [
      ['ios', 'iphone-16'],
      ['android', 'pixel-9'],
    ] as const) {
      for (const bezel of ['true', 'false']) {
        upsertBoard(w, {
          id: platform + bezel,
          platform,
          w: platform === 'android' ? 412 : 393,
          h: platform === 'android' ? 915 : 852,
          html:
            '<ag-' +
            platform +
            '-frame device="' +
            device +
            '" bezel="' +
            bezel +
            '"><main>Free space</main></ag-' +
            platform +
            '-frame>',
        });
      }
    }
    upsertBoard(w, {
      id: 'leak',
      w: 393,
      h: 852,
      platform: 'ios',
      html: '<main style="width:480px">Leaks</main>',
    });
    const res = await runDesignProbe(w);
    assert.deepEqual(
      res.findings.filter((x) => x.id === 'L1-OVERFLOW-X').map((f) => f.boardId),
      ['leak'],
    );
  },
);
