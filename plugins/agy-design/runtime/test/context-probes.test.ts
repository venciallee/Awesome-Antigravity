import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { findChromiumBinary, RawCdpClient } from '../src/export/cdp.ts';
import { buildDomAuditScript } from '../src/eval/cdp-probes.ts';
import { runStaticProbesForBoard } from '../src/eval/static-probes.ts';

const board = { id: 'study', label: 'Study', renderMode: 'shadow-static', contentHash: 'example',
  x: 0, y: 0, platform: 'web', file: 'boards/study.html', w: 800, h: 640 } as const;
const ueSpec = {
  motion: { durationsMs: { fast: 140, normal: 240 }, easings: { standard: 'cubic-bezier(0.2, 0, 0, 1)' } },
  spacing: { baseUnitPx: 4 },
};
function check(css: string, content = '<h1>Collection</h1><p>Two editions</p>', width = 800) {
  return runStaticProbesForBoard({ board: { ...board, w: width }, html: '<style>' + css + '</style>' + content, ueSpec }).findings;
}
function motion(declaration: string) {
  return check('.item{' + declaration + '}').filter(f => f.id === 'SPEC-MOTION-TOKEN');
}

test('only the first time in each shorthand item is a duration', () => {
  for (const declaration of [
    'transition: transform 240ms ease 55ms',
    'transition: transform var(--speed, 240ms) 55ms',
    'transition: opacity 0ms 55ms, transform calc(1s / 4) 50ms',
    'transition: transform .24s steps(3, end) -0.055s, opacity 140ms 22ms',
    'transition: transform var(--dur-fast, 140ms) 70ms ease-in',
    'animation: 240ms slide 55ms both, "spin, 22ms" 140ms linear(0, .4 20%, 1) -40ms',
    'animation-duration: .14s, 240ms; animation-delay: 310ms, -730ms',
    'transition: opacity 240ms cubic-bezier(.2, 0, 0, 1) 55ms',
  ]) assert.deepEqual(motion(declaration), [], declaration);
});

test('motion tokens in one item cannot mask invalid declarations in another', () => {
  for (const declaration of [
    'transition: transform var(--dur-normal) ease, opacity 777ms 240ms',
    'transition-duration: var(--dur-fast), .777s',
    'animation: one var(--dur-fast) 70ms, two 777ms 55ms',
    'transition: opacity 240ms var(--ease-standard), color 140ms cubic-bezier(0, 0, 1, 1)',
    'animation-duration: .777s',
  ]) assert.equal(motion(declaration).length, 1, declaration);
});

test('optical title inset is local and a spacing variable cannot hide a structural gap', () => {
  const offGrid = (css: string) => check(css).some(f => f.id === 'SPEC-SPACING-GRID');
  assert.equal(offGrid('h1{font-size:100px;margin-left:-5px}'), false);
  assert.equal(offGrid('@container (width>40em){h2{margin-inline-start:-3px;font-size:60px}}'), false);
  assert.ok(offGrid('.row{font-size:100px;margin-left:-5px}'));
  assert.ok(offGrid('h1{font-size:20px;margin-left:-13px}'));
  assert.ok(offGrid('.row{padding:var(--space-2) 13px}'));
});

test('font names, unrelated decorations and hue choices alone do not imply defects', () => {
  const css = 'body{font-family:Inter,sans-serif;background:#070c12;color:#eee} h1{color:#ddd}' +
    '.art{background:linear-gradient(#6366f1,#a855f7);border-radius:10px}' +
    '.legend{border-left:4px solid #00e5ff}.bar{background:linear-gradient(#4e3c1d,#2e2413)}';
  const ids = check(css).filter(f => f.id.startsWith('SLOP-') || f.id.startsWith('TASTE-'));
  assert.deepEqual(ids, []);
  assert.ok(check('body{background:#090909} h1{color:#343434}').some(f => f.id === 'TASTE-COLOR-MUD-01'));
  assert.ok(!check('body{background:#090909} h1{color:#343434;background:#fff}').some(f => f.id === 'TASTE-COLOR-MUD-01'));
  assert.ok(!check('body{background:#111} .unrelated{color:#444}', '<p>Notes</p>').some(f => f.id === 'TASTE-COLOR-MUD-01'));
});

