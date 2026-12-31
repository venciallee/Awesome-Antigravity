import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import {
  applyOps,
  branchBoard,
  compileTweaksToCss,
  copyBoard,
  detectTopologyFormat,
  ensureDesignWorkspace,
  getDiffPair,
  listProjects,
  migrateTopologyToV2,
  patchBoard,
  patchElementStylesInHtml,
  patchElementTextInHtml,
  promoteExploration,
  readAssetChunk,
  readComments,
  readManifest,
  readSessionState,
  readTweaks,
  setBoardStatus,
  upsertBoard,
} from '../src/storage/workspace.ts';
import {
  computeAssetReferenceGraph,
  registerAssetBlob,
  registerSvgIcon,
} from '../src/storage/assets.ts';
import { runDesignGc } from '../src/storage/gc.ts';
import { listAvailablePacks, resolveActivePacks } from '../src/packs/index.ts';
import {
  autoStampUeIds,
  compileBoard,
  compileBoardSource,
  generateUtilityCss,
  rewriteCssForShadowDom,
} from '../src/compiler/index.ts';
import { detachComponent, extractComponent, upsertComponent } from '../src/compiler/parts.ts';
import { runDoctor } from '../src/cli/doctor.ts';
import { CANVAS_RESOURCE_URI, createDesignMcpServer, MCP_APP_MIME } from '../src/mcp/server.ts';
import { initUeSpecFromTemplate, listUeSpecTemplates } from '../src/spec-template/index.ts';
import { bundleDirectoryToIife, transformEsmToInlineModule } from '../scripts/build.mjs';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Storage & Atomic OCC Persistence', () => {
  it('initializes .design/ workspace and performs board CRUD + OCC rev checks', () => {
    const ws = makeTempDir('ag-design-ws-');
    const manifest = ensureDesignWorkspace(ws, { title: 'Checkout Flow' });
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.rev, 1);

    const { board: b1 } = upsertBoard(ws, {
      id: 'home',
      label: '01 Home',
      platform: 'ios',
      html: '<main data-ue-id="root"><h1 data-ue-id="title">Welcome</h1><button data-ue-id="cta">Continue</button></main>',
    });
    assert.equal(b1.w, 393);
    assert.equal(b1.h, 852);

    const { board: b2 } = copyBoard(ws, 'home', 'checkout', { label: '02 Checkout' });
    assert.equal(b2.id, 'checkout');
    assert.ok(b2.x > b1.x);

    const revNow = readManifest(ws).rev;
    // Stale expectedRev must return OCC conflict cleanly
    const conflict = applyOps(ws, [{ type: 'board.move', boardId: 'home', x: 200, y: 120 }], {
      expectedRev: revNow - 1,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict?.actualRev, revNow);

    // Valid ops update board geometry, FlowEdge with branches[], tweaks, and comments
    const applied = applyOps(
      ws,
      [
        { type: 'board.move', boardId: 'home', x: 200, y: 120 },
        {
          type: 'edge.upsert',
          edge: {
            id: 'e1',
            sourceBoardId: 'home',
            sourceUeId: 'cta',
            trigger: 'tap',
            branches: [
              { id: 'br1', label: 'Signed in', targetBoardId: 'checkout', transition: 'push' },
            ],
          },
        },
        { type: 'tweak.set', key: 'radiusCard', value: 18 },
        {
          type: 'comment.upsert',
          thread: {
            id: 'c1',
            anchor: {
              boardId: 'home',
              screenLabel: '01 Home',
              ueId: 'cta',
              astPath: 'main[0]/button[0]',
              fingerprint: { tag: 'button', relRect: [0.1, 0.8, 0.8, 0.08] },
            },
            relX: 0.5,
            relY: 0.84,
            text: 'Increase padding slightly',
            resolved: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            replies: [],
          },
        },
      ],
      { expectedRev: revNow },
    );

    assert.equal(applied.ok, true);
    assert.equal(applied.rev, revNow + 1);
    const updatedManifest = readManifest(ws);
    assert.equal(updatedManifest.boards.home?.x, 200);
    assert.equal(updatedManifest.edges.e1?.branches.length, 1);
    assert.equal(readTweaks(ws).controls[0]?.value, 18);
    assert.match(compileTweaksToCss(readTweaks(ws)), /@layer tweaks/);
    assert.equal(readComments(ws).threads.c1?.text, 'Increase padding slightly');
  });

  it('performs surgical <style id="ue-overrides"> and balanced text patching with OCC hash guard', () => {
    const html = `<section data-ue-id="wrap"><div data-ue-id="card"><div data-ue-id="inner">Old</div></div><p data-ue-id="copy">Hello <b>world</b></p></section>`;
    const textPatched = patchElementTextInHtml(html, 'copy', 'New <safe> & copy');
    assert.match(textPatched, /<p data-ue-id="copy">New &lt;safe&gt; &amp; copy<\/p>/);
    assert.match(textPatched, /<div data-ue-id="inner">Old<\/div>/);

    const style1 = patchElementStylesInHtml(textPatched, 'card', {
      padding: '16px',
      'border-radius': '12px',
    });
    assert.match(style1, /<style id="ue-overrides">/);
    assert.match(style1, /\[data-ue-id="card"\]/);
    assert.match(style1, /padding: 16px;/);

    const style2 = patchElementStylesInHtml(style1, 'card', {
      padding: '24px',
      'border-radius': null,
    });
    assert.match(style2, /padding: 24px;/);
    assert.doesNotMatch(style2, /border-radius:/);

    const ws = makeTempDir('ag-design-patch-');
    const { board } = upsertBoard(ws, { id: 'b1', html });
    assert.throws(
      () => patchBoard(ws, { boardId: 'b1', expectedContentHash: 'deadbeef0000', textPatch: { ueId: 'copy', text: 'x' } }),
      /OCC contentHash conflict/,
    );
    const { board: patched } = patchBoard(ws, {
      boardId: 'b1',
      expectedContentHash: board.contentHash,
      textPatch: { ueId: 'copy', text: 'Updated Copy' },
      stylePatch: { ueId: 'card', styles: { gap: '12px' } },
    });
    assert.notEqual(patched.contentHash, board.contentHash);
  });

  it('streams binary assets in chunks with sha256 verification', () => {
    const ws = makeTempDir('ag-design-asset-');
    ensureDesignWorkspace(ws);
    const payload = Buffer.alloc(1500, 0x42);
    writeFileSync(join(ws, '.design', 'assets', '3d', 'model.glb'), payload);

    const c1 = readAssetChunk(ws, 'assets/3d/model.glb', 0, 1000);
    assert.equal(c1.length, 1000);
    assert.equal(c1.done, false);
    assert.equal(c1.mimeType, 'model/gltf-binary');

    const c2 = readAssetChunk(ws, 'assets/3d/model.glb', 1000, 1000);
    assert.equal(c2.length, 500);
    assert.equal(c2.done, true);

    const rebuilt = Buffer.concat([
      Buffer.from(c1.base64Chunk, 'base64'),
      Buffer.from(c2.base64Chunk, 'base64'),
    ]);
    assert.equal(rebuilt.length, 1500);
    assert.equal(c1.sha256, c2.sha256);
  });
});

