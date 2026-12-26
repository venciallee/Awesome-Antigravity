import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  computeStructuralDiff,
  deleteElementInHtml,
  findElementSpanByUeId,
  insertElementInHtml,
  parseCssDeclarations,
  patchElementStylesInHtml,
  patchElementTextInHtml,
  toggleElementLockInHtml,
} from '../src/storage/html-patcher.ts';
import { escapeHtmlAttr, escapeHtmlText, escapeRegExp, escapeXml } from '../src/shared/escape.ts';
import * as workspace from '../src/storage/workspace.ts';
import { EMPTY_ARTBOARD_PRESETS } from '../ui/ue/presets.ts';

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('Quote-Aware & Comment-Aware HTML Span Patcher', () => {
  it('handles > inside quoted attributes when patching text, toggling lock, inserting, and deleting', () => {
    const html = [
      '<main data-ue-id="root">',
      '  <div title="a > b" data-cond="x > 0 && y < 5" data-ue-id="card-gt" data-note=\'p > q\'>Old Label</div>',
      '  <span data-ue-id="after">Keep Me</span>',
      '</main>',
    ].join('\n');

    const span = findElementSpanByUeId(html, 'card-gt');
    assert.ok(span);
    assert.equal(span.tagName, 'div');
    assert.equal(span.attrs.get('title'), 'a > b');
    assert.equal(span.attrs.get('data-cond'), 'x > 0 && y < 5');
    assert.equal(span.attrs.get('data-note'), 'p > q');
    assert.equal(html.slice(span.openEnd, span.closeStart), 'Old Label');

    // Text patch preserves the full opening tag with > in attributes
    const patched = patchElementTextInHtml(html, 'card-gt', 'Updated > Label');
    assert.ok(patched.includes('<div title="a > b" data-cond="x > 0 && y < 5" data-ue-id="card-gt" data-note=\'p > q\'>Updated &gt; Label</div>'));
    assert.ok(patched.includes('<span data-ue-id="after">Keep Me</span>'));

    // Toggle lock appends data-ue-locked="true" AFTER the real closing > of the opening tag
    const locked = toggleElementLockInHtml(patched, 'card-gt', true);
    assert.ok(locked.includes('data-note=\'p > q\' data-ue-locked="true">Updated &gt; Label</div>'));

    // Insert inside parent whose attribute contains >
    const inserted = insertElementInHtml(locked, {
      parentUeId: 'card-gt',
      elementKind: 'text',
      ueId: 'child-1',
      text: 'Nested',
    });
    assert.ok(inserted.html.includes('<p data-ue-id="child-1" data-ue-kind="text">Nested</p>'));
    assert.ok(inserted.html.includes('<span data-ue-id="after">Keep Me</span>'));

    // Delete removes the whole card without corrupting sibling
    const deleted = deleteElementInHtml(inserted.html, 'card-gt');
    assert.equal(deleted.includes('card-gt'), false);
    assert.equal(deleted.includes('child-1'), false);
    assert.ok(deleted.includes('<span data-ue-id="after">Keep Me</span>'));
  });

  it('ignores HTML comments containing fake closing tags (<!-- </div> -->) and fake data-ue-id attributes', () => {
    const html = [
      '<section data-ue-id="outer">',
      '  <!-- <div data-ue-id="target">commented out</div> -->',
      '  <div data-ue-id="target">',
      '    <!-- </div> fake close inside comment -->',
      '    <div class="inner" title="nested > box"><!-- </div> -->Inner Copy</div>',
      '  </div>',
      '  <p data-ue-id="sibling">Sibling Safe</p>',
      '</section>',
    ].join('\n');

    const span = findElementSpanByUeId(html, 'target');
    assert.ok(span);
    assert.equal(span.tagName, 'div');
    assert.ok(html.slice(span.openEnd, span.closeStart).includes('Inner Copy'));
    assert.ok(html.slice(span.closeEnd).includes('Sibling Safe'));

    // Patching text replaces the ENTIRE real target body (not stopping at <!-- </div> -->!)
    const textPatched = patchElementTextInHtml(html, 'target', 'Clean Body');
    assert.ok(textPatched.includes('<div data-ue-id="target">Clean Body</div>'));
    assert.equal(textPatched.includes('Inner Copy'), false);
    assert.ok(textPatched.includes('<p data-ue-id="sibling">Sibling Safe</p>'));

    // Deleting removes the real target cleanly while keeping sibling intact
    const deleted = deleteElementInHtml(html, 'target');
    assert.equal(deleted.includes('Inner Copy'), false);
    assert.ok(deleted.includes('<p data-ue-id="sibling">Sibling Safe</p>'));

    // Structural diff ignores commented-out elements and handles > inside attributes
    const diff = computeStructuralDiff(html, textPatched);
    assert.equal(diff.some((d) => d.ueId === 'target' && d.kind === 'changed'), true);
    assert.equal(diff.some((d) => d.ueId === 'sibling'), false);
  });

  it('ignores angle brackets inside <script> and <style> raw text blocks', () => {
    const html = [
      '<div data-ue-id="box">',
      '  <style>.a > .b { color: red; } /* </div> */</style>',
      '  <script>const ok = a < b && c > d; const s = "</div>";</script>',
      '  <span data-ue-id="label">Hi</span>',
      '</div>',
    ].join('\n');

    const span = findElementSpanByUeId(html, 'box');
    assert.ok(span);
    assert.ok(html.slice(span.openEnd, span.closeStart).includes('data-ue-id="label"'));
  });
});

