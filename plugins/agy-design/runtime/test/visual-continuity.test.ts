import { replyText } from './reply-text.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignMcpServer } from '../src/mcp/server.ts';
import { upsertBoard, ensureDesignWorkspace } from '../src/storage/workspace.ts';
import { upsertComponent } from '../src/compiler/parts.ts';
import { compileBoard } from '../src/compiler/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { inventory } from '../src/eval/review.ts';
import { saveDirection, readDirections } from '../src/storage/direction.ts';
import { directionEvidence } from '../src/eval/revisions.ts';
import { validatePlayback } from '../src/eval/playback.ts';

const live = { skip: !findChromiumBinary() };
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'reference-studies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureDesignWorkspace(root);
  const server = createDesignMcpServer({ defaultWorkspaceRoot: root });
  const studio = async (args: Record<string, unknown>) => {
    const reply = await server.handleMessage({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'design_get_manifest',
        arguments: { workspaceRoot: root, view: 'studio', taskKind: 'extend', ...args },
      },
    });
    const result = reply?.result as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: Record<string, any>;
    };
    if (result.isError) throw Error(replyText(result.content));
    return result.structuredContent;
  };
  return { root, studio };
}
test('platform samples retain independent measurements, avoid leaking prose and exclude unrelated views', async (t) => {
  const { root, studio } = setup(t);
  assert.equal((await studio({ platforms: ['web'] })).study.scene, 'web');
  for (const [platform, fill] of [
    ['ios', '#112244'],
    ['android', '#AABBEE'],
  ] as const) {
    for (const suffix of ['', '-other']) {
      upsertBoard(root, {
        id: platform + suffix,
        platform,
        w: 400,
        h: 800,
        html:
          '<html><head><style>.x{color:#efefef}</style></head><body><div style="background:' +
          fill +
          ';font-size:17px"><span hidden style="background:#FEFEFE;font-size:99px">Hidden value</span><div style="border-radius:12px;background-color:#122334">Example text</div></div></body></html>',
      });
    }
  }
  const first = await studio({ platforms: ['ios', 'android', 'doc'] });
  assert.equal(first.reference.platform, 'ios');
  assert.deepEqual(
    first.referenceSet.map((r: any) => r.examples.length),
    [2, 2, 0],
  );
  assert.deepEqual(first.referenceSet[0].examples[0].inline, {
    canvas: '#112244',
    fontSizes: ['17px'],
    surfaces: ['#122334 12px'],
  });
  assert.equal(first.referenceSet[1].examples[0].inline.canvas, '#AABBEE');
  assert.equal(first.study.scene, 'mobile');
  assert(!first.study.routes);
  assert(!/Hidden value|Example text|99px|#efefef/.test(JSON.stringify(first)));
  const one = await studio({ platform: 'android' });
  assert.equal(one.referenceSet.length, 1);
  assert.equal((await studio({ taskKind: 'edit', boardId: 'ios' })).referenceSet, undefined);
  await assert.rejects(studio({ platform: 'ios', platforms: ['ios', 'web'] }), /platform/);
  await assert.rejects(studio({ platforms: ['android'], referenceBoardId: 'ios' }), /platform/);
});
test('a local scene is recovered on extension and a removed optional study never blocks the canvas', async (t) => {
  const { root, studio } = setup(t);
  upsertBoard(root, { id: 'show', platform: 'doc', html: '<article>Example</article>' });
  const dir = join(root, '.design/packs/paper');
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  writeFileSync(
    join(dir, 'pack.json'),
    JSON.stringify({ id: 'paper', kind: 'aesthetic', scenes: ['label'] }),
  );
  writeFileSync(
    join(dir, 'scenes/label.json'),
    JSON.stringify({
      question: 'Lead?',
      routes: ['Crop', 'Full'],
      preserve: 'Scale',
      checks: ['Legibility'],
    }),
  );
  saveDirection(root, {
    id: 'print',
    cue: 'Single image',
    expectedRevision: 0,
    profiles: ['paper:label'],
    boardIds: ['show'],
  });
  saveDirection(root, { id: 'print', cue: 'New image', expectedRevision: 1 });
  const c = await studio({ boardId: 'show' });
  assert.equal(c.study.preserve, 'Scale');
  assert(!c.study.routes);
  rmSync(dir, { recursive: true, force: true });
  assert.equal((await studio({ boardId: 'show' })).studyUnavailable, 'label');
  await assert.rejects(studio({ boardId: 'show', scene: 'label', scenePack: 'paper' }), /unavailable/);
});
test(
  'dynamic component selectors and probes resolve a unique instance, preserve exact IDs and reject ambiguous names',
  live,
  async (t) => {
    const { root } = setup(t);
    upsertComponent(root, {
      name: 'time',
      html: '<div><button data-ue-id="next" data-action="next">Change</button></div><output data-ue-id="result">One</output>',
    });
    const part = (id: string) => '<ag-part data-ue-id="' + id + '" src="time"></ag-part>';
    const lookup = `function get(id){
   return boardRoot.querySelector('[data-ue-id="' + id + '"]');
 }`;
    const logic = lookup + '\nonAction("next",()=>{const out=get("result");if(out)out.innerText="Two"})';
    for (const id of ['single', 'duplicate', 'exact'])
      upsertBoard(root, {
        id,
        platform: 'ios',
        w: 390,
        h: 844,
        html:
          '<main data-mobile-layout="reflow">' +
          part('a') +
          (id === 'duplicate'
            ? part('b')
            : id === 'exact'
              ? '<output data-ue-id="result">Exact</output>'
              : '') +
          '</main>',
        logicJs: logic,
        css: 'button,output{font:1rem/1.3 system-ui;padding:14px}',
      });
    const result = await runDesignProbe(root, {
      layers: [3],
      interactionChecks: ['single', 'duplicate', 'exact'].map((boardId) => ({
        boardId,
        click: 'next',
        expect: [{ ueId: 'result', text: 'Two', change: 'updates' as const }],
      })),
    });
    const declared = result.interactions!.filter((r) => r.mode === 'journey');
    assert.deepEqual(
      declared
        .filter((c) => c.passed)
        .map((c) => c.boardId)
        .sort(),
      ['exact', 'single'],
    );
    assert.equal(result.interactions!.filter((c) => c.boardId === 'single').length, 1);
    assert(
      result.viewports!.filter((v) => v.boardId === 'single' && v.control).every((v) => v.control?.reachable),
    );
    assert.equal(readFileSync(join(root, '.design/logic/single.js'), 'utf8').trim(), logic);
    const dynamic =
      'const el = boardRoot.querySelector(' +
      String.fromCharCode(96) +
      '[data-ue-id="' +
      String.fromCharCode(36) +
      '{id}"]' +
      String.fromCharCode(96) +
      ');';
    const inert =
      'const sample = ' +
      String.fromCharCode(96) +
      '\n' +
      lookup +
      '\n' +
      String.fromCharCode(96) +
      ';\n/*\n' +
      lookup +
      '\n*/';
    upsertBoard(root, { id: 'inert', html: part('one'), logicJs: inert });
    assert(compileBoard(root, 'inert').logicJs.includes(inert));
    upsertBoard(root, { id: 'template', html: part('one'), logicJs: dynamic });
    assert.match(compileBoard(root, 'template').logicJs, /localElement/);
  },
);
test('motion checks distinguish frozen subjects from movement elsewhere in the canvas', live, async (t) => {
  const { root } = setup(t);
  const common = { boardId: 'actor', changed: 'stage', advanceMs: 100 };
  for (const region of [
    { x: 0, y: 0, width: 1.1, height: 1 },
    { x: 0, y: 0, width: -1, height: 1 },
  ])
    assert.throws(() => validatePlayback([{ ...common, region }], new Set(['actor'])), /region/);
  upsertBoard(root, {
    id: 'actor',
    platform: 'motion',
    w: 600,
    h: 400,
    html: '<canvas width="600" height="400" data-ue-id="stage"></canvas>',
    logicJs:
      'const c=boardRoot.querySelector("canvas").getContext("2d");let n=0;function frame(){c.fillStyle="rgb("+n++%256+",0,0)";c.fillRect(300,0,300,400);requestAnimationFrame(frame)}frame()',
  });
  const result = await runDesignProbe(root, {
    layers: [3],
    playbackChecks: [
      { ...common, region: { x: 0, y: 0, width: 0.4, height: 1 } },
      { ...common, region: { x: 0.6, y: 0, width: 0.4, height: 1 } },
    ],
  });
  assert.deepEqual(
    result.playback?.map((r) => r.passed),
    [false, true],
  );
  assert.equal(
    inventory(root, result.proof!.runId).images.filter((x) => x.file.startsWith('playback/')).length,
    6,
  );
});
test(
  'the chosen composition survives probe cleanup and distinguishes reflow from same-size drift',
  live,
  async (t) => {
    const { root } = setup(t);
    const draw = (id: string, left: number, w: number, exploration: boolean) =>
      upsertBoard(root, {
        id,
        w,
        h: 640,
        platform: 'doc',
        exploration,
        html: '<article data-doc-type="poster" data-preview-crop="1:1"><strong data-composition="title">Show</strong><div data-composition="subject">Subject</div></article>',
        css:
          'strong{position:absolute;left:' +
          left +
          'px;top:160px;font-size:26px}div{position:absolute;top:280px}',
      });
    draw('a', 10, 480, true);
    draw('b', 270, 480, true);
    draw('print', 240, 480, false);
    draw('mobile', 210, 320, false);
    const options = await runDesignProbe(root, { boardIds: ['a', 'b'] });
    const pack = inventory(root, options.proof!.runId);
    assert.equal(pack.images.filter((f) => f.file.startsWith('crops/') && f.width === f.height).length, 2);
    const args = {
      id: 'stage',
      cue: 'Left aligned',
      expectedRevision: 0,
      boardIds: ['print', 'mobile'],
      references: ['a'],
      candidateRunId: options.proof!.runId,
      reason: 'Room for the subject',
    };
    assert.throws(() => directionEvidence(root, { ...args, reason: 'x'.repeat(601) }), /600 characters.*601/);
    assert.equal(directionEvidence(root, { ...args, reason: 'x'.repeat(600) })?.reason.length, 600);
    saveDirection(root, args, directionEvidence(root, args));
    rmSync(join(root, '.design/.eval'), { recursive: true, force: true });
    saveDirection(root, { id: 'stage', cue: 'More space', expectedRevision: 1 });
    assert.equal(readDirections(root).items[0]?.comparison?.compositions?.a?.anchors.length, 2);
    const r = await runDesignProbe(root, { boardIds: ['print', 'mobile'] });
    assert.deepEqual(
      r.findings.filter((f) => f.id === 'COMPOSITION-REFERENCE').map((f) => f.boardId),
      ['print'],
    );
  },
);

test('a fitted overview reports its actual reduction separately from a reflowing reading page', live, async t => {
  const { root } = setup(t);
  for (const platform of ['ios', 'web'] as const) {
    upsertBoard(root, { id: platform, platform, w: 1600, h: 2000, html: '<main>Exhibit guide</main>' });
  }
  const reply = await createDesignMcpServer({ defaultWorkspaceRoot: root }).handleMessage({
    id: 2, jsonrpc: '2.0', method: 'tools/call',
    params: { name: 'design_probe', arguments: { workspaceRoot: root, boardIds: ['ios', 'web'] } },
  });
  const result = reply?.result as { content: { text: string }[]; structuredContent: { viewports: { boardId: string; width: number; fitScale?: number }[] } };
  const list = result.structuredContent.viewports;
  const fit = list.find(v => v.boardId === 'ios' && v.width === 390)?.fitScale;
  assert(fit && Math.abs(fit - 390 / 1600) < 0.002);
  assert(list.some(v => v.boardId === 'web') && list.every(v => v.boardId !== 'web' || v.fitScale === undefined));
  assert.match(replyText(result.content), /ios at 390px shows 24% scale/);
});