describe('Extensible Design Pack Resolver', () => {
  it('resolves extends chains, 3-tier precedence (builtin < user < workspace), and detects cycles', () => {
    const root = makeTempDir('ag-packs-');
    const pluginRoot = join(root, 'plugin');
    const userPacks = join(root, 'user-packs');
    const workspaceRoot = join(root, 'workspace');

    const prevEnv = process.env.AGY_DESIGN_PACKS_DIR;
    process.env.AGY_DESIGN_PACKS_DIR = userPacks;

    try {
      // Builtin base pack
      const baseDir = join(pluginRoot, 'packs', 'base-ios');
      mkdirSync(baseDir, { recursive: true });
      writeFileSync(join(baseDir, 'pack.json'), JSON.stringify({ id: 'base-ios', kind: 'platform', era: '2025' }));
      writeFileSync(join(baseDir, 'tokens.css'), ':host { --touch-min: 44px; --bg: #fff; }');
      writeFileSync(
        join(baseDir, 'rules.json'),
        JSON.stringify({ rules: [{ id: 'IOS-TOUCH', severity: 'P0', minPx: 44 }] }),
      );
      writeFileSync(join(baseDir, 'guidance.md'), '# Base iOS Guidance');

      // Builtin child pack extending base
      const childDir = join(pluginRoot, 'packs', 'ios-26');
      mkdirSync(childDir, { recursive: true });
      writeFileSync(
        join(childDir, 'pack.json'),
        JSON.stringify({ id: 'ios-26', kind: 'platform', era: '2026', extends: 'base-ios' }),
      );
      writeFileSync(join(childDir, 'tokens.css'), '@layer pack { :host { --glass-blur: 24px; } }');
      writeFileSync(
        join(childDir, 'rules.json'),
        JSON.stringify([{ id: 'IOS-GLASS', severity: 'P0' }, { id: 'IOS-TOUCH', severity: 'P0', minPx: 48 }]),
      );
      writeFileSync(join(childDir, 'guidance.md'), '# iOS 26 Liquid Glass');

      // Workspace override of ios-26 (highest precedence)
      const wsOverrideDir = join(workspaceRoot, '.design', 'packs', 'ios-26');
      mkdirSync(wsOverrideDir, { recursive: true });
      writeFileSync(
        join(wsOverrideDir, 'pack.json'),
        JSON.stringify({ id: 'ios-26', kind: 'platform', era: '2026-custom', extends: 'base-ios' }),
      );
      writeFileSync(join(wsOverrideDir, 'tokens.css'), ':host { --glass-blur: 28px; }');

      // Cyclic packs in user tier
      const cycA = join(userPacks, 'cyc-a');
      const cycB = join(userPacks, 'cyc-b');
      mkdirSync(cycA, { recursive: true });
      mkdirSync(cycB, { recursive: true });
      writeFileSync(join(cycA, 'pack.json'), JSON.stringify({ id: 'cyc-a', kind: 'aesthetic', extends: 'cyc-b' }));
      writeFileSync(join(cycB, 'pack.json'), JSON.stringify({ id: 'cyc-b', kind: 'aesthetic', extends: 'cyc-a' }));

      const available = listAvailablePacks(pluginRoot, workspaceRoot);
      const ios26 = available.find((p) => p.id === 'ios-26');
      assert.equal(ios26?.source, 'workspace');
      assert.equal(ios26?.era, '2026-custom');

      const resolved = resolveActivePacks(pluginRoot, workspaceRoot, ['ios-26']);
      assert.deepEqual(
        resolved.packs.map((p) => p.id),
        ['base-ios', 'ios-26'],
      );
      assert.match(resolved.mergedTokensCss, /--touch-min: 44px;/);
      assert.match(resolved.mergedTokensCss, /--glass-blur: 28px;/);
      assert.match(resolved.mergedGuidance, /Base iOS Guidance/);

      const cycRes = resolveActivePacks(pluginRoot, workspaceRoot, ['cyc-a']);
      assert.ok(cycRes.warnings.some((w) => w.includes('Cycle detected')));
    } finally {
      if (prevEnv === undefined) delete process.env.AGY_DESIGN_PACKS_DIR;
      else process.env.AGY_DESIGN_PACKS_DIR = prevEnv;
    }
  });
});