describe('URL-Safe & Quote-Safe CSS Declaration Parser', () => {
  it('preserves semicolons inside url(data:image/svg+xml;base64,...) and quoted content strings', () => {
    const dataUrl = 'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==")';
    const unquotedDataUrl = 'url(data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E)';
    const css = [
      `background-image: ${dataUrl};`,
      `mask-image: ${unquotedDataUrl};`,
      `content: "a;b}c";`,
      `/* comment; with } brace */ color: #141413;`,
    ].join('\n  ');

    const decls = parseCssDeclarations(css);
    assert.equal(decls.get('background-image'), dataUrl);
    assert.equal(decls.get('mask-image'), unquotedDataUrl);
    assert.equal(decls.get('content'), '"a;b}c"');
    assert.equal(decls.get('color'), '#141413');
  });

  it('round-trips patchElementStylesInHtml and deleteElementInHtml without corrupting data-URI rules or braces in strings', () => {
    const bgUrl = 'url("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")';
    const baseHtml = '<main data-ue-id="root"><div data-ue-id="hero">Hero</div><p data-ue-id="keep">Keep</p></main>';

    // First patch writes data-URI background-image and content containing ; and }
    const step1 = patchElementStylesInHtml(baseHtml, 'hero', {
      'background-image': bgUrl,
      content: '"step;1}"',
      padding: '16px',
    });
    assert.ok(step1.includes(`background-image: ${bgUrl};`));
    assert.ok(step1.includes('content: "step;1}";'));

    // Second patch updates ONLY padding; background-image and content MUST remain intact (no ; truncation!)
    const step2 = patchElementStylesInHtml(step1, 'hero', {
      padding: '24px',
    });
    assert.ok(step2.includes(`background-image: ${bgUrl};`), 'data:image/svg+xml;base64,... must survive re-patch');
    assert.ok(step2.includes('content: "step;1}";'), 'quoted ; and } must survive re-patch');
    assert.ok(step2.includes('padding: 24px;'));

    // Sibling rule survives cleanly when hero is deleted
    const step3 = patchElementStylesInHtml(step2, 'keep', { color: '#141413' });
    const step4 = deleteElementInHtml(step3, 'hero');
    assert.equal(step4.includes('[data-ue-id="hero"]'), false);
    assert.ok(step4.includes('[data-ue-id="keep"]'));
    assert.ok(step4.includes('color: #141413;'));
  });
});

