import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { ensureDesignWorkspace, readManifest, upsertBoard, applyOps, listProjects, recordRecentProject } from '../src/storage/workspace.ts';
import { initUeSpecFromTemplate } from '../src/spec-template/index.ts';
import { filterPackIdsForBoardPlatform, runDesignProbe, sanitizeLogicJsForClassicScript } from '../src/eval/index.ts';
import { isWebFocus02Applicable } from '../src/eval/cdp-probes.ts';
import { isPackRuleApplicableToPlatform, runStaticProbesForBoard } from '../src/eval/static-probes.ts';
import type { PackRule } from '../src/types.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];

function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('Real-Host Fix 1: Board Auto-Overlap Guard (upsertBoard)', () => {
  it('leaves space for the sides of adjacent iPhones', () => {
    const ws = makeTmp('ag-frame-gap-');
    const first = upsertBoard(ws, { id: 'one', platform: 'ios' }).board;
    const second = upsertBoard(ws, { id: 'two', platform: 'ios', x: first.w + 32 }).board;
    assert.equal(second.x, first.w + 80);
  });

  it('keeps the generated row stable when updates replay coordinates over the spec', async () => {
    const ws = makeTmp('ag-repeat-layout-');
    const spec = { templateId: 'mobile-ios', brandName: 'Sample', createSpecBoard: true };
    await initUeSpecFromTemplate(PLUGIN_ROOT, ws, spec);
    const row = [0, 440, 880, 1320].map((x, index) => ({ id: 'screen-' + index, x, y: 0 }));
    const initial = row.map(input => upsertBoard(ws, input).board);
    for (const [index, input] of row.entries()) {
      const { board } = upsertBoard(ws, { ...input, html: '<main>Updated</main>' });
      assert.equal(board.x, initial[index]!.x);
      assert.equal(board.y, 0);
    }
    const moved = upsertBoard(ws, { id: 'screen-0', x: -500, y: 0 }).board;
    assert.equal(moved.x, -500);
    const grown = upsertBoard(ws, { id: 'screen-0', w: 600 }).board;
    assert.equal(grown.x, initial[3]!.x + initial[3]!.w + 80);
    applyOps(ws, [{ type: 'board.move', boardId: '00-ue-spec-sheet', x: -1280, y: 0 }]);
    await initUeSpecFromTemplate(PLUGIN_ROOT, ws, spec);
    assert.equal(readManifest(ws).boards['00-ue-spec-sheet']!.x, -1280);
  });

  it('auto-relocates new boards placed at (0,0) right of 00-ue-spec-sheet instead of overlapping', async () => {
    const ws = makeTmp('ag-realhost-overlap-');
    await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'mobile-ios',
      brandName: 'Overlap Guard',
      createSpecBoard: true,
    });

    const specBoard = readManifest(ws).boards['00-ue-spec-sheet'];
    assert.ok(specBoard, 'Expected 00-ue-spec-sheet to exist');
    assert.equal(specBoard.x, 0);
    assert.equal(specBoard.y, 0);

    // Inserting a new board explicitly at (0,0) must auto-shift right of 00-ue-spec-sheet
    const { board: b1 } = upsertBoard(ws, {
      id: '01-mobile-overview',
      label: '01 Mobile Overview',
      platform: 'ios',
      x: 0,
      y: 0,
      html: '<main data-ue-id="mob-root"><h1 data-ue-id="mob-h1">Overview</h1></main>',
    });
    assert.equal(b1.x, specBoard.x + specBoard.w + 80);
    assert.equal(b1.y, 0);

    // Another new board overlapping specBoard at (100, 100) shifts cleanly right of b1
    const { board: b2 } = upsertBoard(ws, {
      id: '02-desktop-console',
      label: '02 Desktop Console',
      platform: 'web',
      x: 100,
      y: 100,
      html: '<main data-ue-id="web-root"><h1 data-ue-id="web-h1">Console</h1></main>',
    });
    assert.equal(b2.x, b1.x + b1.w + 80);
    assert.equal(b2.y, 0);

    // A board created on Page 2 at (80, 80) must NOT collide with Page 1 boards
    applyOps(ws, [{ type: 'page.upsert', page: { id: 'page-2', name: 'Page 2', order: 1 } }]);
    const { board: p2 } = upsertBoard(ws, {
      id: '03-page2-phone',
      label: '03 Phone',
      platform: 'ios',
      pageId: 'page-2',
      x: 80,
      y: 80,
      html: '<main data-ue-id="p2-root"></main>',
    });
    assert.equal(p2.pageId, 'page-2');
    assert.equal(p2.x, 80);
    assert.equal(p2.y, 80);

    // Updating an existing board keeps its coordinates intact
    const { board: b1Updated } = upsertBoard(ws, {
      id: '01-mobile-overview',
      html: '<main data-ue-id="mob-root"><h1 data-ue-id="mob-h1">Overview Updated</h1></main>',
    });
    assert.equal(b1Updated.x, b1.x);
    assert.equal(b1Updated.y, b1.y);

    // Explicit allowOverlap: true preserves requested overlapping coordinates
    const { board: bOverlap } = upsertBoard(ws, {
      id: '03-overlay-explicit',
      platform: 'ios',
      x: 0,
      y: 0,
      allowOverlap: true,
      html: '<main data-ue-id="ov-root"><p>Intentional</p></main>',
    });
    assert.equal(bOverlap.x, 0);
    assert.equal(bOverlap.y, 0);

    // Hidden boards do NOT block placement
    applyOps(ws, [{ type: 'board.hide', boardId: '03-overlay-explicit', hidden: true }]);
    const { board: bNonHidden } = upsertBoard(ws, {
      id: '04-fresh-slot',
      platform: 'ios',
      x: -500,
      y: 0,
      html: '<main data-ue-id="f-root"><p>Free</p></main>',
    });
    assert.equal(bNonHidden.x, -500);
    assert.equal(bNonHidden.y, 0);
  });
});

