import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { initUeSpecFromTemplate } from '../src/spec-template/index.ts';
import { setBoardStatus, upsertBoard } from '../src/storage/workspace.ts';
import { exportDesign } from '../src/export/index.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function runNode(args: string[], cwd?: string): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      code: e.status ?? 1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? ''),
    };
  }
}

test('semantic UE spec contract flows into ue-spec.json, tokens.css, DESIGN.md, and 00-ue-spec-sheet', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-ue-semantic-'));
  try {
    const res = await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'custom-blank',
      brandName: 'Acme Studio',
      brandAccent: '#2563EB',
      customSpec: {
        motion: {
          springs: {
            cardOpen: { purpose: 'Card expands in place', responseSec: 0.28, damping: 0.88, androidToken: 'defaultSpatial' },
          },
        },
        interaction: {
          waitThresholds: { pressMs: 80, showMs: 300, holdMs: 500, sayMs: 2000, wayOutMs: 10000 },
          toastDurations: { plainMs: 2000, withActionMs: 3500 },
        },
        terminology: {
          terms: [
            {
              preferred: { en: 'workspace', zh: '工作台' },
              meaning: 'The project folder where tasks run',
              forbidden: { en: ['tenant'], zh: ['租户'] },
              catchRegex: { en: '\\btenants?\\b', zh: '租户' },
            },
          ],
        },
        components: [
          {
            key: 'spinner',
            name: 'AcmeSpinner',
            purpose: 'Single-action progress ring',
            ios: 'AcmeSpinner',
            android: 'AcmeSpinner',
            web: 'AcmeSpinner',
            catchRegex: { ios: '\\bProgressView\\(\\)', android: '\\bCircularProgressIndicator\\(' },
          },
        ],
      },
    });

    const spec = JSON.parse(readFileSync(res.specPath, 'utf8')) as Record<string, unknown>;
    const interaction = spec['interaction'] as { waitThresholds: { pressMs: number }; toastDurations: { withActionMs: number } };
    assert.equal(interaction.waitThresholds.pressMs, 80);
    assert.equal(interaction.toastDurations.withActionMs, 3500);
    assert.ok(Array.isArray(spec['authorityOrder']) && (spec['authorityOrder'] as unknown[]).length === 3);
    assert.ok(Array.isArray(spec['popupLadder']) && (spec['popupLadder'] as unknown[]).length >= 8);
    assert.ok(Array.isArray(spec['semanticStates']) && (spec['semanticStates'] as unknown[]).length >= 6);

    const tokensCss = readFileSync(res.tokensCssPath, 'utf8');
    assert.ok(tokensCss.includes('--wait-press: 80ms;'));
    assert.ok(tokensCss.includes('--wait-show: 300ms;'));
    assert.ok(tokensCss.includes('--wait-hold: 500ms;'));
    assert.ok(tokensCss.includes('--wait-way-out: 10000ms;'));
    assert.ok(tokensCss.includes('--toast-action: 3500ms;'));

    const designMd = readFileSync(res.designMdPath, 'utf8');
    assert.ok(designMd.includes('## 6. Semantic Contract'));
    assert.ok(designMd.includes('### Popup Escalation Ladder'));
    assert.ok(designMd.includes('workspace / 工作台'));

    const specBoardHtml = readFileSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
    assert.ok(specBoardHtml.includes('08 · Semantic Contract'));
    assert.ok(specBoardHtml.includes('press 80ms'));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('handoff emits single-source spec compiler (--check), ratchet linter, PR DAG prompts, retired tombstones, gallery, and verified .design-delta SHA-256 manifest', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-delivery-pack-'));
  try {
    await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'mobile-ios',
      brandName: 'Acme Mobile',
      brandAccent: '#2563EB',
      createSpecBoard: false,
      customSpec: {
        terminology: {
          terms: [
            {
              preferred: { en: 'computer', zh: '电脑' },
              meaning: 'The paired desktop machine',
              forbidden: { en: ['host'], zh: ['主机'] },
              catchRegex: { en: '\\b[Hh]osts?\\b', zh: '主机' },
            },
          ],
        },
        components: [
          {
            key: 'spinner',
            name: 'AcmeRingSpinner',
            purpose: 'Inline loading ring',
            ios: 'AcmeRingSpinner',
            android: 'AcmeRingSpinner',
            catchRegex: { ios: '\\bProgressView\\(\\)', android: '\\bCircularProgressIndicator\\(' },
          },
        ],
      },
    });

    upsertBoard(ws, {
      id: 'legacy-home',
      label: 'Legacy Home',
      platform: 'ios',
      renderMode: 'shadow-static',
      html: '<main data-ue-id="legacy-root"><h1>Old Home</h1></main>',
      x: 0,
      y: 0,
      w: 393,
      h: 852,
    });
    upsertBoard(ws, {
      id: 'home-v2',
      label: 'Home v2',
      platform: 'ios',
      renderMode: 'shadow-static',
      html: '<main data-ue-id="home-root"><h1>Home</h1><button data-ue-id="btn-new" data-action="new">New</button></main>',
      x: 440,
      y: 0,
      w: 393,
      h: 852,
    });

    const retiredRes = await setBoardStatus(ws, 'legacy-home', 'archived', {
      supersededBy: 'home-v2',
      note: 'Replaced by v2 single-column layout',
    });
    assert.equal(retiredRes.status, 'archived');
    assert.equal(retiredRes.supersededBy, 'home-v2');
    assert.ok(typeof retiredRes.retiredAt === 'string');

    const exported = await exportDesign(ws, { format: 'handoff' });
    const outDir = exported.outputPath;

    // 1. Single-source spec artifacts & live `render-ue-spec.mjs --check`
    assert.ok(existsSync(join(outDir, 'specs', 'ue', 'ue-spec.json')));
    assert.ok(existsSync(join(outDir, 'STANDARD.md')));
    assert.ok(existsSync(join(outDir, 'tokens', 'DesignSpec.swift')));
    assert.ok(existsSync(join(outDir, 'tokens', 'DesignSpecTests.swift')));
    assert.ok(existsSync(join(outDir, 'tokens', 'DesignSpec.kt')));
    assert.ok(existsSync(join(outDir, 'tokens', 'DesignSpecTest.kt')));
    assert.ok(existsSync(join(outDir, 'tokens', 'design-spec.ts')));
    assert.ok(existsSync(join(outDir, 'tokens', 'design-spec.test.mjs')));

    const checkClean = runNode([join(outDir, 'scripts', 'render-ue-spec.mjs'), '--check']);
    assert.equal(checkClean.code, 0, `render-ue-spec --check should pass cleanly: ${checkClean.stderr}`);

    // Parity test executes cleanly with Node test runner
    const parityRun = runNode(['--test', join(outDir, 'tokens', 'design-spec.test.mjs')]);
    assert.equal(parityRun.code, 0, `generated design-spec.test.mjs should pass: ${parityRun.stderr}`);

    // Tampering with STANDARD.md triggers --check failure, and re-rendering restores parity
    const stdPath = join(outDir, 'STANDARD.md');
    writeFileSync(stdPath, `${readFileSync(stdPath, 'utf8')}\n<!-- hand edit -->\n`, 'utf8');
    const checkDirty = runNode([join(outDir, 'scripts', 'render-ue-spec.mjs'), '--check']);
    assert.equal(checkDirty.code, 1, 'render-ue-spec --check must fail when derived file is edited by hand');
    const regen = runNode([join(outDir, 'scripts', 'render-ue-spec.mjs')]);
    assert.equal(regen.code, 0);
    assert.equal(runNode([join(outDir, 'scripts', 'render-ue-spec.mjs'), '--check']).code, 0);

    // 2. Retired board tombstone + RETIRED.md + BOARDS.md + offline index.html gallery
    const retiredMd = readFileSync(join(outDir, 'RETIRED.md'), 'utf8');
    assert.ok(retiredMd.includes('`legacy-home`'));
    assert.ok(retiredMd.includes('`home-v2`'));
    const tombHtml = readFileSync(join(outDir, 'views', 'legacy-home.html'), 'utf8');
    assert.ok(tombHtml.includes('data-board-retired="true"'));
    assert.ok(tombHtml.includes('href="./home-v2.html"'));

    const boardsMd = readFileSync(join(outDir, 'BOARDS.md'), 'utf8');
    assert.ok(boardsMd.includes('`home-v2`'));
    assert.ok(boardsMd.includes('`legacy-home`'));

    const galleryHtml = readFileSync(join(outDir, 'index.html'), 'utf8');
    assert.ok(galleryHtml.includes('views/home-v2.html'));
    assert.ok(galleryHtml.includes('views/legacy-home.html'));
    assert.equal(/https?:\/\//i.test(galleryHtml), false, 'offline gallery must have zero external URLs');

    // 3. PR-sized Agent prompts DAG
    const readFirst = readFileSync(join(outDir, 'prompts', '00-read-first.md'), 'utf8');
    assert.ok(readFirst.includes('01-design-package.md'));
    assert.ok(readFirst.includes('02-tokens-and-components.md'));
    assert.ok(readFirst.includes('03-home-v2.md'));
    const pr03 = readFileSync(join(outDir, 'prompts', '03-home-v2.md'), 'utf8');
    assert.ok(pr03.includes('## Boards'));
    assert.ok(pr03.includes('`legacy-home` (retired)'));
    assert.ok(pr03.includes("## When it isn't the usual case"));
    assert.ok(pr03.includes('## Tests'));
    assert.ok(pr03.includes('## Done when'));

    // 4. .design-delta/ SHA-256 manifest separates repo-bound vs human-only files and matches bytes on disk
    const deltaManifest = JSON.parse(readFileSync(join(outDir, '.design-delta', 'manifest.json'), 'utf8')) as {
      format: number;
      humanOnlyFiles: string[];
      files: Record<string, string>;
    };
    assert.equal(deltaManifest.format, 1);
    assert.ok(deltaManifest.humanOnlyFiles.includes('prompts/00-read-first.md'));
    assert.ok(deltaManifest.humanOnlyFiles.includes('index.html'));
    assert.equal('prompts/00-read-first.md' in deltaManifest.files, false);
    assert.ok('specs/ue/ue-spec.json' in deltaManifest.files);
    assert.ok('verification/verify-ui-standard.mjs' in deltaManifest.files);
    for (const [rel, expectedSha] of Object.entries(deltaManifest.files)) {
      const actualSha = createHash('sha256').update(readFileSync(join(outDir, rel))).digest('hex');
      assert.equal(actualSha, expectedSha, `SHA-256 mismatch for ${rel}`);
    }
    assert.ok(existsSync(join(outDir, '.design-delta', 'COMMIT_MSG')));
    assert.ok(existsSync(join(outDir, '.design-delta', 'PR_BODY.md')));

    // 5. Ratchet linter self-test + real target-repo ratchet enforcement (only goes down)
    const verifierScript = join(outDir, 'verification', 'verify-ui-standard.mjs');
    const selfTest = runNode([verifierScript, '--self-test']);
    assert.equal(selfTest.code, 0, `verify-ui-standard --self-test failed: ${selfTest.stderr}`);

    const targetRepo = mkdtempSync(join(tmpdir(), 'agy-ratchet-target-'));
    try {
      mkdirSync(join(targetRepo, 'apps', 'ios'), { recursive: true });
      mkdirSync(join(targetRepo, 'apps', 'android'), { recursive: true });
      mkdirSync(join(targetRepo, 'web'), { recursive: true });

      const swiftFile = join(targetRepo, 'apps', 'ios', 'HomeView.swift');
      writeFileSync(
        swiftFile,
        [
          'Text("Failed to reach host").font(.system(size: 13.5))',
          'VStack(spacing: 14) { ProgressView() }',
          '// ui-standard-allow: ios-color viewfinder mask',
          'Color(red: 0, green: 0, blue: 0)',
          'Color(red: 0.2, green: 0.4, blue: 0.8)',
        ].join('\n'),
        'utf8',
      );
      writeFileSync(
        join(targetRepo, 'apps', 'android', 'HomeScreen.kt'),
        'Text(fontSize = 15.sp, text = "主机离线"); CircularProgressIndicator()\n',
        'utf8',
      );
      writeFileSync(
        join(targetRepo, 'web', 'Card.css'),
        '.card { color: #123456; padding: 14px; font-size: 15px; }\n',
        'utf8',
      );

      const baselineFile = join(targetRepo, 'ui-standard-baseline.json');
      const specFile = join(outDir, 'specs', 'ue', 'ue-spec.json');

      // Initial baseline capture succeeds
      const initUpdate = runNode([verifierScript, '--root', targetRepo, '--spec', specFile, '--baseline', baselineFile, '--update']);
      assert.equal(initUpdate.code, 0, initUpdate.stderr);
      const baseline1 = JSON.parse(readFileSync(baselineFile, 'utf8')) as Record<string, Record<string, number>>;
      assert.equal(baseline1['ios-color']?.['apps/ios/HomeView.swift'], 1, 'escape-hatched color must be excluded');
      assert.equal(baseline1['ios-part']?.['apps/ios/HomeView.swift'], 1);
      assert.equal(baseline1['android-part']?.['apps/android/HomeScreen.kt'], 1);
      assert.equal(baseline1['android-word']?.['apps/android/HomeScreen.kt'], 1);
      assert.equal(baseline1['web-color']?.['web/Card.css'], 1);

      // Adding a new hardcoded color fails both CI check AND --update (ratchet refuses to rise)
      writeFileSync(swiftFile, `${readFileSync(swiftFile, 'utf8')}\nColor(red: 0.9, green: 0.1, blue: 0.1)\n`, 'utf8');
      const worseCheck = runNode([verifierScript, '--root', targetRepo, '--spec', specFile, '--baseline', baselineFile]);
      assert.equal(worseCheck.code, 1, 'ratchet CI check must fail when a file gains a violation');
      const worseUpdate = runNode([verifierScript, '--root', targetRepo, '--spec', specFile, '--baseline', baselineFile, '--update']);
      assert.equal(worseUpdate.code, 1, 'ratchet --update must refuse to raise baseline');

      // Fixing violations drops below baseline, passes CI with slack, and allows --update to lower baseline
      writeFileSync(swiftFile, 'Text("Ready")\n', 'utf8');
      const betterCheck = runNode([verifierScript, '--root', targetRepo, '--spec', specFile, '--baseline', baselineFile]);
      assert.equal(betterCheck.code, 0, betterCheck.stderr);
      assert.ok(betterCheck.stdout.includes('below baseline'));
      const lowerUpdate = runNode([verifierScript, '--root', targetRepo, '--spec', specFile, '--baseline', baselineFile, '--update']);
      assert.equal(lowerUpdate.code, 0, lowerUpdate.stderr);
      const baseline2 = JSON.parse(readFileSync(baselineFile, 'utf8')) as Record<string, Record<string, number>>;
      assert.equal(baseline2['ios-color'], undefined);
    } finally {
      rmSync(targetRepo, { recursive: true, force: true });
    }
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