describe('6-Stage Zero-CDN Board Compiler', () => {
  it('strips external CDNs/iframes, blocks eval(), stamps data-ue-id, rewrites CSS, and inlines local assets', () => {
    const ws = makeTempDir('ag-compiler-');
    ensureDesignWorkspace(ws);
    writeFileSync(join(ws, '.design', 'assets', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>');
    writeFileSync(join(ws, '.design', 'assets', 'big.png'), Buffer.alloc(140 * 1024, 1));

    const html = `<!doctype html>
<html>
<head>
  <script src="https://cdn.example.com/bad.js"></script>
  <link rel="stylesheet" href="https://fonts.example.com/font.css" />
  <style>
    :root { --x: 1; }
    body { height: 100vh; width: 100vw; }
    @media (max-width: 480px) { .card { padding: 8px; } }
  </style>
</head>
<body>
  <section class="flex flex-col gap-4 p-4 rounded-xl bg-[#FAF9F5]">
    <h1 class="text-2xl font-bold">Title</h1>
    <img src="../assets/dot.svg" alt="dot" />
    <img src="../assets/big.png" alt="big" />
    <svg viewBox="0 0 10 10"><path d="M0 0L10 10" /></svg>
    <iframe src="https://example.com"></iframe>
  </section>
  <script>eval("1+1")</script>
</body>
</html>`;

    upsertBoard(ws, { id: 'screen1', html });
    const compiled = compileBoard(ws, 'screen1');

    assert.doesNotMatch(compiled.html, /cdn\.example\.com/);
    assert.doesNotMatch(compiled.html, /<iframe/i);
    assert.ok(compiled.diagnostics.some((d) => d.code === 'CSP_STRIP_EXTERNAL_SCRIPT'));
    assert.ok(compiled.diagnostics.some((d) => d.code === 'CSP_STRIP_EXTERNAL_LINK'));
    assert.ok(compiled.diagnostics.some((d) => d.code === 'CSP_STRIP_IFRAME'));
    assert.ok(compiled.diagnostics.some((d) => d.code === 'CSP_FORBIDDEN_EVAL'));
    assert.equal(compiled.js, '');

    // Auto-stamped data-ue-id (excluding inner SVG <path>)
    assert.ok(compiled.ueIdIndex.length >= 4);
    assert.doesNotMatch(compiled.html, /<path[^>]*data-ue-id/);

    // Utility CSS + Shadow DOM CSS rewrites
    assert.match(compiled.css, /@container ag-board \(max-width: 480px\)/);
    assert.match(compiled.css, /100cqh/);
    assert.match(compiled.css, /100cqw/);
    assert.match(compiled.css, /:host, \.ag-board-root/);
    assert.match(compiled.css, /display: flex;/);

    // Small asset inlined as data URI, large asset marked for chunking
    assert.match(compiled.html, /data:image\/svg\+xml;base64,/);
    assert.match(compiled.html, /data-ag-asset="assets\/big\.png"/);
    assert.equal(compiled.externalAssets.length, 1);

    // Second compile hits disk cache identically
    const cached = compileBoard(ws, 'screen1');
    assert.deepEqual(cached, compiled);

    // Pure unit checks on helpers
    const stamped = autoStampUeIds('<div><span>Hi</span></div>');
    assert.equal(stamped.ueIdIndex.length, 2);
    assert.match(generateUtilityCss('<div class="grid grid-cols-3 gap-2"></div>'), /repeat\(3/);
    assert.match(rewriteCssForShadowDom('@media (min-width: 600px) { .a { height: 50dvh; } }'), /50cqh/);
  });

  it('compiles 3D .scene.json boards cleanly into webgl-3d artifacts', () => {
    const artifact = compileBoardSource(JSON.stringify({ glb: 'assets/3d/hero.glb', primitives: [] }), {
      boardId: 'hero3d',
      renderMode: 'webgl-3d',
    });
    assert.equal(artifact.renderMode, 'webgl-3d');
    assert.match(artifact.html, /<ag-three-stage/);
    assert.equal(artifact.diagnostics.length, 0);
  });
});

describe('Build Bundler, Doctor & MCP JSON-RPC Server', () => {
  it('retains meaningful whitespace when compacting type padding', () => {
    const dir = mkdtempSync(join(tmpdir(), 'design-padding-'));
    try {
      writeFileSync(join(dir,'sample.ts'), 'export const title: string = "A    B";\nexport const note: string = `line\\n  padded  文本`;');
      const bundle=bundleDirectoryToIife(dir,['./sample.js'],'__PAD__');
      assert.ok(bundle.includes('"A    B"') && bundle.includes('  padded  文本'));
      assert.ok(!bundle.includes('title         ='));
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });

  it('bundles ESM modules into collision-free offline IIFE via build.mjs', () => {
    const dir = makeTempDir('ag-bundle-');
    writeFileSync(
      join(dir, 'math.ts'),
      'export const scale = 2;\nexport function mul(a: number, b: number): number { return a * b * scale; }\n',
    );
    writeFileSync(
      join(dir, 'canvas-app.ts'),
      "import { mul } from './math.ts';\nexport const answer = mul(3, 4);\n",
    );
    const transformed = transformEsmToInlineModule("import { a as b } from './x.ts';\nexport const v = b;", './main.js');
    assert.match(transformed, /const \{ a: b \} = __agReq\("\.\/x\.js"\)/);

    const iife = bundleDirectoryToIife(dir, ['./canvas-app.js'], '__TEST_APP__');
    assert.match(iife, /__agDef\("\.\/math\.js"/);
    assert.match(iife, /__agDef\("\.\/canvas-app\.js"/);
    assert.doesNotMatch(iife, /<\/script>/i);
  });

  it('runs doctor and returns structured capability report', () => {
    const report = runDoctor();
    assert.equal(report.node.supported, true);
    assert.equal(report.capabilities.localCanvas, true);
    assert.equal(report.capabilities.staticEval, true);
  });

  it('handles full MCP JSON-RPC initialize, tools/list, resources/read, and app-only round-trip', async () => {
    const ws = makeTempDir('ag-mcp-ws-');
    const server = createDesignMcpServer({ defaultWorkspaceRoot: ws });

    const init = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    })) as { result: { capabilities: Record<string, unknown> } };
    assert.ok(init.result.capabilities.tools);
    assert.ok(init.result.capabilities.resources);

    const toolsRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    })) as {
      result: {
        tools: Array<{
          name: string;
          inputSchema?: { properties?: Record<string, { enum?: string[] }> };
          _meta?: Record<string, unknown>;
        }>;
      };
    };

    assert.equal(toolsRes.result.tools.length, 44, `Expected 44 registered MCP tools, got ${toolsRes.result.tools.length}`);

    assert.ok(toolsRes.result.tools.some(t=>t.name==='design_set_direction'));
    assert.ok(toolsRes.result.tools.some(t=>t.name==='design_record_review'));
    const openTool = toolsRes.result.tools.find((t) => t.name === 'design_open_canvas');
    assert.ok(openTool);
    const agUi = openTool._meta?.['com.google.antigravity/ui'] as { entrypoints: Array<Record<string, unknown>> };
    assert.equal(agUi.entrypoints[0]?.type, 'aux_pane');
    assert.equal(agUi.entrypoints[0]?.hideFloatingComposer, true);
    assert.equal(agUi.entrypoints[1]?.type, 'global');

    const appOnlyTools = toolsRes.result.tools.filter((t) => t.name.startsWith('design_app_'));
    assert.equal(appOnlyTools.length, 13);
    for (const tool of appOnlyTools) {
      assert.deepEqual((tool._meta?.ui as { visibility: string[] }).visibility, ['app']);
    }

    const createProjectTool = toolsRes.result.tools.find((t) => t.name === 'design_create_project');
    assert.ok(createProjectTool, 'design_create_project must be registered');
    assert.deepEqual((createProjectTool._meta?.ui as { visibility: string[] }).visibility, ['model', 'app']);

    const linkProjectTool = toolsRes.result.tools.find((t) => t.name === 'design_link_project');
    assert.ok(linkProjectTool, 'design_link_project must be registered');
    assert.deepEqual((linkProjectTool._meta?.ui as { visibility: string[] }).visibility, ['model', 'app']);

    const initSpecTool = toolsRes.result.tools.find((t) => t.name === 'design_init_spec_from_template');
    assert.ok(initSpecTool);
    assert.deepEqual((initSpecTool._meta?.ui as { visibility: string[] }).visibility, ['model', 'app']);

    const upsertBoardTool = toolsRes.result.tools.find((t) => t.name === 'design_upsert_board');
    assert.ok(upsertBoardTool);
    assert.deepEqual((upsertBoardTool._meta?.ui as { visibility: string[] }).visibility, ['model', 'app']);

    const importClaudeTool = toolsRes.result.tools.find((t) => t.name === 'design_import_claude');
    assert.ok(importClaudeTool, 'design_import_claude must be registered');
    assert.deepEqual((importClaudeTool._meta?.ui as { visibility: string[] }).visibility, ['model', 'app']);

    const exportTool = toolsRes.result.tools.find((t) => t.name === 'design_export');
    assert.ok(exportTool);
    const exportFormats = exportTool.inputSchema?.properties?.format?.enum ?? [];
    for (const fmt of ['claude-design', 'claude-bundle', 'claude-canvas-html', 'claude-design-system']) {
      assert.ok(exportFormats.includes(fmt), `design_export format enum must include ${fmt}`);
    }

    // Verify design_app_prompt_agent gracefully falls back when LS env vars are absent
    const prevLs = process.env.ANTIGRAVITY_LS_ADDRESS;
    const prevCsrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
    delete process.env.ANTIGRAVITY_LS_ADDRESS;
    delete process.env.ANTIGRAVITY_CSRF_TOKEN;
    try {
      const promptRes = (await server.handleMessage({
        jsonrpc: '2.0',
        id: 299,
        method: 'tools/call',
        params: { name: 'design_app_prompt_agent', arguments: { prompt: 'Design an iOS onboarding flow' } },
      })) as { result: { structuredContent: { dispatched: boolean; mode: string; prompt: string } } };
      assert.equal(promptRes.result.structuredContent.dispatched, false);
      assert.equal(promptRes.result.structuredContent.mode, 'clipboard_fallback');
      assert.equal(promptRes.result.structuredContent.prompt, 'Design an iOS onboarding flow');
    } finally {
      if (prevLs !== undefined) process.env.ANTIGRAVITY_LS_ADDRESS = prevLs;
      if (prevCsrf !== undefined) process.env.ANTIGRAVITY_CSRF_TOKEN = prevCsrf;
    }

    const resRead = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: CANVAS_RESOURCE_URI },
    })) as { result: { contents: Array<{ mimeType: string; text: string }> } };
    assert.equal(resRead.result.contents[0]?.mimeType, MCP_APP_MIME);
    assert.ok((resRead.result.contents[0]?.text.length ?? 0) > 20);

    // Entrypoint launch with empty {}
    const opened = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'design_open_canvas', arguments: {} },
    })) as { result: { content: Array<{ text: string }>; structuredContent: Record<string, unknown> } };
    assert.match(opened.result.content[0]?.text ?? '', /^Canvas ready for /);
    assert.ok(Buffer.byteLength(JSON.stringify(opened.result.structuredContent), 'utf8') < 32 * 1024);

    // Upsert board -> hydrate via app-only tool -> apply op -> poll revision
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: { id: 'b1', html: '<div data-ue-id="hero">Hello</div>' },
      },
    });

    const hydrated = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'design_app_get_boards', arguments: { boardIds: ['b1'] } },
    })) as { result: { structuredContent: { rev: number; boards: Array<{ boardId: string; html: string }> } } };
    assert.equal(hydrated.result.structuredContent.boards.length, 1);
    assert.match(hydrated.result.structuredContent.boards[0]!.html, /data-ue-id="hero"/);

    const pollSame = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'design_app_poll_revision', arguments: { lastRev: hydrated.result.structuredContent.rev } },
    })) as { result: { structuredContent: { unchanged: boolean } } };
    assert.equal(pollSame.result.structuredContent.unchanged, true);

    const opRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'design_app_apply_ops',
        arguments: {
          expectedRev: hydrated.result.structuredContent.rev,
          ops: [{ type: 'el.setText', boardId: 'b1', ueId: 'hero', text: 'Updated Live' }],
        },
      },
    })) as { result: { structuredContent: { ok: boolean; rev: number } } };
    assert.equal(opRes.result.structuredContent.ok, true);
    assert.equal(opRes.result.structuredContent.rev, hydrated.result.structuredContent.rev + 1);
    assert.match(readFileSync(join(ws, '.design', 'boards', 'b1.html'), 'utf8'), /Updated Live/);

    // Smart auto-placement: first board at (0, 0), second board at (b1.x + b1.w + 80, 0), update preserves x/y
    const b1Check = readManifest(ws).boards['b1']!;
    assert.equal(b1Check.x, 0);
    assert.equal(b1Check.y, 0);

    const b2Res = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: {
          id: 'b2',
          platform: 'web',
          w: 1280,
          h: 800,
          html: '<script src="https://cdn.example.com/slop.js"></script><div data-ue-id="bad">Eval</div>',
        },
      },
    })) as { result: { structuredContent: { board: { x: number; y: number; w: number } } } };
    assert.equal(b2Res.result.structuredContent.board.x, b1Check.x + b1Check.w + 80);
    assert.equal(b2Res.result.structuredContent.board.y, 0);

    // Updating existing board b2 without x/y preserves its existing coordinates
    const b2UpdateRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'design_upsert_board',
        arguments: {
          id: 'b2',
          html: '<script src="https://cdn.example.com/slop.js"></script><div data-ue-id="bad">Updated Eval</div>',
        },
      },
    })) as { result: { structuredContent: { board: { x: number; y: number } } } };
    assert.equal(b2UpdateRes.result.structuredContent.board.x, b1Check.x + b1Check.w + 80);
    assert.equal(b2UpdateRes.result.structuredContent.board.y, 0);

    // Rich model-visible content in design_probe includes rule IDs, messages, and fixHints
    const probeRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'design_probe',
        arguments: { boardIds: ['b2'], layers: [1] },
      },
    })) as { result: { content: Array<{ type: string; text: string }>; structuredContent: { passed: boolean } } };
    assert.equal(probeRes.result.structuredContent.passed, false);
    const probeText = probeRes.result.content[0]?.text ?? '';
    assert.match(probeText, /\[P0\]\s+b2\s+L1-CSP-EXT/);
    assert.match(probeText, /Fix:/);
  });
});