describe('Shared Escape Helpers & Workspace Facade Backward Compatibility', () => {
  it('escapes HTML text, attributes, XML, and RegExp metacharacters accurately', () => {
    assert.equal(escapeHtmlText('<a & b>'), '&lt;a &amp; b&gt;');
    assert.equal(escapeHtmlAttr('"a > b" & <c>'), '&quot;a &gt; b&quot; &amp; &lt;c&gt;');
    assert.equal(escapeXml(`'a' & "b" <c>`), '&#39;a&#39; &amp; &quot;b&quot; &lt;c&gt;');
    assert.equal(new RegExp(escapeRegExp('a+b*(c)?[d]')).test('a+b*(c)?[d]'), true);
  });

  it('preserves all 48 legacy exports on runtime/src/storage/workspace.ts', () => {
    const expectedExports = [
      'DESIGN_DIR_NAME',
      'DEFAULT_ASSET_CHUNK_BYTES',
      'DEFAULT_DESIGN_GITIGNORE',
      'sha256Hex',
      'shortHash',
      'makeBoardUid',
      'getDesignDir',
      'resolveDesignPath',
      'recursiveSortKeys',
      'atomicWriteFile',
      'atomicWriteJson',
      'ensureDesignGitignore',
      'detectTopologyFormat',
      'readSessionState',
      'writeSessionState',
      'acquireBoardLock',
      'withBoardLock',
      'assertBoardMutable',
      'compileTokensToCss',
      'compileTweaksToCss',
      'ensureDesignWorkspace',
      'readManifest',
      'readTweaks',
      'readComments',
      'readTokensCss',
      'readBoardSource',
      'upsertBoard',
      'copyBoard',
      'setBoardStatus',
      'branchBoard',
      'promoteExploration',
      'migrateTopologyToV2',
      'listProjects',
      'computeStructuralDiff',
      'getDiffPair',
      'escapeHtmlText',
      'patchElementStylesInHtml',
      'patchElementTextInHtml',
      'insertElementInHtml',
      'deleteElementInHtml',
      'toggleElementLockInHtml',
      'patchBoard',
      'applyOps',
      'inferMimeType',
      'readAssetChunk',
      'generateBoardPreviewSvgDataUri',
      'listSnapshots',
      'relativeFromDesign',
    ];
    for (const sym of expectedExports) {
      assert.ok(sym in workspace, `Missing workspace.ts export: ${sym}`);
    }
    assert.equal(expectedExports.length, 48);
  });
});

