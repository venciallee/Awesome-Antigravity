import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  applyOps,
  copyBoard,
  ensureDesignWorkspace,
  getDesignDir,
  readBoardBundle,
  upsertBoard,
} from '../src/storage/workspace.ts';
import { upsertComponent } from '../src/compiler/parts.ts';
import {
  compileBoard,
  compileBoardSource,
  ensureComponentBoundaryAnnotations,
} from '../src/compiler/index.ts';
import { createDesignMcpServer } from '../src/mcp/server.ts';

function makeTempWorkspace(prefix = 'agy-modular-codegen-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe('Modular 4-Layer Generated Code (Tokens + Components + Views + Logic)', () => {
  it('persists separated boards/<id>.css and logic/<id>.js via upsertBoard and reads full 4-layer bundle via readBoardBundle', () => {
    const ws = makeTempWorkspace();
    try {
      ensureDesignWorkspace(ws, { title: 'Modular Studio' });
      const designDir = getDesignDir(ws);

      // Layer 1: Tokens
      writeFileSync(
        join(designDir, 'tokens.css'),
        ':root {\n  --ag-color-brand: #2563EB;\n  --ag-radius-card: 14px;\n}\n',
        'utf8',
      );

      // Layer 2: Reusable pure UI component (.html + sibling .css)
      upsertComponent(ws, {
        name: 'metric-card',
        html: `<article data-ue-id="card-root" class="metric-card">
  <span data-ue-id="card-label" class="metric-label">{{title|Metric}}</span>
  <strong data-ue-id="card-val" class="metric-val">{{value|0}}</strong>
</article>`,
      });
      writeFileSync(
        join(designDir, 'components', 'metric-card.css'),
        '.metric-card { border-radius: var(--ag-radius-card); padding: 16px; }\n.metric-val { font-variant-numeric: tabular-nums; }\n',
        'utf8',
      );

      // Layer 3 (Pure UE view HTML + CSS) + Layer 4 (Separated controller logic JS)
      const pureHtml = `<main data-ue-id="root-overview" class="overview-grid">
  <ag-part src="metric-card" data-ue-id="kpi-mrr" prop-title="Active Users" prop-value="12,480" />
  <button data-ue-id="btn-refresh" data-action="refresh-metrics" class="btn-primary">Refresh</button>
</main>`;
      const boardCss = `.overview-grid { display: grid; gap: 16px; padding: 24px; }
.btn-primary { background: var(--ag-color-brand); color: #FFFFFF; border-radius: 10px; }`;
      const logicJs = `export function mountOverviewController(root) {
  root.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action="refresh-metrics"]');
    if (btn) btn.setAttribute('data-state', 'refreshed');
  });
}`;

      const res = upsertBoard(ws, {
        id: 'overview',
        label: '01 Overview',
        platform: 'web',
        html: pureHtml,
        css: boardCss,
        logicJs,
      });

      assert.equal(res.cssFile, 'boards/overview.css');
      assert.equal(res.logicFile, 'logic/overview.js');
      assert.equal(res.board.cssFile, 'boards/overview.css');
      assert.equal(res.board.logicFile, 'logic/overview.js');
      assert.equal(existsSync(join(designDir, 'boards', 'overview.html')), true);
      assert.equal(existsSync(join(designDir, 'boards', 'overview.css')), true);
      assert.equal(existsSync(join(designDir, 'logic', 'overview.js')), true);

      // Verify pure UE view HTML contains zero <script> tags
      const rawBoardHtml = readFileSync(join(designDir, 'boards', 'overview.html'), 'utf8');
      assert.equal(/<script\b/i.test(rawBoardHtml), false, 'boards/<id>.html must stay pure declarative UI');

      // Verify readBoardBundle returns all 4 layers cleanly
      const bundle = readBoardBundle(ws, 'overview');
      assert.equal(bundle.cssFile, 'boards/overview.css');
      assert.equal(bundle.logicFile, 'logic/overview.js');
      assert.ok(bundle.html.includes('data-action="refresh-metrics"'));
      assert.ok(bundle.css.includes('.overview-grid'));
      assert.ok(bundle.logicJs.includes('mountOverviewController'));
      assert.equal(bundle.components.length, 1);
      assert.equal(bundle.components[0]?.name, 'metric-card');
      assert.equal(bundle.components[0]?.cssFile, 'components/metric-card.css');
      assert.ok(bundle.components[0]?.css.includes('.metric-card'));
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('composes all 4 layers in compileBoard(), preserves data-component boundaries, invalidates cache per layer, and blocks eval()', () => {
    const ws = makeTempWorkspace();
    try {
      ensureDesignWorkspace(ws, { title: 'Compiled 4-Layer' });
      const designDir = getDesignDir(ws);

      writeFileSync(
        join(designDir, 'tokens.css'),
        ':root { --ag-accent-blue: #2563EB; }\n',
        'utf8',
      );
      upsertComponent(ws, {
        name: 'status-pill',
        html: `<style>.pill-inner { font-weight: 600; }</style>
<span data-ue-id="pill-text" class="pill-inner">{{label|Ready}}</span>`,
      });
      writeFileSync(
        join(designDir, 'components', 'status-pill.css'),
        '.pill-inner { display: inline-flex; padding: 4px 10px; }\n',
        'utf8',
      );

      upsertBoard(ws, {
        id: 'dashboard',
        label: '01 Dashboard',
        platform: 'web',
        html: `<section data-ue-id="root-dash" data-component="dash-shell" class="p-4">
  <ag-part src="status-pill" data-ue-id="pill-live" prop-label="Online" />
  <button data-ue-id="btn-sync" data-action="sync-now">Sync</button>
</section>`,
        css: '.dash-header { color: var(--ag-accent-blue); }',
        logicJs: 'export function initDashboard(root) { return root.querySelector("[data-action=sync-now]"); }',
      });

      const compiled = compileBoard(ws, 'dashboard');
      assert.equal(compiled.cssFile, 'boards/dashboard.css');
      assert.equal(compiled.logicFile, 'logic/dashboard.js');

      // 1. HTML has expanded <ag-part>, zero <script>, and preserved data-component boundaries
      assert.equal(compiled.html.includes('<ag-part'), false);
      assert.equal(/<script\b/i.test(compiled.html), false);
      assert.ok(compiled.html.includes('data-component="dash-shell"'), 'Author data-component preserved');
      assert.ok(
        compiled.html.includes('data-component="status-pill"'),
        'Expanded <ag-part> must carry data-component="<name>" boundary annotation',
      );

      // 2. CSS cascade ordering: @layer tokens -> @layer component -> @layer board
      const idxTokens = compiled.css.indexOf('@layer tokens');
      const idxComp = compiled.css.indexOf('@layer component');
      const idxBoard = compiled.css.indexOf('@layer board');
      assert.ok(idxTokens >= 0, 'tokens layer present');
      assert.ok(idxComp > idxTokens, 'component layer comes after tokens');
      assert.ok(idxBoard > idxComp, 'board layer comes after component');
      assert.ok(compiled.css.includes('--ag-accent-blue: #2563EB'));
      assert.ok(compiled.css.includes('.pill-inner { display: inline-flex;'));
      assert.ok(compiled.css.includes('.dash-header { color: var(--ag-accent-blue); }'));

      // 3. Dedicated logicJs field cleanly separated from HTML
      assert.ok(compiled.logicJs.includes('initDashboard'));
      assert.equal(compiled.js, compiled.logicJs);
      assert.ok(compiled.layers?.tokensCss.includes('--ag-accent-blue'));
      assert.ok(compiled.layers?.componentsCss.includes('.pill-inner'));
      assert.ok(compiled.layers?.boardCss.includes('.dash-header'));
      assert.ok(compiled.layers?.logicJs.includes('initDashboard'));

      // 4. Editing separated boards/dashboard.css or logic/dashboard.js invalidates disk cache automatically
      upsertBoard(ws, {
        id: 'dashboard',
        css: '.dash-header { color: #16A34A; }',
        logicJs: 'export function initDashboard() { return "v2"; }',
      });
      const recompiled = compileBoard(ws, 'dashboard');
      assert.ok(recompiled.css.includes('#16A34A'), 'Cache must invalidate when boards/<id>.css changes');
      assert.ok(recompiled.logicJs.includes('"v2"'), 'Cache must invalidate when logic/<id>.js changes');

      // 5. CSP blocks eval() inside separated logic/<id>.js
      const badLogic = compileBoardSource('<div data-ue-id="x">Safe</div>', {
        boardId: 'bad',
        renderMode: 'shadow-static',
        logicJs: 'const fn = new Function("return 1"); fn();',
      });
      assert.equal(badLogic.logicJs, '');
      assert.ok(badLogic.diagnostics.some((d) => d.code === 'CSP_FORBIDDEN_EVAL'));

      // 6. Empty data-component="" emits validation diagnostic
      const diags: Array<{ level: 'info' | 'warning' | 'error'; code: string; message: string }> = [];
      ensureComponentBoundaryAnnotations('<div data-component=""></div>', diags);
      assert.ok(diags.some((d) => d.code === 'COMPONENT_EMPTY_ANNOTATION'));
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('preserves separated css/logic on copyBoard, cleans up on board.delete, and stays 100% backward compatible with single-file boards & MCP tools', async () => {
    const ws = makeTempWorkspace();
    try {
      const server = createDesignMcpServer({ defaultWorkspaceRoot: ws });
      const designDir = getDesignDir(ws);

      // 1. MCP design_upsert_board with separated css + logicJs
      const rpcRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'design_upsert_board',
          arguments: {
            workspaceRoot: ws,
            id: 'checkout',
            label: '01 Checkout',
            platform: 'ios',
            html: '<main data-ue-id="root-checkout"><button data-ue-id="btn-pay" data-action="pay">Pay</button></main>',
            css: '.checkout-cta { min-height: 48px; }',
            logicJs: 'export function bindCheckout(el) { return el; }',
          },
        },
      })) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };

      assert.ok(!rpcRes.result.isError);
      assert.equal(rpcRes.result.structuredContent.cssFile, 'boards/checkout.css');
      assert.equal(rpcRes.result.structuredContent.logicFile, 'logic/checkout.js');

      // 2. Legacy single-file board (no css, no logicJs) remains 100% backward compatible
      const legacy = upsertBoard(ws, {
        id: 'legacy-screen',
        platform: 'ios',
        html: '<div data-ue-id="root-legacy"><style>.legacy { color: #18181B; }</style><p>Hello</p></div>',
      });
      assert.equal(legacy.cssFile, undefined);
      assert.equal(legacy.logicFile, undefined);
      const legacyCompiled = compileBoard(ws, 'legacy-screen');
      assert.equal(legacyCompiled.logicJs, '');
      assert.ok(legacyCompiled.css.includes('.legacy'));

      // 3. copyBoard duplicates separated css & logic sidecars
      const copied = copyBoard(ws, 'checkout', 'checkout-v2');
      assert.equal((copied.board as { cssFile?: string }).cssFile, 'boards/checkout-v2.css');
      assert.equal((copied.board as { logicFile?: string }).logicFile, 'logic/checkout-v2.js');
      assert.equal(existsSync(join(designDir, 'boards', 'checkout-v2.css')), true);
      assert.equal(existsSync(join(designDir, 'logic', 'checkout-v2.js')), true);

      // 4. board.delete cleans up separated sidecars
      applyOps(ws, [{ type: 'board.delete', boardId: 'checkout-v2' }]);
      assert.equal(existsSync(join(designDir, 'boards', 'checkout-v2.html')), false);
      assert.equal(existsSync(join(designDir, 'boards', 'checkout-v2.css')), false);
      assert.equal(existsSync(join(designDir, 'logic', 'checkout-v2.js')), false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  it('[P0-3] design_upsert_component & upsertComponent persist separate .design/components/<name>.css and compile into <ag-part>', async () => {
    const ws = makeTempWorkspace('agy-comp-css-');
    try {
      const server = createDesignMcpServer({ defaultWorkspaceRoot: ws });
      const designDir = getDesignDir(ws);

      const compRpc = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'design_upsert_component',
          arguments: {
            workspaceRoot: ws,
            name: 'action-row',
            html: '<button data-ue-id="row-btn" class="action-row">{{label|Action}}</button>',
            css: '.action-row { min-height: 48px; padding: 12px 16px; border-radius: 12px; }',
          },
        },
      })) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };

      assert.ok(!compRpc.result.isError);
      assert.equal(compRpc.result.structuredContent.cssFile, 'components/action-row.css');
      const compCssPath = join(designDir, 'components', 'action-row.css');
      assert.equal(existsSync(compCssPath), true);
      assert.ok(readFileSync(compCssPath, 'utf8').includes('min-height: 48px'));

      upsertBoard(ws, {
        id: 'home',
        label: '01 Home',
        platform: 'ios',
        html: '<main data-ue-id="home-root"><ag-part src="action-row" data-ue-id="row-1" prop-label="Open" /></main>',
      });
      const compiled1 = compileBoard(ws, 'home');
      assert.ok(compiled1.css.includes('min-height: 48px'), 'Component sibling .css must compile into board CSS');

      // Updating ONLY component css invalidates board cache automatically
      upsertComponent(ws, {
        name: 'action-row',
        html: '<button data-ue-id="row-btn" class="action-row">{{label|Action}}</button>',
        css: '.action-row { min-height: 56px; padding: 14px 16px; border-radius: 14px; }',
      });
      const compiled2 = compileBoard(ws, 'home');
      assert.ok(compiled2.css.includes('min-height: 56px'), 'Cache must invalidate when component .css changes');
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