describe('UE Spec Template Compiler & MCP Tool', () => {
  it('lists platform UE spec templates cleanly', () => {
    const templates = listUeSpecTemplates(PLUGIN_ROOT);
    const ids = templates.map((t) => t.id);
    for (const requiredId of ['miniprogram', 'mobile-android', 'mobile-ios', 'web-saas']) {
      assert.ok(ids.includes(requiredId), `Expected template ${requiredId}`);
    }
  });

  it('compiles mobile-ios and web-saas templates with custom accent/density/corner/motion and generates 00-ue-spec-sheet.html', async () => {
    // 1. mobile-ios with compact density + pill corners + crisp motion + custom brandAccent
    const wsIos = makeTempDir('ag-spec-ios-');
    const iosRes = await initUeSpecFromTemplate(PLUGIN_ROOT, wsIos, {
      templateId: 'mobile-ios',
      brandName: 'Acme Wallet',
      brandAccent: '#d97757',
      density: 'compact',
      cornerStyle: 'pill',
      motionFeel: 'crisp',
    });

    assert.equal(iosRes.specBoardId, '00-ue-spec-sheet');
    assert.deepEqual(iosRes.activePacks, ['apple-ios@26-liquid-glass']);
    assert.ok(iosRes.tokenCount >= 35);

    const iosSpec = JSON.parse(readFileSync(iosRes.specPath, 'utf8')) as {
      brandName: string;
      defaults: { brandAccent: string; density: string; cornerStyle: string; motionFeel: string };
      spacing: { baseUnitPx: number; cardPaddingPx: number; scalePx: number[] };
      radii: { sm: number; md: number; lg: number; xl: number };
      motion: { durationsMs: { fast: number; normal: number; slow: number } };
    };
    assert.equal(iosSpec.brandName, 'Acme Wallet');
    assert.equal(iosSpec.defaults.brandAccent, '#D97757');
    assert.equal(iosSpec.spacing.cardPaddingPx % iosSpec.spacing.baseUnitPx, 0);
    assert.ok(iosSpec.spacing.cardPaddingPx <= 16);
    assert.ok(iosSpec.radii.md >= 16);
    assert.ok(iosSpec.motion.durationsMs.normal < 320);

    const iosTokensCss = readFileSync(iosRes.tokensCssPath, 'utf8');
    assert.match(iosTokensCss, /@layer tokens/);
    assert.match(iosTokensCss, /--color-accent: #D97757;/);
    assert.match(iosTokensCss, /--text-large-title: 34px;/);
    assert.match(iosTokensCss, /--leading-body: 22px;/);
    assert.match(iosTokensCss, /--space-card:/);
    assert.match(iosTokensCss, /--radius-md:/);
    assert.match(iosTokensCss, /--dur-fast:/);
    assert.match(iosTokensCss, /--ease-snappy:/);

    const iosTweaks = readTweaks(wsIos);
    assert.ok(iosTweaks.controls.some((c) => c.key === 'brandAccent' && c.value === '#D97757'));

    const specBoardHtml = readFileSync(join(wsIos, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
    assert.doesNotMatch(specBoardHtml, /https?:\/\//i);
    assert.match(specBoardHtml, /data-ue-id="spec-root"/);
    assert.match(specBoardHtml, /data-screen-label="00 UE Spec Sheet"/);
    assert.match(specBoardHtml, /var\(--color-accent\)/);
    assert.match(specBoardHtml, /var\(--dur-fast\)/);

    const manifestIos = readManifest(wsIos);
    assert.equal(manifestIos.boards['00-ue-spec-sheet']?.x, 0);
    assert.equal(manifestIos.boards['00-ue-spec-sheet']?.y, 0);
    assert.deepEqual(manifestIos.activePacks, ['apple-ios@26-liquid-glass']);

    // 2. web-saas via MCP tool design_init_spec_from_template with spacious + sharp + reduced motion
    const wsWeb = makeTempDir('ag-spec-web-');
    const server = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: wsWeb });

    const listRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: { name: 'design_list_spec_templates', arguments: {} },
    })) as { result: { structuredContent: { templates: Array<{ id: string }> } } };
    assert.equal(listRes.result.structuredContent.templates.length >= 4, true);

    const initWebRes = (await server.handleMessage({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'design_init_spec_from_template',
        arguments: {
          templateId: 'web-saas',
          brandName: 'Acme Analytics',
          brandAccent: '#1e40af',
          density: 'spacious',
          cornerStyle: 'sharp',
          motionFeel: 'reduced',
        },
      },
    })) as { result: { structuredContent: { specPath: string; specBoardId: string; activePacks: string[] } } };

    assert.equal(initWebRes.result.structuredContent.specBoardId, '00-ue-spec-sheet');
    assert.deepEqual(initWebRes.result.structuredContent.activePacks, ['web@wcag2.2']);

    const webSpec = JSON.parse(readFileSync(initWebRes.result.structuredContent.specPath, 'utf8')) as {
      radii: { sm: number; md: number; lg: number };
      motion: { durationsMs: { fast: number; normal: number; slow: number }; easings: { standard: string } };
      spacing: { pageMarginPx: number };
    };
    assert.ok(webSpec.radii.md <= 4);
    assert.equal(webSpec.motion.durationsMs.normal, 0);
    assert.equal(webSpec.motion.easings.standard, 'linear');
    assert.ok(webSpec.spacing.pageMarginPx >= 40);

    // 3. custom-blank (omitted templateId) + customSpec deep-merge for bespoke user+LLM visual language
    const wsCustom = makeTempDir('ag-spec-custom-');
    const customServer = createDesignMcpServer({ pluginRoot: PLUGIN_ROOT, defaultWorkspaceRoot: wsCustom });
    const customRes = (await customServer.handleMessage({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: {
        name: 'design_init_spec_from_template',
        arguments: {
          brandName: 'Solstice Journal',
          customSpec: {
            styleBrief: 'Warm editorial brutalism with crisp 1px ink borders and emerald focus accent.',
            activePacks: ['editorial-paper'],
            colors: {
              light: { bgCanvas: '#FBF8F1', accent: '#0F766E' },
              dark: { bgCanvas: '#12110F', accent: '#2DD4BF' },
            },
            typography: {
              fontSans: '"Newsreader", Georgia, serif',
              scale: [
                { name: 'display', sizePx: 44, lineHeightPx: 50, weight: 700, trackingEm: -0.02 },
                { name: 'body', sizePx: 16, lineHeightPx: 26, weight: 400, trackingEm: 0 },
              ],
            },
            spacing: { baseUnitPx: 8, cardPaddingPx: 24 },
            radii: { md: 2, lg: 4 },
            motion: { durationsMs: { normal: 160 } },
          },
        },
      },
    })) as { result: { structuredContent: { specPath: string; designMdPath: string; tokensCssPath: string; activePacks: string[] } } };

    assert.deepEqual(customRes.result.structuredContent.activePacks, ['editorial-paper']);
    const customSpec = JSON.parse(readFileSync(customRes.result.structuredContent.specPath, 'utf8')) as {
      templateId: string;
      styleBrief: string;
      colors: { light: Record<string, string>; dark: Record<string, string> };
      spacing: { baseUnitPx: number; cardPaddingPx: number };
      radii: { md: number; lg: number };
      motion: { durationsMs: { normal: number } };
    };
    assert.equal(customSpec.templateId, 'custom-blank');
    assert.match(customSpec.styleBrief, /editorial brutalism/i);
    assert.equal(customSpec.colors.light.bgCanvas, '#FBF8F1');
    assert.equal(customSpec.colors.light.accent, '#0F766E');
    assert.equal(customSpec.colors.dark.accent, '#2DD4BF');
    assert.equal(customSpec.spacing.baseUnitPx, 8);
    assert.equal(customSpec.spacing.cardPaddingPx, 24);
    assert.equal(customSpec.radii.md, 2);
    assert.equal(customSpec.motion.durationsMs.normal, 160);

    const customDesignMd = readFileSync(customRes.result.structuredContent.designMdPath, 'utf8');
    assert.match(customDesignMd, /Design-to-Code Variable Binding Contract/);
    assert.match(customDesignMd, /editorial brutalism/i);
    const customTokensCss = readFileSync(customRes.result.structuredContent.tokensCssPath, 'utf8');
    assert.match(customTokensCss, /--color-bg-canvas: #FBF8F1;/);
    assert.match(customTokensCss, /--text-display: 44px;/);
  });

  it('deep-merges layoutAndTypographyGuardrails, emits Latin-first CJK CSS, and produces a clean <=500-line spec sheet', async () => {
    const ws = makeTempDir('ag-spec-cjk-');
    const res = await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'custom-blank',
      brandName: 'Editorial Studio',
      customSpec: {
        typography: {
          fontSans: '"Inter", -apple-system, sans-serif',
        },
        layoutAndTypographyGuardrails: {
          maxDistinctFontSizes: 5,
          minNegativeSpacePct: { editorial: 42 },
          cjkMixedRules: { minBodyLineHeight: 1.75 },
          tableNumericRules: { rowHeightPx: { compact: 32 } },
        },
      },
    });

    const spec = JSON.parse(readFileSync(res.specPath, 'utf8')) as {
      typography: { fontSans: string };
      layoutAndTypographyGuardrails: {
        maxDistinctFontSizes: number;
        maxFontFamilies: number;
        forbidGridAutoFlowDense: boolean;
        minNegativeSpacePct: { editorial: number; mobile: number; saasBento: number; proTelemetry: number };
        cjkMixedRules: { latinFirstFontStack: boolean; minBodyLineHeight: number; maxSmallTextWeightPx14: number; maxProseMeasureEm: number };
        tableNumericRules: { align: string; tabularNums: boolean; rowHeightPx: { compact: number; default: number; rich: number } };
        dynamicTypeScaleResilience: number;
      };
    };

    // Deep-merge preserved overrides AND untouched sibling defaults
    assert.equal(spec.layoutAndTypographyGuardrails.maxDistinctFontSizes, 5);
    assert.equal(spec.layoutAndTypographyGuardrails.maxFontFamilies, 3);
    assert.equal(spec.layoutAndTypographyGuardrails.forbidGridAutoFlowDense, true);
    assert.equal(spec.layoutAndTypographyGuardrails.minNegativeSpacePct.editorial, 42);
    assert.equal(spec.layoutAndTypographyGuardrails.minNegativeSpacePct.mobile, 30);
    assert.equal(spec.layoutAndTypographyGuardrails.cjkMixedRules.minBodyLineHeight, 1.75);
    assert.equal(spec.layoutAndTypographyGuardrails.cjkMixedRules.maxProseMeasureEm, 38);
    assert.equal(spec.layoutAndTypographyGuardrails.tableNumericRules.rowHeightPx.compact, 32);
    assert.equal(spec.layoutAndTypographyGuardrails.tableNumericRules.rowHeightPx.default, 44);
    assert.equal(spec.layoutAndTypographyGuardrails.dynamicTypeScaleResilience, 1.35);

    // Latin font stays BEFORE CJK fallback
    const latinIdx = spec.typography.fontSans.indexOf('Inter');
    const cjkIdx = spec.typography.fontSans.indexOf('PingFang SC');
    assert.ok(latinIdx >= 0 && cjkIdx > latinIdx, 'Latin font must precede CJK fallback');

    // tokens.css includes CJK optical rules, rem + unitless lh tokens, tabular-nums, and .clamp-2
    const tokensCss = readFileSync(res.tokensCssPath, 'utf8');
    assert.match(tokensCss, /:lang\(zh\), \.cjk-prose/);
    assert.match(tokensCss, /line-height: 1\.75;/);
    assert.match(tokensCss, /line-break: strict;/);
    assert.match(tokensCss, /text-spacing-trim: trim-start;/);
    assert.match(tokensCss, /text-autospace: normal;/);
    assert.match(tokensCss, /font-feature-settings: "halt" 1;/);
    assert.match(tokensCss, /font-variant-numeric: tabular-nums lining-nums;/);
    assert.match(tokensCss, /\.clamp-2/);
    assert.match(tokensCss, /--text-body-rem: 1rem;/);
    assert.match(tokensCss, /--lh-body: 1\.5;/);

    // DESIGN.md summarizes active guardrails cleanly (zero [object Object])
    const designMd = readFileSync(res.designMdPath, 'utf8');
    assert.doesNotMatch(designMd, /\[object Object\]/);
    assert.match(designMd, /layoutAndTypographyGuardrails/);
    assert.match(designMd, /Latin-first/);
    assert.match(designMd, /`1\.35x` Dynamic Type/);

    // 00-ue-spec-sheet.html is <= 500 lines, zero CDN, zero dense grid, reduced-motion safe, >=12px floor
    const specHtml = readFileSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html'), 'utf8');
    assert.ok(specHtml.split('\n').length <= 500, '00-ue-spec-sheet.html must stay <= 500 lines');
    assert.doesNotMatch(specHtml, /https?:\/\//i);
    assert.doesNotMatch(specHtml, /grid-auto-flow\s*:\s*dense/i);
    assert.doesNotMatch(specHtml, /font-size\s*:\s*1[01]px/i);
    assert.match(specHtml, /@media\s*\(prefers-reduced-motion:\s*reduce\)/i);
    assert.match(specHtml, /data-ue-id="spec-section-guardrails"/);
    assert.match(specHtml, /lang="zh"/);
  });

  it('deep-merges tableGuardrails, emits .ag-table-open & .ag-table-saas CSS, and lists all built-in packs', async () => {
    const ws = makeTempDir('ag-spec-tables-');
    const res = await initUeSpecFromTemplate(PLUGIN_ROOT, ws, {
      templateId: 'custom-blank',
      brandName: 'Ledger Studio',
      customSpec: {
        tableGuardrails: {
          maxDesktopVisibleColumns: 6,
          densityRowHeightsPx: { compact: [32, 36] },
          editorialOpenTableRules: { minColumnGutterPx: 20 },
        },
      },
    });

    const spec = JSON.parse(readFileSync(res.specPath, 'utf8')) as {
      tableGuardrails: {
        headerMatchesCellAlignment: boolean;
        rightAlignNumericColumns: boolean;
        requireTabularNums: boolean;
        requireOpaqueStickySurfaces: boolean;
        requireSeparateBorderCollapse: boolean;
        maxDesktopVisibleColumns: number;
        maxMobileStickyColPct: number;
        minTouchTargetPx: number;
        densityRowHeightsPx: { compact: [number, number]; default: [number, number]; comfortable: [number, number] };
        editorialOpenTableRules: {
          forbidHeaderBg: boolean;
          forbidVerticalBorders: boolean;
          forbidLastRowBottomBorder: boolean;
          requireVerticalAlignTop: boolean;
          flushLeftWithProse: boolean;
          minColumnGutterPx: number;
        };
      };
    };

    assert.equal(spec.tableGuardrails.maxDesktopVisibleColumns, 6);
    assert.equal(spec.tableGuardrails.requireOpaqueStickySurfaces, true);
    assert.equal(spec.tableGuardrails.requireSeparateBorderCollapse, true);
    assert.deepEqual(spec.tableGuardrails.densityRowHeightsPx.compact, [32, 36]);
    assert.deepEqual(spec.tableGuardrails.densityRowHeightsPx.default, [42, 50]);
    assert.equal(spec.tableGuardrails.editorialOpenTableRules.minColumnGutterPx, 20);
    assert.equal(spec.tableGuardrails.editorialOpenTableRules.forbidHeaderBg, true);
    assert.equal(spec.tableGuardrails.editorialOpenTableRules.forbidLastRowBottomBorder, true);
    assert.equal(spec.tableGuardrails.editorialOpenTableRules.flushLeftWithProse, true);

    const tokensCss = readFileSync(res.tokensCssPath, 'utf8');
    assert.match(tokensCss, /\.ag-table-open/);
    assert.match(tokensCss, /padding: 12px 20px 12px 0;/);
    assert.match(tokensCss, /tbody tr:last-child td[\s\S]*border-bottom: 0;/);
    assert.match(tokensCss, /\.ag-table-saas/);
    assert.match(tokensCss, /border-collapse: separate;/);
    assert.match(tokensCss, /\.col-num \+ :not\(\.col-num\)/);
    assert.match(tokensCss, /\.status-dot/);
    assert.match(tokensCss, /\.val-null/);
    assert.match(tokensCss, /\.val-zero/);

    const designMd = readFileSync(res.designMdPath, 'utf8');
    assert.match(designMd, /Table Spectrum & Guardrails/);
    assert.match(designMd, /\.ag-table-open/);
    assert.match(designMd, /\.ag-table-saas/);

    // Built-in packs inventory (asserts all 13 packs including organic-lifestyle, luxury-commerce, expressive-consumer)
    const prevEnv = process.env.AGY_DESIGN_PACKS_DIR;
    process.env.AGY_DESIGN_PACKS_DIR = join(ws, '.no-user-packs');
    try {
      const packs = listAvailablePacks(PLUGIN_ROOT, ws);
      const packIds = packs.map((p) => p.id);
      assert.ok(packIds.length >= 13, `Expected >= 13 built-in packs, got ${packIds.length}: ${packIds.join(', ')}`);
      assert.ok(packIds.includes('minimal-workbench'), 'Expected minimal-workbench pack');
      assert.ok(packIds.includes('warm-async-workspace'), 'Expected warm-async-workspace pack');
      assert.ok(packIds.includes('organic-lifestyle'), 'Expected organic-lifestyle pack');
      assert.ok(packIds.includes('luxury-commerce'), 'Expected luxury-commerce pack');
      assert.ok(packIds.includes('expressive-consumer'), 'Expected expressive-consumer pack');
    } finally {
      if (prevEnv === undefined) delete process.env.AGY_DESIGN_PACKS_DIR;
      else process.env.AGY_DESIGN_PACKS_DIR = prevEnv;
    }
  });
});