describe('P0-5 & P0-6 Storage Performance Fast-Paths (40-Board Format v2 & 700 KiB Budget)', () => {
  it('executes Format v2 surgical applyOps (camera.set, board.move, el.setStyle) cleanly without full-workspace scans', async () => {
    const ws = makeTmp('ag-perf-p05-');
    workspace.ensureDesignWorkspace(ws, { title: 'Perf 40 Boards' });
    for (let i = 0; i < 40; i += 1) {
      const id = `board-${String(i + 1).padStart(2, '0')}`;
      workspace.upsertBoard(ws, {
        id,
        label: `${String(i + 1).padStart(2, '0')} Screen`,
        platform: 'ios',
        html: `<main data-ue-id="root-${i}"><h1 data-ue-id="title-${i}">Screen ${i + 1}</h1></main>\n`,
      });
    }
    await workspace.migrateTopologyToV2(ws);
    assert.equal(workspace.detectTopologyFormat(ws), 2);

    const rev0 = workspace.readSessionState(ws).rev;

    // 1. camera.set fast-path updates .local/session.json without bumping rev or touching project.json
    const camRes = workspace.applyOps(ws, [{ type: 'camera.set', camera: { tx: 180, ty: -40, z: 0.9 } }]);
    assert.equal(camRes.ok, true);
    assert.equal(camRes.rev, rev0);
    assert.deepEqual(workspace.readSessionState(ws).camera, { tx: 180, ty: -40, z: 0.9 });

    // 2. board.move + el.setStyle surgical v2 fast-path
    const moveRes = workspace.applyOps(ws, [{ type: 'board.move', boardId: 'board-01', x: 500, y: 200 }]);
    assert.equal(moveRes.ok, true);
    assert.equal(moveRes.rev, rev0 + 1);
    assert.deepEqual(moveRes.changedBoardIds, ['board-01']);

    const styleRes = workspace.applyOps(ws, [
      { type: 'el.setStyle', boardId: 'board-01', ueId: 'title-0', styles: { color: '#2563EB' } },
    ]);
    assert.equal(styleRes.ok, true);
    assert.equal(styleRes.rev, rev0 + 2);
    assert.ok(workspace.readBoardSource(ws, 'board-01').source.includes('color: #2563EB;'));

    // 3. Stale expectedRev rejected on fast-path
    const conflict = workspace.applyOps(
      ws,
      [{ type: 'board.move', boardId: 'board-01', x: 600, y: 200 }],
      { expectedRev: rev0 },
    );
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict?.actualRev, rev0 + 2);

    // 4. Frozen approved board rejected on fast-path
    await workspace.setBoardStatus(ws, 'board-02', 'approved', { by: 'reviewer' });
    assert.throws(
      () =>
        workspace.applyOps(ws, [
          { type: 'el.setText', boardId: 'board-02', ueId: 'title-1', text: 'Blocked' },
        ]),
      (err: Error & { code?: string }) => err.code === 'ERR_BOARD_FROZEN',
    );
  });

  it('enforces 700 KiB response byte budget with truncated/nextBoardIds paging and caches SVG previews by contentHash', () => {
    const ws = makeTmp('ag-perf-p06-');
    workspace.ensureDesignWorkspace(ws, { title: 'Snapshot Budget' });
    const fakePng = Buffer.alloc(40 * 1024, 0x41); // 40 KiB raw -> ~54.6 KiB base64 each
    const snapDir = join(ws, '.design', 'snapshots');
    mkdirSync(snapDir, { recursive: true });

    for (let i = 0; i < 20; i += 1) {
      const id = `snap-${String(i + 1).padStart(2, '0')}`;
      workspace.upsertBoard(ws, {
        id,
        label: `${String(i + 1).padStart(2, '0')} Snap`,
        platform: 'ios',
        html: `<main><h1>Snap ${i + 1}</h1></main>\n`,
      });
      writeFileSync(join(snapDir, `${id}.png`), fakePng);
    }

    // 20 x ~54.6 KiB (~1.09 MiB) MUST truncate cleanly under the default 700 KiB budget
    const page1 = workspace.listSnapshotsPaged(ws);
    assert.equal(page1.truncated, true);
    assert.ok(page1.totalBytes <= workspace.DEFAULT_SNAPSHOT_RESPONSE_BUDGET_BYTES);
    assert.ok(page1.snapshots.length >= 10 && page1.snapshots.length < 20);
    assert.equal(page1.snapshots.length + page1.nextBoardIds.length, 20);

    // Fetching nextBoardIds yields the remaining boards with 0 overlap
    const page2 = workspace.listSnapshotsPaged(ws, { boardIds: page1.nextBoardIds });
    assert.equal(page2.truncated, false);
    assert.equal(page2.nextBoardIds.length, 0);
    assert.equal(page1.snapshots.length + page2.snapshots.length, 20);

    // SVG preview disk cache is written under gitignored .design/.cache/boards/ and reused cleanly
    workspace.upsertBoard(ws, {
      id: 'svg-cached',
      label: 'SVG Cached',
      platform: 'ios',
      html: '<main><h1>Cached Preview</h1><p>Fast overview</p></main>\n',
    });
    const first = workspace.listSnapshots(ws, ['svg-cached']);
    assert.equal(first.length, 1);
    assert.equal(first[0]?.source, 'svg-preview');
    assert.equal(existsSync(join(ws, '.design', '.cache', 'boards')), true);

    const second = workspace.listSnapshots(ws, ['svg-cached']);
    assert.equal(second[0]?.dataUri, first[0]?.dataUri);
  });
});

