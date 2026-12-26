import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportDesign } from '../src/export/index.ts';
import {
  extractInlineScriptsFromHtml,
  formatScreenLabel,
  sortBoardsForHandoff,
  splitBoardViewHtmlAndCss,
  wrapBoardLogicController,
} from '../src/export/handoff.ts';
import {
  buildStandaloneOfflineHtml,
  sanitizeLogicJsForClassicScript,
  scopeBoardCssForStandalone,
} from '../src/export/standalone-html.ts';

function makeModularWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agy-modular-handoff-'));
  mkdirSync(join(dir, '.design', 'boards'), { recursive: true });
  mkdirSync(join(dir, '.design', 'components'), { recursive: true });
  mkdirSync(join(dir, '.design', 'logic'), { recursive: true });

  writeFileSync(
    join(dir, '.design', 'tokens.json'),
    JSON.stringify(
      {
        color: {
          surface: { $type: 'color', $value: '#FAF9F5' },
          ink: { $type: 'color', $value: '#18181B' },
          accent: { $type: 'color', $value: '#2563EB' },
        },
        space: {
          md: { $type: 'dimension', $value: '16px' },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'tokens.css'),
    ':root {\n  --color-surface: #FAF9F5;\n  --color-ink: #18181B;\n  --color-accent: #2563EB;\n  --space-md: 16px;\n}\n',
    'utf8',
  );

  // Reusable UI component with starter wrapper + separate CSS
  writeFileSync(
    join(dir, '.design', 'components', 'metric-card.html'),
    `<div class="metric-card" data-component="metric-card" data-ue-id="ue-metric-card">
  <span class="metric-label">Active Users</span>
  <strong class="metric-value">12,480</strong>
</div>`,
    'utf8',
  );
  writeFileSync(
    join(dir, '.design', 'components', 'metric-card.css'),
    `.metric-card { padding: var(--space-md); border-radius: 12px; background: var(--color-surface); }\n`,
    'utf8',
  );

  // Board 1: pure view HTML + separate .css + separate .design/logic/<id>.js
  writeFileSync(
    join(dir, '.design', 'boards', 'dashboard.html'),
    `<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap"/>
</head>
<body>
  <ag-web-shell data-ue-id="ue-shell-dash" title="Overview">
    <main class="dash-main" data-ue-id="ue-dash-main">
      <h1 data-ue-id="ue-dash-title">Workspace Overview</h1>
      <ag-part name="metric-card"></ag-part>
      <button data-ue-id="ue-btn-refresh" data-action="refresh">Refresh</button>
    </main>
  </ag-web-shell>
</body>
</html>`,
    'utf8',
  );
  writeFileSync(
    join(dir, '.design', 'boards', 'dashboard.css'),
    `.dash-main { display: flex; flex-direction: column; gap: var(--space-md); color: var(--color-ink); }\n`,
    'utf8',
  );
  writeFileSync(
    join(dir, '.design', 'logic', 'dashboard.js'),
    `onAction('refresh', (_ev, btn) => { btn.setAttribute('data-refreshed', 'true'); });\n`,
    'utf8',
  );

  // Board 2: legacy board containing a stray inline <script> that must be extracted into logic/
  writeFileSync(
    join(dir, '.design', 'boards', 'settings.html'),
    `<!DOCTYPE html>
<html>
<head>
  <style>.settings-root { padding: 24px; background: var(--color-surface); }</style>
</head>
<body>
  <div class="settings-root" data-ue-id="ue-settings-root">
    <h1 data-ue-id="ue-settings-title">Settings</h1>
    <button data-ue-id="ue-btn-save" data-action="save">Save</button>
  </div>
  <script>
    const saveBtn = boardRoot.querySelector('[data-ue-id="ue-btn-save"]');
    if (saveBtn) saveBtn.dataset.wired = '1';
  </script>
</body>
</html>`,
    'utf8',
  );

  writeFileSync(
    join(dir, '.design', 'canvas.json'),
    JSON.stringify(
      {
        project: { name: 'Modular Studio App' },
        boards: {
          dashboard: {
            id: 'dashboard',
            label: 'Dashboard',
            file: 'boards/dashboard.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
          },
          settings: {
            id: 'settings',
            label: 'Settings',
            file: 'boards/settings.html',
            platform: 'web',
            renderMode: 'shadow-static',
            x: 1360,
            y: 0,
            w: 1280,
            h: 800,
          },
        },
        edges: {
          'e-dash-settings': {
            id: 'e-dash-settings',
            sourceBoardId: 'dashboard',
            sourceUeId: 'ue-btn-refresh',
            trigger: 'tap',
            branches: [{ id: 'b1', label: 'Settings', targetBoardId: 'settings', transition: 'push' }],
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  return dir;
}

test('pure extraction helpers separate executable scripts while preserving data scripts', () => {
  const sample = `<!DOCTYPE html><html><head><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"><style>.a{color:red;}</style></head><body><div data-ue-id="x">Hi</div><script src="https://cdn.example.com/app.js"></script><script>const ok = 1;</script><script type="application/octet-stream" data-agy-glb="b1">AAAA</script></body></html>`;

  const scriptSplit = extractInlineScriptsFromHtml(sample);
  assert.equal(scriptSplit.extractedScripts.length, 1);
  assert.equal(scriptSplit.extractedScripts[0], 'const ok = 1;');
  assert.ok(scriptSplit.html.includes('application/octet-stream'), 'non-executable data script must survive');
  assert.equal(/cdn\.example\.com/.test(scriptSplit.html), false, 'external CDN script tag stripped');

  const viewSplit = splitBoardViewHtmlAndCss(sample, '.b { padding: 8px; }');
  assert.equal(/<script\b(?![^>]*octet-stream)/i.test(viewSplit.viewBodyHtml), false);
  assert.equal(/fonts\.googleapis\.com/i.test(viewSplit.viewBodyHtml), false);
  assert.ok(viewSplit.viewCss.includes('.b { padding: 8px; }'));
  assert.ok(viewSplit.viewCss.includes('.a{color:red;}'));

  const wrapped = wrapBoardLogicController('dashboard', 'onAction("go", () => {});');
  assert.ok(wrapped.includes('export function mountBoardController(root = document)'));
  assert.ok(wrapped.includes('data-board-id="dashboard"'));
  assert.ok(wrapped.includes('onAction("go", () => {});'));
});

test('handoff export emits 4-layer modular directory structure (tokens, components, views, logic) with 0 scripts in views', async () => {
  const ws = makeModularWorkspace();
  try {
    const res = await exportDesign(ws, { format: 'handoff' });
    const outDir = res.outputPath;

    // Layer 1: Tokens
    assert.ok(existsSync(join(outDir, 'tokens', 'tokens.css')));
    assert.ok(existsSync(join(outDir, 'tokens', 'tokens.json')));
    assert.ok(existsSync(join(outDir, 'tokens', 'tokens.dtcg.json')));
    assert.ok(existsSync(join(outDir, 'tokens.css')));

    // Layer 2: Pure reusable semantic UI components
    assert.ok(existsSync(join(outDir, 'components', 'metric-card.html')));
    assert.ok(existsSync(join(outDir, 'components', 'metric-card.css')));
    const compHtml = readFileSync(join(outDir, 'components', 'metric-card.html'), 'utf8');
    const compCss = readFileSync(join(outDir, 'components', 'metric-card.css'), 'utf8');
    assert.ok(compHtml.includes('metric-card'));
    assert.equal(/<script\b/i.test(compHtml), false);
    assert.equal(/<ag-[a-z0-9-]+\b/i.test(compHtml), false);
    assert.ok(compCss.includes('--space-md'));

    // Layer 3: Pure declarative semantic views (0 <script>, 0 <ag-*>, 0 Google Fonts) + backward-compatible boards/ alias
    for (const boardId of ['dashboard', 'settings']) {
      const viewHtmlPath = join(outDir, 'views', `${boardId}.html`);
      const viewCssPath = join(outDir, 'views', `${boardId}.css`);
      const boardAliasPath = join(outDir, 'boards', `${boardId}.html`);
      assert.ok(existsSync(viewHtmlPath), `missing ${viewHtmlPath}`);
      assert.ok(existsSync(viewCssPath), `missing ${viewCssPath}`);
      assert.ok(existsSync(boardAliasPath), `missing backward-compat ${boardAliasPath}`);

      const viewHtml = readFileSync(viewHtmlPath, 'utf8');
      assert.equal(/<script\b/i.test(viewHtml), false, `views/${boardId}.html must contain 0 <script> tags`);
      assert.equal(/<ag-[a-z0-9-]+\b/i.test(viewHtml), false, `views/${boardId}.html must flatten custom <ag-*> tags`);
      assert.equal(/fonts\.googleapis\.com/i.test(viewHtml), false, `views/${boardId}.html must strip Google Fonts`);
      assert.ok(viewHtml.includes('../tokens/tokens.css'));
      assert.ok(viewHtml.includes(`./${boardId}.css`));
    }

    const dashCss = readFileSync(join(outDir, 'views', 'dashboard.css'), 'utf8');
    assert.ok(dashCss.includes('.dash-main'), 'external boards/dashboard.css must flow into views/dashboard.css');
    const settingsCss = readFileSync(join(outDir, 'views', 'settings.css'), 'utf8');
    assert.ok(settingsCss.includes('.settings-root'), 'inline <style> must extract into views/settings.css');

    // Layer 4: Separated logic controllers + logic/flows.json
    const dashCtrlPath = join(outDir, 'logic', 'dashboard.controller.js');
    const settingsCtrlPath = join(outDir, 'logic', 'settings.controller.js');
    const logicFlowsPath = join(outDir, 'logic', 'flows.json');
    assert.ok(existsSync(dashCtrlPath), 'dashboard.js must export to logic/dashboard.controller.js');
    assert.ok(existsSync(settingsCtrlPath), 'extracted inline <script> must export to logic/settings.controller.js');
    assert.ok(existsSync(logicFlowsPath));

    const dashCtrl = readFileSync(dashCtrlPath, 'utf8');
    assert.ok(dashCtrl.includes('export function mountBoardController'));
    assert.ok(dashCtrl.includes("onAction('refresh'"));

    const settingsCtrl = readFileSync(settingsCtrlPath, 'utf8');
    assert.ok(settingsCtrl.includes('export function mountBoardController'));
    assert.ok(settingsCtrl.includes('ue-btn-save'));

    const flows = JSON.parse(readFileSync(logicFlowsPath, 'utf8')) as Array<{ id: string }>;
    assert.equal(flows.length, 1);
    assert.equal(flows[0]?.id, 'e-dash-settings');

    // HANDOFF.md Module Architecture Map & MANIFEST.json modules metadata
    const handoffMd = readFileSync(join(outDir, 'HANDOFF.md'), 'utf8');
    assert.ok(handoffMd.includes('## Module Architecture Map'));
    assert.ok(handoffMd.includes('**1. Tokens**'));
    assert.ok(handoffMd.includes('**2. Components**'));
    assert.ok(handoffMd.includes('**3. Views**'));
    assert.ok(handoffMd.includes('**4. Logic**'));

    const manifest = JSON.parse(readFileSync(join(outDir, 'MANIFEST.json'), 'utf8')) as {
      modules: {
        components: Array<{ name: string }>;
        views: Array<{ id: string }>;
        logic: { flows: string; controllers: string[] };
      };
    };
    assert.equal(manifest.modules.components.length, 1);
    assert.equal(manifest.modules.views.length, 2);
    assert.equal(manifest.modules.logic.flows, 'logic/flows.json');
    assert.equal(manifest.modules.logic.controllers.length, 2);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('standalone-html enforces strict internal 4-layer separation (head CSS order, pure <section> views, single tail controller script)', async () => {
  const ws = makeModularWorkspace();
  try {
    const res = await exportDesign(ws, { format: 'standalone-html' });
    const html = readFileSync(res.outputPath, 'utf8');

    // 1. Head <style> layers strictly ordered: Tokens -> Components -> Views -> Shell
    const idxTokens = html.indexOf('/* === Layer 1: Design Tokens === */');
    const idxComponents = html.indexOf('/* === Layer 2: Reusable Components === */');
    const idxViews = html.indexOf('/* === Layer 3: Board Views === */');
    const idxShell = html.indexOf('/* === Viewer Shell === */');
    assert.ok(idxTokens > 0 && idxComponents > idxTokens && idxViews > idxComponents && idxShell > idxViews);
    assert.ok(html.slice(idxComponents, idxViews).includes('.metric-card'));
    assert.ok(html.slice(idxViews, idxShell).includes('.dash-main'));
    assert.ok(html.slice(idxViews, idxShell).includes('.settings-root'));

    // 2. Pure declarative <section class="agy-board"> views: ZERO <script> and ZERO <style> inside views
    const sectionMatches = Array.from(html.matchAll(/<section class="agy-board[\s\S]*?<\/section>/gi));
    assert.equal(sectionMatches.length, 2);
    for (const m of sectionMatches) {
      const sec = m[0];
      assert.equal(/<script\b/i.test(sec), false, 'standalone <section> view must contain 0 <script> tags');
      assert.equal(/<style\b/i.test(sec), false, 'standalone <section> view must contain 0 <style> tags');
      assert.equal(/<ag-[a-z0-9-]+\b/i.test(sec), false, 'standalone <section> view must flatten <ag-*> tags');
    }

    // 3. Single separated controller <script> at end of <body> containing board logicJs & valid JS syntax
    const scriptMatches = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/gi));
    assert.equal(scriptMatches.length, 1, 'standalone HTML must emit exactly 1 separated controller script');
    const controllerScript = scriptMatches[0]?.[1] ?? '';
    assert.ok(controllerScript.includes('/* === Layer 4: Separated Board Controllers === */'));
    assert.ok(controllerScript.includes("onAction('refresh'"));
    assert.ok(controllerScript.includes('ue-btn-save'));
    assert.doesNotThrow(() => new vm.Script(controllerScript), 'separated controller script must be syntactically valid JS');

    // 4. Direct buildStandaloneOfflineHtml API also cleanly accepts componentsCss + css + logicJs
    const direct = buildStandaloneOfflineHtml({
      title: 'Direct Modular Test',
      rootDir: ws,
      tokensCss: ':root { --brand: #111; }',
      componentsCss: '.btn-pill { border-radius: 999px; }',
      boards: [
        {
          id: 'home',
          title: 'Home',
          widthPx: 393,
          heightPx: 852,
          html: '<div data-ue-id="h1">Hello</div><script>window.__ran = true;</script>',
          css: '.home { color: var(--brand); }',
          logicJs: 'onAction("tap", () => {});',
        },
      ],
    });
    const directSections = Array.from(direct.html.matchAll(/<section class="agy-board[\s\S]*?<\/section>/gi));
    assert.equal(directSections.length, 1);
    assert.equal(/<script\b/i.test(directSections[0]?.[0] ?? ''), false);
    const directScripts = Array.from(direct.html.matchAll(/<script>([\s\S]*?)<\/script>/gi));
    assert.equal(directScripts.length, 1);
    assert.doesNotThrow(() => new vm.Script(directScripts[0]?.[1] ?? ''));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('[P0-4][P1-2][P2-6] standalone-html sanitizes ESM exports in logicJs, uses responsive mobile topbar + cobalt accent, and scopes per-board viewCss', () => {
  const ws = mkdtempSync(join(tmpdir(), 'agy-standalone-c2-'));
  try {
    const esmLogic = [
      'export const VERSION = 2;',
      'export let clicks = 0;',
      'export var legacyFlag = true;',
      'export async function syncState() { return VERSION; }',
      'export function mountCard(root) { return root; }',
      'export default function initDefault() { return clicks; }',
      'export { VERSION, clicks };',
      'onAction("bump", () => { clicks += 1; });',
    ].join('\n');

    const sanitized = sanitizeLogicJsForClassicScript(esmLogic);
    assert.equal(/^\s*export\b/m.test(sanitized), false, 'All top-level ESM export statements must be rewritten');
    assert.doesNotThrow(() => new vm.Script(`((boardRoot) => { const onAction = () => {};\n${sanitized}\n})(null);`));

    // Verify per-board CSS scoping prevents cross-board bleed while preserving @keyframes and @media
    const scoped = scopeBoardCssForStandalone(
      `
      :root { --local: #111; }
      body { background: #fff; }
      .card, .header > h1 { color: red; }
      @media (max-width: 600px) { .card { padding: 8px; } }
      @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
      `,
      'ios-01',
    );
    assert.ok(scoped.includes('.agy-board[data-board-id="ios-01"] { --local: #111; }'));
    assert.ok(scoped.includes('.agy-board[data-board-id="ios-01"] { background: #fff; }'));
    assert.ok(scoped.includes('.agy-board[data-board-id="ios-01"] .card, .agy-board[data-board-id="ios-01"] .header > h1'));
    assert.ok(scoped.includes('@media (max-width: 600px)'));
    assert.ok(scoped.includes('.agy-board[data-board-id="ios-01"] .card { padding: 8px; }'));
    assert.ok(scoped.includes('@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }'));

    const built = buildStandaloneOfflineHtml({
      title: 'Responsive Multi-Board Studio',
      rootDir: ws,
      boards: [
        {
          id: 'ios-01',
          title: '01 iOS Home',
          widthPx: 390,
          heightPx: 844,
          html: '<div class="card" data-ue-id="ios-c">iOS</div>',
          css: '.card { background: #FFFFFF; }',
          logicJs: esmLogic,
        },
        {
          id: 'mac-01',
          title: '02 macOS Desk',
          widthPx: 1440,
          heightPx: 900,
          html: '<div class="card" data-ue-id="mac-c">Mac</div>',
          css: '.card { background: #18181B; }',
          logicJs: 'export default { ready: true };',
        },
      ],
    });

    // Mobile topbar guard + cobalt accent (zero legacy #D97757 terracotta)
    assert.ok(built.html.includes('white-space: nowrap; flex-shrink: 0;'));
    assert.ok(built.html.includes('@media (max-width: 639px)'));
    assert.ok(built.html.includes('--shell-accent: #3B82F6;'));
    assert.equal(built.html.includes('#D97757'), false, 'Legacy terracotta accent must be removed');

    // Scoped CSS prevents .card in mac-01 from bleeding into ios-01
    assert.ok(built.html.includes('.agy-board[data-board-id="ios-01"] .card'));
    assert.ok(built.html.includes('.agy-board[data-board-id="mac-01"] .card'));

    // Single viewer <script> parses cleanly in classic script mode with ESM logicJs
    const scriptMatches = Array.from(built.html.matchAll(/<script>([\s\S]*?)<\/script>/gi));
    assert.equal(scriptMatches.length, 1);
    assert.doesNotThrow(
      () => new vm.Script(scriptMatches[0]?.[1] ?? ''),
      'standalone-html viewer script must parse cleanly even when logicJs contains ESM exports',
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('[P2-5] handoff avoids duplicate numeric prefix in data-screen-label and sorts boards by (y, x) layout order', async () => {
  assert.equal(formatScreenLabel(3, '01 iOS Portfolio Home'), '01 iOS Portfolio Home');
  assert.equal(formatScreenLabel(1, 'Dashboard'), '1 Dashboard');

  const sorted = sortBoardsForHandoff([
    { id: 'and-01-home', title: '03 Android Home', x: 940, y: 0 },
    { id: 'mac-01-workbench', title: '05 macOS Desk', x: 0, y: 995 },
    { id: 'ios-01-home', title: '01 iOS Portfolio Home', x: 0, y: 0 },
    { id: 'ios-02-detail', title: '02 iOS Detail', x: 470, y: 0 },
  ]);
  assert.deepEqual(
    sorted.map((b) => b.id),
    ['ios-01-home', 'ios-02-detail', 'and-01-home', 'mac-01-workbench'],
  );

  // Full exportHandoffBundle verification on workspace with out-of-order IDs
  const ws = makeModularWorkspace();
  try {
    writeFileSync(
      join(ws, '.design', 'canvas.json'),
      JSON.stringify(
        {
          project: { name: 'Ordered Studio' },
          boards: {
            'and-01': {
              id: 'and-01',
              label: '02 Android Pass',
              file: 'boards/settings.html',
              platform: 'android',
              renderMode: 'shadow-static',
              x: 480,
              y: 0,
              w: 412,
              h: 915,
            },
            'ios-01': {
              id: 'ios-01',
              label: '01 iOS Portfolio Home',
              file: 'boards/dashboard.html',
              platform: 'ios',
              renderMode: 'shadow-static',
              x: 0,
              y: 0,
              w: 390,
              h: 844,
            },
          },
          edges: {},
        },
        null,
        2,
      ),
      'utf8',
    );
    const res = await exportDesign(ws, { format: 'handoff' });
    const manifest = JSON.parse(readFileSync(join(res.outputPath, 'MANIFEST.json'), 'utf8')) as {
      boards: Array<{ id: string }>;
      modules: { views: Array<{ id: string }> };
    };
    assert.deepEqual(manifest.boards.map((b) => b.id), ['ios-01', 'and-01']);
    assert.deepEqual(manifest.modules.views.map((v) => v.id), ['ios-01', 'and-01']);

    const iosViewHtml = readFileSync(join(res.outputPath, 'views', 'ios-01.html'), 'utf8');
    assert.ok(
      iosViewHtml.includes('data-screen-label="01 iOS Portfolio Home"'),
      'Must not double-prefix data-screen-label when title already begins with 01',
    );
    assert.equal(iosViewHtml.includes('data-screen-label="1 01 '), false);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