test('mobile collections keep their semantic grouping without requiring a hero', () => {
  const rows = '<li class="entry">Available</li>'.repeat(8);
  const findings = check('.entry{border:1px solid #bbb;border-radius:10px}', '<ul>' + rows + '</ul>', 375);
  assert.ok(!findings.some(f => f.id === 'TASTE-CARDSOUP-01'));
});

const webRules = JSON.parse(readFileSync(new URL('../../packs/web@wcag2.2/rules.json', import.meta.url), 'utf8')).rules;

test('mixed-script and reduced-motion rules respect their actual scope', () => {
  function ids(css: string, content: string, latinFirstFontStack = true) {
    return runStaticProbesForBoard({
      board, html: '<style>' + css + '</style>' + content, activeRules: webRules,
      ueSpec: { layoutAndTypographyGuardrails: { cjkMixedRules: { latinFirstFontStack } } },
    }).findings.map(f => f.id);
  }
  const font = 'body{font-family:"PingFang SC",Arial,sans-serif}';
  const title = '<h1>今日节目</h1>';
  const mixed = '<p>今日节目 Schedule</p>';
  for (const id of ['TYPE-CJK-01', 'WEB-CJK-STACK-01']) {
    assert.ok(!ids(font, title).includes(id));
    assert.ok(ids(font, mixed).includes(id));
    assert.ok(!ids(font, mixed, false).includes(id));
  }
  assert.ok(!ids('.count{font-size:12px;font-weight:700}', title + '<span class="count">99</span>').includes('TYPE-CJK-02'));
  assert.ok(!ids('', '<p>✓ Details ✓ Evidence ✓ Outcome</p>').includes('SLOP-EMOJI'));
  const animation = '.mark{transition:opacity 240ms}';
  const gated = '@media (prefers-reduced-motion: no-preference){' + animation + '}';
  assert.ok(!ids(gated, title).includes('WEB-MOTION-01'));
  assert.ok(ids(gated + animation, title).includes('WEB-MOTION-01'));
  assert.ok(!ids(animation + '@media (prefers-reduced-motion:reduce){.mark{transition:none}}', title).includes('WEB-MOTION-01'));
});

test('section runs and fallback findings stay local', () => {
  const tags = '<span class="chip">Item</span>'.repeat(8);
  assert.ok(check('',tags).some(f => f.id === 'SLOP-PILL-OVERLOAD'));
  assert.ok(!check('', '<button class="chip">Switch</button>'.repeat(8)).some(f => f.id === 'SLOP-PILL-OVERLOAD'));
  assert.ok(!check('', '<li><span class="chip">Item</span></li>'.repeat(8)).some(f => f.id === 'SLOP-PILL-OVERLOAD'));
  assert.ok(!check('', '<button aria-label="x > y"><span class="chip">Choice</span></button>'.repeat(8)).some(f=>f.id==='SLOP-PILL-OVERLOAD'));
  assert.ok(check('', '<button>'+tags+'</button>').some(f=>f.id==='SLOP-PILL-OVERLOAD'));
  assert.ok(check('', '<main>'+tags.slice(0,tags.length/2)+'<section>Group</section>'+tags.slice(tags.length/2)+'</main>').some(f=>f.id==='SLOP-PILL-OVERLOAD'));
  const panel = '<section class="panel">Data</section>';
  const css = '.panel{border:1px solid #bbb;border-radius:10px}';
  assert.ok(!check('.panel{border:0px solid transparent}', panel.repeat(8), 390).some(f => f.id === 'TASTE-CARDSOUP-01'));
  assert.ok(!check('.panel .inner{border:1px solid #bbb}', panel.repeat(8), 390).some(f => f.id === 'TASTE-CARDSOUP-01'));
  assert.ok(!check(css, ('<div>' + panel.repeat(3) + '</div>').repeat(2), 390).some(f => f.id === 'TASTE-CARDSOUP-01'));
  assert.ok(check(css, '<h2>Data</h2>' + panel.repeat(6), 390).some(f => f.id === 'TASTE-CARDSOUP-01'));
  assert.ok(check('.foo{font-family:var(--font-sans)} .bar{font-family:"Example Sans"}').some(f => f.id === 'SLOP-GENERIC-FONT'));
});