describe('In-Bounds el.insert Positioning on Flex/100%-Height Slides & Presets', () => {
  it('adds position:relative to flex slide root and positions inserted rect/sticky/text strictly inside bounds', () => {
    const flexSlideHtml = [
      '<div data-ue-id="root-slide" style="width:100%;height:100%;background:#FFFFFF;display:flex;flex-direction:column;justify-content:space-between;">',
      '  <h1 data-ue-id="slide-h1">Launch Plan</h1>',
      '  <footer data-ue-id="slide-footer">01 / 01</footer>',
      '</div>',
    ].join('\n');

    // 1. Insert rect without explicit left/top -> root gets position:relative, rect gets position:absolute + 48px/48px + z-index:20
    const r1 = insertElementInHtml(flexSlideHtml, { elementKind: 'rect', ueId: 'rect-1' });
    assert.ok(
      /data-ue-id="root-slide"[^>]*style="[^"]*position\s*:\s*relative/i.test(r1.html),
      'Flex slide root container must receive position:relative without losing existing styles',
    );
    assert.ok(r1.html.includes('display:flex;flex-direction:column;justify-content:space-between;position:relative;'));
    assert.ok(r1.html.includes('[data-ue-id="rect-1"]'));
    assert.ok(r1.html.includes('position: absolute;'));
    assert.ok(r1.html.includes('left: 48px;'));
    assert.ok(r1.html.includes('top: 48px;'));
    assert.ok(r1.html.includes('z-index: 20;'));

    // 2. Second insert (sticky) cascades deterministically inside bounds (+24px -> 72px) and does NOT duplicate position:relative
    const r2 = insertElementInHtml(r1.html, { elementKind: 'sticky', ueId: 'sticky-2', text: 'Review copy' });
    assert.equal((r2.html.match(/position\s*:\s*relative/gi) ?? []).length, 1);
    assert.ok(r2.html.includes('left: 72px;'));
    assert.ok(r2.html.includes('top: 72px;'));

    // 3. Third insert (text) with explicit caller absolute coordinates preserves caller left/top cleanly
    const r3 = insertElementInHtml(r2.html, {
      elementKind: 'text',
      ueId: 'text-3',
      text: 'Pinned note',
      styles: { position: 'absolute', left: '160px', top: '120px' },
    });
    assert.ok(r3.html.includes('[data-ue-id="text-3"]'));
    assert.ok(r3.html.includes('left: 160px;'));
    assert.ok(r3.html.includes('top: 120px;'));
  });

  it('ensures all 4 EMPTY_ARTBOARD_PRESETS declare position:relative and overflow:hidden on root with zero CDN or #D97757', () => {
    for (const [key, preset] of Object.entries(EMPTY_ARTBOARD_PRESETS)) {
      assert.ok(
        /^<div\b[^>]*style="[^"]*position\s*:\s*relative[^"]*overflow\s*:\s*hidden/i.test(preset.html.trim()),
        `Preset ${key} root must declare position:relative and overflow:hidden`,
      );
      assert.equal(/#D97757|https?:\/\//i.test(preset.html), false, `Preset ${key} must be zero-CDN and zero-#D97757`);
    }
  });
});

describe('[P1-cascade] patchElementStylesInHtml Inline Style Synchronization', () => {
  it('updates colliding inline font-size/color declarations in-place while preserving unrelated inline data-URI styles', () => {
    const svgBg = 'url("data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==")';
    const html = [
      '<main data-ue-id="root">',
      `  <h1 data-ue-id="mob-title" data-note="style='ignore'" style='font-size: 26px; font-weight: 700; background-image: ${svgBg}; color: rgb(15, 23, 42);'>Pulse Wallet</h1>`,
      '  <p data-ue-id="plain-text">No inline style here</p>',
      '</main>',
    ].join('\n');

    // Patching font-size: 28px must update BOTH inline style AND <style id="ue-overrides">, preserving data-URI and data-note
    const patched = patchElementStylesInHtml(html, 'mob-title', {
      'font-size': '28px',
      color: 'rgb(48, 209, 88)',
    });
    const span = findElementSpanByUeId(patched, 'mob-title');
    assert.ok(span);
    const inlineDecls = parseCssDeclarations(span.attrs.get('style') ?? '');
    assert.equal(inlineDecls.get('font-size'), '28px');
    assert.equal(inlineDecls.get('color'), 'rgb(48, 209, 88)');
    assert.equal(inlineDecls.get('font-weight'), '700');
    assert.equal(inlineDecls.get('background-image'), svgBg, 'data:image/svg+xml;base64,... must stay intact');
    assert.equal(span.attrs.get('data-note'), "style='ignore'", 'Other attributes mentioning style= must not be corrupted');
    assert.ok(patched.includes('<style id="ue-overrides">'));
    assert.ok(patched.includes('font-size: 28px;'));

    // Removing a property (null) deletes it from inline style too
    const removed = patchElementStylesInHtml(patched, 'mob-title', { color: null });
    const spanAfterRemove = findElementSpanByUeId(removed, 'mob-title');
    assert.ok(spanAfterRemove);
    const declsAfterRemove = parseCssDeclarations(spanAfterRemove.attrs.get('style') ?? '');
    assert.equal(declsAfterRemove.has('color'), false);
    assert.equal(declsAfterRemove.get('font-size'), '28px');

    // Element WITHOUT an inline style attribute does NOT get an unnecessary inline style added
    const plainPatched = patchElementStylesInHtml(removed, 'plain-text', { 'font-size': '18px' });
    const plainSpan = findElementSpanByUeId(plainPatched, 'plain-text');
    assert.ok(plainSpan);
    assert.equal(plainSpan.attrs.has('style'), false);
    assert.ok(plainPatched.includes('[data-ue-id="plain-text"]'));
  });
});