describe('Real-Host Fix 2: Multi-Platform Pack Rule Scoping (eval/index + static + cdp)', () => {
  it('filters platform-specific packs per board while preserving aesthetic and web WCAG packs', () => {
    const mixed = [
      'apple-ios@26-liquid-glass',
      'android-m3@expressive',
      'miniprogram@wechat',
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ];

    assert.deepEqual(filterPackIdsForBoardPlatform(mixed, 'ios'), [
      'apple-ios@26-liquid-glass',
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ]);
    assert.deepEqual(filterPackIdsForBoardPlatform(mixed, 'web'), [
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ]);
    assert.deepEqual(filterPackIdsForBoardPlatform(mixed, 'android'), [
      'android-m3@expressive',
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ]);
    assert.deepEqual(filterPackIdsForBoardPlatform(mixed, 'miniprogram'), [
      'miniprogram@wechat',
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ]);
    assert.deepEqual(filterPackIdsForBoardPlatform(mixed, 'deck'), [
      'web@wcag2.2',
      'editorial-paper',
      'dribbble-craft',
    ]);
  });

  it('scopes IOS-SAFE-01, IOS-TOUCH-01, and IOS-CRAFT-* exclusively to iOS boards in mixed iOS+Web workspaces', async () => {
    const ws = makeTmp('ag-realhost-packs-');
    ensureDesignWorkspace(ws, {
      title: 'Mixed Platform Workspace',
      activePacks: ['apple-ios@26-liquid-glass', 'web@wcag2.2'],
    });

    // Desktop web board with compact 32px button, 16px top padding, and double glass pattern
    // that would trip IOS-SAFE-01 / IOS-TOUCH-01 / IOS-CRAFT-07 if iOS pack leaked onto web!
    const { board: webBoard } = upsertBoard(ws, {
      id: 'desktop-console',
      label: 'Desktop Console',
      platform: 'web',
      html: [
        '<style>',
        '  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; color: var(--ag-color-ink); background: var(--ag-color-surface); }',
        '  .toolbar { padding-top: 16px; display: flex; gap: 12px; }',
        '  .toolbar button { height: 32px; padding: 0 12px; background: var(--ag-color-surface-elevated); color: var(--ag-color-ink); border: 1px solid var(--ag-color-border); }',
        '  .glass-outer { backdrop-filter: blur(12px); }',
        '  .glass-inner { backdrop-filter: blur(8px); }',
        '</style>',
        '<main data-ue-id="web-main">',
        '  <header class="toolbar" data-ue-id="web-hdr"><button data-ue-id="web-btn">Filter</button></header>',
        '  <section class="glass-outer" data-ue-id="web-g1"><div class="glass-inner" data-ue-id="web-g2"><h1 data-ue-id="web-h1">Metrics</h1></div></section>',
        '</main>',
      ].join('\n'),
    });

    // iOS board with nested glass (triggers IOS-CRAFT-07 on iOS!)
    upsertBoard(ws, {
      id: 'ios-home',
      label: 'iOS Home',
      platform: 'ios',
      html: [
        '<style>',
        '  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; color: var(--ag-color-ink); background: var(--ag-color-surface); }',
        '  .glass-outer { backdrop-filter: blur(16px); }',
        '  .glass-inner { backdrop-filter: blur(12px); }',
        '</style>',
        '<main data-ue-id="ios-main" class="glass-outer">',
        '  <div data-ue-id="ios-card" class="glass-inner"><h1 data-ue-id="ios-h1">Home</h1></div>',
        '</main>',
      ].join('\n'),
    });

    // Defense-in-depth rule guard: even when unfiltered IOS-* rules are passed directly to runStaticProbesForBoard
    const iosRules: PackRule[] = [
      { id: 'IOS-SAFE-01', severity: 'P0', message: 'Dynamic Island safe area' },
      { id: 'IOS-TOUCH-01', severity: 'P0', message: '44pt touch target' },
      { id: 'IOS-CRAFT-07', severity: 'P1', message: 'Nested glass', check: { kind: 'nestedBackdropFilter' } },
    ];
    assert.equal(isPackRuleApplicableToPlatform(iosRules[0]!, 'ios'), true);
    assert.equal(isPackRuleApplicableToPlatform(iosRules[0]!, 'web'), false);
    assert.equal(isPackRuleApplicableToPlatform(iosRules[1]!, 'web'), false);
    assert.equal(isPackRuleApplicableToPlatform({ id: 'MP-RPX-01', severity: 'P1', message: 'MP' }, 'web'), false);
    assert.equal(isPackRuleApplicableToPlatform({ id: 'MP-RPX-01', severity: 'P1', message: 'MP' }, 'miniprogram'), true);

    const directWebRes = runStaticProbesForBoard({
      board: webBoard,
      html: '<div class="a" style="backdrop-filter:blur(10px)"><div class="b" style="backdrop-filter:blur(10px)">x</div></div>',
      activeRules: iosRules,
    });
    assert.equal(
      directWebRes.findings.some((f) => f.id.startsWith('IOS-')),
      false,
      `Direct static probe must NOT emit IOS-* rules on web board: ${JSON.stringify(directWebRes.findings)}`,
    );

    // End-to-end runDesignProbe (layer 1 static) with mixed workspace packs
    const probeRes = await runDesignProbe(ws, {
      pluginRoot: PLUGIN_ROOT,
      activePacks: ['apple-ios@26-liquid-glass', 'web@wcag2.2'],
      layers: [1],
    });

    const webIosFindings = probeRes.findings.filter(
      (f) => f.boardId === 'desktop-console' && f.id.startsWith('IOS-'),
    );
    assert.equal(
      webIosFindings.length,
      0,
      `Web board must have 0 IOS-* findings, got: ${JSON.stringify(webIosFindings)}`,
    );

    const iosCraftFindings = probeRes.findings.filter(
      (f) => f.boardId === 'ios-home' && f.id === 'IOS-CRAFT-07',
    );
    assert.ok(
      iosCraftFindings.length >= 1,
      `iOS board must still trigger IOS-CRAFT-07, got: ${JSON.stringify(probeRes.findings)}`,
    );
  });

  it('[P1-3][P0-4] scopes WEB-FOCUS-02 away from iOS/Android bottom fixed bars/FABs and sanitizes ESM logicJs for probes', async () => {
    // Geometry & platform unit checks for isWebFocus02Applicable
    assert.equal(isWebFocus02Applicable('ios'), false);
    assert.equal(isWebFocus02Applicable('android'), false);
    assert.equal(isWebFocus02Applicable('miniprogram'), false);
    assert.equal(isWebFocus02Applicable('web'), true);
    assert.equal(isWebFocus02Applicable('web', { top: 0, height: 64, bottom: 64 }, 900), true);
    assert.equal(isWebFocus02Applicable('web', { top: 820, height: 64, bottom: 884 }, 900), false);

    // ESM export sanitization re-exported from eval/index.ts
    assert.equal(
      /^\s*export\b/m.test(sanitizeLogicJsForClassicScript('export function mount() { return 1; }')),
      false,
    );

    const ws = makeTmp('ag-realhost-webfocus02-');
    ensureDesignWorkspace(ws, {
      title: 'Mobile Fixed TabBar + Web Sticky Header',
      activePacks: ['apple-ios@26-liquid-glass', 'android-m3@expressive', 'web@wcag2.2'],
    });

    // iOS board with bottom-fixed tab bar & NO scroll-padding-top: must NOT trigger WEB-FOCUS-02!
    upsertBoard(ws, {
      id: 'ios-tabbar',
      label: '01 iOS TabBar',
      platform: 'ios',
      html: '<main data-ue-id="ios-root"><h1 data-ue-id="ios-h1">Portfolio</h1><nav class="tabbar" data-ue-id="ios-nav"><button data-ue-id="ios-b1">Home</button></nav></main>',
      css: '.tabbar { position: fixed; bottom: 20px; left: 20px; right: 20px; }',
      logicJs: 'export function mountIos(root) { onAction("go", () => {}); return root; }',
    });

    // Android board with bottom-fixed FAB & NO scroll-padding-top: must NOT trigger WEB-FOCUS-02!
    upsertBoard(ws, {
      id: 'and-fab',
      label: '02 Android FAB',
      platform: 'android',
      html: '<main data-ue-id="and-root"><h1 data-ue-id="and-h1">Transit</h1><button class="fab" data-ue-id="and-fab-btn">+</button></main>',
      css: '.fab { position: fixed; bottom: 96px; right: 16px; }',
    });

    // Web board with sticky top header & NO scroll-padding-top: MUST still trigger WEB-FOCUS-02!
    upsertBoard(ws, {
      id: 'web-sticky',
      label: '03 Web Sticky',
      platform: 'web',
      html: '<header class="top-nav" data-ue-id="web-hdr">Nav</header><main data-ue-id="web-root"><h1 data-ue-id="web-h1">Docs</h1></main>',
      css: '.top-nav { position: sticky; top: 0; height: 56px; }',
    });

    const probeRes = await runDesignProbe(ws, {
      pluginRoot: PLUGIN_ROOT,
      activePacks: ['apple-ios@26-liquid-glass', 'android-m3@expressive', 'web@wcag2.2'],
      layers: [1],
    });

    assert.equal(
      probeRes.findings.some((f) => f.boardId === 'ios-tabbar' && f.id === 'WEB-FOCUS-02'),
      false,
      'iOS board with bottom-fixed tab bar must NOT trigger WEB-FOCUS-02',
    );
    assert.equal(
      probeRes.findings.some((f) => f.boardId === 'and-fab' && f.id === 'WEB-FOCUS-02'),
      false,
      'Android board with bottom-fixed FAB must NOT trigger WEB-FOCUS-02',
    );
    assert.equal(
      probeRes.findings.some((f) => f.boardId === 'web-sticky' && f.id === 'WEB-FOCUS-02'),
      true,
      'Web board with sticky header and no scroll-padding-top must still trigger WEB-FOCUS-02',
    );
  });

  it('discovers cross-conversation design projects via recent registry and scratch directory', async () => {
    const regDir = makeTmp('ag-proj-reg-');
    const scratchRoot = makeTmp('ag-proj-scratch-');
    const defaultWs = makeTmp('ag-proj-default-');
    const chatWs = makeTmp('ag-proj-chat-');
    const scratchWs = join(scratchRoot, 'persona-scratch');

    const prevReg = process.env.AGY_DESIGN_REGISTRY_PATH;
    const prevScratch = process.env.AGY_DESIGN_SCRATCH_DIR;
    process.env.AGY_DESIGN_REGISTRY_PATH = join(regDir, 'projects.json');
    process.env.AGY_DESIGN_SCRATCH_DIR = scratchRoot;
    try {
      ensureDesignWorkspace(defaultWs, { title: 'Studio Default' });
      ensureDesignWorkspace(chatWs, { title: 'Chat Persona Linear' });
      upsertBoard(chatWs, { id: '01-home', label: 'Home', platform: 'ios', html: '<main data-ue-id="h">Home</main>' });
      recordRecentProject(chatWs);

      ensureDesignWorkspace(scratchWs, { title: 'Scratch Warm App' });
      upsertBoard(scratchWs, { id: '01-sanctuary', label: 'Sanctuary', platform: 'ios', html: '<main data-ue-id="s">Sanctuary</main>' });

      const listed = await listProjects(defaultWs);
      const titles = listed.projects.map((p) => String(p.title));
      assert.equal(titles[0], 'Studio Default', 'Active workspace project must appear first');
      assert.ok(titles.includes('Chat Persona Linear'), `Expected registered chat project in ${JSON.stringify(titles)}`);
      assert.ok(titles.includes('Scratch Warm App'), `Expected scratch project in ${JSON.stringify(titles)}`);

      const chatEntry = listed.projects.find((p) => p.title === 'Chat Persona Linear');
      assert.equal(chatEntry?.rootPath, resolve(chatWs));
      assert.equal(chatEntry?.boardCount, 1);
    } finally {
      if (prevReg === undefined) delete process.env.AGY_DESIGN_REGISTRY_PATH;
      else process.env.AGY_DESIGN_REGISTRY_PATH = prevReg;
      if (prevScratch === undefined) delete process.env.AGY_DESIGN_SCRATCH_DIR;
      else process.env.AGY_DESIGN_SCRATCH_DIR = prevScratch;
    }
  });
});
