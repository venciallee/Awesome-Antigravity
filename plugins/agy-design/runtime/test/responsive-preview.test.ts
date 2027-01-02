import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { runDesignProbe } from '../src/eval/index.ts';
import { compileStandaloneBoardPreviewHtml } from '../src/export/board-preview.ts';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { upsertBoard } from '../src/storage/workspace.ts';

const pluginRoot = resolve(import.meta.dirname, '../..');
const chromePath = findChromiumBinary();

test('offscreen list rows cannot cover a sibling, visible and internal collisions still count', { skip: !chromePath }, async t => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-list-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  for (const id of ['scrolling', 'visible', 'internal']) {
    upsertBoard(ws, {
      id, platform: 'web', w: 1200, h: 900,
      html: '<section><div>First row</div><div data-ue-id="next">Second row</div>' +
        (id === 'internal' ? '<div style="margin-top:-40px">Third row</div>' : '') +
        '</section><aside data-ue-id="detail">Selected item</aside>',
      css: 'section,aside {font:18px/40px sans-serif} section {height:40px;overflow-y:' +
        (id === 'visible' ? 'visible' : 'auto') + '}',
    });
  }
  const result = await runDesignProbe(ws, { pluginRoot, layers: [3] });
  const report = JSON.parse(readFileSync(result.reportPath, 'utf8'));
  assert.equal(report.viewports.length, 12);
  for (const v of report.viewports) {
    assert.equal(v.issues.includes('VIEWPORT-OVERLAP'), v.boardId !== 'scrolling', JSON.stringify(v));
  }
});
test('paint outside a shrinking row gives measured advice only for a flex scroll column', {skip:!chromePath}, async t=>{
  const ws=mkdtempSync(join(tmpdir(),'agy-flex-review-'));
  t.after(()=>rmSync(ws,{recursive:true,force:true}));
  for(const id of ['compact','natural','normal']) {
    upsertBoard(ws, {id,platform:'web',w:580,h:600,
      html:'<main><p>Start</p><div data-ue-id="status"><span data-ue-id="info">First line<br>Second line<br>Third line</span></div><p>Finish</p></main>',
      css:'main{display:flex;flex-direction:column;width:280px;height:104px;overflow-y:'+(id==='normal'?'visible':'auto')+
        ';font:18px/26px sans-serif}p{margin:0;flex:0 0 39px}div[data-ue-id="status"]{display:flex;align-items:center;min-height:26px;flex-shrink:'+(id==='natural'?'0':'1')+'}'
    });
  }
  const r=await runDesignProbe(ws,{pluginRoot,layers:[3]});
  const overlap=(id:string)=>r.findings.find(f=>f.boardId===id&&f.id==='VIEWPORT-OVERLAP');
  assert.match(overlap('compact')?.message??'',/spans .*shrinkable row/);
  assert.match(overlap('compact')?.fixHint??'',/flex-shrink/);
  assert.equal(overlap('natural'),undefined);
  assert.ok(overlap('normal')&&!overlap('normal')?.fixHint?.includes('flex-shrink'));
});

const doc = {
  id: 'overview', platform: 'doc', w: 1200, h: 920,
  html: `<main data-doc-type="design-rfc"><header><div><h1>阅读计划 Reading list for this month</h1></div>
    <aside>Selection and schedule</aside></header>
    <section class="options"><article data-rfc-option="A">First</article><article data-rfc-option="B">Second</article></section>
    <table><tr><td>Comparison</td></tr></table></main>`,
  css: `main{padding:64px;overflow-wrap:anywhere}header{display:flex;gap:24px}
    aside{flex:0 0 396px}h1{font:28px/36px sans-serif;margin:0}
    .options{display:grid;grid-template-columns:1fr 1fr}td{min-width:720px}`,
} as const;

test('preview modes use the board type and outer stage, never an embedded demo or width alone', t => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-modes-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  for (const [platform, html, mode] of [
    ['web', '<main><ag-ios-frame></ag-ios-frame></main>', 'reflow'],
    ['doc', '<main data-doc-type="design-rfc"></main>', 'reflow'],
    ['doc', '<article data-doc-type="poster"></article>', 'fit'],
    ['doc', '<ag-doc-page></ag-doc-page>', 'fit'],
    ['motion', '<main></main>', 'fit'],
    ['miniprogram', '<main></main>', 'fit'],
    ['ios', '<main></main>', 'fit'],
    ['deck', '<section></section>', 'fit'],
  ] as const) {
    upsertBoard(ws, { id: 'sample', platform, html, w: platform === 'web' ? 360 : 960, h: 800 });
    const result = compileStandaloneBoardPreviewHtml(ws, 'sample', { pluginRoot });
    assert.ok(result.html.includes('data-preview-mode="' + mode + '"'), platform + ' ' + html);
  }
});

