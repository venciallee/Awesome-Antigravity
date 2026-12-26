#!/usr/bin/env node
/**
 * Zero-dependency Headless Chrome CDP Browser E2E Runner for Apple x Linear Canvas-First AGY Design Studio.
 *
 * Usage:
 *   node plugins/agy-design/evals/run-e2e-browser.mjs [--require-browser] [--summary-md <path>] [--screenshots-dir <dir>]
 *
 * Behavior:
 * - Launches an ephemeral 127.0.0.1 MCP Apps Host Harness serving `runtime/dist/ui/canvas.html`
 *   under Antigravity's strict `default-src 'none'` CSP header.
 * - Drives real headless Chrome/Chromium via Node 22 native WebSocket CDP across B1..B5:
 *     B1 Clean Boot (0 console/runtime errors, #app[data-view="canvas"], data-empty-canvas="true", MCP handshake)
 *     B2 Empty Canvas Minimalism (1x4 single-row artboard picker on 1280x800, bottom-centered #canvas-dock, 0 terracotta CTAs)
 *     B3 Borderless Ask Antigravity Popover & RPC Bridge (#ask-agent-input borderTopWidth === '0px', real RPC in global & aux_pane)
 *     B4 Instant Artboard Creation & Theme Toggle (click Desktop -> design_upsert_board + data-empty-canvas="false"; Dark<->Light target icons)
 *     B5 Responsive Check (390x844 2x2 grid & 1280x800 1x4 grid, 0 horizontal overflow, 0 errors)
 * - Optionally saves real PNG screenshots via CDP `Page.captureScreenshot` when `--screenshots-dir <dir>` is passed.
 * - With `--require-browser` (CI): fails loudly (exit 1) if Chrome or localhost cannot launch.
 * - Without `--require-browser` (offline sandbox): degrades transparently to `mode: "static-fallback"`
 *   (`browserExecuted: false`) running static + `vm.Script` integrity checks on `dist/ui/canvas.html`.
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const CANVAS_HTML_PATH = join(PLUGIN_ROOT, 'runtime', 'dist', 'ui', 'canvas.html');

function parseCliArgs(argv) {
  let requireBrowser = false;
  let summaryMd = null;
  let screenshotsDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--require-browser') {
      requireBrowser = true;
    } else if (arg === '--summary-md' && argv[i + 1]) {
      summaryMd = argv[++i];
    } else if (arg === '--screenshots-dir' && argv[i + 1]) {
      screenshotsDir = argv[++i];
    }
  }
  return { requireBrowser, summaryMd, screenshotsDir };
}

function isExecutableFile(candidate) {
  try {
    return Boolean(candidate) && existsSync(candidate);
  } catch {
    return false;
  }
}

function resolveOnPath(names) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    const res = spawnSync(cmd, [name], { encoding: 'utf8', timeout: 2000 });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (firstLine && isExecutableFile(firstLine)) return firstLine;
    }
  }
  return null;
}

function findPlaywrightChromium(cacheRoot) {
  if (!existsSync(cacheRoot)) return null;
  try {
    const dirs = readdirSync(cacheRoot)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates =
        process.platform === 'darwin'
          ? [
              join(cacheRoot, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
            ]
          : process.platform === 'win32'
            ? [join(cacheRoot, dir, 'chrome-win', 'chrome.exe')]
            : [join(cacheRoot, dir, 'chrome-linux', 'chrome')];
      for (const c of candidates) {
        if (isExecutableFile(c)) return c;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function findChromeBinary() {
  const envOverride =
    process.env.CHROME_PATH ?? process.env.AGY_CHROME_PATH ?? process.env.CHROME;
  if (envOverride !== undefined) {
    const trimmed = envOverride.trim();
    if (!trimmed) return null;
    return isExecutableFile(trimmed) ? trimmed : null;
  }

  const home = homedir();
  if (process.platform === 'darwin') {
    const macPaths = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    for (const p of macPaths) {
      if (isExecutableFile(p)) return p;
    }
    const pw = findPlaywrightChromium(join(home, 'Library', 'Caches', 'ms-playwright'));
    if (pw) return pw;
    return resolveOnPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']);
  }

  const fromPath = resolveOnPath([
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ]);
  if (fromPath) return fromPath;

  const linuxPaths = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ];
  for (const p of linuxPaths) {
    if (isExecutableFile(p)) return p;
  }
  return findPlaywrightChromium(join(home, '.cache', 'ms-playwright'));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildHostHarnessHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AGY Design MCP Apps Host Harness</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="studio" src="/canvas.html"></iframe>
  <script>
    (function() {
      const params = new URLSearchParams(window.location.search);
      const surfaceMode = params.get('mode') === 'aux_pane' ? 'aux_pane' : 'global';
      const initialTheme = params.get('theme') === 'light' ? 'light' : 'dark';
      const studio = document.getElementById('studio');

      window.__E2E_LOG__ = [];
      window.__E2E_READY__ = false;

      const manifest = {
        schemaVersion: 2,
        projectId: 'e2e_proj',
        title: 'Page 1',
        rev: 1,
        activePacks: ['apple-ios@26-liquid-glass'],
        sections: {},
        boards: {},
        edges: {}
      };
      const boardHtmlStore = {};

      function postToApp(payload) {
        if (studio && studio.contentWindow) {
          studio.contentWindow.postMessage(payload, '*');
        }
      }

      window.addEventListener('message', (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
        window.__E2E_LOG__.push({ method: msg.method || null, id: msg.id ?? null, params: msg.params || null });

        if (msg.method === 'ui/initialize') {
          const caps = surfaceMode === 'aux_pane'
            ? { serverTools: true, message: true, updateModelContext: true }
            : { serverTools: true };
          postToApp({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              hostCapabilities: caps,
              hostContext: { theme: initialTheme, platform: 'web', displayMode: 'inline' }
            }
          });
          return;
        }

        if (msg.method === 'ui/notifications/initialized') {
          window.__E2E_READY__ = true;
          postToApp({
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: {
              structuredContent: {
                workspaceRoot: '/tmp/e2e-workspace',
                manifest
              }
            }
          });
          return;
        }

        if (msg.method === 'ui/message' || msg.method === 'ui/update-model-context') {
          postToApp({ jsonrpc: '2.0', id: msg.id, result: { ok: true } });
          return;
        }

        if (msg.method === 'tools/call') {
          const toolName = msg.params && msg.params.name;
          const toolArgs = (msg.params && msg.params.arguments) || {};
          if (toolName === 'design_upsert_board') {
            const id = String(toolArgs.id || 'board-1');
            const entry = {
              id,
              label: String(toolArgs.label || toolArgs.title || id),
              file: 'boards/' + id + '.html',
              platform: String(toolArgs.platform || 'web'),
              renderMode: 'shadow-static',
              x: Number(toolArgs.x ?? 80),
              y: Number(toolArgs.y ?? 80),
              w: Number(toolArgs.w ?? toolArgs.width ?? 1440),
              h: Number(toolArgs.h ?? toolArgs.height ?? 900),
              contentHash: 'e2e_hash_' + id,
              dominantBg: '#FFFFFF',
              status: 'draft'
            };
            manifest.boards[id] = entry;
            manifest.rev += 1;
            boardHtmlStore[id] = { html: String(toolArgs.html || ''), css: '', contentHash: entry.contentHash };
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true, board: entry, rev: manifest.rev } }
            });
            return;
          }
          if (toolName === 'design_app_get_boards') {
            const ids = Array.isArray(toolArgs.boardIds) ? toolArgs.boardIds : [];
            const boards = {};
            for (const id of ids) {
              if (boardHtmlStore[id]) boards[id] = boardHtmlStore[id];
            }
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { boards } }
            });
            return;
          }
          if (toolName === 'design_app_list_projects') {
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                structuredContent: {
                  projects: [{
                    slug: 'default',
                    title: 'Page 1',
                    designDir: '/tmp/e2e-workspace/.design',
                    formatVersion: 2,
                    boardCount: Object.keys(manifest.boards).length,
                    approvedCount: 0,
                    draftCount: Object.keys(manifest.boards).length,
                    activePacks: ['apple-ios@26-liquid-glass']
                  }],
                  activeProject: 'default'
                }
              }
            });
            return;
          }
          if (toolName === 'design_app_prompt_agent') {
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                structuredContent: {
                  dispatched: true,
                  mode: 'conversation_service',
                  conversationId: 'conv_e2e_1',
                  prompt: String(toolArgs.prompt || '')
                }
              }
            });
            return;
          }
          if (toolName === 'design_init_spec_from_template') {
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                structuredContent: {
                  ok: true,
                  templateId: toolArgs.templateId || 'mobile-ios',
                  specBoardId: '00-ue-spec-sheet'
                }
              }
            });
            return;
          }
          if (toolName === 'design_app_poll_revision') {
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { changed: false, rev: manifest.rev } }
            });
            return;
          }
          if (toolName === 'design_app_apply_ops') {
            manifest.rev += 1;
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: { structuredContent: { ok: true, rev: manifest.rev } }
            });
            return;
          }
          postToApp({
            jsonrpc: '2.0',
            id: msg.id,
            result: { structuredContent: { ok: true, manifest } }
          });
        }
      });
    })();
  </script>
</body>
</html>`;
}

async function startHarnessServer(canvasHtml) {
  const harnessHtml = buildHostHarnessHtml();
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/canvas.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:",
      });
      res.end(canvasHtml);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(harnessHtml);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral 127.0.0.1 port');
  }
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

class MinimalCdpSession {
  constructor(chromePath, timeoutMs = 15000) {
    this.chromePath = chromePath;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.userDataDir = null;
    this.ws = null;
    this.sessionId = null;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
  }

  async launch() {
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node 22+ global WebSocket is required');
    }
    this.userDataDir = mkdtempSync(join(tmpdir(), 'agy-e2e-browser-'));
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.userDataDir}`,
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-sync',
      '--metrics-recording-only',
      '--mute-audio',
      '--no-first-run',
      '--window-size=1280,800',
    ];

    const proc = spawn(this.chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;

    let stderrText = '';
    let stderrWsUrl = null;
    proc.stderr?.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrText);
      if (m?.[1]) stderrWsUrl = m[1];
    });

    const activePortFile = join(this.userDataDir, 'DevToolsActivePort');
    const deadline = Date.now() + 10000;
    let wsEndpoint = null;

    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        throw new Error(`Chrome exited prematurely (code ${proc.exitCode}): ${stderrText.slice(0, 300)}`);
      }
      if (stderrWsUrl) {
        wsEndpoint = stderrWsUrl;
        break;
      }
      if (existsSync(activePortFile)) {
        try {
          const lines = readFileSync(activePortFile, 'utf8')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          if (lines[0] && lines[1]) {
            wsEndpoint = `ws://127.0.0.1:${lines[0]}${lines[1]}`;
            break;
          }
        } catch {
          // Retry while Chrome finishes writing port file
        }
      }
      await sleep(50);
    }

    if (!wsEndpoint) {
      await this.close();
      throw new Error(`Timed out waiting for Chrome DevTools endpoint. Stderr: ${stderrText.slice(0, 300)}`);
    }

    await new Promise((resolveWs, rejectWs) => {
      const ws = new WebSocket(wsEndpoint);
      const timer = setTimeout(() => {
        ws.close();
        rejectWs(new Error('Timed out connecting to Chrome CDP WebSocket'));
      }, 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        resolveWs();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        rejectWs(new Error(`CDP WebSocket connection failed (${wsEndpoint})`));
      });
      ws.addEventListener('message', (ev) => this.handleMessage(String(ev.data)));
      ws.addEventListener('close', () => {
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP WebSocket closed'));
          this.pending.delete(id);
        }
      });
    });

    const created = await this.sendBrowser('Target.createTarget', { url: 'about:blank' });
    const targetId = String(created.targetId || '');
    const attached = await this.sendBrowser('Target.attachToTarget', { targetId, flatten: true });
    this.sessionId = String(attached.sessionId || '');

    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
    await this.setViewport(1280, 800, 2);
  }

  handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
      } else {
        entry.resolve(msg.result || {});
      }
      return;
    }

    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params?.exceptionDetails;
      const text = details?.exception?.description || details?.text || 'Uncaught exception';
      this.exceptions.push(String(text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      const args = Array.isArray(msg.params.args)
        ? msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')
        : 'console.error';
      this.consoleErrors.push(args);
    }
  }

  sendRaw(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket not connected'));
    }
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCmd(new Error(`CDP timeout: ${payload.method}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer });
      this.ws.send(JSON.stringify({ ...payload, id }));
    });
  }

  sendBrowser(method, params = {}) {
    return this.sendRaw({ method, params });
  }

  send(method, params = {}) {
    return this.sendRaw({ sessionId: this.sessionId, method, params });
  }

  async setViewport(width, height, deviceScaleFactor = 1) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile: width <= 480,
    });
  }

  async capturePng(outPath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    if (typeof res.data === 'string' && res.data.length > 0) {
      writeFileSync(outPath, Buffer.from(res.data, 'base64'));
    }
  }

  async navigate(url) {
    // Reset readiness flag in current page so same-URL navigations wait for the fresh reload
    try {
      await this.evaluate('window.__E2E_READY__ = false');
    } catch {
      // Ignore on about:blank
    }
    const sep = url.includes('?') ? '&' : '?';
    const bustUrl = `${url}${sep}_nav=${Date.now()}_${this.nextId++}`;
    await this.send('Page.navigate', { url: bustUrl });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const ready = await this.evaluate(`(() => {
        const f = document.getElementById('studio');
        return Boolean(window.__E2E_READY__ && f && f.contentDocument && f.contentDocument.getElementById('app'));
      })()`);
      if (ready) {
        await sleep(160);
        return;
      }
      await sleep(60);
    }
    throw new Error(`Timed out waiting for Design Studio iframe ready at ${url}`);
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error';
      throw new Error(`Browser evaluate failed: ${desc}`);
    }
    return res.result?.value;
  }

  async close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // Ignore kill error
      }
      await sleep(150);
      if (this.proc.exitCode === null) {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // Ignore kill error
        }
      }
    }
    this.proc = null;
    if (this.userDataDir) {
      try {
        rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup error
      }
      this.userDataDir = null;
    }
  }
}

function runStaticFallbackAudit(canvasHtml, reason) {
  const checks = [];
  const runCheck = (id, name, fn) => {
    const t0 = performance.now();
    try {
      const detail = fn();
      checks.push({ id, name, passed: true, ms: Number((performance.now() - t0).toFixed(1)), detail });
    } catch (err) {
      checks.push({
        id,
        name,
        passed: false,
        ms: Number((performance.now() - t0).toFixed(1)),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  runCheck('S1', 'Bundle size & offline CSP clean', () => {
    const kb = Buffer.byteLength(canvasHtml, 'utf8') / 1024;
    if (kb > 1024) throw new Error(`canvas.html too large: ${kb.toFixed(1)} KiB`);
    if (/<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*['"]https?:\/\//i.test(canvasHtml)) {
      throw new Error('External CDN script/link found');
    }
    if (/\blocalStorage\b|\bindexedDB\b/i.test(canvasHtml)) {
      throw new Error('Forbidden browser storage call found');
    }
    if (/\beval\s*\(|new\s+Function\s*\(/i.test(canvasHtml)) {
      throw new Error('Forbidden eval/new Function found');
    }
    return `${kb.toFixed(1)} KiB, 0 CDN, 0 storage, 0 eval`;
  });

  runCheck('S2', 'Apple x Linear Canvas-First Studio shell tokens present', () => {
    const required = [
      'id="app" data-view="canvas" data-theme="dark" data-empty-canvas="true"',
      'id="empty-canvas-stage"',
      'id="empty-artboard-grid"',
      'id="canvas-dock" class="canvas-only"',
      'id="btn-ask-agent"',
      'id="ask-popover"',
      'id="ask-agent-input"',
      '#111112',
      '#F5F5F7',
    ];
    const missing = required.filter((tok) => !canvasHtml.includes(tok));
    if (missing.length > 0) throw new Error(`Missing required UI tokens: ${missing.join(', ')}`);
    if (/#d97757/i.test(canvasHtml.split('<script>')[0] || '')) {
      throw new Error('Terracotta #D97757 found in Studio HTML/CSS');
    }
    return `${required.length}/${required.length} Apple x Linear shell tokens verified`;
  });

  runCheck('S3', 'All inline <script> blocks valid via vm.Script', () => {
    const scripts = [...canvasHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] || '');
    if (scripts.length < 2) throw new Error(`Expected >= 2 inline script blocks, found ${scripts.length}`);
    scripts.forEach((src, i) => new vm.Script(src, { filename: `canvas-inline-${i}.js` }));
    return `${scripts.length}/${scripts.length} inline scripts vm.Script-valid`;
  });

  const passed = checks.every((c) => c.passed);
  return {
    ok: passed,
    mode: 'static-fallback',
    browserExecuted: false,
    fallbackReason: reason,
    passedCount: checks.filter((c) => c.passed).length,
    totalCount: checks.length,
    checks,
  };
}

async function runRealBrowserChecks(chromePath, canvasHtml, screenshotsDir) {
  const { server, baseUrl } = await startHarnessServer(canvasHtml);
  const cdp = new MinimalCdpSession(chromePath);
  const checks = [];
  const savedScreenshots = [];

  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }

  const maybeShot = async (filename) => {
    if (!screenshotsDir) return;
    const outPath = join(screenshotsDir, filename);
    await cdp.capturePng(outPath);
    savedScreenshots.push(outPath);
  };

  const runCheck = async (id, name, fn) => {
    const t0 = performance.now();
    try {
      const detail = await fn();
      checks.push({ id, name, passed: true, ms: Number((performance.now() - t0).toFixed(1)), detail });
    } catch (err) {
      checks.push({
        id,
        name,
        passed: false,
        ms: Number((performance.now() - t0).toFixed(1)),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  try {
    await cdp.launch();

    // B1: Clean Boot (Canvas-First, Dark Host Match, 0 Errors)
    await runCheck('B1', 'Clean Boot (canvas-first, empty-canvas=true, MCP handshake, 0 console/runtime errors)', async () => {
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);
      const boot = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const app = doc.getElementById('app');
        return {
          logMethods: window.__E2E_LOG__.map((e) => e.method),
          view: app.dataset.view,
          emptyCanvas: app.dataset.emptyCanvas,
          theme: app.dataset.theme,
        };
      })()`);
      if (!boot.logMethods.includes('ui/initialize') || !boot.logMethods.includes('ui/notifications/initialized')) {
        throw new Error(`Missing MCP handshake events: ${JSON.stringify(boot.logMethods)}`);
      }
      if (boot.view !== 'canvas') throw new Error(`Expected canvas-first data-view="canvas", got ${boot.view}`);
      if (boot.emptyCanvas !== 'true') throw new Error(`Expected data-empty-canvas="true", got ${boot.emptyCanvas}`);
      if (boot.theme !== 'dark') throw new Error(`Expected host dark theme, got ${boot.theme}`);
      if (cdp.consoleErrors.length > 0) throw new Error(`Console errors: ${cdp.consoleErrors.join('; ')}`);
      if (cdp.exceptions.length > 0) throw new Error(`Uncaught exceptions: ${cdp.exceptions.join('; ')}`);
      await maybeShot('studio-dark-empty.png');
      return `view=${boot.view}, empty=${boot.emptyCanvas}, theme=${boot.theme}, 0 errors`;
    });

    // B2: Empty Canvas Minimalism (1x4 single row, floating bottom dock, zero terracotta CTA)
    await runCheck('B2', 'Empty Canvas Minimalism (1x4 single-row artboard picker, bottom dock, 0 terracotta CTAs)', async () => {
      const stats = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const app = doc.getElementById('app');
        const bg = win.getComputedStyle(app).backgroundColor;
        const cards = [...doc.querySelectorAll('#empty-artboard-grid .artboard-preset-card')];
        const cardRects = cards.map((c) => {
          const r = c.getBoundingClientRect();
          return { preset: c.dataset.preset, top: r.top, left: r.left, w: r.width, h: r.height };
        });
        const dock = doc.getElementById('canvas-dock');
        const dockRect = dock.getBoundingClientRect();
        const terracottaButtons = [...doc.querySelectorAll('button')].filter((b) => {
          const st = win.getComputedStyle(b);
          return st.backgroundColor === 'rgb(217, 119, 87)' || st.borderTopColor === 'rgb(217, 119, 87)';
        });
        return {
          bg,
          cardRects,
          dockBottom: Math.round(dockRect.bottom),
          dockWidth: Math.round(dockRect.width),
          innerHeight: win.innerHeight,
          terracottaCount: terracottaButtons.length,
          scrollWidth: doc.documentElement.scrollWidth,
          innerWidth: win.innerWidth,
        };
      })()`);

      if (stats.bg !== 'rgb(17, 17, 18)') throw new Error(`Expected dark neutral #111112 rgb(17, 17, 18), got ${stats.bg}`);
      if (stats.cardRects.length !== 4) throw new Error(`Expected 4 artboard preset cards, found ${stats.cardRects.length}`);
      const baseTop = stats.cardRects[0].top;
      for (const r of stats.cardRects) {
        if (r.w <= 0 || r.h <= 0) throw new Error(`Preset card ${r.preset} is not visible`);
        if (Math.abs(r.top - baseTop) > 2) {
          throw new Error(`3+1 orphan wrap detected: card ${r.preset} top=${r.top} vs first top=${baseTop}`);
        }
      }
      if (stats.dockWidth < 120 || stats.dockBottom <= stats.innerHeight * 0.75) {
        throw new Error(`Floating #canvas-dock misplaced: width=${stats.dockWidth}, bottom=${stats.dockBottom}/${stats.innerHeight}`);
      }
      if (stats.terracottaCount > 0) {
        throw new Error(`Found ${stats.terracottaCount} terracotta buttons; expected 0 in Apple x Linear Studio`);
      }
      if (stats.scrollWidth > stats.innerWidth + 1) {
        throw new Error(`Horizontal overflow on 1280x800: ${stats.scrollWidth} > ${stats.innerWidth}`);
      }
      return `4 cards single row (top=${Math.round(baseTop)}px), dock bottom=${stats.dockBottom}px, 0 terracotta`;
    });

    // B3: Borderless Ask Antigravity Popover & RPC Bridge (global + aux_pane)
    await runCheck('B3', 'Borderless Ask Popover (borderTopWidth=0px) & Real RPC Dispatch (global + aux_pane)', async () => {
      const askOpen = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-ask-agent').click();
        const popover = doc.getElementById('ask-popover');
        const input = doc.getElementById('ask-agent-input');
        const st = win.getComputedStyle(input);
        return {
          popoverHidden: popover.hidden,
          borderTopWidth: st.borderTopWidth,
          borderStyle: st.borderTopStyle,
        };
      })()`);

      if (askOpen.popoverHidden) throw new Error('#ask-popover stayed hidden after clicking #btn-ask-agent');
      if (askOpen.borderTopWidth !== '0px') {
        throw new Error(`Nested input border detected: borderTopWidth=${askOpen.borderTopWidth}`);
      }
      await maybeShot('studio-dark-ask.png');

      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const input = doc.getElementById('ask-agent-input');
        input.value = 'Design a calm mobile habit tracker';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        doc.getElementById('ask-agent-submit').click();
      })()`);
      await sleep(180);

      const globalPromptCalls = await cdp.evaluate(`window.__E2E_LOG__.filter(
        (e) => e.method === 'tools/call' && e.params && e.params.name === 'design_app_prompt_agent'
      )`);
      if (!Array.isArray(globalPromptCalls) || globalPromptCalls.length === 0) {
        throw new Error('Global Ask Antigravity submit did not invoke design_app_prompt_agent');
      }

      // Verify aux_pane live chat dispatches ui/message
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=dark`);
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-ask-agent').click();
        const input = doc.getElementById('ask-agent-input');
        input.value = 'Create a clean SaaS dashboard';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        doc.getElementById('ask-agent-submit').click();
      })()`);
      await sleep(180);

      const auxMsgCalls = await cdp.evaluate(`window.__E2E_LOG__.filter((e) => e.method === 'ui/message')`);
      if (!Array.isArray(auxMsgCalls) || auxMsgCalls.length === 0) {
        throw new Error('aux_pane Ask Antigravity submit did not dispatch ui/message');
      }
      return `borderTopWidth=0px; global->design_app_prompt_agent OK; aux_pane->ui/message OK`;
    });

    // B4: Instant Artboard Creation + Light/Dark Theme Toggle & Target-Mode Icon
    await runCheck('B4', 'Instant Desktop Artboard Creation (design_upsert_board) & Dark<->Light Target-Mode Icon', async () => {
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);

      // First test Dark -> Light -> Dark toggle on empty canvas so we can capture studio-light-empty.png
      const themeCheck = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const app = doc.getElementById('app');
        const btn = doc.getElementById('btn-surface-mode');
        const darkIcon = btn.textContent.trim();
        btn.click();
        const lightTheme = app.dataset.theme;
        const lightBg = win.getComputedStyle(app).backgroundColor;
        const lightIcon = btn.textContent.trim();
        return { darkIcon, lightTheme, lightBg, lightIcon };
      })()`);
      if (themeCheck.darkIcon !== '☀') throw new Error(`Expected Sun ☀ icon in dark mode, got "${themeCheck.darkIcon}"`);
      if (themeCheck.lightTheme !== 'light' || themeCheck.lightBg !== 'rgb(245, 245, 247)') {
        throw new Error(`Expected Apple neutral light #F5F5F7, got theme=${themeCheck.lightTheme} bg=${themeCheck.lightBg}`);
      }
      if (themeCheck.lightIcon !== '☾') throw new Error(`Expected Moon ☾ icon in light mode, got "${themeCheck.lightIcon}"`);
      await sleep(220);
      await maybeShot('studio-light-empty.png');

      // Toggle back to dark, then click Desktop preset card
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-surface-mode').click();
        doc.querySelector('.artboard-preset-card[data-preset="desktop"]').click();
      })()`);
      await sleep(300);

      const created = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const app = doc.getElementById('app');
        const upsertCalls = window.__E2E_LOG__.filter(
          (e) => e.method === 'tools/call' && e.params && e.params.name === 'design_upsert_board'
        );
        const hosts = doc.querySelectorAll('#world-layer .artboard-host').length;
        return {
          emptyCanvas: app.dataset.emptyCanvas,
          upsertCount: upsertCalls.length,
          hosts,
        };
      })()`);

      if (created.upsertCount < 1) throw new Error('Clicking Desktop preset did not call design_upsert_board');
      if (created.emptyCanvas !== 'false') throw new Error(`Expected data-empty-canvas="false", got ${created.emptyCanvas}`);
      await maybeShot('studio-dark-board.png');
      return `design_upsert_board called (${created.upsertCount}), emptyCanvas=false, dark=☀ / light=☾ OK`;
    });

    // B5: Responsive Check (run on fresh empty canvas at 390x844 2x2 grid & 1280x800 1x4 grid, 0 overflow)
    await runCheck('B5', 'Responsive Check (390x844 2x2 grid & 1280x800 1x4 grid, 0 horizontal overflow)', async () => {
      await cdp.setViewport(390, 844, 2);
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);
      const mobile = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const app = doc.getElementById('app');
        const rects = [...doc.querySelectorAll('#empty-artboard-grid .artboard-preset-card')]
          .map((c) => c.getBoundingClientRect());
        const visibleCount = rects.filter((r) => r.width > 20 && r.height > 20).length;
        const uniqueRows = [...new Set(rects.map((r) => Math.round(r.top / 12) * 12))];
        return {
          emptyCanvas: app.dataset.emptyCanvas,
          visibleCount,
          width: win.innerWidth,
          scrollWidth: doc.documentElement.scrollWidth,
          rowCount: uniqueRows.length,
        };
      })()`);
      if (mobile.emptyCanvas !== 'true' || mobile.visibleCount !== 4) {
        throw new Error(`Empty artboard grid not visible at 390x844: empty=${mobile.emptyCanvas}, visible=${mobile.visibleCount}`);
      }
      if (mobile.rowCount !== 2) throw new Error(`Expected 2x2 grid on 390x844, got ${mobile.rowCount} rows`);
      if (mobile.scrollWidth > mobile.width + 1) {
        throw new Error(`Mobile horizontal overflow: ${mobile.scrollWidth} > ${mobile.width}`);
      }

      await cdp.setViewport(1280, 800, 2);
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);
      const desktop = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const app = doc.getElementById('app');
        const rects = [...doc.querySelectorAll('#empty-artboard-grid .artboard-preset-card')]
          .map((c) => c.getBoundingClientRect());
        const visibleCount = rects.filter((r) => r.width > 20 && r.height > 20).length;
        const uniqueRows = [...new Set(rects.map((r) => Math.round(r.top / 12) * 12))];
        return {
          emptyCanvas: app.dataset.emptyCanvas,
          visibleCount,
          width: win.innerWidth,
          scrollWidth: doc.documentElement.scrollWidth,
          rowCount: uniqueRows.length,
        };
      })()`);
      if (desktop.emptyCanvas !== 'true' || desktop.visibleCount !== 4) {
        throw new Error(`Empty artboard grid not visible at 1280x800: empty=${desktop.emptyCanvas}, visible=${desktop.visibleCount}`);
      }
      if (desktop.rowCount !== 1) throw new Error(`Expected 1x4 grid on 1280x800, got ${desktop.rowCount} rows`);
      if (desktop.scrollWidth > desktop.width + 1) {
        throw new Error(`Desktop horizontal overflow: ${desktop.scrollWidth} > ${desktop.width}`);
      }
      if (cdp.exceptions.length > 0 || cdp.consoleErrors.length > 0) {
        throw new Error(`Runtime errors during responsive check: ${[...cdp.exceptions, ...cdp.consoleErrors].join('; ')}`);
      }
      return `390x844 (2x2, 4 visible, 0 overflow) & 1280x800 (1x4, 4 visible, 0 overflow) clean`;
    });
  } finally {
    await cdp.close();
    server.close();
  }

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    ok: passedCount === checks.length,
    mode: 'chrome-cdp',
    browserExecuted: true,
    chromePath,
    ...(savedScreenshots.length > 0 ? { screenshots: savedScreenshots } : {}),
    passedCount,
    totalCount: checks.length,
    checks,
  };
}

function appendMarkdownSummary(summaryPath, report) {
  const lines = [
    '',
    '### AGY Design Studio Browser E2E',
    '',
    `- **Mode**: \`${report.mode}\` (\`browserExecuted: ${report.browserExecuted}\`)`,
    `- **Result**: **${report.passedCount}/${report.totalCount}** checks passed${report.fallbackReason ? ` _(fallback: ${report.fallbackReason})_` : ''}`,
    '',
    '| Check | Description | Status | Time | Detail |',
    '|---|---|---|---|---|',
  ];
  for (const c of report.checks) {
    lines.push(
      `| \`${c.id}\` | ${c.name} | ${c.passed ? 'PASS' : 'FAIL'} | ${c.ms} ms | ${String(c.detail).replace(/\|/g, '\\|')} |`,
    );
  }
  lines.push('');
  appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

async function main() {
  const { requireBrowser, summaryMd, screenshotsDir } = parseCliArgs(process.argv.slice(2));

  if (!existsSync(CANVAS_HTML_PATH)) {
    const errReport = {
      ok: false,
      mode: 'error',
      browserExecuted: false,
      error: `Missing compiled canvas.html at ${CANVAS_HTML_PATH}. Run runtime/scripts/build.mjs first.`,
      passedCount: 0,
      totalCount: 1,
      checks: [{ id: 'B0', name: 'Compiled canvas.html exists', passed: false, ms: 0, detail: 'Missing dist/ui/canvas.html' }],
    };
    console.log(JSON.stringify(errReport, null, 2));
    if (summaryMd) appendMarkdownSummary(summaryMd, errReport);
    process.exit(1);
  }

  const canvasHtml = readFileSync(CANVAS_HTML_PATH, 'utf8');
  const chromePath = findChromeBinary();

  let report;
  if (!chromePath) {
    if (requireBrowser) {
      report = {
        ok: false,
        mode: 'chrome-cdp',
        browserExecuted: false,
        error: 'Chrome/Chromium binary not found and --require-browser was set.',
        passedCount: 0,
        totalCount: 1,
        checks: [{ id: 'B0', name: 'Chrome binary discovery', passed: false, ms: 0, detail: 'No Chrome/Chromium found' }],
      };
    } else {
      report = runStaticFallbackAudit(canvasHtml, 'Chrome/Chromium binary not found');
    }
  } else {
    try {
      report = await runRealBrowserChecks(chromePath, canvasHtml, screenshotsDir);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (requireBrowser) {
        report = {
          ok: false,
          mode: 'chrome-cdp',
          browserExecuted: false,
          chromePath,
          error: `Browser E2E failed under --require-browser: ${msg}`,
          passedCount: 0,
          totalCount: 1,
          checks: [{ id: 'B0', name: 'Headless Chrome CDP launch', passed: false, ms: 0, detail: msg }],
        };
      } else {
        report = runStaticFallbackAudit(canvasHtml, `Browser/loopback unavailable in sandbox (${msg})`);
      }
    }
  }

  console.log(JSON.stringify(report, null, 2));
  if (summaryMd) {
    appendMarkdownSummary(summaryMd, report);
  }
  process.exit(report.ok ? 0 : 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
