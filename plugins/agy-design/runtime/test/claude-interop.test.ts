import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  flattenAgyStartersForClaude,
  stampClaudeRoundTripHeader,
  transpileTweaksToClaudeEditMode,
} from '../src/export/claude-design.ts';
import { exportDesign } from '../src/export/index.ts';
import { createZipBuffer, parseZipBuffer } from '../src/export/zip.ts';
import {
  extractClaudeEditModeTweaks,
  extractClaudeRootTokens,
  importFromClaudeDesign,
  parseClaudeZipBuffer,
  parsePngDimensions,
  sanitizeClaudeHtmlForAgy,
} from '../src/import/claude-design.ts';
import {
  ensureDesignWorkspace,
  readComments,
  readManifest,
  readTweaks,
  setBoardStatus,
  upsertBoard,
} from '../src/storage/workspace.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Builds a minimal valid PNG header + IHDR chunk for dimension parsing & blob registration tests.
 */
function makeMinimalPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from('IHDR', 'ascii');
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Claude Design <-> AGY Design Bidirectional Interop', () => {
  it('T1: imports standalone HTML, <deck-stage>, and <iframe srcdoc> with 6-step zero-CDN sanitization', async () => {
    const ws = makeTempDir('agy-cl-t1-ws-');
    const srcDir = makeTempDir('agy-cl-t1-src-');

    const dirtyStandalone = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap" />
  <script src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <style>
    @import url("https://cdn.example.com/reset.css");
    body { font-family: "Inter", sans-serif; color: #141413; background: #ffffff; }
    h1 { font-family: "Newsreader", serif; }
    code { font-family: "JetBrains Mono", monospace; }
  </style>
</head>
<body>
  <template id="__bundler_thumbnail"><img src="data:image/png;base64,AAAA" /></template>
  <main data-ue-id="hero">
    <h1>Quarterly Architecture Brief</h1>
    <img src="https://images.example.com/banner.png" alt="Hero Banner" />
    <iframe srcdoc="&lt;section data-ue-id='inner-frame'&gt;&lt;p&gt;Unwrapped Srcdoc Body&lt;/p&gt;&lt;/section&gt;"></iframe>
  </main>
  <script>
    const sum = eval('1 + 1');
    void sum;
  </script>
  <script>
    const cached = localStorage.getItem('theme') || 'light';
    async function ask() { return window.claude.complete('summarize'); }
    void cached; void ask;
  </script>
</body>
</html>`;

    const san = sanitizeClaudeHtmlForAgy(dirtyStandalone);
    assert.doesNotMatch(san.html, /unpkg\.com|fonts\.googleapis\.com|cdn\.example\.com/i);
    assert.doesNotMatch(san.html, /__bundler_thumbnail/);
    assert.doesNotMatch(san.html, /\beval\s*\(/);
    assert.doesNotMatch(san.html, /<iframe\b[^>]*srcdoc=/i);
    assert.match(san.html, /Unwrapped Srcdoc Body/);
    assert.match(san.html, /SF Pro Text.*PingFang SC/i);
    assert.match(san.html, /Songti SC/i);
    assert.match(san.html, /SF Mono/i);
    assert.match(san.html, /__agMemStorage/);
    assert.match(san.html, /__agClaudeOfflineStub/);
    assert.match(san.html, /data:image\/svg\+xml/i);
    assert.equal(san.remotePlaceholdersInserted, 1);
    assert.ok(san.diagnostics.some((d) => d.code === 'IMPORT_STRIP_EVAL'));
    assert.ok(san.diagnostics.some((d) => d.code === 'IMPORT_SHIM_STORAGE'));
    assert.ok(san.diagnostics.some((d) => d.code === 'IMPORT_REMOTE_IMAGE_PLACEHOLDER'));
    assert.ok(san.diagnostics.some((d) => d.code === 'IMPORT_STUB_CLAUDE_COMPLETE'));

    // Multi-slide <deck-stage> import preserves 1920x1080 deck dimensions
    const deckHtml = `<!doctype html>
<html><body>
  <deck-stage>
    <section data-screen-label="01 Opening"><h1>Launch Overview</h1></section>
    <section data-screen-label="02 Metrics"><h2>99.9% Uptime</h2></section>
  </deck-stage>
</body></html>`;
    const deckFile = join(srcDir, 'deck.html');
    writeFileSync(deckFile, deckHtml, 'utf8');

    const report = await importFromClaudeDesign(ws, { sourcePath: deckFile });
    assert.equal(report.ok, true);
    assert.equal(report.detectedMode, 'html');
    assert.equal(report.boards.length, 2);
    assert.equal(report.boards[0]?.platform, 'deck');
    assert.equal(report.boards[0]?.w, 1920);
    assert.equal(report.boards[0]?.h, 1080);
    assert.ok(report.boards[1]!.x > report.boards[0]!.x, 'second slide should auto-layout to the right');
  });

  it('T2: mines :root CSS tokens, /*EDITMODE-BEGIN*/ tweaks (zero-eval), and sticky notes into CommentThread', async () => {
    const ws = makeTempDir('agy-cl-t2-ws-');
    const srcDir = makeTempDir('agy-cl-t2-src-');

    const html = `<!doctype html>
<html>
<head>
  <style>
    :root {
      --brand-accent: #2563EB;
      --surface-bg: #FAF9F5;
      --card-radius: 14px;
    }
  </style>
</head>
<body>
  <main data-artboard="home-overview" data-screen-label="01 Overview" style="width: 1280px; height: 800px;">
    <h1>Dashboard</h1>
    <aside class="dc-sticky" data-sticky="true">Confirm header spacing with product team</aside>
  </main>
  <script>
    const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
      "brandAccent": "#2563EB",
      "cardRadius": 14,
      "compactMode": false
    }/*EDITMODE-END*/;
  </script>
</body>
</html>`;

    const extractedTokens = extractClaudeRootTokens(html);
    assert.equal(extractedTokens.light['--brand-accent'], '#2563EB');
    assert.equal(extractedTokens.light['--card-radius'], '14px');
    assert.equal(extractedTokens.count, 3);

    const extractedTweaks = extractClaudeEditModeTweaks(html, extractedTokens.light);
    assert.equal(extractedTweaks.length, 3);
    assert.ok(extractedTweaks.some((c) => c.key === 'brandAccent' && c.type === 'color' && c.value === '#2563EB'));
    assert.ok(extractedTweaks.some((c) => c.key === 'cardRadius' && c.type === 'range' && c.value === 14));
    assert.ok(extractedTweaks.some((c) => c.key === 'compactMode' && c.type === 'boolean' && c.value === false));

    const htmlFile = join(srcDir, 'overview.html');
    writeFileSync(htmlFile, html, 'utf8');

    const report = await importFromClaudeDesign(ws, {
      sourcePath: htmlFile,
      extractTokens: true,
      extractTweaks: true,
      importStickyNotes: true,
    });
    assert.equal(report.ok, true);
    assert.ok(report.tokensExtracted >= 3);
    assert.ok(report.tweaksExtracted >= 3);
    assert.equal(report.commentsImported, 1);

    const tokensCss = readFileSync(join(ws, '.design', 'tokens.css'), 'utf8');
    assert.match(tokensCss, /#2563EB/i);
    const tweaks = readTweaks(ws);
    assert.ok(tweaks.controls.some((c) => c.key === 'brandAccent'));
    const comments = readComments(ws);
    const threads = Object.values(comments.threads);
    assert.equal(threads.length, 1);
    assert.match(threads[0]!.text, /Confirm header spacing/);
  });

  it('T3: imports pure-Node ZIP bundle (boards, tokens.css, SHA-256 asset dedup, DESIGN.md delimited merge)', async () => {
    const ws = makeTempDir('agy-cl-t3-ws-');
    const srcDir = makeTempDir('agy-cl-t3-src-');
    ensureDesignWorkspace(ws, { title: 'Existing Project' });
    writeFileSync(join(ws, '.design', 'DESIGN.md'), '# Existing Guide\n\nKeep this manual note intact.\n', 'utf8');

    const heroPng = makeMinimalPng(640, 360);
    const zipBuf = createZipBuffer([
      {
        name: 'design-system/tokens.css',
        data: ':root { --accent-primary: #1D4ED8; --surface-canvas: #F8FAFC; }\n',
      },
      {
        name: 'assets/hero.png',
        data: heroPng,
      },
      {
        name: 'HANDOFF.md',
        data: '# Claude Handoff Notes\n\nUse crisp 1px borders and tabular numerals.\n',
      },
      {
        name: 'boards/pricing.html',
        data: '<main data-screen-label="01 Pricing" style="width:1280px;height:800px;"><h1>Pricing Tiers</h1><img src="../assets/hero.png" alt="Hero" /></main>',
      },
    ]);
    const zipFile = join(srcDir, 'claude-handoff.zip');
    writeFileSync(zipFile, zipBuf);

    const r1 = await importFromClaudeDesign(ws, { sourcePath: zipFile });
    assert.equal(r1.ok, true);
    assert.equal(r1.detectedMode, 'bundle');
    assert.equal(r1.boards.length, 1);
    assert.ok(r1.tokensExtracted >= 2);
    assert.equal(r1.assetsIngested, 1);
    assert.equal(r1.assetsDeduplicated, 0);

    const mergedDesignMd = readFileSync(join(ws, '.design', 'DESIGN.md'), 'utf8');
    assert.match(mergedDesignMd, /Keep this manual note intact/);
    assert.match(mergedDesignMd, /tabular numerals/);

    // Second import deduplicates identical hero.png by SHA-256 without creating duplicate blobs
    const r2 = await importFromClaudeDesign(ws, { sourcePath: zipFile });
    assert.equal(r2.ok, true);
    assert.equal(r2.assetsDeduplicated, 1);
  });

  it('T4: enforces Zip-Slip ERR_ZIP_TRAVERSAL, entry limit ERR_ZIP_LIMIT, and zero-write dryRun', async () => {
    const ws = makeTempDir('agy-cl-t4-ws-');
    const srcDir = makeTempDir('agy-cl-t4-src-');

    // 1. Zip-Slip traversal guard (craft raw ZIP with '../evil_x.html' entry name)
    const safeZip = createZipBuffer([{ name: 'safe_file.html', data: '<h1>Escaped</h1>' }]);
    const evilZip = Buffer.from(safeZip);
    const needle = Buffer.from('safe_file.html', 'ascii');
    const replacement = Buffer.from('../evil_x.html', 'ascii');
    let idx = 0;
    while ((idx = evilZip.indexOf(needle, idx)) !== -1) {
      replacement.copy(evilZip, idx);
      idx += replacement.length;
    }
    assert.throws(
      () => parseClaudeZipBuffer(evilZip),
      (err: Error & { code?: string }) => err.code === 'ERR_ZIP_TRAVERSAL',
    );

    // 2. Entry count limit guard
    const manyZip = createZipBuffer([
      { name: 'a.html', data: '<p>A</p>' },
      { name: 'b.html', data: '<p>B</p>' },
      { name: 'c.html', data: '<p>C</p>' },
    ]);
    assert.throws(
      () => parseClaudeZipBuffer(manyZip, { maxEntries: 2 }),
      (err: Error & { code?: string }) => err.code === 'ERR_ZIP_LIMIT',
    );

    // 3. dryRun: true makes zero filesystem mutations inside workspace
    const htmlFile = join(srcDir, 'preview.html');
    writeFileSync(htmlFile, '<main><h1>Dry Run Only</h1></main>', 'utf8');
    const dryReport = await importFromClaudeDesign(ws, { sourcePath: htmlFile, dryRun: true });
    assert.equal(dryReport.ok, true);
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.boards.length, 1);
    assert.equal(existsSync(join(ws, '.design')), false, 'dryRun must not create .design/ on disk');
  });

  it('T5: imports @2x PNG screenshot as visual reference board (786x1704 -> 393x852, claude-import-ref)', async () => {
    const ws = makeTempDir('agy-cl-t5-ws-');
    const srcDir = makeTempDir('agy-cl-t5-src-');

    const retinaMobilePng = makeMinimalPng(786, 1704);
    assert.deepEqual(parsePngDimensions(retinaMobilePng), { w: 786, h: 1704 });

    const pngPath = join(srcDir, 'ios-checkout@2x.png');
    writeFileSync(pngPath, retinaMobilePng);

    const report = await importFromClaudeDesign(ws, { sourcePath: pngPath });
    assert.equal(report.ok, true);
    assert.equal(report.detectedMode, 'images');
    assert.equal(report.boards.length, 1);
    const board = report.boards[0]!;
    assert.equal(board.isVisualReference, true);
    assert.equal(board.w, 393);
    assert.equal(board.h, 852);
    assert.equal(board.platform, 'ios');
    assert.equal(report.assetsIngested, 1);

    const manifest = readManifest(ws);
    const stored = manifest.boards[board.boardId];
    assert.ok(stored?.tags?.includes('claude-import-ref'), 'reference board must carry claude-import-ref tag');
  });

  it('T6: auto-branches approved board on re-import instead of mutating or throwing ERR_BOARD_FROZEN', async () => {
    const ws = makeTempDir('agy-cl-t6-ws-');
    const srcDir = makeTempDir('agy-cl-t6-src-');

    const htmlPath = join(srcDir, 'wallet.html');
    writeFileSync(
      htmlPath,
      '<main data-artboard="wallet-home" style="width:393px;height:852px;"><h1 data-ue-id="h1">Wallet v1</h1></main>',
      'utf8',
    );

    const first = await importFromClaudeDesign(ws, { sourcePath: htmlPath });
    const origId = first.boards[0]!.boardId;
    await setBoardStatus(ws, origId, 'approved', { by: 'design-lead', note: 'Frozen for release' });
    const approvedHtmlBefore = readFileSync(join(ws, '.design', 'boards', `${origId}.html`), 'utf8');

    // Modify Claude HTML and re-import with preserveApproved: true (default)
    writeFileSync(
      htmlPath,
      '<main data-artboard="wallet-home" style="width:393px;height:852px;"><h1 data-ue-id="h1">Wallet v2 Updated</h1></main>',
      'utf8',
    );
    const second = await importFromClaudeDesign(ws, { sourcePath: htmlPath, preserveApproved: true });
    assert.equal(second.ok, true);
    assert.equal(second.boards[0]?.action, 'branched');
    assert.equal(second.boards[0]?.branchedFromId, origId);
    assert.match(second.boards[0]!.boardId, new RegExp(`^${origId}-claude-v\\d+$`));

    // Original approved board remains 100% untouched on disk
    const approvedHtmlAfter = readFileSync(join(ws, '.design', 'boards', `${origId}.html`), 'utf8');
    assert.equal(approvedHtmlAfter, approvedHtmlBefore);
    const branchHtml = readFileSync(join(ws, '.design', 'boards', `${second.boards[0]!.boardId}.html`), 'utf8');
    assert.match(branchHtml, /Wallet v2 Updated/);
  });

  it('T7: flattens <ag-ios-frame> and <ag-miniprogram-frame> to Light DOM and transpiles Tweaks to /*EDITMODE-BEGIN*/', () => {
    const iosSource = `<style>@layer board { .hero { color: #141413; } }</style>
<ag-ios-frame data-ue-id="ios-root" title="Home"><main data-ue-id="ios-body"><h1>Portfolio</h1></main></ag-ios-frame>`;
    const flatIos = flattenAgyStartersForClaude(iosSource, { label: 'Portfolio', screenIndex: 1, platform: 'ios' });
    assert.doesNotMatch(flatIos, /<ag-ios-frame/i);
    assert.doesNotMatch(flatIos, /@layer\s+board/);
    assert.match(flatIos, /data-screen-label="01 Portfolio"/);
    assert.match(flatIos, /data-ue-id="ios-body"/);

    const mpSource = `<ag-miniprogram-frame data-ue-id="mp-root" title="Shop"><section data-ue-id="mp-body">Catalog</section></ag-miniprogram-frame>`;
    const flatMp = flattenAgyStartersForClaude(mpSource, { label: 'Shop', screenIndex: 2, platform: 'miniprogram' });
    assert.doesNotMatch(flatMp, /<ag-miniprogram-frame/i);
    assert.match(flatMp, /data-screen-label="02 Shop"/);
    assert.match(flatMp, /87px/, 'flattened MiniProgram frame must render 87x32px top-right capsule');

    const snippet = transpileTweaksToClaudeEditMode({
      schemaVersion: 1,
      rev: 1,
      controls: [
        { key: 'accentColor', label: 'Accent', type: 'color', value: '#0071E3', cssVar: '--accent' },
        { key: 'cardRadius', label: 'Radius', type: 'number', value: 12, cssVar: '--radius', unit: 'px' },
      ],
    });
    const beginMatches = snippet.match(/\/\*EDITMODE-BEGIN\*\//g) ?? [];
    assert.equal(beginMatches.length, 1, 'must emit strictly ONE /*EDITMODE-BEGIN*/ block');
    const jsonMatch = snippet.match(/\/\*EDITMODE-BEGIN\*\/\s*([\s\S]*?)\s*\/\*EDITMODE-END\*\//);
    assert.ok(jsonMatch?.[1], 'EDITMODE block must contain valid JSON');
    const parsed = JSON.parse(jsonMatch[1]) as Record<string, unknown>;
    assert.equal(parsed.accentColor, '#0071E3');
    assert.equal(parsed.cardRadius, 12);

    const listenerIdx = snippet.indexOf("addEventListener('message'");
    const announceIdx = snippet.indexOf('__edit_mode_available');
    assert.ok(listenerIdx !== -1 && announceIdx !== -1 && listenerIdx < announceIdx, 'message listener MUST register before __edit_mode_available postMessage');

    const stamped = stampClaudeRoundTripHeader('<div class="root">Hi</div>', {
      boardId: 'home',
      syncId: 'agy_home_1234',
      rev: 3,
      sha256: 'abcdef0123456789',
    });
    assert.match(stamped, /<!--\s*agy-design:sync v=1 board=home uid=agy_home_1234 rev=3 sha256=abcdef0123456789\s*-->/);
    assert.match(stamped, /data-agy-sync-id="agy_home_1234"/);
  });

  it('T8: exports claude-bundle, claude-canvas-html, and claude-design-system (5 specimens) while preserving figma sync-map', async () => {
    const ws = makeTempDir('agy-cl-t8-ws-');
    ensureDesignWorkspace(ws, { title: 'Northwind Studio' });
    writeFileSync(
      join(ws, '.design', 'tokens.css'),
      ':root { --color-primary: #1D4ED8; --color-surface: #FFFFFF; --space-4: 16px; }\n',
      'utf8',
    );
    writeFileSync(
      join(ws, '.design', 'sync-map.json'),
      JSON.stringify({ schemaVersion: 1, figma: { fileKey: 'FIGMA_KEEP_ME', nodes: { home: '1:2' } } }, null, 2),
      'utf8',
    );
    upsertBoard(ws, {
      id: 'home',
      label: '01 Home',
      platform: 'web',
      w: 1280,
      h: 800,
      html: '<main data-ue-id="root"><h1 data-ue-id="h1">Northwind Console</h1><p data-ue-id="p1">Clean neutral dashboard.</p></main>',
    });

    // 1. claude-bundle (.zip + directory)
    const bundleRes = await exportDesign(ws, { format: 'claude-bundle' });
    assert.ok(existsSync(bundleRes.outputPath));
    const bundleEntries = parseZipBuffer(readFileSync(bundleRes.outputPath));
    const bundleNames = new Set(bundleEntries.map((e) => e.name));
    assert.ok(bundleNames.has('CLAUDE-IMPORT-PROMPT.md'));
    assert.ok(bundleNames.has('manifest.json'));
    assert.ok(bundleNames.has('boards/home.html'));
    assert.ok(bundleNames.has('design-system/tokens.css'));
    assert.ok(bundleNames.has('tweaks/tweaks.json'));

    // 2. claude-canvas-html (single-file multi-artboard canvas + EDITMODE)
    const canvasRes = await exportDesign(ws, { format: 'claude-canvas-html' });
    assert.ok(existsSync(canvasRes.outputPath));
    const canvasHtml = readFileSync(canvasRes.outputPath, 'utf8');
    assert.match(canvasHtml, /Northwind Console/);
    assert.match(canvasHtml, /\/\*EDITMODE-BEGIN\*\//);
    assert.match(canvasHtml, /data-agy-sync-id=/);
    assert.doesNotMatch(canvasHtml, /<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//i);

    // 3. claude-design-system (all 5 specimens)
    const dsRes = await exportDesign(ws, { format: 'claude-design-system' });
    assert.ok(existsSync(dsRes.outputPath));
    const dsEntries = parseZipBuffer(readFileSync(dsRes.outputPath));
    const dsNames = new Set(dsEntries.map((e) => e.name));
    for (const specimen of [
      'specimens/01-colors.html',
      'specimens/02-typography.html',
      'specimens/03-spacing.html',
      'specimens/04-components.html',
      'specimens/05-brand.html',
    ]) {
      assert.ok(dsNames.has(specimen), `Missing specimen ${specimen}`);
    }

    // sync-map.json preserves existing figma ledger alongside new claude ledger
    const syncMap = JSON.parse(readFileSync(join(ws, '.design', 'sync-map.json'), 'utf8')) as {
      figma?: { fileKey?: string };
      claude?: { boards?: Record<string, { syncId?: string }> };
    };
    assert.equal(syncMap.figma?.fileKey, 'FIGMA_KEEP_ME', 'existing figma sync-map entries must be preserved');
    assert.ok(syncMap.claude?.boards?.home?.syncId, 'claude sync-map ledger must record exported board');
  });

  it('T9: enforces mandatory Cloud Privacy Gate (blocks by default with ERR_PRIVACY_BLOCKED, redacts cleanly in redact mode)', async () => {
    const ws = makeTempDir('agy-cl-t9-ws-');
    ensureDesignWorkspace(ws, { title: 'Privacy Gate Check' });

    const synthEmail = ['ops.admin', 'private-corp.io'].join('@');
    const synthPath = ['/', 'Users', '/', 'dev_account/secret-project'].join('');
    upsertBoard(ws, {
      id: 'leaky-board',
      label: '01 Leaky',
      platform: 'web',
      html: `<main data-ue-id="root"><p>Owner: ${synthEmail} at ${synthPath}</p></main>`,
    });

    // Default privacyMode for claude-bundle MUST block cloud upload
    await assert.rejects(
      () => exportDesign(ws, { format: 'claude-bundle' }),
      (err: Error & { code?: string }) => err.code === 'ERR_PRIVACY_BLOCKED' || /ERR_PRIVACY_BLOCKED/.test(err.message),
    );

    // Explicit privacyMode: 'redact' succeeds and removes both leaked tokens from the bundle
    const redactedRes = await exportDesign(ws, { format: 'claude-bundle', privacyMode: 'redact' });
    assert.ok(existsSync(redactedRes.outputPath));
    const entries = parseZipBuffer(readFileSync(redactedRes.outputPath));
    const exportedBoard = entries.find((e) => e.name === 'boards/leaky-board.html')?.data.toString('utf8') ?? '';
    assert.equal(exportedBoard.includes(synthEmail), false, 'redacted export must strip email');
    assert.equal(exportedBoard.includes(synthPath), false, 'redacted export must strip local home path');
  });

  it('T10: completes full AGY -> Claude Export -> Modify HTML -> importFromClaudeDesign -> AGY round-trip (draft updates in place, approved auto-branches)', async () => {
    const ws = makeTempDir('agy-cl-t10-ws-');
    const modDir = makeTempDir('agy-cl-t10-mod-');
    ensureDesignWorkspace(ws, { title: 'Round Trip App' });

    upsertBoard(ws, {
      id: 'checkout',
      label: '01 Checkout',
      platform: 'web',
      w: 1280,
      h: 800,
      html: '<main data-ue-id="root"><h1 data-ue-id="title">Checkout Original</h1></main>',
    });

    // Export to Claude single-file canvas HTML
    const exported = await exportDesign(ws, { format: 'claude-canvas-html', boardIds: ['checkout'] });
    const exportedHtml = readFileSync(exported.outputPath, 'utf8');
    assert.match(exportedHtml, /data-agy-sync-id=/);

    // Simulate designer editing text in Claude Design and re-importing back while board is still draft
    const editedDraftPath = join(modDir, 'claude-edited-draft.html');
    writeFileSync(
      editedDraftPath,
      exportedHtml.replace('Checkout Original', 'Checkout Edited In Claude'),
      'utf8',
    );

    const draftImport = await importFromClaudeDesign(ws, {
      sourcePath: editedDraftPath,
      overwriteModifiedDrafts: true,
    });
    assert.equal(draftImport.ok, true);
    assert.equal(draftImport.boards.length, 1);
    assert.equal(draftImport.boards[0]?.boardId, 'checkout', 'round-trip must match original boardId via sync-id without creating duplicates');
    assert.equal(draftImport.boards[0]?.action, 'updated');
    assert.equal(Object.keys(readManifest(ws).boards).length, 1);
    assert.match(readFileSync(join(ws, '.design', 'boards', 'checkout.html'), 'utf8'), /Checkout Edited In Claude/);

    // Now freeze checkout as approved, simulate another Claude edit, and verify clean auto-branch
    await setBoardStatus(ws, 'checkout', 'approved', { by: 'lead' });
    const editedApprovedPath = join(modDir, 'claude-edited-v2.html');
    writeFileSync(
      editedApprovedPath,
      exportedHtml.replace('Checkout Original', 'Checkout Claude Iteration 2'),
      'utf8',
    );

    const branchImport = await importFromClaudeDesign(ws, { sourcePath: editedApprovedPath });
    assert.equal(branchImport.ok, true);
    assert.equal(branchImport.boards[0]?.action, 'branched');
    assert.equal(branchImport.boards[0]?.branchedFromId, 'checkout');
    assert.match(readFileSync(join(ws, '.design', 'boards', 'checkout.html'), 'utf8'), /Checkout Edited In Claude/);
    assert.match(
      readFileSync(join(ws, '.design', 'boards', `${branchImport.boards[0]!.boardId}.html`), 'utf8'),
      /Checkout Claude Iteration 2/,
    );
  });
});