test('a labelled subject needs diagram evidence before applying connector rules', () => {
  const art = '<svg data-composition="subject">' + '<rect width="800" height="610"/>'.repeat(4) +
    '<line x1="10" y1="50" x2="150" y2="10"/><line x1="10" y1="10" x2="150" y2="50"/></svg>';
  const warning = (markup: string) => check('',markup).some(f => f.id === 'DIAG-SVG-01');
  assert.equal(warning(art),false);
  assert.equal(warning(art.replace('<svg','<svg data-diagram="true"')),true);
  assert.equal(warning(art.replace('</svg>','<text>Start</text></svg>')),true);
  assert.equal(warning(art.replace('width="800" height="610"', 'width="110" height="45"')),true);
  const inferred = art.replace('data-composition="subject"','');
  assert.equal(warning(inferred),true);
  const cue = (svg:string) => check('',svg).find(f=>f.id==='DIAG-SVG-01')!;
  assert.equal(cue(inferred).severity,'P1');
  assert.match(cue(inferred).message,/Possible diagram/);
  assert.match(cue(inferred).fixHint!,/intentional intersections/);
  assert.doesNotMatch(cue(inferred).fixHint!,/palette|80\/20/);
  assert.match(cue(art.replace('<svg','<svg data-diagram="true"')).message,/crossing diagram edge/);
});