describe('Artifact Management: Format v2, Lifecycle, <ag-part>, Assets & GC', () => {
  it('auto-scaffolds .design/.gitignore and keeps camera.set in .local/session.json with zero Git diff', () => {
    const ws = makeTempDir('ag-v2-cam-');
    ensureDesignWorkspace(ws, { title: 'Camera Hygiene' });
    const gi = readFileSync(join(ws, '.design', '.gitignore'), 'utf8');
    assert.match(gi, /\.local\//);
    assert.match(gi, /\.cache\//);
    assert.match(gi, /\.trash\//);
    assert.match(gi, /releases\/\*\/artifacts\//);

    const canvasBefore = readFileSync(join(ws, '.design', 'canvas.json'), 'utf8');
    const res = applyOps(ws, [{ type: 'camera.set', camera: { tx: 320, ty: -140, z: 1.5 } }]);
    assert.equal(res.ok, true);
    const canvasAfter = readFileSync(join(ws, '.design', 'canvas.json'), 'utf8');
    assert.equal(canvasAfter, canvasBefore, 'camera.set must NEVER mutate canvas.json');
    assert.deepEqual(readSessionState(ws).camera, { tx: 320, ty: -140, z: 1.5 });
    assert.deepEqual(readManifest(ws).defaultCamera, { tx: 320, ty: -140, z: 1.5 });
  });

  it('migrates v1 to Format v2 sharded storage, enforces ERR_BOARD_FROZEN, branches, promotes, and diffs', async () => {
    const ws = makeTempDir('ag-v2-mig-');
    ensureDesignWorkspace(ws, { title: 'Checkout v2' });
    upsertBoard(ws, {
      id: 'home',
      label: '01 Home',
      platform: 'ios',
      html: '<main data-ue-id="root"><h1 data-ue-id="title">Checkout</h1><button data-ue-id="pay">Pay</button></main>',
    });
    upsertBoard(ws, {
      id: 'done',
      label: '02 Done',
      platform: 'ios',
      html: '<main data-ue-id="root"><h1 data-ue-id="title">Success</h1></main>',
    });
    applyOps(ws, [
      {
        type: 'edge.upsert',
        edge: {
          id: 'e-pay',
          sourceBoardId: 'home',
          sourceUeId: 'pay',
          trigger: 'tap',
          branches: [{ id: 'b1', label: 'Paid', targetBoardId: 'done', transition: 'push' }],
        },
      },
    ]);

    const mig = await migrateTopologyToV2(ws);
    assert.equal(mig.migrated, true);
    assert.equal(mig.formatVersion, 2);
    assert.equal(mig.boardsMigrated, 2);
    assert.equal(detectTopologyFormat(ws), 2);
    assert.ok(existsSync(join(ws, '.design', 'project.json')));
    assert.ok(existsSync(join(ws, '.design', 'boards', 'home.meta.json')));
    assert.ok(existsSync(join(ws, '.design', 'flows', 'home.edges.json')));
    assert.equal(existsSync(join(ws, '.design', 'canvas.json')), false);

    const manifestV2 = readManifest(ws);
    assert.equal(manifestV2.formatVersion, 2);
    assert.match(manifestV2.boards.home?.uid ?? '', /^brd_[0-9a-f]{8}$/);
    assert.equal(manifestV2.edges['e-pay']?.branches[0]?.targetBoardId, 'done');

    // Approve & freeze board
    const approved = await setBoardStatus(ws, 'home', 'approved', { by: 'reviewer' });
    assert.equal(approved.status, 'approved');
    assert.throws(
      () => upsertBoard(ws, { id: 'home', html: '<div data-ue-id="x">Overwrite</div>' }),
      (err: Error & { code?: string }) => err.code === 'ERR_BOARD_FROZEN',
    );
    assert.throws(
      () => patchBoard(ws, { boardId: 'home', textPatch: { ueId: 'title', text: 'Hack' } }),
      (err: Error & { code?: string }) => err.code === 'ERR_BOARD_FROZEN',
    );

    // Branch copy succeeds with lineage metadata and is mutable
    const branched = await branchBoard(ws, 'home', { newId: 'home-v2', label: '01 Home v2' });
    assert.equal(branched.ok, true);
    patchBoard(ws, { boardId: 'home-v2', textPatch: { ueId: 'title', text: 'Checkout v2' } });

    // Structural diff pair between home and home-v2
    const diff = (await getDiffPair(ws, {
      mode: 'boards',
      boardId: 'home-v2',
      compareBoardId: 'home',
    })) as { summary: { changed: number }; structuralDiff: Array<{ ueId: string; textBefore?: string; textAfter?: string }> };
    assert.equal(diff.summary.changed, 1);
    assert.equal(diff.structuralDiff[0]?.ueId, 'title');
    assert.equal(diff.structuralDiff[0]?.textBefore, 'Checkout');
    assert.equal(diff.structuralDiff[0]?.textAfter, 'Checkout v2');

    // Promote exploration into canonical board
    mkdirSync(join(ws, '.design', 'explorations', 'exp-a'), { recursive: true });
    writeFileSync(
      join(ws, '.design', 'explorations', 'exp-a', 'promo.html'),
      '<section data-ue-id="promo">Promoted!</section>',
    );
    const promoted = await promoteExploration(ws, 'exp-a', 'promo');
    assert.equal(promoted.ok, true);
    assert.equal(readManifest(ws).boards.promo?.zone, 'canonical');

    // listProjects returns project summary
    const projRes = await listProjects(ws);
    assert.equal(projRes.projects.length, 1);
  });

  it('expands <ag-part> across 30 boards with 1-to-N propagation, cycle guard, detach, extract & <ag-icon>', () => {
    const ws = makeTempDir('ag-parts-');
    ensureDesignWorkspace(ws);

    registerSvgIcon(
      ws,
      'cart',
      '<svg viewBox="0 0 24 24" onclick="alert(1)"><script>bad()</script><path d="M2 2h20"/></svg>',
    );

    upsertComponent(ws, {
      name: 'nav-header',
      codeRef: 'src/components/NavHeader.tsx#NavHeader',
      html: `<style>.nh { display: flex; gap: var(--space-2); }</style>
<header class="nh" data-ue-id="bar">
  <h2 data-ue-id="title">{{title|Untitled}}</h2>
  <span data-if="badge" data-ue-id="badge">{{badge}}</span>
  <ag-icon name="cart" size="18" data-ue-id="icon" />
  <slot name="action"></slot>
</header>`,
    });

    // Create 30 screens referencing nav-header
    for (let i = 1; i <= 30; i += 1) {
      const id = `screen-${String(i).padStart(2, '0')}`;
      upsertBoard(ws, {
        id,
        html: `<main><ag-part src="nav-header" data-ue-id="hdr" prop-title="Screen ${i}" prop-badge="${i === 1 ? 'VIP' : ''}"><button slot="action" data-ue-id="go-${i}">Go</button></ag-part></main>`,
      });
    }

    const c1 = compileBoard(ws, 'screen-01');
    assert.match(c1.html, /data-ue-id="hdr::bar"/);
    assert.match(c1.html, /data-ue-id="hdr::title"/);
    assert.match(c1.html, /data-ag-part-def="nav-header"/);
    assert.match(c1.html, />VIP</);
    assert.match(c1.html, /data-ag-icon="cart"/);
    assert.doesNotMatch(c1.html, /onclick|alert\(|<script/i);
    assert.match(c1.css, /@layer component/);

    const c2 = compileBoard(ws, 'screen-02');
    assert.doesNotMatch(c2.html, /data-ue-id="hdr::badge"/, 'data-if should omit empty badge');

    // Update component ONCE -> propagates cleanly to all 30 boards without editing board HTML!
    for (let i = 3; i <= 30; i += 1) {
      compileBoard(ws, `screen-${String(i).padStart(2, '0')}`);
    }
    const upd = upsertComponent(ws, {
      name: 'nav-header',
      html: `<header data-ue-id="bar"><h2 data-ue-id="title">v2: {{title}}</h2><slot name="action"></slot></header>`,
    });
    assert.equal(upd.dependentBoardIds.length, 30);
    const c30After = compileBoard(ws, 'screen-30');
    assert.match(c30After.html, /v2: Screen 30/);

    // Cycle detection
    upsertComponent(ws, { name: 'cyc-a', html: '<div><ag-part src="cyc-b" /></div>' });
    upsertComponent(ws, { name: 'cyc-b', html: '<div><ag-part src="cyc-a" /></div>' });
    upsertBoard(ws, { id: 'cyc-board', html: '<ag-part src="cyc-a" data-ue-id="c0" />' });
    const cCyc = compileBoard(ws, 'cyc-board');
    assert.ok(cCyc.diagnostics.some((d) => d.code === 'PART_CYCLE_DETECTED'));

    // Detach & Extract
    const detached = detachComponent(ws, 'screen-01', 'hdr');
    assert.equal(detached.detached, true);
    assert.doesNotMatch(readFileSync(join(ws, '.design', 'boards', 'screen-01.html'), 'utf8'), /<ag-part/);

    upsertBoard(ws, { id: 'ext-board', html: '<section><div data-ue-id="card-a"><span>Card</span></div></section>' });
    const extracted = extractComponent(ws, 'ext-board', 'card-a', 'promo-card');
    assert.equal(extracted.meta.name, 'promo-card');
    assert.match(readFileSync(join(ws, '.design', 'boards', 'ext-board.html'), 'utf8'), /<ag-part src="promo-card"/);
  });

  it('deduplicates content-addressed blobs and runs safe GC protecting .local/, pinned releases & .blend parents', async () => {
    const ws = makeTempDir('ag-assets-gc-');
    ensureDesignWorkspace(ws);

    const imgBuf = Buffer.from('fake-png-bytes-hero-001');
    const r1 = registerAssetBlob(ws, { buffer: imgBuf, ext: '.png', label: 'Hero' });
    const r2 = registerAssetBlob(ws, { buffer: imgBuf, ext: '.png', label: 'Hero Dup' });
    assert.equal(r1.deduplicated, false);
    assert.equal(r2.deduplicated, true);
    assert.equal(r1.record.assetId, r2.record.assetId);
    assert.equal(r1.record.storageTier, 'git');

    // Register .blend parent + .glb child referenced by a board
    const blendRec = registerAssetBlob(ws, {
      buffer: Buffer.from('BLENDER-v304'),
      ext: '.blend',
      kind: 'blend',
      label: 'Watch Source',
    }).record;
    const glbRec = registerAssetBlob(ws, {
      buffer: Buffer.from('glTF-binary-watch'),
      ext: '.glb',
      kind: 'glb',
      label: 'Watch GLB',
      threeMeta: { dracoCompressed: false, sourceBlendAssetId: blendRec.assetId },
    }).record;

    // Register an unreferenced orphan blob + a release-pinned blob
    const orphanRec = registerAssetBlob(ws, {
      buffer: Buffer.from('orphan-unused-bytes'),
      ext: '.png',
      label: 'Orphan',
    }).record;
    const releaseBlobRec = registerAssetBlob(ws, {
      buffer: Buffer.from('release-pinned-bytes'),
      ext: '.png',
      label: 'Release Asset',
    }).record;

    upsertBoard(ws, {
      id: 'hero',
      html: `<img src="asset://${r1.record.assetId}" /><div data-glb="${glbRec.relPath}"></div>`,
    });

    // Write a pinned release manifest referencing releaseBlobRec
    mkdirSync(join(ws, '.design', 'releases', 'v1.0'), { recursive: true });
    writeFileSync(
      join(ws, '.design', 'releases', 'v1.0', 'release.json'),
      JSON.stringify({
        schemaVersion: 1,
        tag: 'v1.0',
        createdAt: new Date().toISOString(),
        pinned: true,
        boardIds: ['hero'],
        sourceHashes: { boards: { hero: 'abc' }, tokensHash: 't', tweaksHash: 'tw', assets: { [releaseBlobRec.assetId]: releaseBlobRec.sha256 } },
      }),
    );

    // Plant a file in .local/ and an orphaned snapshot
    writeFileSync(join(ws, '.design', '.local', 'keep-me.json'), '{"ok":true}');
    writeFileSync(join(ws, '.design', 'snapshots', 'deleted-board.1234.png'), Buffer.from('old-thumb'));

    const graph = computeAssetReferenceGraph(ws);
    assert.ok(graph.protectedIds.includes(r1.record.assetId));
    assert.ok(graph.protectedIds.includes(glbRec.assetId));
    assert.ok(graph.protectedIds.includes(blendRec.assetId), '.blend parent of live .glb must be protected');
    assert.ok(graph.protectedIds.includes(releaseBlobRec.assetId), 'release asset must be protected');
    assert.ok(graph.unreferenced.some((u) => u.assetId === orphanRec.assetId));

    // Dry-run GC reports orphan + snapshot, leaves files untouched, NEVER lists .local/
    const dry = await runDesignGc(ws);
    assert.equal(dry.dryRun, true);
    assert.ok(dry.candidates.includes(orphanRec.relPath));
    assert.ok(dry.candidates.includes('snapshots/deleted-board.1234.png'));
    assert.ok(!dry.candidates.some((c) => c.startsWith('.local/')));
    assert.ok(existsSync(join(ws, '.design', orphanRec.relPath)));

    // Real GC moves candidates into .trash/<iso>/ with restore-manifest.json
    const live = await runDesignGc(ws, { dryRun: false });
    assert.equal(live.dryRun, false);
    assert.equal(existsSync(join(ws, '.design', orphanRec.relPath)), false);
    assert.equal(existsSync(join(ws, '.design', '.local', 'keep-me.json')), true, '.local/ must NEVER be swept');
    assert.equal(existsSync(join(ws, '.design', blendRec.relPath)), true, '.blend parent must survive GC');
    assert.equal(existsSync(join(ws, '.design', releaseBlobRec.relPath)), true, 'release asset must survive GC');
    assert.ok(live.trashedPaths.length >= 2);
  });
});
