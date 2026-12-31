import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileBoard } from '../src/compiler/index.ts';
import { findChromiumBinary } from '../src/export/cdp.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { ensureDesignWorkspace, upsertBoard } from '../src/storage/workspace.ts';

test(
  'board-local graphic alternatives follow selections without changing ordinary elements or global SVG behavior',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'graphic-state-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root);
    const html =
      '<main><button data-ue-id="swap" data-action="swap">Change</button><output data-ue-id="result">Initial</output><svg viewBox="0 0 200 80"><g id="sun"><circle r="10" cx="40" cy="20"/></g><g id="moon" hidden><rect width="30" height="30"/></g></svg><svg id="icon" viewBox="0 0 4 4"></svg><aside hidden>Notes</aside></main>';
    const logicJs = `const a=boardRoot.querySelector('#sun'), b=boardRoot.querySelector('#moon');
 onAction("swap",()=>{
   a.hidden=!a.hidden;b.hidden=!b.hidden;
   const visible=n=>getComputedStyle(n).display!=='none' && n.checkVisibility();
   const result=boardRoot.querySelector('output');
   if (Object.hasOwn(boardRoot.querySelector('#icon'),'hidden') || !boardRoot.querySelector('aside').hidden) return;
   result.innerText=visible(a)===visible(b)?'Both or neither':visible(a)?'Sun':'Moon'
 })`;
    for (const [id, body] of [
      ['sample', html],
      ['plain', html.replace('id="moon" hidden', 'id="moon"')],
    ] as const)
      upsertBoard(root, { id, html: body, platform: 'web', w: 480, h: 680, logicJs });
    assert(!compileBoard(root, 'plain').logicJs.includes('linkGraphicVisibility'));
    assert.equal(readFileSync(join(root, '.design/logic/sample.js'), 'utf8').trim(), logicJs);
    const result = await runDesignProbe(root, {
      layers: [3],
      boardIds: ['sample'],
      interactionChecks: ['Moon', 'Sun'].map((text) => ({
        boardId: 'sample',
        click: 'swap',
        expect: [{ ueId: 'result', text, exact: true }],
      })),
    });
    assert.equal(result.interactions?.length, 2);
    assert(
      result.interactions?.every((r) => r.passed),
      JSON.stringify(result.interactions),
    );
  },
);

test(
  'a changed label does not excuse an unreflected SVG visibility flag on a new layer',
  { skip: !findChromiumBinary() },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'late-graphic-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    ensureDesignWorkspace(root);
    upsertBoard(root, {
      id: 'late',
      platform: 'web',
      w: 430,
      h: 620,
      html: '<button data-action="swap" data-ue-id="swap">Switch</button><output data-ue-id="result">Day</output><svg viewBox="0 0 50 50"></svg>',
      logicJs: `onAction('swap',()=>{
 const svg=boardRoot.querySelector('svg');
 const layer=document.createElementNS(svg.namespaceURI,'circle');
 layer.setAttribute('r','15');layer.hidden=true;svg.append(layer);
 boardRoot.querySelector('output').innerText='Night'
 })`,
    });
    const result = await runDesignProbe(root, {
      layers: [3],
      interactionChecks: [{ boardId: 'late', click: 'swap', expect: [{ ueId: 'result', text: 'Night' }] }],
    });
    assert(result.findings.some((f) => f.id === 'ACTION-GRAPHIC'));
    assert.equal(result.interactions?.[0]?.passed, false);
  },
);