test('rendered hierarchy checks use the actual reading group, action and gap axis', { skip: !findChromiumBinary() }, async () => {
  const client = new RawCdpClient({ width: board.w, height: board.h, timeoutMs: 18000 });
  const audit = buildDomAuditScript(board, [], []);
  const inspect = async (html: string) => {
    await client.setContent('<!doctype html><style>body{font:16px sans-serif;margin:0}h1,p{margin:0}button,a{display:inline-block;padding:16px 32px;background:#0755bb;color:white}</style>' + html);
    return (await client.evaluate<{hierarchyFindings:{id:string}[]}>(audit)).hierarchyFindings.map(f => f.id);
  };
  try {
    await client.launch();
    const intro = '<section style="text-align:center;padding:56px"><h1 style="font:500 20px/22px sans-serif">Editions</h1><p style="margin-top:12px;color:#555">Prints and proofs</p></section>';
    assert.ok(!(await inspect(intro)).includes('TYPE-COLLAPSE-01'));
    assert.ok((await inspect('<h1 style="font:inherit">Editions</h1><p>Prints and proofs</p>')).includes('TYPE-COLLAPSE-01'));
    assert.ok(!(await inspect('<h1 style="font-size:16px;margin-bottom:32px">Editions</h1><p>Prints</p>')).includes('TYPE-COLLAPSE-01'));
    assert.ok((await inspect('<h1 style="font-size:var(--title);--title:700 32px/1 serif">Edition</h1><p>Prints</p>')).includes('TYPE-COLLAPSE-01'));
    const hero = '<section class="hero" style="height:180px"><h1 style="font-size:54px">New editions</h1><p>Prints</p></section>';
    assert.ok(!(await inspect(hero)).includes('HIER-HERO-01'));
    assert.ok((await inspect(hero + '<h2 style="font-size:44px">Events</h2>')).includes('HIER-HERO-01'));
    const action = '<a href="#proof" data-role="cta">View proof</a>';
    assert.ok(!(await inspect(action + action)).includes('HIER-CTA-01'));
    assert.ok((await inspect(action + action.replace('#proof','#price'))).includes('HIER-CTA-01'));
    assert.ok(!(await inspect('<div role="tablist"><button role="tab">Day</button><button role="tab">Week</button></div>')).includes('HIER-CTA-01'));
    assert.ok((await inspect('<button style="background:black">Save</button><button style="background:black">Send</button>')).includes('HIER-CTA-01'));
    const states = '<main data-flow-contract="5-state"><div data-state="empty"><button>Start</button></div>' +
      '<div data-state="error"><button>Retry</button></div></main>';
    assert.ok(!(await inspect(states)).includes('HIER-CTA-01'));
    assert.ok((await inspect(states + '<button>Order</button>')).includes('HIER-CTA-01'));
    assert.ok((await inspect(states.replace('Retry</button>', 'Retry</button><button>Send</button>'))).includes('HIER-CTA-01'));
    const photo = '<figure style="margin:0"><img width="800" height="640" alt="Sample" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22800%22 height=%22640%22%3E%3Crect width=%22800%22 height=%22640%22/%3E%3C/svg%3E"></figure>';
    const density = async (markup: string) => {
      await client.setContent('<!doctype html><body style="margin:0">' + markup + '</body>');
      await client.evaluate('document.querySelector("img")?.decode()');
      const report = await client.evaluate<{hierarchyFindings:{id:string;severity:string}[]}>(audit);
      return report.hierarchyFindings.find(f => f.id === 'HIER-SPACE-01')?.severity;
    };
    const scene = '<p>Beginning</p><svg style="position:absolute;top:0" data-composition="subject" role="img" aria-label="Still life" width="800" height="640">' +
      '<rect width="800" height="640" fill="navy"/><circle cx="390" cy="320" r="150" fill="yellow"/></svg><p style="position:absolute;bottom:5px">End</p>';
    assert(!(await inspect(scene)).includes('HIER-HOLLOW-01'));
    assert((await inspect(scene.replace('<circle','<circle opacity="0"'))).includes('HIER-HOLLOW-01'));
    assert((await inspect(scene.replace('cx="390"', 'cx="1300"'))).includes('HIER-HOLLOW-01'));
    assert.equal(await density(photo), 'P2');
    assert.equal(await density('<a href="#item">' + photo + '</a>'), 'P1');
    const drawing = '<svg role="img" aria-label="Pattern" width="800" height="640"><rect width="800" height="640"/></svg>';
    const framed = (art: string) => '<figure style="margin:0">' + art + '</figure>';
    assert.equal(await density(framed(drawing)), 'P2');
    assert.equal(await density('<section data-composition="subject">' + drawing + '</section>'), 'P2');
    const wrapper = '<div data-composition="subject" aria-label="Pattern">' +
      drawing.replace('role="img" aria-label="Pattern"', '') + '</div>';
    assert.equal(await density(wrapper), 'P2');
    assert.equal(await density(wrapper.replace('aria-label="Pattern"', '')), 'P1');
    assert.equal(await density(wrapper.replace('<svg', '<svg role="button"')), 'P1');
    assert.equal(await density(wrapper.replace('<rect', '<rect onclick="return false"')), 'P1');
    assert.equal(await density(wrapper.replace('<svg', '<button>Next</button><svg')), 'P1');
    assert.equal(await density(wrapper.replace('<rect', '<rect opacity="0"')), 'P1');
    assert.equal(await density(drawing), 'P1');
    assert.equal(await density(framed(drawing.replace('role="img"', 'role="button"'))), 'P1');
    assert.equal(await density(framed(drawing.replace('<rect', '<rect data-action="pick"'))), 'P1');
    assert.equal(await density(framed(drawing.replace('<rect', '<rect visibility="hidden"'))), 'P1');
    assert.equal(await density(framed(drawing.replace('<rect', '<rect fill="none"'))), 'P1');
    assert.equal(await density(framed(drawing.replace('<rect', '<rect fill="rgba(50,30,10,0)"'))), 'P1');
    assert.equal(await density('<a href="#open">' + framed(drawing) + '</a>'), 'P1');
    assert.equal(await density(framed(drawing) + '<button style="position:fixed;inset:0">Choose</button>'), 'P1');
    const group = '<div style="display:flex;flex-direction:column;gap:16px"><p>Print</p><p>Stock</p></div>';
    assert.ok(!(await inspect('<main style="display:flex;gap:12px">' + group.repeat(2) + '</main>')).includes('HIER-PROX-01'));
    assert.ok((await inspect('<main style="display:flex;flex-direction:column;gap:10px">' + group.repeat(2) + '</main>')).includes('HIER-PROX-01'));
  } finally { await client.close(); }
});

test('token warnings distinguish paint from spacing and do not infer bindings from matching literals', () => {
  const result = runStaticProbesForBoard({
    board,
    html: '<style>.item{color:var(--ink);background:#fff;padding:3px;gap:13px;font-size:17px;border-radius:7px}</style>',
    tokenValues: new Set(['#fff']),
  });
  assert.equal(result.metrics.dtar, 0.333);
  const finding = result.findings.find(f => f.id === 'L1-TOK-DTAR');
  assert.equal(finding?.severity, 'P1');
  assert.match(finding!.fixHint!, /paint 0, spacing 2, radius 1, type 1/);
  assert.match(finding!.fixHint!, /Of 6, 1 use variables and 1 match token values literally/);
});
