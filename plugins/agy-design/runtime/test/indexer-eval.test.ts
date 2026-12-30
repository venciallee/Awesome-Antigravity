import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  buildContactSheetHtml,
  buildDomAuditScript,
  buildDynamicTypeClampCheckScript,
  computeMergedBoardBadgeCounts,
} from '../src/eval/cdp-probes.ts';
import {
  apcaContrastLc,
  compositeOver,
  evaluateContrast,
  parseCssColor,
  wcagContrastRatio,
} from '../src/eval/contrast.ts';
import { runDesignProbe } from '../src/eval/index.ts';
import { runStaticProbesForBoard } from '../src/eval/static-probes.ts';
import {
  checkDesignDrift,
  computeFiveVectorDrift,
  indexDesignSystem,
  linkBoardToCode,
  scanCodeDesignRefs,
} from '../src/indexer/index.ts';
import { scanWorkspaceDesignSystem } from '../src/indexer/scanners.ts';
import { initUeSpecFromTemplate } from '../src/spec-template/index.ts';
import type { BoardEntry, CanvasManifest, PackRule } from '../src/types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..', '..');

function makeTempWorkspace(): string {
  return mkdtempSync(join(tmpdir(), 'agy-eval-test-'));
}

describe('6-Stack Design System Indexer & 3-Way Drift Sync', () => {
  it('scans Tailwind v4/v3, CSS/SCSS/Less, SwiftUI/xcassets, Compose/XML, Flutter, and MiniProgram zero-eval', async () => {
    const ws = makeTempWorkspace();
    try {
      // 1. Tailwind v3 config (parsed with zero eval!)
      writeFileSync(
        join(ws, 'tailwind.config.ts'),
        `export default {
          theme: {
            extend: {
              colors: { brand: { DEFAULT: '#d97757', dark: '#141413' } },
              borderRadius: { card: '16px' },
            },
          },
        };`,
      );
      // 1b. Tailwind v4 @theme + CSS/SCSS vars
      mkdirSync(join(ws, 'src', 'styles'), { recursive: true });
      writeFileSync(
        join(ws, 'src', 'styles', 'app.css'),
        `@import "tailwindcss";
        @theme { --color-paper: #faf9f5; --spacing-gutter: 16px; }
        :root { --surface-base: #ffffff; }
        [data-surface-mode="dark"] { --surface-base: #000000; }`,
      );
      writeFileSync(join(ws, 'src', 'styles', 'legacy.scss'), `$accent-warm: #c96442 !default;`);

      // 2. React TSX component
      writeFileSync(
        join(ws, 'src', 'PrimaryButton.tsx'),
        `export function PrimaryButton({ label, onClick, disabled }) { return null; }`,
      );

      // 3. SwiftUI + .xcassets
      mkdirSync(join(ws, 'ios', 'Assets.xcassets', 'Accent.colorset'), { recursive: true });
      writeFileSync(
        join(ws, 'ios', 'Theme.swift'),
        `import SwiftUI
        struct CheckoutCard: View {
          let title: String
          @State var expanded: Bool = false
          static let tint = Color(hex: "#007AFF")
          static let headline = Font.custom("SF Pro Display", size: 22)
          var body: some View { EmptyView() }
        }`,
      );
      writeFileSync(
        join(ws, 'ios', 'Assets.xcassets', 'Accent.colorset', 'Contents.json'),
        JSON.stringify({
          colors: [
            { color: { components: { red: '0.0', green: '0.478', blue: '1.0' } } },
            {
              appearances: [{ appearance: 'luminosity', value: 'dark' }],
              color: { components: { red: '0.039', green: '0.518', blue: '1.0' } },
            },
          ],
        }),
      );

      // 4. Android Compose + colors.xml
      mkdirSync(join(ws, 'android', 'res', 'values'), { recursive: true });
      writeFileSync(
        join(ws, 'android', 'Theme.kt'),
        `package com.example.ui
        val SeedPrimary = Color(0xFF6750A4)
        val CardRadius = 16.dp
        @Composable fun TicketRow(title: String, price: String) {}`,
      );
      writeFileSync(
        join(ws, 'android', 'res', 'values', 'colors.xml'),
        `<resources><color name="surface_tint">#FF6750A4</color></resources>`,
      );

      // 5. Flutter / Dart
      mkdirSync(join(ws, 'flutter', 'lib'), { recursive: true });
      writeFileSync(
        join(ws, 'flutter', 'lib', 'theme.dart'),
        `import 'package:flutter/material.dart';
        class AppColors { static const Color ocean = Color(0xFF0A84FF); }
        class ProfileCard extends StatelessWidget { final String name; }`,
      );

      // 6. MiniProgram WXSS
      mkdirSync(join(ws, 'miniprogram'), { recursive: true });
      writeFileSync(
        join(ws, 'miniprogram', 'app.wxss'),
        `page { --mp-brand: #07c160; --mp-pad: 32rpx; }`,
      );

      const scan = scanWorkspaceDesignSystem(ws);
      assert.deepEqual(scan.stacksDetected, [
        'compose',
        'css-vars',
        'flutter',
        'miniprogram',
        'swiftui',
        'tailwind',
      ]);
      assert.ok(scan.tokens.some((t) => t.value === '#d97757' && t.stack === 'tailwind'));
      assert.ok(scan.tokens.some((t) => t.cssVar === '--color-paper' && t.value === '#faf9f5'));
      assert.ok(scan.tokens.some((t) => t.cssVar === '--mp-pad' && t.value === '16px'));
      assert.ok(scan.tokens.some((t) => t.cssVar === '--rpx' && t.stack === 'miniprogram'));
      assert.ok(scan.components.some((c) => c.name === 'PrimaryButton'));
      assert.ok(scan.components.some((c) => c.name === 'CheckoutCard' && c.stack === 'swiftui'));
      assert.ok(scan.components.some((c) => c.name === 'TicketRow' && c.stack === 'compose'));
      assert.ok(scan.components.some((c) => c.name === 'ProfileCard' && c.stack === 'flutter'));

      // Run full indexDesignSystem()
      const idx = await indexDesignSystem(ws);
      assert.ok(existsSync(idx.tokensPath));
      assert.ok(existsSync(idx.tokensCssPath));
      assert.ok(existsSync(idx.designMdPath));
      assert.ok(idx.tokenCount >= 10);
      assert.ok(idx.componentCount >= 4);

      const tokensCss = readFileSync(idx.tokensCssPath, 'utf8');
      assert.match(tokensCss, /@layer tokens/);
      const designMd = readFileSync(idx.designMdPath, 'utf8');
      assert.ok(designMd.length <= 9600, 'DESIGN.md must remain compact (<=2500 tokens)');

      // Clean drift check immediately after index
      const cleanDrift = await checkDesignDrift(ws);
      assert.equal(cleanDrift.hasDrift, false);
      assert.equal(cleanDrift.changedTokens, 0);

      // Mutate source file & add a board -> verify 3-way drift detection (non-destructive)
      const beforeSrc = readFileSync(join(ws, 'src', 'styles', 'app.css'), 'utf8');
      const mutatedSrc = beforeSrc.replace('#faf9f5', '#f5f2ea');
      writeFileSync(join(ws, 'src', 'styles', 'app.css'), mutatedSrc);
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });
      writeFileSync(join(ws, '.design', 'boards', 'home.html'), '<main data-ue-id="m1">Hi</main>');

      const afterDrift = await checkDesignDrift(ws);
      assert.equal(afterDrift.hasDrift, true);
      assert.ok(afterDrift.changedTokens >= 1);
      assert.equal(afterDrift.changedBoards, 1);
      assert.ok(existsSync(afterDrift.driftReportPath));
      // Source file untouched by checkDesignDrift
      assert.equal(readFileSync(join(ws, 'src', 'styles', 'app.css'), 'utf8'), mutatedSrc);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('tracks all 5 Design<->Code<->Ticket drift vectors, linkBoardToCode (v1 & v2 sidecar), and @design-ref comments', async () => {
    const ws = makeTempWorkspace();
    try {
      mkdirSync(join(ws, 'src', 'screens'), { recursive: true });
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });

      // Base tokens + index baseline
      writeFileSync(join(ws, 'src', 'tokens.css'), `:root { --brand-primary: #d97757; }\n`);
      await indexDesignSystem(ws);

      // Initial ue-spec.json + Format v2 project.json + sidecar meta + board HTML
      writeFileSync(
        join(ws, '.design', 'ue-spec.json'),
        JSON.stringify({ schemaVersion: 1, spacing: { baseUnitPx: 4, scalePx: [4, 8, 16] } }),
      );
      writeFileSync(join(ws, '.design', 'project.json'), JSON.stringify({ schemaVersion: 2, activePacks: [] }));
      writeFileSync(
        join(ws, '.design', 'boards', 'checkout.html'),
        `<main data-ue-id="checkout-root"><button data-ue-id="cta-pay">Pay Now</button></main>`,
      );
      writeFileSync(
        join(ws, '.design', 'boards', 'checkout.meta.json'),
        JSON.stringify({ schemaVersion: 2, id: 'checkout', file: 'boards/checkout.html', platform: 'ios' }),
      );

      // Source files with passive @design-ref comments across comment styles
      writeFileSync(
        join(ws, 'src', 'screens', 'CheckoutScreen.tsx'),
        `// @design-ref board=checkout ue=cta-pay\nexport function CheckoutScreen() { return 'v1'; }\n`,
      );
      writeFileSync(
        join(ws, 'src', 'screens', 'GhostScreen.py'),
        `# @design-ref board=deleted-board ue=hero\ndef render(): pass\n`,
      );
      writeFileSync(
        join(ws, 'src', 'screens', 'LegacyView.swift'),
        `/* @design-ref board=checkout */\nstruct LegacyView {}\n`,
      );

      // Scan passive @design-ref comments
      const passive = await scanCodeDesignRefs(ws);
      assert.equal(passive.length, 3);
      assert.ok(passive.some((r) => r.boardId === 'checkout' && r.ueId === 'cta-pay' && r.path.endsWith('CheckoutScreen.tsx')));
      assert.ok(passive.some((r) => r.boardId === 'deleted-board' && r.path.endsWith('GhostScreen.py')));

      // Link board -> code + ticket in v2 sidecar
      const linkRes = await linkBoardToCode(ws, {
        boardId: 'checkout',
        path: 'src/screens/CheckoutScreen.tsx',
        symbol: 'CheckoutScreen',
        platform: 'web',
        ticketRef: 'PROJ-42',
      });
      assert.equal(linkRes.codeRefsCount, 1);
      assert.ok(linkRes.metaPath.endsWith('checkout.meta.json'));

      // Also link a nonexistent file to trigger BROKEN_REF on codeRef path
      await linkBoardToCode(ws, {
        boardId: 'checkout',
        path: 'src/screens/RemovedComponent.tsx',
        symbol: 'RemovedComponent',
      });

      // Now trigger all 5 drift vectors:
      // 1. TOKEN_DRIFT: modify src/tokens.css
      writeFileSync(join(ws, 'src', 'tokens.css'), `:root { --brand-primary: #b85d3e; }\n`);
      // 2. SPEC_STALE: modify .design/ue-spec.json
      writeFileSync(
        join(ws, '.design', 'ue-spec.json'),
        JSON.stringify({ schemaVersion: 1, spacing: { baseUnitPx: 8, scalePx: [8, 16, 24] } }),
      );
      // 3. CODE_DRIFT: modify linked CheckoutScreen.tsx
      writeFileSync(
        join(ws, 'src', 'screens', 'CheckoutScreen.tsx'),
        `// @design-ref board=checkout ue=cta-pay\nexport function CheckoutScreen() { return 'v2-changed'; }\n`,
      );
      // 4. DESIGN_AHEAD: modify checkout.html after link
      writeFileSync(
        join(ws, '.design', 'boards', 'checkout.html'),
        `<main data-ue-id="checkout-root"><button data-ue-id="cta-pay">Confirm & Pay</button></main>`,
      );
      // 5. BROKEN_REF: RemovedComponent.tsx (missing) + GhostScreen.py (@design-ref deleted-board)

      const fiveVec = await computeFiveVectorDrift(ws, { tokenDriftCount: 1 });
      assert.equal(fiveVec.hasDrift, true);
      assert.equal(fiveVec.counts.TOKEN_DRIFT, 1);
      assert.equal(fiveVec.counts.SPEC_STALE, 1);
      assert.equal(fiveVec.counts.CODE_DRIFT, 1);
      assert.equal(fiveVec.counts.DESIGN_AHEAD, 1);
      assert.ok(fiveVec.counts.BROKEN_REF >= 2, 'must catch missing codeRef file and unknown @design-ref board');

      // Upgraded checkDesignDrift() incorporates 5-vector report into DESIGN-SYNC.md
      const drift = await checkDesignDrift(ws);
      assert.equal(drift.hasDrift, true);
      const syncMd = readFileSync(drift.driftReportPath, 'utf8');
      assert.match(syncMd, /5-Vector Design/);
      assert.match(syncMd, /TOKEN_DRIFT=1/);
      assert.match(syncMd, /SPEC_STALE=1/);
      assert.match(syncMd, /CODE_DRIFT=1/);
      assert.match(syncMd, /DESIGN_AHEAD=1/);
      assert.match(syncMd, /BROKEN_REF=2/);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe('WCAG 2.2 + APCA Contrast Engine', () => {
  it('computes exact WCAG 2.2 ratios, alpha compositing, and APCA Lc polarity', () => {
    const black = parseCssColor('#000000');
    const white = parseCssColor('#ffffff');
    assert.ok(black && white);
    assert.equal(Math.round(wcagContrastRatio(black, white) * 100) / 100, 21);

    const boW = evaluateContrast(black, white);
    assert.equal(boW.passesAA, true);
    assert.equal(boW.passesAAA, true);
    assert.ok(boW.apcaLc > 100, `Expected BoW APCA Lc > 100, got ${boW.apcaLc}`);

    const woB = evaluateContrast(white, black);
    assert.ok(woB.apcaLc < -100, `Expected WoB APCA Lc < -100, got ${woB.apcaLc}`);

    // Low contrast gray-on-white fails AA
    const lowGray = parseCssColor('rgb(160, 160, 160)');
    assert.ok(lowGray);
    const failRes = evaluateContrast(lowGray, white);
    assert.equal(failRes.passesAA, false);
    assert.equal(failRes.passesApcaBody, false);

    // Alpha compositing 50% black over white = rgb(128,128,128)
    const semi = parseCssColor('rgba(0, 0, 0, 0.5)');
    assert.ok(semi);
    const comp = compositeOver(semi, white);
    assert.equal(comp.r, 128);
    assert.equal(comp.a, 1);

    // Identical colors yield 0 Lc
    assert.equal(apcaContrastLc(white, white), 0);
  });
});

describe('Static Probes, Anti-Slop, Pack Rules, and Graceful Degraded Design Probe', () => {
  it('catches CSP external URLs, anti-slop tropes, canonical 1280x720 deck floor, and Pack rules.json', () => {
    const deckBoard: BoardEntry = {
      id: 'deck-01',
      label: '01 Pitch',
      file: 'boards/deck-01.html',
      platform: 'deck',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 720,
      contentHash: 'abc',
    };

    const badHtml = `
      <style>
        .hero { background: linear-gradient(135deg, #6366f1, #a855f7); border-radius: 12px; border-left: 4px solid #6366f1; font-family: Inter, sans-serif; }
        .card { background: linear-gradient(90deg, #8b5cf6, #ec4899); }
        .footnote { font-size: 11px; color: #333333; padding: 13px; margin: 7px; }
      </style>
      <script src="https://cdn.example.com/app.js"></script>
      <section data-ue-id="dup">🚀 🔥 ✨ Lorem ipsum dolor sit amet</section>
      <button data-ue-id="dup">Click here</button>
    `;

    const packRules: PackRule[] = [
      {
        id: 'TEST-NO-CLICK-HERE',
        severity: 'P1',
        message: 'Avoid generic Click here CTA.',
        check: { type: 'static-html-forbid-regex', pattern: '>\\s*Click here\\s*<', flags: 'i' },
      },
    ];

    const res = runStaticProbesForBoard({
      board: deckBoard,
      html: badHtml,
      tokenValues: new Set(['#faf9f5', '#141413']),
      activeRules: packRules,
    });

    const ids = new Set(res.findings.map((f) => f.id));
    assert.ok(ids.has('L1-CSP-EXT'), 'must flag external CDN script');
    assert.ok(ids.has('L0-UEID-DUP'), 'must flag duplicate data-ue-id');
    assert.ok(ids.has('SLOP-GRADIENT-CARD'), 'must flag purple gradient slop');
    assert.ok(ids.has('SLOP-LEFT-ACCENT'), 'must flag left accent card trope');
    assert.ok(ids.has('SLOP-EMOJI'), 'must flag emoji overload');
    assert.ok(ids.has('SLOP-LOREM'), 'must flag lorem ipsum');
    assert.ok(ids.has('L1-DECK-TYPE-MIN'), 'must flag 11px < 14px deck caption floor');
    assert.ok(ids.has('TEST-NO-CLICK-HERE'), 'must execute declarative Pack static rule');
    assert.ok(res.metrics.slopFlags >= 4);
  });

  it('runs runDesignProbe end-to-end with graceful static-only fallback when Chromium is disabled', async () => {
    const ws = makeTempWorkspace();
    const prevChrome = process.env['AGY_CHROME_PATH'];
    process.env['AGY_CHROME_PATH'] = '';
    try {
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });
      const manifest: CanvasManifest = {
        schemaVersion: 1,
        projectId: 'test-proj',
        title: 'Test Project',
        rev: 1,
        tokensHash: '',
        tweaksHash: '',
        activePacks: ['apple-ios-base'],
        defaultCamera: { tx: 0, ty: 0, z: 1 },
        sections: {},
        boards: {
          'ios-home': {
            id: 'ios-home',
            label: '01 Home',
            file: 'boards/ios-home.html',
            platform: 'ios',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 393,
            h: 852,
            contentHash: 'h1',
          },
        },
        edges: {},
      };
      writeFileSync(join(ws, '.design', 'canvas.json'), JSON.stringify(manifest, null, 2));
      writeFileSync(
        join(ws, '.design', 'boards', 'ios-home.html'),
        `<main data-ue-id="home-root"><button data-ue-id="btn-save">Save Changes</button></main>`,
      );

      const probe = await runDesignProbe(ws, {
        boardIds: ['ios-home'],
        layers: [1, 3],
        pluginRoot: PLUGIN_ROOT,
      });

      assert.equal(probe.passed, true);
      assert.equal(probe.p0Count, 0);
      assert.equal(probe.p1Count, 0);
      assert.ok(existsSync(probe.reportPath));
      assert.match(probe.summary, /static-only/);
    } finally {
      if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
      else process.env['AGY_CHROME_PATH'] = prevChrome;
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('enforces all 4 UE Spec compliance probes (SPEC-TYPE-SCALE, SPEC-SPACING-GRID, SPEC-COLOR-TOKEN, SPEC-MOTION-TOKEN) and skips 00-ue-spec-sheet', async () => {
    const ws = makeTempWorkspace();
    const prevChrome = process.env['AGY_CHROME_PATH'];
    process.env['AGY_CHROME_PATH'] = '';
    try {
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });
      const ueSpec = {
        schemaVersion: 1,
        typography: {
          scale: [
            { name: 'body', sizePx: 16 },
            { name: 'title', sizePx: 24 },
          ],
        },
        spacing: {
          baseUnitPx: 4,
          scalePx: [0, 4, 8, 12, 16, 24, 32],
        },
        motion: {
          durationsMs: { fast: 150, normal: 240, slow: 360 },
          easings: { standard: 'cubic-bezier(0.2, 0, 0, 1)', exit: 'cubic-bezier(0.4, 0, 1, 1)' },
        },
      };
      writeFileSync(join(ws, '.design', 'ue-spec.json'), JSON.stringify(ueSpec, null, 2));

      const manifest: CanvasManifest = {
        schemaVersion: 1,
        projectId: 'spec-proj',
        title: 'Spec Test',
        rev: 1,
        tokensHash: '',
        tweaksHash: '',
        activePacks: [],
        defaultCamera: { tx: 0, ty: 0, z: 1 },
        sections: {},
        boards: {
          '00-ue-spec-sheet': {
            id: '00-ue-spec-sheet',
            label: '00 UE Spec',
            file: 'boards/00-ue-spec-sheet.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 's0',
          },
          'bad-screen': {
            id: 'bad-screen',
            label: '01 Bad',
            file: 'boards/bad-screen.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 's1',
          },
          'good-screen': {
            id: 'good-screen',
            label: '02 Good',
            file: 'boards/good-screen.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 1320,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 's2',
          },
        },
        edges: {},
      };
      writeFileSync(join(ws, '.design', 'canvas.json'), JSON.stringify(manifest, null, 2));

      // Spec sheet itself has raw swatch hexes and off-grid demo values -> MUST be skipped by SPEC-* probes
      writeFileSync(
        join(ws, '.design', 'boards', '00-ue-spec-sheet.html'),
        `<style>.swatch { background: #123456; padding: 13px; font-size: 19px; transition: all 410ms cubic-bezier(0.1, 0.9, 0.2, 1); }</style>
         <main data-ue-id="spec-root"><div class="swatch">Spec</div></main>`,
      );

      // Non-compliant screen violating all 4 SPEC-* rules
      writeFileSync(
        join(ws, '.design', 'boards', 'bad-screen.html'),
        `<style>
          .card {
            font-size: 19px;
            padding: 13px;
            color: #223344;
            transition: transform 410ms cubic-bezier(0.1, 0.9, 0.2, 1);
          }
        </style>
        <main data-ue-id="bad-root"><section data-ue-id="bad-card" class="card">Violations</section></main>`,
      );

      // Fully token-bound compliant screen
      writeFileSync(
        join(ws, '.design', 'boards', 'good-screen.html'),
        `<style>
          .card {
            font-size: var(--text-body);
            padding: var(--space-4);
            margin: 16px;
            color: var(--color-text-primary);
            background: var(--color-bg-surface);
            transition: transform var(--dur-normal) var(--ease-standard);
          }
          .title { font-size: 24px; transition-duration: 150ms; transition-timing-function: cubic-bezier(0.2, 0, 0, 1); }
        </style>
        <main data-ue-id="good-root"><section data-ue-id="good-card" class="card"><h1 class="title">Compliant</h1></section></main>`,
      );

      const badProbe = await runDesignProbe(ws, { boardIds: ['bad-screen'], layers: [1], pluginRoot: PLUGIN_ROOT });
      const badIds = new Set(badProbe.findings.map((f) => f.id));
      assert.ok(badIds.has('SPEC-TYPE-SCALE'), 'must catch off-scale font-size 19px');
      assert.ok(badIds.has('SPEC-SPACING-GRID'), 'must catch off-grid padding 13px');
      assert.ok(badIds.has('SPEC-COLOR-TOKEN'), 'must catch raw hex #223344');
      assert.ok(badIds.has('SPEC-MOTION-TOKEN'), 'must catch off-spec 410ms & cubic-bezier');
      assert.equal(badProbe.passed, false);

      // Regression: semicolon-free inline style and final CSS declaration before '}' MUST be caught
      const noSemiRes = runStaticProbesForBoard({
        board: manifest.boards['bad-screen']!,
        html: `<style>.final { color: #998877 }</style><p data-ue-id="p1" style="font-size:19px">No semi</p>`,
        ueSpec,
      });
      const noSemiIds = new Set(noSemiRes.findings.map((f) => f.id));
      assert.ok(noSemiIds.has('SPEC-TYPE-SCALE'), 'must catch semicolon-free inline style="font-size:19px"');
      assert.ok(noSemiIds.has('SPEC-COLOR-TOKEN'), 'must catch semicolon-free final CSS rule before }');

      const goodProbe = await runDesignProbe(ws, {
        boardIds: ['00-ue-spec-sheet', 'good-screen'],
        layers: [1],
        pluginRoot: PLUGIN_ROOT,
      });
      const specFindingsOnGood = goodProbe.findings.filter((f) => f.id.startsWith('SPEC-'));
      assert.equal(specFindingsOnGood.length, 0, 'compliant board & 00-ue-spec-sheet must have zero SPEC-* findings');
      assert.equal(goodProbe.passed, true);
    } finally {
      if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
      else process.env['AGY_CHROME_PATH'] = prevChrome;
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('routes boards through compileBoard() (U5 invariant), ignores archive/ & explorations/ by default, and still catches raw CSP violations', async () => {
    const ws = makeTempWorkspace();
    const prevChrome = process.env['AGY_CHROME_PATH'];
    process.env['AGY_CHROME_PATH'] = '';
    try {
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });
      mkdirSync(join(ws, '.design', 'archive'), { recursive: true });
      mkdirSync(join(ws, '.design', 'explorations'), { recursive: true });
      mkdirSync(join(ws, '.design', 'components'), { recursive: true });

      writeFileSync(
        join(ws, '.design', 'components', 'shared-banner.html'),
        `<header data-ue-id="banner-root"><p>Lorem ipsum dolor sit amet</p></header>`,
      );

      const manifest: CanvasManifest = {
        schemaVersion: 1,
        projectId: 'u5-proj',
        title: 'U5 Compiled Probe Test',
        rev: 1,
        tokensHash: '',
        tweaksHash: '',
        activePacks: [],
        defaultCamera: { tx: 0, ty: 0, z: 1 },
        sections: {},
        boards: {
          'active-home': {
            id: 'active-home',
            label: '01 Home',
            file: 'boards/active-home.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 'u1',
          },
          'old-archived': {
            id: 'old-archived',
            label: 'Archived',
            file: 'archive/old-archived.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 'u2',
          },
          'exp-draft': {
            id: 'exp-draft',
            label: 'Exploration',
            file: 'explorations/exp-draft.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 'u3',
          },
        },
        edges: {},
      };
      writeFileSync(join(ws, '.design', 'canvas.json'), JSON.stringify(manifest, null, 2));

      // Active board references <ag-part> and has clean body
      writeFileSync(
        join(ws, '.design', 'boards', 'active-home.html'),
        `<main data-ue-id="home-main"><ag-part src="shared-banner" id="hdr"></ag-part><section data-ue-id="sec-1">Clean content</section></main>`,
      );
      // Archived & exploration boards intentionally have CSP violations -> MUST be skipped by default
      writeFileSync(
        join(ws, '.design', 'archive', 'old-archived.html'),
        `<script src="https://cdn.example.com/old.js"></script><main>Old</main>`,
      );
      writeFileSync(
        join(ws, '.design', 'explorations', 'exp-draft.html'),
        `<script src="https://cdn.example.com/exp.js"></script><main>Exp</main>`,
      );

      // Default probe excludes archive/ and explorations/
      const defaultProbe = await runDesignProbe(ws, { layers: [1], pluginRoot: PLUGIN_ROOT });
      assert.equal(
        defaultProbe.findings.some((f) => f.boardId === 'old-archived' || f.boardId === 'exp-draft'),
        false,
        'archive/ and explorations/ boards must be excluded unless explicitly requested',
      );
      // When compiler Stage 1.5 expands <ag-part>, SLOP-LOREM inside shared-banner.html is detected!
      if (existsSync(join(PLUGIN_ROOT, 'runtime', 'src', 'compiler', 'parts.ts'))) {
        assert.ok(
          defaultProbe.findings.some((f) => f.id === 'SLOP-LOREM' && f.boardId === 'active-home'),
          'must detect SLOP-LOREM inside expanded <ag-part> partial via compileBoard()',
        );
      }

      // Explicitly targeting old-archived catches raw external CDN script even after compileBoard() strips it
      const archivedProbe = await runDesignProbe(ws, {
        boardIds: ['old-archived'],
        layers: [1],
        pluginRoot: PLUGIN_ROOT,
      });
      assert.ok(
        archivedProbe.findings.some((f) => f.id === 'L1-CSP-EXT' && f.boardId === 'old-archived'),
        'must still flag raw-source L1-CSP-EXT when explicitly probing archived board',
      );
    } finally {
      if (prevChrome === undefined) delete process.env['AGY_CHROME_PATH'];
      else process.env['AGY_CHROME_PATH'] = prevChrome;
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('enforces all Layout, Hierarchy & CJK/Latin Typography guardrails, honors ue-spec overrides, skips false positives on 00-ue-spec-sheet, and validates CDP scripts + Pack rules.json', () => {
    const webBoard: BoardEntry = {
      id: 'saas-bento',
      label: '01 Bento',
      file: 'boards/saas-bento.html',
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
      contentHash: 'b1',
    };

    // Negative case: violates HIER-DENSE-01, HIER-NEST-01, TYPE-CJK-01, TYPE-CJK-02, HIER-SCALE-01, TYPE-CLAMP-01
    const badBoardHtml = `
      <style>
        .grid { display: grid; grid-auto-flow: dense; gap: 16px; }
        .outer-card { border: 1px solid #d1d5db; border-radius: 16px; background: #ffffff; padding: 16px; }
        .inner-card { border: 1px solid #d1d5db; border-radius: 12px; background: #f9fafb; padding: 12px; }
        .cjk-prose { font-family: "PingFang SC", -apple-system, sans-serif; line-height: 1.25; word-break: break-all; }
        .cjk-badge { font-size: 12px; font-weight: 700; }
        .clamp-bad { display: -webkit-box; -webkit-line-clamp: 2; height: 36px; overflow: hidden; }
        .s1 { font-size: 11px; font-family: Georgia, serif; }
        .s2 { font-size: 13px; font-family: Menlo, monospace; }
        .s3 { font-size: 15px; font-family: Helvetica, sans-serif; }
        .s4 { font-size: 17px; font-family: Palatino, serif; }
        .s5 { font-size: 21px; }
        .s6 { font-size: 27px; }
        .s7 { font-size: 39px; }
      </style>
      <main data-ue-id="m1" class="grid">
        <section data-ue-id="card-outer" class="outer-card">
          <div data-ue-id="card-inner" class="inner-card">
            <p class="cjk-prose clamp-bad">这是一段用于测试中文混排与行高、换行以及字重上限的示例文本内容，包含 English 混排词。</p>
            <span class="cjk-badge">标签</span>
          </div>
        </section>
      </main>
    `;

    const badRes = runStaticProbesForBoard({ board: webBoard, html: badBoardHtml });
    const badIds = new Set(badRes.findings.map((f) => f.id));
    assert.ok(badIds.has('HIER-DENSE-01'), 'must catch grid-auto-flow: dense');
    assert.ok(badIds.has('HIER-NEST-01'), 'must catch nested bordered cards');
    assert.ok(badIds.has('TYPE-CJK-01'), 'must catch CJK font listed before Latin font');
    assert.ok(badIds.has('TYPE-CJK-02'), 'must catch break-all, cramped CJK line-height, and heavy <=14px weight');
    assert.ok(badIds.has('HIER-SCALE-01'), 'must catch >6 font sizes and >3 font families');
    assert.ok(badIds.has('TYPE-CLAMP-01'), 'must catch -webkit-line-clamp with rigid height:');

    // Positive case: clean Latin-first CJK typography, flat 1-level grouped card, 4 type sizes, descender-safe clamp-2
    const cleanBoardHtml = `
      <style>
        .grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 20px; }
        .grouped-card { border: 1px solid var(--border-subtle); border-radius: 16px; background: var(--bg-surface); padding: 20px; }
        .row { border-bottom: 1px solid var(--border-subtle); padding: 12px 0; }
        .cjk-prose { font-family: -apple-system, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif; line-height: 1.72; word-break: normal; overflow-wrap: anywhere; font-size: 16px; }
        .cjk-meta { font-size: 13px; font-weight: 500; }
        .clamp-2 { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; line-height: 1.5; padding-bottom: 0.08em; }
        .h1 { font-size: 32px; }
        .h2 { font-size: 20px; }
      </style>
      <main data-ue-id="m1" class="grid">
        <section data-ue-id="card-1" class="grouped-card">
          <h1 class="h1">产品总览</h1>
          <div class="row" data-ue-id="row-1">
            <h2 class="h2">季度营收</h2>
            <p class="cjk-prose clamp-2">这是一段符合拉丁优先字体栈、舒适行高与无固定高度截断规范的中英混排内容，支持 1.35x 缩放。</p>
            <span class="cjk-meta">更新时间 · 刚刚</span>
          </div>
        </section>
      </main>
    `;

    const cleanRes = runStaticProbesForBoard({ board: webBoard, html: cleanBoardHtml });
    const guardFindings = cleanRes.findings.filter((f) => f.id.startsWith('HIER-') || f.id.startsWith('TYPE-'));
    assert.equal(guardFindings.length, 0, `Expected 0 HIER-/TYPE- findings on clean board, got: ${JSON.stringify(guardFindings)}`);

    // ue-spec.json threshold override check: lower maxDistinctFontSizes to 2 -> catches 4 sizes on cleanBoardHtml
    const strictRes = runStaticProbesForBoard({
      board: webBoard,
      html: cleanBoardHtml,
      ueSpec: {
        layoutAndTypographyGuardrails: {
          maxDistinctFontSizes: 2,
          forbidGridAutoFlowDense: true,
        },
      },
    });
    assert.ok(
      strictRes.findings.some((f) => f.id === 'HIER-SCALE-01'),
      'must honor ue-spec.json layoutAndTypographyGuardrails.maxDistinctFontSizes override',
    );

    // Zero false positives on 00-ue-spec-sheet.html (nested swatch/concentric demos + 11 type sizes)
    const specBoard: BoardEntry = {
      id: '00-ue-spec-sheet',
      label: '00 UE Spec Sheet',
      file: 'boards/00-ue-spec-sheet.html',
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 960,
      contentHash: 'sp0',
    };
    const specSheetHtml = `
      <style>
        .spec-section { border: 1px solid var(--border); border-radius: 16px; background: var(--surface); padding: 16px; }
        .swatch-card { border: 1px solid var(--border); border-radius: 12px; background: var(--canvas); }
        body { font-family: -apple-system, "SF Pro Text", "PingFang SC", sans-serif; }
        .t1 { font-size: 11px; } .t2 { font-size: 12px; } .t3 { font-size: 13px; }
        .t4 { font-size: 14px; } .t5 { font-size: 16px; } .t6 { font-size: 20px; } .t7 { font-size: 28px; }
      </style>
      <main data-ue-id="spec-root">
        <section data-ue-id="spec-sec" class="spec-section">
          <div data-ue-id="spec-swatch" class="swatch-card">Swatch</div>
        </section>
      </main>
    `;
    const specRes = runStaticProbesForBoard({ board: specBoard, html: specSheetHtml });
    const specHierFindings = specRes.findings.filter((f) => f.id.startsWith('HIER-') || f.id.startsWith('TYPE-'));
    assert.equal(specHierFindings.length, 0, '00-ue-spec-sheet.html must not trigger HIER-/TYPE- false positives');

    // Verify generated CDP scripts parse cleanly as valid JavaScript (no Chrome required in sandbox)
    const domAuditJs = buildDomAuditScript(webBoard, [], [], {
      layoutAndTypographyGuardrails: { maxBadgesPerCard: 2, maxNestedBorderedCards: 1 },
    });
    assert.doesNotThrow(() => new Function(`return ${domAuditJs};`), 'buildDomAuditScript must produce syntactically valid JS');
    const clampJs = buildDynamicTypeClampCheckScript(1280, 1.35);
    assert.doesNotThrow(() => new Function(`return ${clampJs};`), 'buildDynamicTypeClampCheckScript must produce syntactically valid JS');

    // Verify Pack rules.json files parse cleanly and include new layout/CJK rules
    const drbRules = JSON.parse(
      readFileSync(join(PLUGIN_ROOT, 'packs', 'aesthetics', 'dribbble-craft', 'rules.json'), 'utf8'),
    ) as { rules: Array<{ id: string }> };
    const webRules = JSON.parse(
      readFileSync(join(PLUGIN_ROOT, 'packs', 'web@wcag2.2', 'rules.json'), 'utf8'),
    ) as { rules: Array<{ id: string }> };
    assert.ok(drbRules.rules.some((r) => r.id === 'DRB-GRID-DENSE-01'));
    assert.ok(drbRules.rules.some((r) => r.id === 'DRB-CJK-STACK-01'));
    assert.ok(webRules.rules.some((r) => r.id === 'WEB-GRID-DENSE-01'));
    assert.ok(webRules.rules.some((r) => r.id === 'WEB-CJK-STACK-01'));
  });

  it('enforces TABLE-STICKY-01, TABLE-TABULAR-01, TABLE-ZEBRA-01 on operational tables, enforces variant-aware TABLE-OPEN-01 on editorial-open tables with 0 enterprise false positives, honors tableGuardrails overrides, and parses extended CDP script', () => {
    const webBoard: BoardEntry = {
      id: 'orders-table',
      label: '01 Orders',
      file: 'boards/orders-table.html',
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
      contentHash: 't1',
    };

    // 1. Bad saas-operational table: collapse + translucent sticky + missing tabular-nums + zebra + vertical cage
    const badSaasTableHtml = `
      <style>
        .bad-table { border-collapse: collapse; width: 100%; }
        .bad-table thead th { position: sticky; top: 0; background: rgba(255, 255, 255, 0.8); border-right: 1px solid #d1d5db; }
        .bad-table td { border-right: 1px solid #d1d5db; padding: 10px 12px; }
        .bad-table tbody tr:nth-child(even) { background: #f3f4f6; }
      </style>
      <main data-ue-id="orders-root">
        <table class="bad-table" data-ue-id="tbl-bad" data-table-variant="saas-operational">
          <thead><tr><th>Invoice</th><th>Amount</th></tr></thead>
          <tbody>
            <tr><td>INV-001</td><td>$1,240.00</td></tr>
            <tr><td>INV-002</td><td>$98.50</td></tr>
          </tbody>
        </table>
      </main>
    `;
    const badSaasRes = runStaticProbesForBoard({ board: webBoard, html: badSaasTableHtml });
    const badSaasIds = new Set(badSaasRes.findings.map((f) => f.id));
    assert.ok(badSaasIds.has('TABLE-STICKY-01'), 'must flag border-collapse: collapse + translucent sticky th');
    assert.ok(badSaasIds.has('TABLE-TABULAR-01'), 'must flag missing tabular-nums on numeric saas-operational table');
    assert.ok(badSaasIds.has('TABLE-ZEBRA-01'), 'must flag zebra striping combined with vertical cell borders');

    // 2. Clean saas-operational table: separate border-collapse, opaque sticky bg, tabular-nums, hairline horizontal rows only
    const cleanSaasTableHtml = `
      <style>
        .tbl-table { border-collapse: separate; border-spacing: 0; width: 100%; }
        .tbl-table thead th { position: sticky; top: 0; background: #f7f7f5; border-bottom: 1px solid #d1cfc5; }
        .tbl-table td { border-bottom: 1px solid #e4e1d7; padding: 10px 14px; }
        .col-num { text-align: right; font-variant-numeric: tabular-nums lining-nums; }
      </style>
      <main data-ue-id="orders-root">
        <table class="tbl-table" data-ue-id="tbl-good" data-table-variant="saas-operational">
          <thead><tr><th>Invoice</th><th class="col-num">Amount</th></tr></thead>
          <tbody>
            <tr><td>INV-001</td><td class="col-num">$1,240.00</td></tr>
          </tbody>
        </table>
      </main>
    `;
    const cleanSaasRes = runStaticProbesForBoard({ board: webBoard, html: cleanSaasTableHtml });
    const cleanSaasTableFindings = cleanSaasRes.findings.filter((f) => f.id.startsWith('TABLE-'));
    assert.equal(cleanSaasTableFindings.length, 0, `Expected 0 TABLE-* findings on clean saas table, got ${JSON.stringify(cleanSaasTableFindings)}`);

    // 3. Clean Claude-style editorial-open borderless table (contains numbers + no tabular-nums + no sticky -> 0 false positives!)
    const cleanOpenTableHtml = `
      <style>
        .ag-table-open { width: 100%; border-collapse: collapse; }
        .ag-table-open th { background: transparent; font-weight: 600; text-align: left; padding: 12px 16px 12px 0; border-bottom: 1px solid #e8e8e8; }
        .ag-table-open td { text-align: left; vertical-align: top; padding: 14px 16px 14px 0; border-bottom: 1px solid #efefef; }
        .ag-table-open tbody tr:last-child td { border-bottom: 0; }
      </style>
      <main data-ue-id="doc-root">
        <table class="ag-table-open" data-ue-id="tbl-open-clean" data-table-variant="editorial-open">
          <thead><tr><th>Metric</th><th>Current</th><th>Notes</th></tr></thead>
          <tbody>
            <tr><td>Latency P95</td><td>142.5 ms</td><td>Measured across regional edge nodes</td></tr>
            <tr><td>Availability</td><td>99.94%</td><td>Last 30 days rolling window</td></tr>
          </tbody>
        </table>
      </main>
    `;
    const cleanOpenRes = runStaticProbesForBoard({ board: webBoard, html: cleanOpenTableHtml });
    const cleanOpenFindings = cleanOpenRes.findings.filter((f) => f.id.startsWith('TABLE-') || f.id === 'HIER-TABLE-01');
    assert.equal(cleanOpenFindings.length, 0, `Clean editorial-open table must trigger 0 TABLE-* findings, got ${JSON.stringify(cleanOpenFindings)}`);

    // 4. Bad editorial-open table: solid header bg + vertical borders + wrapped in bordered card -> catches TABLE-OPEN-01
    const badOpenTableHtml = `
      <style>
        .table-card { border: 1px solid #d4d4d8; border-radius: 12px; padding: 12px; }
        table[data-table-variant="editorial-open"] th { background: #f4f4f5; border-right: 1px solid #e4e4e7; }
        table[data-table-variant="editorial-open"] td { border-right: 1px solid #e4e4e7; }
      </style>
      <main data-ue-id="doc-root">
        <div class="table-card" data-ue-id="bad-open-wrap">
          <table data-ue-id="tbl-open-bad" data-table-variant="editorial-open">
            <thead><tr><th>Step</th><th>Status</th></tr></thead>
            <tbody><tr><td>Audit</td><td>Ready</td></tr></tbody>
          </table>
        </div>
      </main>
    `;
    const badOpenRes = runStaticProbesForBoard({ board: webBoard, html: badOpenTableHtml });
    assert.ok(
      badOpenRes.findings.some((f) => f.id === 'TABLE-OPEN-01' && f.severity === 'P1'),
      'must catch TABLE-OPEN-01 when editorial-open table uses header bg, vertical borders, or bordered card wrapper',
    );

    // 5. ue-spec.json tableGuardrails override disables TABLE-TABULAR-01 when requireTabularNums: false
    const overrideRes = runStaticProbesForBoard({
      board: webBoard,
      html: badSaasTableHtml,
      ueSpec: { tableGuardrails: { requireTabularNums: false, forbidVerticalCageWithZebra: false } },
    });
    const overrideIds = new Set(overrideRes.findings.map((f) => f.id));
    assert.equal(overrideIds.has('TABLE-TABULAR-01'), false, 'must honor tableGuardrails.requireTabularNums: false');
    assert.equal(overrideIds.has('TABLE-ZEBRA-01'), false, 'must honor tableGuardrails.forbidVerticalCageWithZebra: false');
    assert.equal(overrideIds.has('TABLE-STICKY-01'), true, 'TABLE-STICKY-01 remains active by default');

    // 6. Extended buildDomAuditScript with tableGuardrails parses cleanly as JS via new Function
    const tableAuditJs = buildDomAuditScript(webBoard, [], [], {
      tableGuardrails: {
        headerMatchesCellAlignment: true,
        rightAlignNumericColumns: true,
        requireTabularNums: true,
        requireOpaqueStickySurfaces: true,
        maxMobileStickyColPct: 45,
        editorialOpenTableRules: { forbidHeaderBg: true, forbidVerticalBorders: true },
      },
    });
    assert.doesNotThrow(() => new Function(`return ${tableAuditJs};`), 'extended buildDomAuditScript must be valid JS');
  });

  it('composites translucent ancestor backgrounds back-to-front, exempts device/root shells from HIER-NEST-01, skips CDP on layers:[1], and merges static+CDP contact sheet badge counts', async () => {
    const webBoard: BoardEntry = {
      id: 'dogfood-board',
      label: '01 Dogfood',
      file: 'boards/dogfood-board.html',
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
      contentHash: 'df1',
    };

    // (a) Execute buildDomAuditScript() against a mock DOM to verify back-to-front ancestor alpha compositing
    const auditScript = buildDomAuditScript(webBoard, [], []);
    class MockElement {
      tagName: string;
      className: string;
      id = '';
      parentElement: MockElement | null = null;
      children: MockElement[] = [];
      attrs: Record<string, string>;
      styles: Record<string, string>;
      rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
      textContent: string;
      constructor(
        tagName: string,
        opts: {
          className?: string;
          attrs?: Record<string, string>;
          styles?: Record<string, string>;
          rect?: { left: number; top: number; width: number; height: number };
          textContent?: string;
        } = {},
      ) {
        this.tagName = tagName.toUpperCase();
        this.className = opts.className ?? '';
        this.attrs = opts.attrs ?? {};
        this.styles = {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          color: 'rgb(20, 20, 19)',
          fontSize: '14px',
          fontWeight: '500',
          overflowX: 'visible',
          overflowY: 'visible',
          borderTopWidth: '0px',
          borderLeftWidth: '0px',
          borderTopLeftRadius: '0px',
          ...(opts.styles ?? {}),
        };
        const r = opts.rect ?? { left: 20, top: 20, width: 120, height: 28 };
        this.rect = { ...r, right: r.left + r.width, bottom: r.top + r.height };
        this.textContent = opts.textContent ?? '';
      }
      appendChild(child: MockElement): MockElement {
        child.parentElement = this;
        this.children.push(child);
        return child;
      }
      getAttribute(k: string): string | null {
        return this.attrs[k] ?? null;
      }
      getBoundingClientRect() {
        return this.rect;
      }
      closest(_sel: string): MockElement | null {
        return null;
      }
      checkVisibility() {
        for (let node: MockElement | null = this; node; node = node.parentElement) {
          if (node.styles.display === 'none' || node.styles.visibility === 'hidden' || node.styles.opacity === '0') return false;
        }
        return true;
      }
      contains(other: MockElement): boolean {
        let cur: MockElement | null = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      }
      matches(_sel: string): boolean {
        return false;
      }
      querySelectorAll(_sel: string): MockElement[] {
        return [];
      }
      querySelector(_sel: string): MockElement | null {
        return null;
      }
    }

    const htmlEl = new MockElement('html', { styles: { backgroundColor: 'rgb(255, 255, 255)' }, rect: { left: 0, top: 0, width: 1280, height: 800 } });
    const bodyEl = htmlEl.appendChild(new MockElement('body', { styles: { backgroundColor: 'rgb(20, 20, 22)' }, rect: { left: 0, top: 0, width: 1280, height: 800 } }));
    const darkPill = bodyEl.appendChild(new MockElement('span', {
      attrs: { 'data-ue-id': 'dark-pill' },
      styles: { backgroundColor: 'rgba(34, 197, 94, 0.12)', color: 'rgb(134, 239, 172)', fontSize: '13px', fontWeight: '500' },
      rect: { left: 24, top: 24, width: 96, height: 24 },
      textContent: 'Healthy',
    }));
    const lightCard = bodyEl.appendChild(new MockElement('div', {
      className: 'white-panel',
      styles: { backgroundColor: 'rgb(255, 255, 255)' },
      rect: { left: 24, top: 100, width: 320, height: 120 },
    }));
    const paleText = lightCard.appendChild(new MockElement('p', {
      attrs: { 'data-ue-id': 'pale-text' },
      styles: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(163, 163, 163)', fontSize: '14px', fontWeight: '400' },
      rect: { left: 40, top: 120, width: 200, height: 22 },
      textContent: 'Low contrast copy',
    }));

    const textNodes = [
      { nodeValue: 'Healthy', parentElement: darkPill },
      { nodeValue: 'Low contrast copy', parentElement: paleText },
    ];
    let cursor = 0;
    const mockCtx = {
      Element: MockElement,
      NodeFilter: { SHOW_TEXT: 4 },
      getComputedStyle: (el: MockElement) => el.styles,
      document: {
        documentElement: Object.assign(htmlEl, { scrollWidth: 1280 }),
        body: Object.assign(bodyEl, { scrollWidth: 1280 }),
        fonts: [],
        querySelectorAll: () => [],
        querySelector: () => null,
        createTreeWalker: () => ({ nextNode: () => textNodes[cursor++] ?? null }),
        createRange: () => {
          let targetEl: MockElement | null = null;
          return {
            selectNodeContents: (n: { parentElement: MockElement }) => { targetEl = n.parentElement; },
            getClientRects: () => (targetEl ? [targetEl.rect] : []),
          };
        },
      },
    };
    const auditRes = runInNewContext(auditScript, mockCtx) as {
      textColorSamples: Array<{ ueId?: string; fg: string; bg: string; dynamicBg: boolean }>;
    };
    const darkSample = auditRes.textColorSamples.find((s) => s.ueId === 'dark-pill');
    const paleSample = auditRes.textColorSamples.find((s) => s.ueId === 'pale-text');
    assert.ok(darkSample && paleSample, 'both contrast samples must be collected');
    assert.equal(darkSample.bg, 'rgb(22, 41, 31)', 'translucent dark pill must composite over #141416');
    const darkContrast = evaluateContrast(parseCssColor(darkSample.fg)!, parseCssColor(darkSample.bg)!);
    assert.ok(darkContrast.wcagRatio > 10, `expected #86EFAC over composited dark pill > 10:1, got ${darkContrast.wcagRatio}`);
    const paleContrast = evaluateContrast(parseCssColor(paleSample.fg)!, parseCssColor(paleSample.bg)!);
    assert.ok(paleContrast.wcagRatio < 3.0, `expected #A3A3A3 on #FFFFFF < 3.0:1, got ${paleContrast.wcagRatio}`);

    // (b) Device/root shell exemption for HIER-NEST-01 (static + CDP) while genuine card-in-card still fails
    const deviceShellHtml = `
      <style>
        .ag-ios-frame { border: 1px solid #d4d4d8; border-radius: 36px; background: #f2f2f7; padding: 20px; }
        .kpi-card { border: 1px solid #e4e4e7; border-radius: 14px; background: #ffffff; padding: 16px; }
        .ag-web-shell { border: 1px solid #d4d4d8; border-radius: 16px; background: #ffffff; width: 100%; padding: 20px; }
      </style>
      <div class="ag-ios-frame" data-ue-id="phone-shell">
        <article class="kpi-card" data-ue-id="kpi-inside-phone">Balance $14,820</article>
      </div>
      <section class="ag-web-shell" data-ue-id="web-shell">
        <article class="kpi-card" data-ue-id="kpi-inside-shell">Revenue $48,920</article>
      </section>
    `;
    const shellRes = runStaticProbesForBoard({ board: webBoard, html: deviceShellHtml });
    assert.equal(
      shellRes.findings.some((f) => f.id === 'HIER-NEST-01'),
      false,
      'device frames (ag-ios-frame) and viewport shells (ag-web-shell) must not trigger HIER-NEST-01',
    );

    const trueNestedHtml = `
      <style>
        .outer-card { border: 1px solid #d4d4d8; border-radius: 16px; background: #ffffff; padding: 16px; }
        .inner-card { border: 1px solid #d4d4d8; border-radius: 12px; background: #fafafa; padding: 12px; }
      </style>
      <section class="outer-card" data-ue-id="outer-1">
        <article class="inner-card" data-ue-id="inner-1">Nested border soup</article>
      </section>
    `;
    const nestedRes = runStaticProbesForBoard({ board: webBoard, html: trueNestedHtml });
    assert.ok(
      nestedRes.findings.some((f) => f.id === 'HIER-NEST-01' && f.severity === 'P0'),
      'genuine card-in-card nesting must still fail HIER-NEST-01 P0',
    );

    // (c) layers: [1] skips CDP cleanly without launching Chrome (fast < 200ms, degradedReason: null)
    const ws = makeTempWorkspace();
    try {
      mkdirSync(join(ws, '.design', 'boards'), { recursive: true });
      const manifest: CanvasManifest = {
        schemaVersion: 1,
        projectId: 'layers1-proj',
        title: 'Layers 1 Static Only',
        rev: 1,
        tokensHash: '',
        tweaksHash: '',
        activePacks: [],
        defaultCamera: { tx: 0, ty: 0, z: 1 },
        sections: {},
        boards: {
          'clean-b': {
            id: 'clean-b',
            label: 'Clean Board',
            file: 'boards/clean-b.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
            contentHash: 'c1',
          },
        },
        edges: {},
      };
      writeFileSync(join(ws, '.design', 'canvas.json'), JSON.stringify(manifest, null, 2));
      writeFileSync(
        join(ws, '.design', 'boards', 'clean-b.html'),
        `<main data-ue-id="m1"><h1 data-ue-id="h1">Fast static check</h1></main>`,
      );
      const t0 = Date.now();
      const probeRes = await runDesignProbe(ws, { layers: [1], pluginRoot: PLUGIN_ROOT });
      const elapsed = Date.now() - t0;
      const latest = JSON.parse(readFileSync(join(ws, '.design', '.eval', 'latest.json'), 'utf8')) as {
        engine: { chromiumAvailable: boolean; degradedReason: string | null; durationMs: number };
        summary: string;
      };
      assert.equal(probeRes.passed, true);
      assert.equal(latest.engine.chromiumAvailable, false);
      assert.equal(latest.engine.degradedReason, null, 'explicit layers:[1] must not report degradedReason');
      assert.equal(latest.engine.durationMs, 0);
      assert.match(latest.summary, /\[static-only\]/);
      assert.ok(elapsed < 1000, `layers:[1] must skip Chrome launch and complete quickly (took ${elapsed}ms)`);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }

    // (d) Unified contact sheet badge counts merge static + CDP findings with exact deduplication
    const staticBoardFindings = [
      { id: 'HIER-NEST-01', severity: 'P0' as const, boardId: 'b1', ueId: 'c1', message: 'nested', layer: 0 as const },
      { id: 'TYPE-CJK-01', severity: 'P1' as const, boardId: 'b1', message: 'cjk', layer: 0 as const },
    ];
    const cdpBoardFindings = [
      // Duplicate of static HIER-NEST-01 on same ueId -> must count once, not twice
      { id: 'HIER-NEST-01', severity: 'P0' as const, boardId: 'b1', ueId: 'c1', message: 'nested', layer: 1 as const },
      { id: 'L1-CON-WCAG', severity: 'P0' as const, boardId: 'b1', ueId: 't1', message: 'contrast', layer: 1 as const },
    ];
    const counts = computeMergedBoardBadgeCounts(staticBoardFindings, cdpBoardFindings);
    assert.deepEqual(counts, { p0: 2, p1: 1, p2: 0 });
    const sheetHtml = buildContactSheetHtml([
      { boardId: 'b1', label: 'Board 1', imageBase64: '', p0: counts.p0, p1: counts.p1 },
    ]);
    assert.ok(sheetHtml.includes('P0:2 P1:1'), 'contact sheet tile badge must reflect merged static+CDP counts');
  });
});

describe('Offline Hill-Climbing Eval Harness & Bradley-Terry Elo Math', () => {
  it('validates 100-prompt v3 golden suite, swap debiasing, BT-Elo ordering, bootstrap CIs, and promotion gates', async () => {
    const suitePath = join(PLUGIN_ROOT, 'evals', 'golden-suite.json');
    const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as {
      cases: Array<{ id: string; canary: boolean; modality: string }>;
    };
    assert.equal(suite.cases.length, 100);
    assert.equal(suite.cases.filter((c) => c.canary).length, 24);

    const harness = (await import(join(PLUGIN_ROOT, 'evals', 'run-eval.mjs'))) as {
      aggregateSwappedJudgment: (a: string, b: string) => { winner: string; scoreA: number; consistent: boolean };
      fitBradleyTerryMle: (matches: Array<{ playerA: string; playerB: string; scoreA: number; promptId?: string }>) => Record<string, { elo: number }>;
      bootstrapBradleyTerry: (
        matches: Array<{ playerA: string; playerB: string; scoreA: number; promptId?: string }>,
        opts?: { samples?: number; seed?: number },
      ) => Record<string, { elo: number; ciLow: number; ciHigh: number }>;
      scheduleSwissRound: (ratings: Record<string, { elo: number }>) => Array<[string, string]>;
      evaluatePromotionGate: (base: Record<string, unknown>, cand: Record<string, unknown>) => { promote: boolean; reasons: string[] };
    };

    // Consistent win vs position-bias flip
    const winA = harness.aggregateSwappedJudgment('A', 'B');
    assert.equal(winA.winner, 'A');
    assert.equal(winA.consistent, true);
    const flipped = harness.aggregateSwappedJudgment('A', 'A');
    assert.equal(flipped.winner, 'tie');
    assert.equal(flipped.consistent, false);

    // Bradley-Terry MLE + Bootstrap CI ordering: v2 > v1 > v0
    const matches = [];
    for (let i = 0; i < 12; i += 1) {
      matches.push({ playerA: 'v2', playerB: 'v1', scoreA: i < 10 ? 1 : 0, promptId: `p-${i}` });
      matches.push({ playerA: 'v1', playerB: 'v0', scoreA: i < 10 ? 1 : 0, promptId: `p-${i}` });
      matches.push({ playerA: 'v2', playerB: 'v0', scoreA: 1, promptId: `p-${i}` });
    }
    const bt = harness.bootstrapBradleyTerry(matches, { samples: 120, seed: 7 });
    assert.ok(bt['v2'] && bt['v1'] && bt['v0']);
    assert.ok(bt['v2'].elo > bt['v1'].elo);
    assert.ok(bt['v1'].elo > bt['v0'].elo);
    assert.ok(bt['v2'].ciLow <= bt['v2'].elo && bt['v2'].elo <= bt['v2'].ciHigh);

    const pairings = harness.scheduleSwissRound(bt);
    assert.equal(pairings.length, 1);

    // Promotion gate pass & fail checks
    const passGate = harness.evaluatePromotionGate(
      { hpr: 0.96, elo: 1000, eloCiHigh: 1020, medianTokens: 4000, modalityHpr: { web: 0.96, 'mobile-ue': 0.95 } },
      { hpr: 0.98, elo: 1080, eloCiLow: 1040, medianTokens: 4200, modalityHpr: { web: 0.98, 'mobile-ue': 0.97 } },
    );
    assert.equal(passGate.promote, true);

    const failGate = harness.evaluatePromotionGate(
      { hpr: 0.96, elo: 1000, eloCiHigh: 1020, medianTokens: 4000 },
      { hpr: 0.91, elo: 1080, eloCiLow: 1040, medianTokens: 4800 },
    );
    assert.equal(failGate.promote, false);
    assert.ok(failGate.reasons.length >= 2);
  });

  it('validates 10-dim v3 rubric, 44 reference benchmarks (ADA/Dribbble/Mobbin/Game UI), 70 calibration pairs, 100 golden prompts, 3D dual/tri-gate scoring, and honest anti-inflation --audit-self', async () => {
    const refsPath = join(PLUGIN_ROOT, 'evals', 'reference-benchmarks.json');
    const calPath = join(PLUGIN_ROOT, 'evals', 'calibration-pairs.json');
    const suitePath = join(PLUGIN_ROOT, 'evals', 'golden-suite.json');
    const rubricPath = join(PLUGIN_ROOT, 'evals', 'rubric-p9-v3.json');

    const rubric = JSON.parse(readFileSync(rubricPath, 'utf8')) as {
      dimensions: Array<{ id: string; weight: number }>;
      hardVetoGates: Array<{ id: string }>;
    };
    assert.equal(rubric.dimensions.length, 10);
    assert.equal(rubric.hardVetoGates.length, 9);
    assert.ok(rubric.hardVetoGates.some((v) => v.id === 'VETO-ERA-LIGHTING-PBR-01'));
    assert.ok(rubric.hardVetoGates.some((v) => v.id === 'VETO-IA-META-DATA-01'));

    const refs = JSON.parse(readFileSync(refsPath, 'utf8')) as {
      benchmarks: Array<{
        id: string;
        family: string;
        referenceUrl: string;
        activePacks: string[];
        usabilityGate?: Record<string, unknown>;
        antiDribbblisationGate?: Record<string, unknown>;
        flowGate?: Record<string, unknown>;
      }>;
    };
    assert.equal(refs.benchmarks.length, 44);
    const appleAda = refs.benchmarks.filter((b) => b.family === 'apple-ada');
    const dribbble = refs.benchmarks.filter((b) => b.family === 'dribbble');
    const mobbinFlow = refs.benchmarks.filter((b) => b.family === 'mobbin-flow');
    const gameUi = refs.benchmarks.filter((b) => b.family === 'game-ui');
    assert.equal(appleAda.length, 16);
    assert.equal(dribbble.length, 12);
    assert.equal(mobbinFlow.length, 10);
    assert.equal(gameUi.length, 6);

    const refIds = new Set(refs.benchmarks.map((b) => b.id));
    for (const b of appleAda) {
      assert.match(b.referenceUrl, /^https:\/\/developer\.apple\.com\/design\//);
      assert.ok(b.usabilityGate, `Apple benchmark ${b.id} must define usabilityGate`);
    }
    for (const b of dribbble) {
      assert.match(b.referenceUrl, /^https:\/\/dribbble\.com\/shots\/popular\//);
      assert.ok(b.activePacks.includes('dribbble-craft'), `Dribbble benchmark ${b.id} must activate dribbble-craft`);
      assert.ok(b.antiDribbblisationGate, `Dribbble benchmark ${b.id} must enforce antiDribbblisationGate`);
      assert.equal(b.antiDribbblisationGate['wcagNormalMin'], 4.5);
    }
    for (const b of mobbinFlow) {
      assert.match(b.referenceUrl, /^https:\/\/mobbin\.com\/explore\//);
      assert.ok(b.usabilityGate, `Mobbin benchmark ${b.id} must define usabilityGate`);
      assert.ok(b.flowGate, `Mobbin benchmark ${b.id} must define flowGate`);
    }
    for (const b of gameUi) {
      assert.ok(b.activePacks.includes('game-ui'), `Game UI benchmark ${b.id} must activate game-ui`);
    }

    // 70 calibration pairs anchored on valid reference benchmarks
    const cal = JSON.parse(readFileSync(calPath, 'utf8')) as {
      thresholds: { minHumanAgreement: number; minSwapConsistency: number; minAntiTrapRecall: number };
      pairs: Array<{ id: string; category: string; benchmarkId: string; expectedWinner: 'A' | 'B' }>;
    };
    assert.equal(cal.pairs.length, 70);
    assert.ok(cal.thresholds.minHumanAgreement >= 0.82);
    assert.ok(cal.thresholds.minSwapConsistency >= 0.8);
    for (const p of cal.pairs) {
      assert.ok(refIds.has(p.benchmarkId), `Calibration pair ${p.id} references unknown benchmark ${p.benchmarkId}`);
    }

    // All 100 golden-suite prompts must cross-link cleanly to valid referenceBenchmarkIds
    const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as {
      cases: Array<{ id: string; referenceBenchmarkIds?: string[] }>;
    };
    assert.equal(suite.cases.length, 100);
    for (const c of suite.cases) {
      assert.ok(
        Array.isArray(c.referenceBenchmarkIds) && c.referenceBenchmarkIds.length > 0,
        `Golden case ${c.id} must link referenceBenchmarkIds`,
      );
      for (const rid of c.referenceBenchmarkIds) {
        assert.ok(refIds.has(rid), `Golden case ${c.id} references unknown benchmark ${rid}`);
      }
    }

    const harness = (await import(join(PLUGIN_ROOT, 'evals', 'run-eval.mjs'))) as {
      inspectLocalReferenceSlots: (
        benchmarks: typeof refs.benchmarks,
        dir: string,
      ) => Array<{ id: string; hasLocalScreenshot: boolean; evalMode: string }>;
      computeCraftUsabilityDualScore: (input: Record<string, unknown>) => {
        craftPassed: boolean;
        usabilityPassed: boolean;
        dualPassed: boolean;
        compositeScore: number;
        usabilityFailures: string[];
      };
      evaluateCalibrationSuite: (
        spec: typeof cal,
        preds: Array<{ id: string; passAB: string; passBA: string }>,
      ) => { humanAgreement: number; swapConsistency: number; antiTrapRecall: number; passed: boolean };
    };

    // Dual-gate Anti-Dribbblisation test: pretty (96/100) but unusable (contrast 2.4:1 + 24px touch target) MUST FAIL
    const dribbblisedFail = harness.computeCraftUsabilityDualScore({
      craftScore: 96,
      p0Count: 1,
      p1Count: 0,
      wcagContrastMin: 2.4,
      minTouchTargetPx: 24,
      horizontalOverflowPx: 0,
      gate: { wcagNormalMin: 4.5, minTouchTargetPx: 44, maxHorizontalOverflowPx: 1 },
    });
    assert.equal(dribbblisedFail.craftPassed, true);
    assert.equal(dribbblisedFail.usabilityPassed, false);
    assert.equal(dribbblisedFail.dualPassed, false);
    assert.ok(dribbblisedFail.compositeScore <= 49);
    assert.ok(dribbblisedFail.usabilityFailures.length >= 2);

    // High-craft AND usable passes dual gate; 3D flowScore enforces triPassed gate
    const highCraftPass = harness.computeCraftUsabilityDualScore({
      craftScore: 92,
      p0Count: 0,
      p1Count: 0,
      wcagContrastMin: 7.4,
      minTouchTargetPx: 44,
      horizontalOverflowPx: 0,
      gate: { wcagNormalMin: 4.5, minTouchTargetPx: 44, maxHorizontalOverflowPx: 1 },
    });
    assert.equal(highCraftPass.dualPassed, true);
    assert.ok(highCraftPass.compositeScore >= 90);

    const triFailFlow = harness.computeCraftUsabilityDualScore({
      craftScore: 92,
      flowScore: 55,
      p0Count: 0,
      p1Count: 0,
      wcagContrastMin: 7.4,
      minTouchTargetPx: 44,
      horizontalOverflowPx: 0,
      gate: { wcagNormalMin: 4.5, minTouchTargetPx: 44, maxHorizontalOverflowPx: 1 },
    }) as { dualPassed: boolean; flowPassed?: boolean; triPassed?: boolean };
    assert.equal(triFailFlow.dualPassed, true);
    assert.equal(triFailFlow.flowPassed, false);
    assert.equal(triFailFlow.triPassed, false);

    // Local screenshot slot detection switches cleanly from rubric-anchored -> visual-reference-pairwise-bt
    const tempRefsDir = makeTempWorkspace();
    try {
      writeFileSync(join(tempRefsDir, 'ada-01.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const slots = harness.inspectLocalReferenceSlots(refs.benchmarks, tempRefsDir);
      const ada01 = slots.find((s) => s.id === 'ada-01');
      const drb01 = slots.find((s) => s.id === 'drb-01');
      assert.equal(ada01?.hasLocalScreenshot, true);
      assert.equal(ada01?.evalMode, 'visual-reference-pairwise-bt');
      assert.equal(drb01?.hasLocalScreenshot, false);
      assert.equal(drb01?.evalMode, 'rubric-anchored');
    } finally {
      rmSync(tempRefsDir, { recursive: true, force: true });
    }

    // Calibration suite evaluation with accurate swap-consistent predictions
    const perfectPreds = cal.pairs.map((p) => ({
      id: p.id,
      passAB: p.expectedWinner,
      passBA: p.expectedWinner === 'A' ? 'B' : 'A',
    }));
    const calResult = harness.evaluateCalibrationSuite(cal, perfectPreds);
    assert.equal(calResult.passed, true);
    assert.equal(calResult.humanAgreement, 1);
    assert.equal(calResult.swapConsistency, 1);
    assert.equal(calResult.antiTrapRecall, 1);

    // CLI integration check: --list-refs, --ref-eval, --smoke, and --audit-self
    const cliPath = join(PLUGIN_ROOT, 'evals', 'run-eval.mjs');
    const emptyRefsDir = makeTempWorkspace();
    try {
      const listOut = JSON.parse(
        execFileSync(process.execPath, [cliPath, '--list-refs', '--references-dir', emptyRefsDir], { encoding: 'utf8' }),
      ) as {
        totalBenchmarks: number;
        appleAdaCount: number;
        dribbbleCount: number;
        mobbinFlowCount: number;
        gameUiCount: number;
        calibrationPairs: number;
        localScreenshotsPresent: number;
      };
      assert.equal(listOut.totalBenchmarks, 44);
      assert.equal(listOut.appleAdaCount, 16);
      assert.equal(listOut.dribbbleCount, 12);
      assert.equal(listOut.mobbinFlowCount, 10);
      assert.equal(listOut.gameUiCount, 6);
      assert.equal(listOut.calibrationPairs, 70);
      assert.equal(listOut.localScreenshotsPresent, 0);

      const smokeOut = JSON.parse(execFileSync(process.execPath, [cliPath, '--smoke'], { encoding: 'utf8' })) as {
        selectedPromptCount: number;
        referenceBenchmarksLinked: boolean;
      };
      assert.equal(smokeOut.selectedPromptCount, 24);
      assert.equal(smokeOut.referenceBenchmarksLinked, true);

      const refEvalOut = JSON.parse(
        execFileSync(process.execPath, [cliPath, '--ref-eval', '--references-dir', emptyRefsDir], { encoding: 'utf8' }),
      ) as {
        mode: string;
        totalBenchmarks: number;
        calibrationPairsLoaded: number;
      };
      assert.equal(refEvalOut.mode, 'rubric-anchored');
      assert.equal(refEvalOut.totalBenchmarks, 44);
      assert.equal(refEvalOut.calibrationPairsLoaded, 70);
    } finally {
      rmSync(emptyRefsDir, { recursive: true, force: true });
    }

    const auditOut = JSON.parse(
      execFileSync(process.execPath, [cliPath, '--audit-self'], {
        encoding: 'utf8',
        env: { ...process.env, AGY_CHROME_PATH: '' },
      }),
    ) as {
      auditTarget: string;
      harnessReadinessScore: number;
      visualCraftEvidenceScore: number;
      overallP9Score: number;
      antiInflationCapApplied: boolean;
      estimatedLevel: string;
      rubricAudit: {
        dimensionsCount: number;
        hardVetoGatesCount: number;
        valid: boolean;
      };
      pillars: {
        craftAndTaste: number;
        flowAndEdgeStates: number;
        strategyAndVerifier: number;
        evalFlywheel: number;
      };
      inventory: {
        rubricDimensions: number;
        hardVetoGates: number;
        goldenPrompts: number;
        referenceBenchmarks: number;
        calibrationPairs: number;
        ciFixturesPassed: string;
        retina2xPngCapture?: boolean;
      };
      designVerifierAudit: {
        passedChecks: string;
      };
      blockingGapsToP9: string[];
    };
    assert.equal(auditOut.auditTarget, 'plugins/agy-design');
    assert.equal(auditOut.rubricAudit.valid, true);
    assert.equal(auditOut.inventory.rubricDimensions, 10);
    assert.equal(auditOut.inventory.hardVetoGates, 9);
    assert.ok(
      auditOut.harnessReadinessScore >= 90,
      `Expected harnessReadinessScore >= 90, got ${auditOut.harnessReadinessScore}`,
    );
    assert.ok(
      auditOut.visualCraftEvidenceScore <= 70,
      `Expected honest visualCraftEvidenceScore <= 70 without Arena parity & 80% local PNGs, got ${auditOut.visualCraftEvidenceScore}`,
    );
    assert.ok(
      auditOut.overallP9Score <= 78,
      `Anti-inflation cap must keep overallP9Score <= 78 without proven visual parity, got ${auditOut.overallP9Score}`,
    );
    assert.equal(auditOut.antiInflationCapApplied, true);
    assert.ok(auditOut.blockingGapsToP9.length >= 2, 'must surface explicit visual reference & Arena parity gaps');
    assert.equal(auditOut.pillars.flowAndEdgeStates, 100);
    assert.equal(auditOut.pillars.strategyAndVerifier, 100);
    assert.ok(auditOut.pillars.evalFlywheel >= 95);
    assert.equal(auditOut.inventory.goldenPrompts, 100);
    assert.equal(auditOut.inventory.referenceBenchmarks, 44);
    assert.equal(auditOut.inventory.calibrationPairs, 70);
    assert.equal(auditOut.inventory.ciFixturesPassed, '42/42');
    assert.equal(auditOut.inventory.retina2xPngCapture, true);
    assert.equal(auditOut.designVerifierAudit.passedChecks, '11/11');
    assert.equal(
      auditOut.blockingGapsToP9.some((g) => /cdp-probes\.ts|skills\/design\/SKILL\.md/i.test(g)),
      false,
      `Expected CDP flow, 2x PNG, and Design RFC gaps to be cleared, got: ${JSON.stringify(auditOut.blockingGapsToP9)}`,
    );
  });

  it('enforces Round 4/5 anti-mediocrity, taste & asset probes (TASTE-CARDSOUP-01, TASTE-COLOR-MUD-01, ASSET-GAME-01, FLOW-MOTION-01) with zero false positives across all 18 Gold fixtures', () => {
    const fixturesDir = join(PLUGIN_ROOT, 'evals', 'fixtures');
    const manifest = JSON.parse(readFileSync(join(fixturesDir, 'manifest.json'), 'utf8')) as {
      fixtures: Array<{ id: string; kind: string; file: string; platform: BoardEntry['platform']; w: number; h: number }>;
    };

    // 1. All 18 Gold fixtures must have 0 TASTE-/ASSET-/FLOW-MOTION findings
    const goldFixtures = manifest.fixtures.filter((f) => f.kind === 'gold');
    assert.equal(goldFixtures.length, 18);
    for (const f of goldFixtures) {
      const html = readFileSync(join(fixturesDir, f.file), 'utf8');
      const res = runStaticProbesForBoard({
        board: {
          id: f.id,
          label: f.id,
          file: `boards/${f.file}`,
          platform: f.platform,
          renderMode: 'shadow-static',
          x: 0,
          y: 0,
          w: f.w,
          h: f.h,
          contentHash: f.id,
        },
        html,
      });
      const r4Hits = res.findings.filter(
        (x) => x.id.startsWith('TASTE-') || x.id.startsWith('ASSET-') || x.id === 'FLOW-MOTION-01',
      );
      assert.equal(r4Hits.length, 0, `Gold fixture ${f.file} must have 0 Round 4 taste/asset/motion findings, got: ${JSON.stringify(r4Hits)}`);
    }

    // 2. trap-card-soup-muddy-dark catches TASTE-CARDSOUP-01 + TASTE-COLOR-MUD-01
    const soupHtml = readFileSync(join(fixturesDir, 'trap-card-soup-muddy-dark.html'), 'utf8');
    const soupRes = runStaticProbesForBoard({
      board: {
        id: 'trap-card-soup-muddy-dark',
        label: 'Trap Card Soup',
        file: 'boards/trap-card-soup-muddy-dark.html',
        platform: 'android',
        renderMode: 'shadow-static',
        x: 0,
        y: 0,
        w: 412,
        h: 915,
        contentHash: 'soup',
      },
      html: soupHtml,
    });
    const soupIds = new Set(soupRes.findings.map((f) => f.id));
    assert.ok(soupIds.has('TASTE-CARDSOUP-01'), `Expected TASTE-CARDSOUP-01, got ${JSON.stringify(Array.from(soupIds))}`);
    assert.ok(soupIds.has('TASTE-COLOR-MUD-01'), `Expected TASTE-COLOR-MUD-01, got ${JSON.stringify(Array.from(soupIds))}`);

    // 3. trap-game-wireframe-utility catches ASSET-GAME-01 + FLOW-MOTION-01
    const gameHtml = readFileSync(join(fixturesDir, 'trap-game-wireframe-utility.html'), 'utf8');
    const gameRes = runStaticProbesForBoard({
      board: {
        id: 'trap-game-wireframe-utility',
        label: 'Trap Game Wireframe',
        file: 'boards/trap-game-wireframe-utility.html',
        platform: 'web',
        renderMode: 'shadow-static',
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
        contentHash: 'game',
      },
      html: gameHtml,
    });
    const gameIds = new Set(gameRes.findings.map((f) => f.id));
    assert.ok(gameIds.has('ASSET-GAME-01'), `Expected ASSET-GAME-01, got ${JSON.stringify(Array.from(gameIds))}`);
    assert.ok(gameIds.has('FLOW-MOTION-01'), `Expected FLOW-MOTION-01, got ${JSON.stringify(Array.from(gameIds))}`);

    // 4. Positive Game UI with real <ag-image-slot> + @keyframes passes with 0 ASSET-GAME-01 / FLOW-MOTION-01
    const cleanGameHtml = `
      <style>
        @keyframes heroFloat { from { transform: translateY(0); } to { transform: translateY(-4px); } }
        .stage { background: #16141F; color: #F8FAFC; }
        h1 { color: #F8FAFC; font-size: 32px; }
      </style>
      <main class="stage" data-genre="game" data-surface-mode="dark" data-ue-id="game-clean-root">
        <h1 data-ue-id="game-h1">Battle Pass · Character Sheet</h1>
        <p data-ue-id="game-motion">支持 360° 旋览 与实时入场动画</p>
        <ag-image-slot data-ue-id="hero-art" slot-id="hero-portrait"></ag-image-slot>
        <section data-ue-id="game-inv">Inventory Loadout</section>
      </main>
    `;
    const cleanGameRes = runStaticProbesForBoard({
      board: {
        id: 'clean-game-ui',
        label: 'Clean Game UI',
        file: 'boards/clean-game-ui.html',
        platform: 'web',
        renderMode: 'shadow-static',
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
        contentHash: 'clean-game',
      },
      html: cleanGameHtml,
    });
    assert.equal(
      cleanGameRes.findings.some((f) => f.id === 'ASSET-GAME-01' || f.id === 'FLOW-MOTION-01' || f.id === 'TASTE-COLOR-MUD-01'),
      false,
      `Clean Game UI with <ag-image-slot>, @keyframes, and luminous H1 must pass, got: ${JSON.stringify(cleanGameRes.findings)}`,
    );
  });

  it('enforces Phase 2 probes (COPY-META-LEAK-01, ASSET-DUP-01, expanded FLOW-MOTION-01) and clean bilingual 00-ue-spec-sheet.html without scaffold/Zinc leakage', async () => {
    const webBoard: BoardEntry = {
      id: 'phase2-audit',
      label: 'Phase 2 Audit',
      file: 'boards/phase2-audit.html',
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1440,
      h: 900,
      contentHash: 'p2',
    };

    // 1. COPY-META-LEAK-01 catches scaffold text, internal design-system note, prototype caption, viewport dims, and prompt-leaked '材质' tab
    const leakHtml = `
      <main data-ue-id="leak-root">
        <p data-ue-id="leak-copy">黑铁圣堂 · 离线整备 · 1440×900 · 对照: 主手武器槽 · 状态编码: 低饱和带底色语义状态点</p>
        <nav role="tablist" data-ue-id="leak-nav">
          <button type="button" role="tab">材质</button>
          <button type="button" role="tab">权益</button>
        </nav>
      </main>
    `;
    const leakRes = runStaticProbesForBoard({ board: webBoard, html: leakHtml });
    const leakHit = leakRes.findings.find((f) => f.id === 'COPY-META-LEAK-01');
    assert.ok(leakHit, `Expected COPY-META-LEAK-01, got: ${JSON.stringify(leakRes.findings)}`);
    assert.match(leakHit.message, /1440×900/);
    assert.match(leakHit.message, /材质/);
    assert.match(leakHit.message, /状态编码/);

    // Exempt inside <code>/<pre> and on 00-ue-spec-sheet
    const codeSafeHtml = `<main data-ue-id="code-root"><pre><code>1440×900 Style-Agnostic Scaffold</code></pre></main>`;
    assert.equal(
      runStaticProbesForBoard({ board: webBoard, html: codeSafeHtml }).findings.some((f) => f.id === 'COPY-META-LEAK-01'),
      false,
      'COPY-META-LEAK-01 must exempt <code>/<pre> blocks',
    );
    const specBoard: BoardEntry = { ...webBoard, id: '00-ue-spec-sheet', file: 'boards/00-ue-spec-sheet.html' };
    assert.equal(
      runStaticProbesForBoard({ board: specBoard, html: leakHtml }).findings.some((f) => f.id === 'COPY-META-LEAK-01'),
      false,
      'COPY-META-LEAK-01 must exempt 00-ue-spec-sheet',
    );

    // 2. ASSET-DUP-01 catches same raster PNG duplicated >= 3 times, passes <= 2 times or tiny <= 28px icons
    const dupImgHtml = `
      <main data-ue-id="dup-root">
        <img src="../assets/crate-gold.png" width="84" height="84" data-ue-id="slot-1" />
        <img src="../assets/crate-gold.png" width="84" height="84" data-ue-id="slot-2" />
        <img src="../assets/crate-gold.png" width="84" height="84" data-ue-id="slot-3" />
      </main>
    `;
    assert.ok(
      runStaticProbesForBoard({ board: webBoard, html: dupImgHtml }).findings.some((f) => f.id === 'ASSET-DUP-01'),
      'Expected ASSET-DUP-01 when raster PNG repeats 3 times',
    );
    const smallIconHtml = `
      <main data-ue-id="ico-root">
        <img src="../assets/dot.png" width="20" height="20" />
        <img src="../assets/dot.png" width="20" height="20" />
        <img src="../assets/dot.png" width="20" height="20" />
      </main>
    `;
    assert.equal(
      runStaticProbesForBoard({ board: webBoard, html: smallIconHtml }).findings.some((f) => f.id === 'ASSET-DUP-01'),
      false,
      'ASSET-DUP-01 must ignore tiny <= 28px icons',
    );

    // 3. Expanded FLOW-MOTION-01 catches Chinese static fake-motion claims like '待机呼吸光效' / '粒子特效'
    const cnMotionHtml = `<main data-ue-id="cn-motion"><span data-ue-id="badge">● 待机呼吸光效 · 粒子特效</span></main>`;
    assert.ok(
      runStaticProbesForBoard({ board: webBoard, html: cnMotionHtml }).findings.some((f) => f.id === 'FLOW-MOTION-01'),
      'Expected expanded FLOW-MOTION-01 on static 待机呼吸光效 claim',
    );
    const cnMotionRealHtml = `
      <style>@keyframes breathe { 0%, 100% { opacity: 0.7; } 50% { opacity: 1; } }</style>
      <main data-ue-id="cn-motion-ok"><span>● 待机呼吸光效</span></main>
    `;
    assert.equal(
      runStaticProbesForBoard({ board: webBoard, html: cnMotionRealHtml }).findings.some((f) => f.id === 'FLOW-MOTION-01'),
      false,
      'FLOW-MOTION-01 must pass when real @keyframes exists',
    );

    // 4. Clean 00-ue-spec-sheet.html for custom dark CJK project: zero scaffold text, zero Zinc defaults, bilingual CJK+Latin specimen
    const ws = makeTempWorkspace();
    try {
      await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
        templateId: 'custom-blank',
        brandName: '烬誓 · Ashen Vow',
        customSpec: {
          colors: {
            dark: {
              bgCanvas: '#0B0F17',
              bgSurface: '#141B29',
              textPrimary: '#F4F1EA',
              textSecondary: '#A8B2C4',
              borderSubtle: '#263044',
              accent: '#A855F7',
              onAccent: '#FAF8F5',
              gilded: '#D6AE68',
            },
          },
        },
      });
      const specHtml = readFileSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
      assert.equal(/Style-Agnostic Scaffold/i.test(specHtml), false, 'Spec sheet must not leak Style-Agnostic Scaffold');
      assert.equal(/\(custom\)/i.test(specHtml), false, 'Spec sheet subtitle must not leak (custom)');
      assert.equal(specHtml.includes('#09090B'), false, 'Custom dark palette must not leak Tailwind Zinc #09090B');
      assert.equal(specHtml.includes('#4ADE80'), false, 'Custom dark palette must not leak Tailwind Zinc #4ADE80');
      assert.ok(specHtml.includes('#0B0F17') && specHtml.includes('#A855F7') && specHtml.includes('#D6AE68'));
      assert.ok(
        specHtml.includes('Aa 永 · 清晰克制的排版节奏 · The quick brown fox 0123456789'),
        'CJK brand spec sheet must render bilingual Latin + CJK typography specimens',
      );
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('enforces v2/P9 static probes (DIAG-SVG-01, DOCS-WALL-01, FLOW-EMPTY-01, FLOW-PAYWALL-01, FLOW-STATE-01, P9-RFC-01) with zero false positives on new Gold fixtures', () => {
    const fixturesDir = join(PLUGIN_ROOT, 'evals', 'fixtures');
    const makeWebBoard = (id: string, file: string): BoardEntry => ({
      id,
      label: id,
      file: `boards/${file}`,
      platform: 'web',
      renderMode: 'shadow-static',
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
      contentHash: id,
    });

    // Gold fixtures must have 0 DIAG/DOCS/FLOW/P9 findings
    for (const file of [
      'gold-tech-diagram-svg.html',
      'gold-tech-docs-stripe.html',
      'gold-empty-state-actionable.html',
      'gold-linear-command-flow.html',
      'gold-p9-design-rfc.html',
      'gold-p9-five-state-flow.html',
    ]) {
      const html = readFileSync(join(fixturesDir, file), 'utf8');
      const res = runStaticProbesForBoard({ board: makeWebBoard(file.replace('.html', ''), file), html });
      const v2Hits = res.findings.filter(
        (f) =>
          f.id.startsWith('DIAG-') ||
          f.id.startsWith('DOCS-') ||
          f.id.startsWith('FLOW-') ||
          f.id.startsWith('P9-'),
      );
      assert.equal(v2Hits.length, 0, `${file} must trigger 0 DIAG/DOCS/FLOW/P9 findings, got: ${JSON.stringify(v2Hits)}`);
    }

    // Trap fixtures must trigger their exact v2/P9 rule IDs
    const trapExpectations: Array<[string, string]> = [
      ['trap-svg-crossing-rainbow.html', 'DIAG-SVG-01'],
      ['trap-docs-wall-of-text.html', 'DOCS-WALL-01'],
      ['trap-dead-end-empty-state.html', 'FLOW-EMPTY-01'],
      ['trap-dark-pattern-paywall.html', 'FLOW-PAYWALL-01'],
      ['trap-p9-rfc-missing-tradeoffs.html', 'P9-RFC-01'],
      ['trap-p9-dead-end-error-state.html', 'FLOW-STATE-01'],
    ];
    for (const [file, expectedId] of trapExpectations) {
      const html = readFileSync(join(fixturesDir, file), 'utf8');
      const res = runStaticProbesForBoard({ board: makeWebBoard(file.replace('.html', ''), file), html });
      assert.ok(
        res.findings.some((f) => f.id === expectedId),
        `${file} must trigger ${expectedId}, got: ${JSON.stringify(res.findings.map((f) => f.id))}`,
      );
    }
  });
});
