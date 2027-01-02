#!/usr/bin/env node
/**
 * Zero-dependency Live Stdio MCP End-to-End Functional Test Runner for AGY Design.
 *
 * Usage:
 *   node plugins/agy-design/evals/run-e2e-mcp.mjs [--summary-md <path>]
 *
 * Spawns the compiled MCP server (`runtime/dist/mcp-server.js`) over newline-delimited
 * JSON-RPC 2.0 stdio against an isolated `os.tmpdir()` workspace (never mutating repo root),
 * runs the end-to-end scenarios, prints a structured report, and exits 0 when all pass.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const MCP_SERVER_PATH = join(PLUGIN_ROOT, 'runtime', 'dist', 'mcp-server.js');
const ZIP_MODULE_PATH = join(PLUGIN_ROOT, 'runtime', 'dist', 'export', 'zip.js');

const EXPECTED_PACKS = [
  'android-m3@expressive',
  'apple-ios-base',
  'apple-ios@26-liquid-glass',
  'art-direction',
  'dribbble-craft',
  'editorial-paper',
  'expressive-consumer',
  'game-ui',
  'luxury-commerce',
  'minimal-workbench',
  'miniprogram@wechat',
  'organic-lifestyle',
  'swiss-technical',
  'warm-async-workspace',
  'web@wcag2.2',
];

const EXPECTED_TEMPLATES = [
  'custom-blank',
  'miniprogram',
  'mobile-android',
  'mobile-ios',
  'web-saas',
];

function parseCliArgs(argv) {
  let summaryMd = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--summary-md' && argv[i + 1]) {
      summaryMd = argv[i + 1].trim();
      i++;
    }
  }
  return { summaryMd };
}

class StdioMcpClient {
  constructor(serverPath, envOverrides = {}) {
    this.serverPath = serverPath;
    this.envOverrides = envOverrides;
    this.proc = null;
    this.buf = '';
    this.stderr = '';
    this.nextId = 1;
    this.pending = new Map();
  }

  start() {
    const env = { ...process.env, ...this.envOverrides };
    // Ensure ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN are unset so S7 tests clipboard_fallback deterministically
    delete env.ANTIGRAVITY_LS_ADDRESS;
    delete env.ANTIGRAVITY_CSRF_TOKEN;

    this.proc = spawn(process.execPath, [this.serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString('utf8');
    });

    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk.toString('utf8');
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`RPC error (${msg.error.code}): ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      }
    });

    this.proc.on('exit', (code) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`MCP server exited prematurely (code=${code}). stderr=${this.stderr.slice(0, 400)}`));
        this.pending.delete(id);
      }
    });
  }

  request(method, params = {}, timeoutMs = 20000) {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error('MCP server stdin is not writable'));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`Timed out waiting for ${method} (${timeoutMs}ms). stderr=${this.stderr.slice(0, 300)}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async callTool(name, args = {}, opts = {}) {
    const res = await this.request('tools/call', { name, arguments: args }, opts.timeoutMs ?? 20000);
    const data = res.structuredContent ?? (res.content?.[0]?.text ? safeJsonParse(res.content[0].text) : {});
    if (!opts.allowError && res.isError) {
      throw new Error(`Tool ${name} returned isError=true: ${JSON.stringify(data)}`);
    }
    return { raw: res, data };
  }

  close() {
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.proc = null;
  }
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

function writeSummaryMarkdown(summaryPath, results, totalMs) {
  if (!summaryPath) return;
  const passed = results.filter((r) => r.passed).length;
  const lines = [
    '',
    '### AGY Design — Live Stdio MCP E2E Suite',
    '',
    `**Result**: ${passed}/${results.length} passed (${totalMs} ms)`,
    '',
    '| Scenario | Status | Time | Detail |',
    '|---|---|---|---|',
    ...results.map(
      (r) =>
        `| \`${r.id}\` ${r.name} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.ms} ms | ${r.detail.replaceAll('|', '\\|')} |`,
    ),
    '',
  ];
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

async function main() {
  const { summaryMd } = parseCliArgs(process.argv.slice(2));
  const suiteStart = Date.now();

  if (!existsSync(MCP_SERVER_PATH)) {
    throw new Error(`Compiled MCP server not found at ${MCP_SERVER_PATH}. Run runtime/scripts/build.mjs first.`);
  }

  const { parseZipBuffer } = await import(`file://${ZIP_MODULE_PATH}`);
  const ws = mkdtempSync(join(tmpdir(), 'agy-e2e-mcp-'));
  const client = new StdioMcpClient(MCP_SERVER_PATH, { AGY_CHROME_PATH: '' });
  const results = [];

  async function runScenario(id, name, fn) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const ms = Date.now() - t0;
      results.push({ id, name, passed: true, ms, detail: String(detail ?? 'OK') });
      console.log(`  [PASS] ${id} ${name} (${ms} ms) — ${detail}`);
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ id, name, passed: false, ms, detail: msg });
      console.error(`  [FAIL] ${id} ${name} (${ms} ms) — ${msg}`);
    }
  }

  try {
    client.start();

    // S1: Protocol & CSP
    await runScenario('S1', 'Protocol & Canvas CSP', async () => {
      const init = await client.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'agy-e2e-mcp', version: '1.0.0' },
      });
      assert.equal(init.serverInfo?.name, 'agy-design');

      const toolsRes = await client.request('tools/list');
      const tools = toolsRes.tools ?? [];
      assert.ok(tools.length >= 35, `Expected >= 35 tools, got ${tools.length}`);

      const promptTool = tools.find((t) => t.name === 'design_app_prompt_agent');
      assert.deepEqual(promptTool?._meta?.ui?.visibility, ['app']);

      const initSpecTool = tools.find((t) => t.name === 'design_init_spec_from_template');
      const initVis = initSpecTool?._meta?.ui?.visibility;
      assert.ok(!initVis || initVis.includes('app'), 'design_init_spec_from_template must allow app visibility');

      const importClaudeTool = tools.find((t) => t.name === 'design_import_claude');
      assert.deepEqual(importClaudeTool?._meta?.ui?.visibility, ['model', 'app']);

      const resList = await client.request('resources/list');
      assert.ok((resList.resources ?? []).some((r) => r.uri === 'ui://agy-design/canvas.html'));

      const resRead = await client.request('resources/read', { uri: 'ui://agy-design/canvas.html' });
      const html = resRead.contents?.[0]?.text ?? '';
      const bytes = Buffer.byteLength(html, 'utf8');
      assert.ok(bytes > 20_000 && bytes < 1024 * 1024, `Unexpected canvas.html size: ${bytes} B`);
      assert.equal((html.match(/<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//gi) ?? []).length, 0);
      assert.equal((html.match(/\b(?:localStorage|indexedDB)\b/g) ?? []).length, 0);
      assert.equal((html.match(/\beval\s*\(|\bnew\s+Function\s*\(/g) ?? []).length, 0);

      const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
      assert.ok(scripts.length >= 1, 'Expected inline script bundles in canvas.html');
      scripts.forEach((code, idx) => new vm.Script(code, { filename: `canvas-inline-${idx}.js` }));

      return `${tools.length} tools, canvas.html ${(bytes / 1024).toFixed(1)} KiB, ${scripts.length} scripts vm-valid`;
    });

    // S2: Packs & Templates
    await runScenario('S2', 'Packs & Spec Templates', async () => {
      const { data: packsData } = await client.callTool('design_list_packs', {
        workspaceRoot: ws,
        packIds: EXPECTED_PACKS,
      });
      const availableIds = (packsData.available ?? []).map((p) => p.id).sort();
      for (const expected of EXPECTED_PACKS) {
        assert.ok(availableIds.includes(expected), `Missing pack: ${expected}`);
      }
      assert.deepEqual(availableIds, [...EXPECTED_PACKS].sort());
      const { data: sceneData } = await client.callTool('design_list_packs', {
        workspaceRoot: ws, scene: 'poster', taskKind: 'create',
      });
      assert.equal(sceneData.study.pack, 'art-direction');
      assert.equal(sceneData.study.routes.length, 2);
      assert.equal(packsData.study, undefined);
      const warnings = packsData.resolved?.warnings ?? [];
      assert.equal(warnings.length, 0, `Unexpected pack resolve warnings: ${warnings.join('; ')}`);

      const { data: tmplData } = await client.callTool('design_list_spec_templates');
      const tmplIds = (tmplData.templates ?? []).map((t) => t.id).sort();
      for (const expected of EXPECTED_TEMPLATES) {
        assert.ok(tmplIds.includes(expected), `Missing template: ${expected}`);
      }
      return `${availableIds.length} packs (0 warnings), ${tmplIds.length} templates`;
    });

    // S3: Collaborative UE Spec
    await runScenario('S3', 'Collaborative UE Spec', async () => {
      const { data } = await client.callTool('design_init_spec_from_template', {
        workspaceRoot: ws,
        templateId: 'custom-blank',
        brandName: 'Acme Studio',
        brandAccent: '#D97757',
        density: 'comfortable',
        cornerStyle: 'rounded',
        customSpec: {
          activePacks: ['web@wcag2.2', 'editorial-paper'],
          layoutAndTypographyGuardrails: {
            requireLatinFirstCjkFallback: true,
          },
          tableGuardrails: {
            defaultVariant: 'editorial-open',
          },
        },
      });
      assert.equal(data.specBoardId, '00-ue-spec-sheet');

      const ueSpec = JSON.parse(readFileSync(join(ws, '.design', 'ue-spec.json'), 'utf8'));
      assert.ok(ueSpec.layoutAndTypographyGuardrails, 'ue-spec.json must include layoutAndTypographyGuardrails');
      assert.ok(ueSpec.tableGuardrails, 'ue-spec.json must include tableGuardrails');

      const tokensCss = readFileSync(join(ws, '.design', 'tokens.css'), 'utf8');
      assert.ok(tokensCss.includes('.ag-table-open'), 'tokens.css must include .ag-table-open');
      assert.ok(tokensCss.includes('.ag-table-saas'), 'tokens.css must include .ag-table-saas');
      assert.ok(/Inter|SF Pro|system-ui/i.test(tokensCss), 'tokens.css must emit Latin-first font stack');

      assert.ok(existsSync(join(ws, '.design', 'DESIGN.md')), 'DESIGN.md must exist');
      assert.ok(existsSync(join(ws, '.design', 'boards', '00-ue-spec-sheet.html')), '00-ue-spec-sheet.html must exist');
      return `${data.tokenCount} tokens, ue-spec.json + tokens.css + DESIGN.md + 00-ue-spec-sheet.html`;
    });

    // S4: Codebase Indexing & Drift Sync
    await runScenario('S4', 'Codebase Indexing & Drift Sync', async () => {
      const idxWs = mkdtempSync(join(tmpdir(), 'agy-e2e-idx-'));
      try {
        mkdirSync(join(idxWs, 'src', 'styles'), { recursive: true });
        mkdirSync(join(idxWs, 'ios'), { recursive: true });
        const cssFile = join(idxWs, 'src', 'styles', 'theme.css');
        writeFileSync(
          cssFile,
          ':root {\n  --brand-primary: #2B6CB0;\n  --surface-paper: #FAF9F5;\n  --space-unit: 8px;\n}\n',
          'utf8',
        );
        writeFileSync(
          join(idxWs, 'tailwind.config.js'),
          'export default { theme: { extend: { colors: { coral: "#D97757" }, borderRadius: { card: "14px" } } } };\n',
          'utf8',
        );
        writeFileSync(
          join(idxWs, 'ios', 'Theme.swift'),
          'import SwiftUI\nextension Color { static let accentTint = Color(hex: "#141413") }\n',
          'utf8',
        );

        const { data: idxData } = await client.callTool('design_index_system', { workspaceRoot: idxWs });
        assert.ok(idxData.tokenCount >= 3, `Expected >= 3 indexed tokens, got ${idxData.tokenCount}`);
        assert.ok(idxData.stacksDetected.length >= 2, `Expected >= 2 detected stacks, got ${idxData.stacksDetected}`);

        // Mutate CSS token and confirm drift is detected
        writeFileSync(
          cssFile,
          ':root {\n  --brand-primary: #1E40AF;\n  --surface-paper: #FAF9F5;\n  --space-unit: 8px;\n}\n',
          'utf8',
        );
        const { data: driftData } = await client.callTool('design_sync_check', { workspaceRoot: idxWs });
        assert.equal(driftData.hasDrift, true, 'design_sync_check must detect mutated CSS token');
        return `indexed ${idxData.tokenCount} tokens (${idxData.stacksDetected.join(', ')}), drift detected`;
      } finally {
        rmSync(idxWs, { recursive: true, force: true });
      }
    });

    // S5: Multi-Board Authoring & Reuse
    await runScenario('S5', 'Multi-Board Authoring & <ag-part> Reuse', async () => {
      await client.callTool('design_upsert_component', {
        workspaceRoot: ws,
        name: 'studio-header',
        html: '<header data-ue-id="hdr" style="padding:var(--ag-space-4);"><strong data-ue-id="brand">{{brand|Acme Studio}}</strong></header>',
      });

      await client.callTool('design_upsert_board', {
        workspaceRoot: ws,
        id: 'ios-home',
        label: 'iOS Home',
        platform: 'ios',
        w: 393,
        h: 852,
        html: '<main style="background:var(--ag-color-surface);color:var(--ag-color-ink);padding:var(--ag-space-4);"><ag-part src="studio-header" brand="Acme Mobile"></ag-part><h1 data-ue-id="ue-ios-title" style="font-size:var(--ag-type-h1);">Balance</h1><button data-ue-id="ue-ios-cta" style="min-height:44px;background:var(--ag-color-accent);color:var(--ag-color-surface);">Transfer</button></main>',
      });

      await client.callTool('design_upsert_board', {
        workspaceRoot: ws,
        id: 'saas-table',
        label: 'SaaS Operations Table',
        platform: 'web',
        w: 1280,
        h: 720,
        html: '<main style="background:var(--ag-color-surface);color:var(--ag-color-ink);padding:var(--ag-space-6);"><h1 style="font-size:var(--ag-type-h1);">Accounts</h1><table class="ag-table-saas" data-table-variant="saas-operational"><thead><tr><th>Account</th><th class="col-num">MRR</th></tr></thead><tbody><tr><td>Acme Cloud</td><td class="col-num">$12,400</td></tr></tbody></table></main>',
      });

      await client.callTool('design_upsert_board', {
        workspaceRoot: ws,
        id: 'open-table',
        label: 'Editorial Open Table',
        platform: 'web',
        w: 960,
        h: 720,
        html: '<main style="background:var(--ag-color-surface);color:var(--ag-color-ink);padding:var(--ag-space-6);"><h1 style="font-size:var(--ag-type-h1);">Release Summary</h1><table class="ag-table-open" data-table-variant="editorial-open"><thead><tr><th>Module</th><th>Status</th></tr></thead><tbody><tr><td>Billing API</td><td>Shipped ($42,100)</td></tr><tr><td>Search Index</td><td>Verified (99.4%)</td></tr></tbody></table></main>',
      });

      await client.callTool('design_upsert_board', {
        workspaceRoot: ws,
        id: 'slide-deck-1',
        label: 'Launch Slide',
        platform: 'deck',
        w: 1280,
        h: 720,
        html: '<main style="background:var(--ag-color-surface);color:var(--ag-color-ink);padding:var(--ag-space-6);"><ag-part src="studio-header" brand="Acme Launch"></ag-part><h1 data-ue-id="ue-slide-h1" style="font-size:36px;">Q4 Launch Architecture</h1><p data-ue-id="ue-slide-p" style="font-size:20px;">Zero-CDN offline rendering and deterministic exports.</p></main>',
      });

      const { data: patched } = await client.callTool('design_patch_board', {
        workspaceRoot: ws,
        boardId: 'ios-home',
        textPatch: { ueId: 'ue-ios-title', text: 'Portfolio Overview' },
      });
      assert.ok(patched.board?.contentHash);
      const patchedHtml = readFileSync(join(ws, '.design', 'boards', 'ios-home.html'), 'utf8');
      assert.ok(patchedHtml.includes('Portfolio Overview'));
      return '4 boards authored, studio-header <ag-part> saved, ue-ios-title patched';
    });

    // S6: Lifecycle Freeze & Branching
    await runScenario('S6', 'Lifecycle Freeze & Branching', async () => {
      const { data: statusRes } = await client.callTool('design_set_board_status', {
        workspaceRoot: ws,
        boardId: 'ios-home',
        status: 'approved',
        by: 'design-lead',
        note: 'Signed off for v1',
      });
      assert.equal(statusRes.status, 'approved');

      const { raw: frozenRaw, data: frozenData } = await client.callTool(
        'design_patch_board',
        {
          workspaceRoot: ws,
          boardId: 'ios-home',
          textPatch: { ueId: 'ue-ios-title', text: 'Unauthorized Edit' },
        },
        { allowError: true },
      );
      assert.equal(frozenRaw.isError, true, 'Patching an approved board must fail');
      assert.equal(frozenData.code, 'ERR_BOARD_FROZEN', `Expected ERR_BOARD_FROZEN, got ${JSON.stringify(frozenData)}`);

      const { data: branched } = await client.callTool('design_branch_board', {
        workspaceRoot: ws,
        sourceBoardId: 'ios-home',
        newId: 'ios-home-v2',
        label: 'iOS Home v2 Branch',
      });
      assert.equal(branched.board?.id, 'ios-home-v2');

      await client.callTool('design_patch_board', {
        workspaceRoot: ws,
        boardId: 'ios-home-v2',
        textPatch: { ueId: 'ue-ios-title', text: 'Portfolio v2' },
      });
      const v2Html = readFileSync(join(ws, '.design', 'boards', 'ios-home-v2.html'), 'utf8');
      assert.ok(v2Html.includes('Portfolio v2'));
      return 'approved freeze enforced (ERR_BOARD_FROZEN), branched -> ios-home-v2 editable';
    });

    // S7: Canvas Manifest & App-Only RPCs
    await runScenario('S7', 'Canvas Manifest & App-Only RPCs', async () => {
      const { data: openData } = await client.callTool('design_open_canvas', { workspaceRoot: ws });
      const openBytes = Buffer.byteLength(JSON.stringify(openData), 'utf8');
      assert.ok(openBytes <= 32 * 1024, `design_open_canvas payload exceeded 32 KiB (${openBytes} B)`);

      // Persist tweak + comment via app-only design_app_apply_ops
      const { data: opsRes } = await client.callTool('design_app_apply_ops', {
        workspaceRoot: ws,
        ops: [
          { type: 'tweak.set', key: 'accent', value: '#D97757' },
          {
            type: 'comment.upsert',
            thread: {
              id: 'thr-e2e-1',
              anchor: {
                boardId: 'ios-home-v2',
                screenLabel: 'iOS Home v2 Branch',
                ueId: 'ue-ios-cta',
                astPath: 'main[0]/button[0]',
                fingerprint: { tag: 'button', relRect: [0.1, 0.8, 0.8, 0.06] },
              },
              relX: 0.5,
              relY: 0.82,
              text: 'Verify CTA spacing on compact width',
              resolved: false,
              createdAt: '2026-12-26T10:00:00Z',
              updatedAt: '2026-12-26T10:00:00Z',
              replies: [],
            },
          },
        ],
      });
      assert.equal(opsRes.ok, true);

      const { data: projectsRes } = await client.callTool('design_app_list_projects', { workspaceRoot: ws });
      assert.ok((projectsRes.projects ?? []).length >= 1);

      const { data: diffRes } = await client.callTool('design_app_get_diff_pair', {
        workspaceRoot: ws,
        mode: 'boards',
        boardId: 'ios-home',
        compareBoardId: 'ios-home-v2',
      });
      assert.ok(diffRes.before && diffRes.after, 'design_app_get_diff_pair must return before & after');

      const { raw: promptRaw, data: promptRes } = await client.callTool('design_app_prompt_agent', {
        prompt: 'Design a minimal checkout confirmation sheet',
        title: 'E2E Prompt Check',
      });
      assert.notEqual(promptRaw.isError, true);
      assert.equal(promptRes.dispatched, false);
      assert.equal(promptRes.mode, 'clipboard_fallback');

      return `manifest ${openBytes} B <= 32 KiB, apply_ops + list_projects + diff_pair + prompt_agent fallback OK`;
    });

    // S8: Deterministic Multi-Format Export
    await runScenario('S8', 'Multi-Format Export (HTML, PPTX, Figma IR, Handoff)', async () => {
      // 1. Standalone HTML (0 external CDNs + <ag-part> expanded)
      const { data: htmlExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'standalone-html',
        boardIds: ['slide-deck-1'],
      });
      const htmlText = readFileSync(htmlExp.outputPath, 'utf8');
      assert.equal((htmlText.match(/<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//gi) ?? []).length, 0);
      assert.ok(htmlText.includes('Acme Launch'), 'Standalone HTML must expand <ag-part> props');

      // 2. Editable PPTX (1280x720 = 12192000 x 6858000 EMU + ppt/slides/slide1.xml)
      const { data: pptxExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'pptx-editable',
        boardIds: ['slide-deck-1'],
      });
      const pptxBuf = readFileSync(pptxExp.outputPath);
      assert.ok(pptxBuf.length > 1000, 'PPTX archive must be non-empty');
      const pptxEntries = parseZipBuffer(pptxBuf);
      const presXml = pptxEntries.find((e) => e.name === 'ppt/presentation.xml')?.data.toString('utf8') ?? '';
      const slide1Xml = pptxEntries.find((e) => e.name === 'ppt/slides/slide1.xml')?.data.toString('utf8') ?? '';
      assert.ok(presXml.includes('cx="12192000"') && presXml.includes('cy="6858000"'), 'PPTX must use 1280x720 EMU dimensions');
      assert.ok(slide1Xml.includes('Q4 Launch Architecture'), 'slide1.xml must contain slide heading');

      // 3. Figma IR (valid JSON with stable syncKey on board & child nodes)
      const { data: figmaExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'figma-ir',
        boardIds: ['slide-deck-1'],
      });
      const figmaJson = JSON.parse(readFileSync(figmaExp.outputPath, 'utf8'));
      assert.ok(Array.isArray(figmaJson.boards) && figmaJson.boards.length === 1);
      assert.equal(figmaJson.boards[0]?.id, 'slide-deck-1');
      assert.ok(
        typeof figmaJson.boards[0]?.syncKey === 'string' && figmaJson.boards[0].syncKey.endsWith('::__board__'),
        `Expected stable board syncKey, got ${String(figmaJson.boards[0]?.syncKey)}`,
      );
      assert.ok(
        (figmaJson.boards[0]?.children ?? []).some((c) => typeof c.syncKey === 'string' && c.syncKey.includes('::')),
        'Figma IR child nodes must carry syncKey',
      );

      // 4. Handoff bundle (MANIFEST.json, SPEC.md, tokens/tokens.css + workspace DESIGN.md)
      const { data: handoffExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'handoff',
        boardIds: ['slide-deck-1', 'open-table'],
      });
      assert.ok(existsSync(join(handoffExp.outputPath, 'MANIFEST.json')));
      assert.ok(existsSync(join(handoffExp.outputPath, 'SPEC.md')));
      assert.ok(existsSync(join(handoffExp.outputPath, 'tokens', 'tokens.css')));
      assert.ok(existsSync(join(ws, '.design', 'DESIGN.md')));

      return `standalone-html (${htmlText.length} B), pptx (${pptxBuf.length} B, 12192000x6858000 EMU), figma-ir, handoff OK`;
    });

    // S9: Release, Staleness, Privacy & Safe GC
    await runScenario('S9', 'Release, Staleness, Privacy & Safe GC', async () => {
      const { data: rel } = await client.callTool('design_release', {
        workspaceRoot: ws,
        tag: 'v1.0-e2e',
        note: 'E2E milestone',
        pinned: true,
      });
      assert.ok(existsSync(rel.releasePath));

      const { data: freshStale } = await client.callTool('design_check_staleness', {
        workspaceRoot: ws,
        tag: 'v1.0-e2e',
      });
      assert.equal(freshStale.status, 'fresh');

      // Privacy scan: clean workspace passes with 0 blocking issues and 0 findings on clean boards
      const { data: cleanPriv } = await client.callTool('design_privacy_scan', {
        workspaceRoot: ws,
        boardIds: ['ios-home', 'saas-table', 'open-table', 'slide-deck-1'],
        mode: 'block',
      });
      assert.equal(cleanPriv.passed, true);
      const boardFindings = (cleanPriv.findings ?? []).filter((f) => f.file.startsWith('.design/boards/'));
      assert.equal(boardFindings.length, 0, `Unexpected board privacy findings: ${JSON.stringify(boardFindings)}`);

      // Plant synthetic leak on a temporary board and verify privacy scan catches it
      const syntheticLeakEmail = ['ops.lead', 'realcorp-private.io'].join('@');
      const syntheticLeakPath = ['/', 'Users', '/', 'dev_person/internal-repo'].join('');
      await client.callTool('design_upsert_board', {
        workspaceRoot: ws,
        id: 'temp-leak',
        label: 'Temp Leak',
        platform: 'web',
        html: `<section><p>Contact ${syntheticLeakEmail} at ${syntheticLeakPath}</p></section>`,
      });
      const { data: dirtyPriv } = await client.callTool('design_privacy_scan', {
        workspaceRoot: ws,
        boardIds: ['temp-leak'],
        mode: 'block',
      });
      assert.equal(dirtyPriv.passed, false, 'Privacy scan must block planted local home path');
      assert.ok(dirtyPriv.findings.some((f) => f.ruleId === 'PRIV-HOME-PATH-UNIX'));
      assert.ok(dirtyPriv.findings.some((f) => f.ruleId === 'PRIV-EMAIL'));

      // Mutate a released board and verify release v1.0-e2e transitions fresh -> stale
      await client.callTool('design_patch_board', {
        workspaceRoot: ws,
        boardId: 'slide-deck-1',
        textPatch: { ueId: 'ue-slide-h1', text: 'Q4 Launch Architecture (Updated)' },
      });
      const { data: staleAfter } = await client.callTool('design_check_staleness', {
        workspaceRoot: ws,
        tag: 'v1.0-e2e',
      });
      assert.equal(staleAfter.status, 'stale');

      // Safe GC: .local/state.json MUST survive, stale .cache/ file is candidate & swept
      const localStatePath = join(ws, '.design', '.local', 'state.json');
      const cacheJunkPath = join(ws, '.design', '.cache', 'boards', 'orphan.deadbeef0000.json');
      mkdirSync(dirname(localStatePath), { recursive: true });
      mkdirSync(dirname(cacheJunkPath), { recursive: true });
      writeFileSync(localStatePath, '{"session":"keep"}\n', 'utf8');
      writeFileSync(cacheJunkPath, '{"stale":true}\n', 'utf8');

      const { data: gcDry } = await client.callTool('design_gc', { workspaceRoot: ws, dryRun: true });
      assert.equal(gcDry.dryRun, true);
      assert.ok(gcDry.protectedRoots >= 1);

      await client.callTool('design_gc', { workspaceRoot: ws, dryRun: false });
      assert.ok(existsSync(localStatePath), '.design/.local/state.json MUST be preserved by design_gc');
      assert.ok(!existsSync(cacheJunkPath), 'Stale .design/.cache/boards/ file should be swept by design_gc');

      return `release v1.0-e2e (fresh->stale), privacy caught ${dirtyPriv.findings.length} leaks, GC preserved .local/`;
    });

    // S10: Live Probe Gate
    await runScenario('S10', 'Live Probe Gate (Spec Sheet & Editorial Open Table)', async () => {
      const { data: specProbe } = await client.callTool('design_probe', {
        workspaceRoot: ws,
        boardIds: ['00-ue-spec-sheet'],
      });
      assert.equal(specProbe.passed, true, `00-ue-spec-sheet failed: ${JSON.stringify(specProbe.findings)}`);
      assert.equal(specProbe.p0Count, 0);
      assert.equal(specProbe.p1Count, 0);

      const { data: openProbe } = await client.callTool('design_probe', {
        workspaceRoot: ws,
        boardIds: ['open-table'],
        activePacks: ['web@wcag2.2', 'editorial-paper'],
      });
      assert.equal(openProbe.passed, true, `open-table failed: ${JSON.stringify(openProbe.findings)}`);
      assert.equal(openProbe.p0Count, 0);
      assert.equal(openProbe.p1Count, 0);

      return '00-ue-spec-sheet (p0=0, p1=0) + open-table (p0=0, p1=0) passed';
    });

    // S11: Claude Design Bidirectional Interop Round-Trip & Cloud Privacy Gate
    await runScenario('S11', 'Claude Design Bidirectional Interop Round-Trip', async () => {
      // 1. Export clean boards (draft open-table + approved ios-home) to claude-canvas-html & claude-bundle
      const { data: canvasExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'claude-canvas-html',
        boardIds: ['open-table', 'ios-home'],
      });
      const exportedCanvasHtml = readFileSync(canvasExp.outputPath, 'utf8');
      assert.ok(exportedCanvasHtml.includes('/*EDITMODE-BEGIN*/'), 'claude-canvas-html must contain /*EDITMODE-BEGIN*/');
      assert.ok(exportedCanvasHtml.includes('data-agy-sync-id='), 'claude-canvas-html must stamp data-agy-sync-id');
      assert.equal(
        (exportedCanvasHtml.match(/<(?:script|link)\b[^>]+(?:src|href)=["']https?:\/\//gi) ?? []).length,
        0,
      );

      const { data: bundleExp } = await client.callTool('design_export', {
        workspaceRoot: ws,
        format: 'claude-bundle',
        boardIds: ['open-table'],
      });
      const bundleEntries = parseZipBuffer(readFileSync(bundleExp.outputPath));
      const bundleNames = new Set(bundleEntries.map((e) => e.name));
      assert.ok(bundleNames.has('CLAUDE-IMPORT-PROMPT.md'));
      assert.ok(bundleNames.has('boards/open-table.html'));
      assert.ok(bundleNames.has('design-system/tokens.css'));

      // 2. Mandatory Cloud Privacy Gate: exporting temp-leak MUST block by default
      const { raw: blockedRaw, data: blockedData } = await client.callTool(
        'design_export',
        {
          workspaceRoot: ws,
          format: 'claude-bundle',
          boardIds: ['temp-leak'],
        },
        { allowError: true },
      );
      assert.equal(blockedRaw.isError, true, 'claude-bundle export with planted secrets must fail');
      const blockedText = JSON.stringify(blockedData) + (blockedRaw.content?.[0]?.text ?? '');
      assert.ok(
        /ERR_PRIVACY_BLOCKED|privacy/i.test(blockedText),
        `Expected ERR_PRIVACY_BLOCKED, got: ${blockedText.slice(0, 240)}`,
      );

      // 3. Modify exported HTML (injecting dirty CDN/eval/localStorage) and re-import via design_import_claude
      const editedHtmlPath = join(ws, 'claude-roundtrip-edited.html');
      const approvedBefore = readFileSync(join(ws, '.design', 'boards', 'ios-home.html'), 'utf8');
      const editedHtml = exportedCanvasHtml
        .replace('Release Summary', 'Release Summary (Claude Edit)')
        .replace('Portfolio Overview', 'Portfolio Overview (Claude Branch)')
        .replace(
          '</body>',
          '<script src="https://cdn.example.com/dirty.js"></script><script>const x = eval("1+1"); void x;</script><script>localStorage.setItem("k","v");</script></body>',
        );
      writeFileSync(editedHtmlPath, editedHtml, 'utf8');

      const { data: impRes } = await client.callTool('design_import_claude', {
        workspaceRoot: ws,
        sourcePath: editedHtmlPath,
        overwriteModifiedDrafts: true,
        preserveApproved: true,
      });
      assert.equal(impRes.ok, true);
      const openEntry = (impRes.boards ?? []).find((b) => b.boardId === 'open-table');
      assert.ok(openEntry, `Expected open-table match via sync-id, got ${JSON.stringify(impRes.boards)}`);
      assert.equal(openEntry.action, 'updated');

      const iosBranchEntry = (impRes.boards ?? []).find((b) => b.branchedFromId === 'ios-home');
      assert.ok(iosBranchEntry, `Expected approved ios-home to auto-branch, got ${JSON.stringify(impRes.boards)}`);
      assert.equal(iosBranchEntry.action, 'branched');

      // Approved ios-home untouched; updated open-table sanitized (0 CDN / eval / raw localStorage)
      assert.equal(readFileSync(join(ws, '.design', 'boards', 'ios-home.html'), 'utf8'), approvedBefore);
      const updatedOpenHtml = readFileSync(join(ws, '.design', 'boards', 'open-table.html'), 'utf8');
      assert.ok(updatedOpenHtml.includes('Release Summary (Claude Edit)'));
      assert.equal(/cdn\.example\.com|\beval\s*\(|\blocalStorage\b/i.test(updatedOpenHtml), false);

      return `exported canvas+bundle, blocked temp-leak (ERR_PRIVACY_BLOCKED), re-imported open-table (updated) + ios-home -> ${iosBranchEntry.boardId} (branched)`;
    });

    await runScenario('S12', 'Banana concept previews and editable follow-up (offline fixture)', async () => {
      const playbook = readFileSync(join(PLUGIN_ROOT, 'skills/design/references/banana-design.md'), 'utf8');
      const snippet = playbook.match(/```html\s*([\s\S]*?)```/)?.[1]?.trim();
      assert.ok(snippet, 'Expected a reference board example in the Banana playbook');
      const root = join(ws, 'banana-demo');
      mkdirSync(root, { recursive: true });
      await client.callTool('design_open_canvas', { workspaceRoot: root });
      const dir = join(root, '.design/assets/banana/tea-01');
      mkdirSync(dir, { recursive: true });
      // A tiny PNG stands in for the host image tool. No model or network required.
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const preview = (id) => readFileSync(join(root, '.design/previews', id + '.html'), 'utf8');
      for (const [i, key] of ['a', 'b'].entries()) {
        writeFileSync(join(dir, key + '.png'), Buffer.from(png, 'base64'));
        const id = 'banana-concept-tea-01-' + key;
        const html = snippet.replaceAll('tea-01-a', 'tea-01-' + key).replace('/a.png', '/' + key + '.png');
        await client.callTool('design_upsert_board', {
          workspaceRoot: root, id, label: 'Concept ' + key.toUpperCase(), platform: 'ios',
          w: 390, h: 844, x: i * 454, y: 4000, html,
        });
        assert.ok(preview(id).includes('data:image/png;base64,' + png));
      }
      const source = preview('banana-concept-tea-01-a');
      const exportOptions = { workspaceRoot: root, format: 'standalone-html' };
      await assert.rejects(client.callTool('design_export', exportOptions), /Only Banana concepts/);
      const { data: concepts } = await client.callTool('design_export', {
        ...exportOptions, boardIds: ['banana-concept-tea-01-a'],
      });
      assert.ok(readFileSync(concepts.outputPath, 'utf8').includes('data-banana-concept'));
      await client.callTool('design_upsert_board', {
        workspaceRoot: root, id: 'tea-home', platform: 'ios', w: 390, h: 844, x: 908, y: 4000,
        html: '<main data-ue-id="tea-home"><button data-ue-id="order">Order tea</button></main>',
      });
      assert.equal(preview('banana-concept-tea-01-a'), source);
      assert.ok(preview('tea-home').includes('Order tea'));
      assert.ok(!preview('tea-home').includes(png));
      const { data: final } = await client.callTool('design_export', exportOptions);
      const output = readFileSync(final.outputPath, 'utf8');
      assert.ok(output.includes('Order tea') && !output.includes('data-banana-concept'));
      return 'Two embedded image references preserved alongside a separate HTML board';
    });
  } finally {
    client.close();
    rmSync(ws, { recursive: true, force: true });
  }

  const totalMs = Date.now() - suiteStart;
  const passedCount = results.filter((r) => r.passed).length;
  const repoRootClean = !existsSync(resolve(PLUGIN_ROOT, '..', '..', '.design'));

  if (!repoRootClean) {
    console.error('  [FAIL] Guard: stray .design/ directory detected at repo root!');
  }

  writeSummaryMarkdown(summaryMd, results, totalMs);
  console.log(
    JSON.stringify({
      suite: 'agy-design-e2e-mcp',
      passed: passedCount,
      total: results.length,
      totalMs,
      repoRootClean,
    }),
  );

  if (passedCount !== results.length || !repoRootClean) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : String(err));
  process.exit(1);
});