test('CSS-only previews reflow text and fit hardware and slides during live resize', { skip: !chromePath }, async t => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-resize-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const browser = new RawCdpClient({ chromePath: chromePath!, width: 1200, height: 900 });
  t.after(() => browser.close());
  await browser.launch();
  const load = async (input: Parameters<typeof upsertBoard>[1]) => {
    const { board } = upsertBoard(ws, input);
    await browser.navigate('about:blank');
    await browser.setContent(compileStandaloneBoardPreviewHtml(ws, board.id, { pluginRoot }).html);
    return board;
  };
  await load(doc);
  for (const width of [320, 498, 768, 1200]) {
    await browser.setViewport(width, 800);
    const [title, cols, overflow] = await browser.evaluate<number[]>(`[
      document.querySelector('h1').offsetWidth,
      getComputedStyle(document.querySelector('.options')).gridTemplateColumns.split(' ').length,
      document.documentElement.scrollWidth - innerWidth]`);
    assert.ok(title! >= Math.min(400, width * 0.5), String(title));
    assert.equal(cols, width <= 640 ? 1 : 2);
    assert.equal(overflow, 0);
  }
  await load({
    id: 'responsive-shell', platform: 'web',
    html: '<ag-web-shell show-toolbar="true"><main>Reading list</main></ag-web-shell>',
    css: 'main{display:grid;grid-template-columns:1fr 1fr}@media(max-width:640px){main{grid-template-columns:1fr}}',
  });
  for (const width of [390, 1200]) {
    await browser.setViewport(width, 800);
    await browser.waitReady();
    const web = await browser.evaluate<number[]>(`[
      document.documentElement.scrollWidth - innerWidth,
      document.querySelector('main').offsetWidth,
      getComputedStyle(document.querySelector('main')).gridTemplateColumns.split(' ').length]`);
    assert.deepEqual(web, [0, width - 2, width <= 640 ? 1 : 2]);
  }
  for (const input of [
    { id: 'letter', platform: 'doc', html: '<ag-doc-page size="letter" orientation="landscape">Letter</ag-doc-page>' },
    { id: 'mini', platform: 'miniprogram', html: '<ag-miniprogram-frame preset="wechat-393"></ag-miniprogram-frame>' },
  ] as const) {
    await browser.setViewport(320, 460);
    await load(input);
    const fits = await browser.evaluate(`(() => {
      const first = document.querySelector('#ag-preview-root').firstElementChild;
      const r = first.getBoundingClientRect();
      return first.shadowRoot && r.width > 200 && r.left >= -1 && r.top >= -1 && r.right <= 321 && r.bottom <= 461;
    })()`);
    assert.equal(fits, true, input.id);
  }
  for (const input of [
    { id: 'tablet', html: '<ag-android-frame device="pixel-tablet"></ag-android-frame>' },
    { id: 'watch', html: '<ag-ios-frame device="iwatch"></ag-ios-frame>' },
    { id: 'slides', platform: 'deck', html: '<ag-deck-stage><section>Slide</section></ag-deck-stage>' },
  ] as const) {
    const board = await load(input);
    for (const [w, h] of [[320, 680], [800, 300], [1440, 1600]] as const) {
      await browser.setViewport(w, h);
      await browser.waitReady();
      const box = await browser.evaluate<number[]>(`(() => {
        const root = document.querySelector('#ag-preview-root'), r = root.getBoundingClientRect();
        const slide = root.firstElementChild.shadowRoot?.querySelector('.scaler');
        return [r.left,r.top,r.width,r.height,root.offsetWidth,root.offsetHeight,
          document.documentElement.scrollWidth-innerWidth,slide?.getBoundingClientRect().width || 0];
      })()`);
      const scale = Math.min(1, w / (board.w + 2 * (board.frameInsets?.x ?? 0)), h / (board.h + 2 * (board.frameInsets?.y ?? 0)));
      assert.deepEqual(box.slice(4, 7), [board.w, board.h, 0]);
      assert.ok(Math.abs(box[2]! - board.w * scale) < 2 && Math.abs(box[3]! - board.h * scale) < 2, JSON.stringify({board:board.id,w,h,box,scale}));
      assert.ok(box[0]! >= -1 && box[1]! >= -1 && box[1]! + box[3]! <= h + 1);
      if (board.id === 'slides') assert.ok(box[7]! > 0.8 * box[2]!, JSON.stringify(box));
    }
  }
});

test('layer 3 catches narrow-only defects and records evidence without requiring buttons', { skip: !chromePath }, async t => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-geometry-'));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  upsertBoard(ws, doc);
  upsertBoard(ws, {
    id: 'trap', platform: 'web', w: 1200, h: 900,
    html: '<main><h2 data-ue-id="title">Long reading list</h2><p>First row</p><p>Second row</p><div>More content below</div></main>',
    css: `@media (max-width: 540px) {
      h2{width:24px;overflow-wrap:anywhere}main{width:850px}
      p{position:absolute;left:50px;top:120px}div{height:4px;overflow:hidden}
    }`,
  });
  const result = await runDesignProbe(ws, { pluginRoot, layers: [3] });
  const report = JSON.parse(readFileSync(result.reportPath, 'utf8'));
  assert.equal(result.passed, false, result.summary);
  assert.equal(report.viewports.length, 8);
  for (const v of report.viewports) {
    assert.equal(v.passed, v.boardId === 'overview' || v.width > 540, JSON.stringify(v));
    if (!v.passed) assert.ok(readFileSync(join(result.reportPath, '..', v.screenshot)).length > 0);
  }
  for (const kind of ['OVERFLOW', 'SQUEEZE', 'OVERLAP', 'CLIP']) {
    assert.ok(result.findings.some(f => f.id === 'VIEWPORT-' + kind && f.message.includes('498')), JSON.stringify(result.findings));
  }
  assert.ok(!result.findings.some(f => f.id.startsWith('ACTION-')));
});
