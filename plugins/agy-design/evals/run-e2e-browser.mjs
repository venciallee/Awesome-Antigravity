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
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');
const CANVAS_HTML_PATH = join(PLUGIN_ROOT, 'runtime', 'dist', 'ui', 'canvas.html');
const MCP_SERVER_PATH = join(PLUGIN_ROOT, 'runtime', 'dist', 'mcp', 'server.js');

function parseCliArgs(argv) {
  let requireBrowser = false;
  let summaryMd = null;
  let screenshotsDir = null;
  let auditDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--require-browser') {
      requireBrowser = true;
    } else if (arg === '--summary-md' && argv[i + 1]) {
      summaryMd = argv[++i];
    } else if (arg === '--screenshots-dir' && argv[i + 1]) {
      screenshotsDir = argv[++i];
    } else if (arg === '--audit-dir' && argv[i + 1]) {
      auditDir = argv[++i];
    }
  }
  return { requireBrowser, summaryMd, screenshotsDir, auditDir };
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
      const liveMcp = params.get('mcp') === 'live';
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
          if (liveMcp) {
            fetch('/mcp', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 'init-open-canvas',
                method: 'tools/call',
                params: { name: 'design_open_canvas', arguments: {} }
              })
            })
              .then((r) => r.json())
              .then((rpcRes) => {
                postToApp({
                  jsonrpc: '2.0',
                  method: 'ui/notifications/tool-result',
                  params: rpcRes.result || {}
                });
              })
              .catch(() => {});
            return;
          }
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
          if (liveMcp) {
            fetch('/mcp', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(msg)
            })
              .then((r) => r.json())
              .then((rpcRes) => {
                postToApp({
                  jsonrpc: '2.0',
                  id: msg.id,
                  ...(rpcRes.error ? { error: rpcRes.error } : { result: rpcRes.result || {} })
                });
              })
              .catch((err) => {
                postToApp({
                  jsonrpc: '2.0',
                  id: msg.id,
                  error: { code: -32603, message: String(err) }
                });
              });
            return;
          }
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
            const forceFallback = params.get('promptFallback') === '1';
            postToApp({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                structuredContent: forceFallback
                  ? {
                      dispatched: false,
                      mode: 'clipboard_fallback',
                      prompt: String(toolArgs.prompt || ''),
                      reason: 'Local Antigravity ConversationService environment variables are not set.'
                    }
                  : {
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

async function startHarnessServer(canvasHtml, liveMcpHandler) {
  const harnessHtml = buildHostHarnessHtml();
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/mcp' && req.method === 'POST' && liveMcpHandler) {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', async () => {
        try {
          const parsed = JSON.parse(body);
          const reply = await liveMcpHandler(parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply ?? { jsonrpc: '2.0', id: parsed.id, result: {} }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: String(err) } }));
        }
      });
      return;
    }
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
    const { temporaryProfileArgs } = await import('../runtime/dist/export/cdp.js');
    this.userDataDir = mkdtempSync(join(tmpdir(), 'agy-e2e-browser-'));
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      ...temporaryProfileArgs(this.userDataDir),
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
    const deadline = Date.now() + 35000;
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

    let lastWsErr = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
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
        lastWsErr = null;
        break;
      } catch (err) {
        lastWsErr = err;
        await sleep(150 * (attempt + 1));
      }
    }
    if (lastWsErr) throw lastWsErr;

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

async function runRealBrowserChecks(chromePath, canvasHtml, screenshotsDir, auditDir) {
  const liveTmpRoot = mkdtempSync(join(tmpdir(), 'agy-b6-sidepane-'));
  let liveMcpServer = null;
  if (existsSync(MCP_SERVER_PATH)) {
    const mod = await import(pathToFileURL(MCP_SERVER_PATH).href);
    if (typeof mod.createDesignMcpServer === 'function') {
      liveMcpServer = mod.createDesignMcpServer({ defaultWorkspaceRoot: liveTmpRoot });
    }
  }
  const { server, baseUrl } = await startHarnessServer(
    canvasHtml,
    liveMcpServer ? (reqMsg) => liveMcpServer.handleMessage(reqMsg) : null,
  );
  const cdp = new MinimalCdpSession(chromePath);
  const checks = [];
  const savedScreenshots = [];

  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }
  if (auditDir) {
    mkdirSync(auditDir, { recursive: true });
  }

  const maybeShot = async (filename) => {
    if (!screenshotsDir) return;
    const outPath = join(screenshotsDir, filename);
    await cdp.capturePng(outPath);
    savedScreenshots.push(outPath);
  };

  const maybeAuditShot = async (filename) => {
    if (!auditDir) return;
    const outPath = join(auditDir, filename);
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

      // Verify real-world standalone global fallback (dispatched=false): popover MUST stay open with inline status + Copy button
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark&promptFallback=1`);
      const fallbackCheck = await cdp.evaluate(`(async () => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-ask-agent').click();
        const input = doc.getElementById('ask-agent-input');
        input.value = 'Redesign checkout card';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        doc.getElementById('ask-agent-submit').click();
        await new Promise((r) => setTimeout(r, 260));
        return {
          popoverHidden: doc.getElementById('ask-popover').hidden,
          inputValue: input.value,
          statusHidden: doc.getElementById('ask-status-row').hidden,
          statusText: doc.getElementById('ask-status-text').textContent || '',
          copyHidden: doc.getElementById('ask-copy-btn').hidden,
        };
      })()`);
      if (fallbackCheck.popoverHidden) {
        throw new Error('Standalone Ask popover silently closed when design_app_prompt_agent returned dispatched=false');
      }
      if (fallbackCheck.inputValue !== 'Redesign checkout card') {
        throw new Error(`Standalone Ask lost user prompt text: ${JSON.stringify(fallbackCheck.inputValue)}`);
      }
      if (fallbackCheck.statusHidden || !fallbackCheck.statusText.includes('/design') || fallbackCheck.copyHidden) {
        throw new Error(`Standalone Ask fallback missing status/copy UI: ${JSON.stringify(fallbackCheck)}`);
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
      return `borderTopWidth=0px; global->design_app_prompt_agent OK; standalone fallback preserves prompt+copy OK; aux_pane->ui/message OK`;
    });

    await runCheck('B3b', 'Banana Design from New Project and Ask, with one-request scope', async () => {
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-open-hub').click();
        doc.getElementById('hub-btn-new-project').click();
        const name = doc.getElementById('hub-new-proj-name');
        name.value = 'Example shop';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        doc.getElementById('hub-new-banana').click();
        doc.querySelector('[data-new-plat="web"]').click();
      })()`);
      await sleep(270);
      await maybeShot('studio-banana-project.png');
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('hub-modal-submit').click()`);
      await sleep(360);
      const started = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        return !doc.getElementById('ask-popover').hidden && doc.getElementById('ask-banana').checked &&
          !window.__E2E_LOG__.some(e => e.method === 'ui/message' || e.params?.name === 'design_app_prompt_agent');
      })()`);
      if (!started) throw new Error('New Project should open Banana Ask without submitting anything');
      await maybeShot('studio-banana-ask.png');
      const submit = async (text, toggle = false) => {
        await cdp.evaluate(`(() => {
          const doc = document.getElementById('studio').contentDocument;
          if (doc.getElementById('ask-popover').hidden) doc.getElementById('btn-ask-agent').click();
          if (${toggle}) doc.getElementById('ask-banana').click();
          doc.getElementById('ask-agent-input').value = ${JSON.stringify(text)};
          doc.getElementById('ask-agent-submit').click();
        })()`);
        await sleep(200);
      };
      await submit('Tea shop');
      await submit('Change spacing');
      const sent = await cdp.evaluate(`window.__E2E_LOG__.filter(e => e.params?.name === 'design_app_prompt_agent')
        .map(e => e.params.arguments.prompt)`);
      if (sent.length !== 2 || sent[0] !== '/design banana Tea shop' || sent[1] !== 'Change spacing') {
        throw new Error('Unexpected Studio prompts: ' + JSON.stringify(sent));
      }
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=light`);
      await submit('/design Mobile shop', true);
      await submit('/design banana 茶饮首页', true);
      const live = await cdp.evaluate(`window.__E2E_LOG__.filter(e => e.method === 'ui/message')
        .map(e => e.params.content[0].text)`);
      if (live.length !== 2 || live[0] !== '/design banana Mobile shop' || live[1] !== '/design banana 茶饮首页') {
        throw new Error('Unexpected live prompts: ' + JSON.stringify(live));
      }
      await cdp.evaluate(`document.getElementById('studio').contentDocument.querySelector('.artboard-preset-card[data-preset="desktop"]').click()`);
      await sleep(300);
      await submit('Explore this board', true);
      const selected = await cdp.evaluate(`window.__E2E_LOG__.filter(e => e.method === 'ui/message').at(-1).params.content`);
      if (selected.length !== 1 || selected[0].type !== 'text' ||
          !selected[0].text.startsWith('/design banana Explore this board') || !selected[0].text.includes('desktop-1')) {
        throw new Error('Expected selected board metadata in a text-only message');
      }
      await cdp.navigate(`${baseUrl}/?mode=global&theme=light&promptFallback=1`);
      await submit('Tea shop', true);
      const fallback = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        return !doc.getElementById('ask-copy-btn').hidden && doc.getElementById('ask-banana').checked &&
          window.__E2E_LOG__.some(e => e.params?.arguments?.prompt === '/design banana Tea shop');
      })()`);
      if (!fallback) throw new Error('Banana mode missing from standalone copy fallback');
      return 'New project, global, live, prefix deduplication, reset and copy fallback OK';
    });

    await runCheck('B3cg', 'Game & CG opens Ask directly, preserves the brief and resets after sending', async () => {
      await cdp.setViewport(1280, 800, 1);
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark&promptFallback=1`);
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('btn-open-hub').click()`);
      await sleep(300);
      await maybeShot('game-cg-hub.png');
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('hub-btn-game-cg').click()`);
      await sleep(360);
      const ready = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const input = doc.getElementById('ask-agent-input');
        return !doc.getElementById('ask-popover').hidden && doc.getElementById('ask-workflow').value === 'auto' &&
          !doc.getElementById('empty-artboard-grid').offsetWidth && doc.getElementById('ask-cg-title').offsetWidth > 0 &&
          !doc.getElementById('hub-new-proj-name') && doc.activeElement === input && input.placeholder.includes('game') &&
          doc.getElementById('ask-banana').checked && !doc.getElementById('ask-banana-hint').hidden &&
          doc.getElementById('ask-banana-hint').textContent.includes('online') && !window.__E2E_LOG__.some(e =>
            e.method === 'ui/message' || ['design_app_prompt_agent', 'design_create_project', 'design_app_set_active_project'].includes(e.params?.name));
      })()`);
      if (!ready) throw Error('Game & CG should focus Ask without creating, switching or sending');
      await maybeShot('game-cg-ask.png');
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const input = doc.getElementById('ask-agent-input');
        const picker = doc.getElementById('ask-workflow');
        const examples = [...doc.querySelectorAll('[data-cg-example]')];
        if (doc.getElementById('canvas-dock').offsetWidth || examples.length !== 3) throw Error('Duplicate dock or missing examples');
        for (const item of examples) {
          const b = item.getBoundingClientRect();
          if (!item.querySelector('img').naturalWidth || !item.contains(doc.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))
            throw Error('Unusable example: ' + item.dataset.cgExample);
          item.click();
          if (input.value !== item.dataset.brief || doc.activeElement !== input || picker.value !== item.dataset.cgExample)
            throw Error('Wrong sample or lost keyboard focus');
        }
        input.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', shiftKey:true, bubbles:true}));
        if (window.__E2E_LOG__.some(e => e.method === 'ui/message' || e.params?.name === 'design_app_prompt_agent'))
          throw Error('Examples and line breaks must not send');
      })()`);
      await maybeShot('game-cg-sample.png');
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const input = doc.getElementById('ask-agent-input');
        input.value = 'Move the light';
        input.dispatchEvent(new Event('input'));
        doc.querySelector('[data-cg-example="game"]').click();
        if (input.value !== 'Move the light') throw Error('Sample replaced custom text');
        doc.getElementById('ask-cg-close').click();
        if (!doc.getElementById('canvas-dock').offsetWidth || doc.activeElement.id !== 'btn-ask-agent') throw Error('Close did not restore Ask');
        doc.getElementById('btn-open-hub').click();
        doc.getElementById('hub-btn-game-cg').click();
        input.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
        if (!doc.getElementById('ask-popover').hidden || doc.getElementById('ask-workflow').value ||
            !doc.getElementById('empty-artboard-grid').offsetWidth) throw Error('Escape leaked mode or hid normal presets');
        doc.getElementById('btn-open-hub').click();
        doc.getElementById('hub-btn-game-cg').click();
        const picker = doc.getElementById('ask-workflow');
        picker.value = 'cg';
        picker.dispatchEvent(new Event('change'));
        if (input.value !== 'Move the light' || !input.placeholder.includes('shot')) throw Error('Lost draft or stale hint');
        const hint = doc.getElementById('ask-banana-hint');
        if (doc.getElementById('ask-banana-label').textContent !== 'Banana Design' || !hint.hidden)
          throw Error('Banana Design label or default state changed');
        doc.getElementById('ask-banana').click();
        if (hint.hidden || !hint.textContent.includes('online') ||
            window.__E2E_LOG__.some(e => e.method === 'ui/message' || e.params?.name === 'design_app_prompt_agent'))
          throw Error('Enabling Banana must disclose online generation and wait for Send');
      })()`);
      await cdp.evaluate(`Promise.all(document.getElementById('studio').contentDocument.getElementById('ask-popover')
        .getAnimations().map(animation => animation.finished)).then(() => true)`);
      await maybeShot('game-cg-banana.png');
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('ask-agent-submit').click()`);
      await sleep(230);
      const offline = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const prompts = window.__E2E_LOG__.filter(e => e.params?.name === 'design_app_prompt_agent');
        return prompts.length === 1 && prompts[0].params.arguments.prompt.startsWith('/design-cg cg Move the light') &&
          prompts[0].params.arguments.prompt.includes('Use Banana Design to generate concept art first. Then build') &&
          !doc.getElementById('ask-copy-btn').hidden;
      })()`);
      if (!offline) throw Error('Standalone prompt not available for copying');
      await cdp.setViewport(390, 844, 2);
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=light`);
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('btn-open-hub').click()`);
      await sleep(300);
      await maybeShot('game-cg-mobile-hub.png');
      const bounds = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const button = doc.getElementById('hub-btn-game-cg');
        const b = button.getBoundingClientRect();
        button.click();
        return [b.left,b.right,doc.documentElement.clientWidth];
      })()`);
      if (bounds[0] < 0 || bounds[1] > bounds[2] || bounds[1] <= bounds[0]) throw Error('Game & CG entry outside viewport');
      await sleep(280);
      await maybeShot('game-cg-mobile.png');
      await cdp.evaluate(`document.getElementById('studio').contentDocument.querySelector('[data-cg-example="transition"]').click()`);
      await cdp.setViewport(320, 640, 1);
      await sleep(200);
      await maybeShot('game-cg-small-on.png');
      await cdp.evaluate(`document.getElementById('studio').contentDocument.getElementById('ask-banana').click()`);
      await maybeShot('game-cg-small.png');
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const picker = doc.getElementById('ask-workflow');
        const label = doc.getElementById('ask-banana-label');
        const toggle = doc.getElementById('ask-banana').getBoundingClientRect();
        const mode = picker.getBoundingClientRect();
        if (toggle.top < mode.top || toggle.bottom > mode.bottom) throw Error('Mode and Banana Design should share a row');
        if (!label.offsetWidth || label.getBoundingClientRect().right > doc.getElementById('ask-agent-submit').getBoundingClientRect().left)
          throw Error('Banana Design covers Send');
        if (doc.getElementById('ask-banana').checked) throw Error('Opt-out was not retained');
        if (picker.value !== 'transition' || doc.getElementById('ask-popover').hidden) throw Error('Sample lost on resize');
        const brief = doc.getElementById('ask-agent-input');
        if (brief.scrollHeight > brief.clientHeight + 1 || doc.getElementById('ask-popover').scrollWidth >
            doc.getElementById('ask-popover').clientWidth) throw Error('Clipped example on narrow screen');
        picker.value = 'game';
        picker.dispatchEvent(new Event('change'));
        if (!doc.getElementById('ask-agent-input').placeholder.includes('player')) throw Error('Missing game prompt');
        picker.value = 'transition';
        picker.dispatchEvent(new Event('change'));
        for (const id of ['ask-agent-input', 'ask-workflow', 'ask-banana', 'ask-agent-submit']) {
          const el = doc.getElementById(id);
          const b = el.getBoundingClientRect();
          if (b.left < 0 || b.right > doc.documentElement.clientWidth || b.width <= 0 ||
              b.top < 0 || b.bottom > doc.documentElement.clientHeight ||
              !el.contains(doc.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))) {
            throw Error('Unreachable control: ' + id);
          }
        }
        doc.getElementById('ask-agent-input').value = 'Land and turn';
        doc.getElementById('ask-agent-submit').click();
      })()`);
      await sleep(240);
      const sent = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-ask-agent').click();
        return [doc.getElementById('ask-workflow').value, ...window.__E2E_LOG__.filter(e => e.method==='ui/message')
          .map(e => e.params.content[0].text)];
      })()`);
      if (JSON.stringify(sent) !== JSON.stringify(['', '/design-cg transition Land and turn'])) {
        throw Error('Unexpected CG dispatch or leaked mode: ' + JSON.stringify(sent));
      }
      await cdp.setViewport(1280, 800, 2);
      return 'Direct Ask, draft retention, optional art, clipboard fallback, transition and one-request scope OK';
    });

    await runCheck('B3c', 'Projects Hub Start Chat (global fallback modal, aux_pane new-chat _meta, toast above hub)', async () => {
      // 1) Global standalone fallback: clicking Start Chat must show fallback modal + visible toast above #projects-hub-overlay
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark&promptFallback=1`);
      const globalHubCheck = await cdp.evaluate(`(async () => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-open-hub').click();
        await new Promise((r) => setTimeout(r, 260));
        const btn = doc.getElementById('hub-bound-start-chat');
        if (!btn) return { error: 'missing #hub-bound-start-chat' };
        btn.click();
        await new Promise((r) => setTimeout(r, 260));
        const toast = doc.getElementById('toast');
        const viewport = doc.getElementById('viewport');
        const promptEl = doc.getElementById('hub-start-chat-prompt');
        const copyBtn = doc.getElementById('hub-start-chat-copy');
        const modalBackdrop = doc.getElementById('hub-modal-backdrop');
        return {
          toastOutsideViewport: Boolean(toast && viewport && !viewport.contains(toast)),
          toastVisible: toast?.dataset?.visible === 'true',
          modalOpen: modalBackdrop?.dataset?.open === 'true',
          promptText: promptEl?.value || '',
          hasCopyBtn: Boolean(copyBtn),
        };
      })()`);
      if (globalHubCheck.error) throw new Error(globalHubCheck.error);
      if (!globalHubCheck.toastOutsideViewport) {
        throw new Error('#toast is still trapped inside #viewport (contain: strict hides it behind Projects Hub)');
      }
      if (!globalHubCheck.modalOpen || !globalHubCheck.promptText || !globalHubCheck.hasCopyBtn) {
        throw new Error(`Global Start Chat fallback modal failed to open: ${JSON.stringify(globalHubCheck)}`);
      }

      // 1b) Per-card ⋯ menu must stack above sibling cards below it (elementFromPoint on Delete item)
      const cardMenuCheck = await cdp.evaluate(`(async () => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('hub-modal-cancel')?.click();
        await new Promise((r) => setTimeout(r, 120));
        const firstMore = doc.querySelector('.proj-card .proj-more-btn');
        if (!firstMore) return { error: 'missing .proj-more-btn' };
        firstMore.click();
        await new Promise((r) => setTimeout(r, 180));
        const openCard = doc.querySelector('.proj-card[data-menu-open="true"]');
        const deleteItem = openCard?.querySelector('[data-proj-action="delete"]');
        if (!openCard || !deleteItem) return { error: 'menu did not open with data-menu-open=true' };
        const rect = deleteItem.getBoundingClientRect();
        const hit = doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        const cardZ = getComputedStyle(openCard).zIndex;
        return {
          cardZ,
          hitInsideMenu: Boolean(hit && (hit === deleteItem || deleteItem.contains(hit))),
        };
      })()`);
      if (cardMenuCheck.error) throw new Error(cardMenuCheck.error);
      if (!cardMenuCheck.hitInsideMenu || Number(cardMenuCheck.cardZ) < 10) {
        throw new Error(`Project card ⋯ menu was occluded by sibling card: ${JSON.stringify(cardMenuCheck)}`);
      }

      // 2) aux_pane live chat: Start Chat must dispatch ui/message with com.google.antigravity/message target=new
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=dark`);
      const auxHubCheck = await cdp.evaluate(`(async () => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-open-hub').click();
        await new Promise((r) => setTimeout(r, 260));
        const btn = doc.getElementById('hub-bound-start-chat');
        if (!btn) return { error: 'missing #hub-bound-start-chat in aux_pane' };
        btn.click();
        await new Promise((r) => setTimeout(r, 260));
        const toast = doc.getElementById('toast');
        return {
          toastVisible: toast?.dataset?.visible === 'true',
          toastText: toast?.textContent || '',
        };
      })()`);
      if (auxHubCheck.error) throw new Error(auxHubCheck.error);
      const auxNewChatCall = await cdp.evaluate(`window.__E2E_LOG__.filter((e) => e.method === 'ui/message').at(-1)`);
      if (auxNewChatCall?.params?._meta?.['com.google.antigravity/message']?.target !== 'new') {
        throw new Error(`Start Chat did not send com.google.antigravity/message target=new: ${JSON.stringify(auxNewChatCall)}`);
      }
      if (!auxHubCheck.toastVisible) {
        throw new Error(`Expected visible toast after Start Chat in aux_pane: ${JSON.stringify(auxHubCheck)}`);
      }
      return 'global Start Chat modal+copy OK; toast above hub OK; aux_pane target=new _meta OK';
    });

    // B4: Instant Artboard Creation + Light/Dark Theme Toggle via More Popover
    await runCheck('B4', 'Instant Desktop Artboard Creation (design_upsert_board) & Dark<->Light Appearance Toggle', async () => {
      await cdp.navigate(`${baseUrl}/?mode=global&theme=dark`);

      // Test Dark -> Light -> Dark toggle via clean top-right ⋯ More popover
      const themeCheck = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const app = doc.getElementById('app');
        doc.getElementById('btn-top-more').click();
        const darkBtn = doc.getElementById('btn-more-theme');
        const darkLabel = darkBtn ? darkBtn.textContent.trim() : '';
        darkBtn.click();
        const lightTheme = app.dataset.theme;
        const lightBg = win.getComputedStyle(app).backgroundColor;
        const lightBtn = doc.getElementById('btn-more-theme');
        const lightLabel = lightBtn ? lightBtn.textContent.trim() : '';
        doc.getElementById('btn-close-mobile-sheet').click();
        return { darkLabel, lightTheme, lightBg, lightLabel };
      })()`);
      if (!themeCheck.darkLabel.includes('☀')) throw new Error(`Expected Sun ☀ icon in dark mode, got "${themeCheck.darkLabel}"`);
      if (themeCheck.lightTheme !== 'light' || themeCheck.lightBg !== 'rgb(245, 245, 247)') {
        throw new Error(`Expected Apple neutral light #F5F5F7, got theme=${themeCheck.lightTheme} bg=${themeCheck.lightBg}`);
      }
      if (!themeCheck.lightLabel.includes('☾')) throw new Error(`Expected Moon ☾ icon in light mode, got "${themeCheck.lightLabel}"`);
      await sleep(220);
      await maybeShot('studio-light-empty.png');

      // Toggle back to dark, then click Desktop preset card
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-top-more').click();
        doc.getElementById('btn-more-theme').click();
        doc.getElementById('btn-close-mobile-sheet').click();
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

    await runCheck('B4cg', 'Game & CG keeps the current artboard and uses the docked Ask', async () => {
      await cdp.setViewport(1280, 800, 1);
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=dark`);
      await cdp.evaluate(`document.getElementById('studio').contentDocument.querySelector('[data-preset="desktop"]').click()`);
      await sleep(350);
      const before = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const id = doc.querySelector('#world-layer .artboard-host')?.dataset.boardId;
        doc.getElementById('btn-open-hub').click();
        doc.getElementById('hub-btn-game-cg').click();
        return id;
      })()`);
      await sleep(350);
      const after = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const box = doc.getElementById('ask-popover').getBoundingClientRect();
        return { id: doc.querySelector('#world-layer .artboard-host')?.dataset.boardId,
          docked: box.top > doc.documentElement.clientHeight / 2 && !doc.getElementById('ask-cg-title').offsetWidth,
          focused: doc.activeElement.id === 'ask-agent-input' };
      })()`);
      if (!before || before !== after.id || !after.docked || !after.focused) throw Error('Existing canvas changed or Ask missing');
      await maybeShot('game-cg-board.png');
      await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('ask-agent-input').value = 'Animate the light';
        doc.getElementById('ask-agent-submit').click();
      })()`);
      await sleep(240);
      const messages = await cdp.evaluate(`window.__E2E_LOG__.filter(e => e.method === 'ui/message').map(e => e.params.content[0].text)`);
      if (messages.length !== 1 || messages[0].includes('Banana') || !messages[0].startsWith('/design-cg Animate the light')) throw Error('Unexpected automatic mode prompt');
      await cdp.setViewport(1280, 800, 2);
      return 'Board retained, existing Ask focused, one unqualified /design-cg prompt sent';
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

    // B6: Real 600x900 Antigravity Desktop Side-Pane Non-Blank Hydration + Zero-Overlap + Zoom Readout
    await runCheck('B6', 'Antigravity 600x900 Side-Pane Non-Blank Hydration (4 boards Shadow DOM, 0 overlaps, live zoom readout)', async () => {
      if (!liveMcpServer) {
        throw new Error(`Missing compiled MCP server at ${MCP_SERVER_PATH}`);
      }
      const callTool = async (name, args) => {
        const res = await liveMcpServer.handleMessage({
          jsonrpc: '2.0',
          id: `b6-${name}-${Date.now()}`,
          method: 'tools/call',
          params: { name, arguments: args },
        });
        if (res?.error) throw new Error(`MCP ${name} error: ${res.error.message}`);
        if (res?.result?.isError) throw new Error(`MCP ${name} tool error: ${res.result.content?.[0]?.text ?? ''}`);
        return res?.result?.structuredContent ?? {};
      };

      // 1. Seed 4 multi-modality boards (deliberately pass x=0,y=0 for board 2 to verify auto-overlap guard!)
      await callTool('design_init_spec_from_template', {
        templateId: 'mobile-ios',
        workspaceRoot: liveTmpRoot,
      });
      // Force more than one asset chunk, including a non-empty final chunk.
      writeFileSync(join(liveTmpRoot, '.design', 'assets', 'mark.svg'),
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><!--${' '.repeat(400 * 1024)}--><circle cx="12" cy="12" r="10" fill="teal"/></svg>`);
      await callTool('design_upsert_board', {
        workspaceRoot: liveTmpRoot,
        id: '01-mobile-overview',
        label: '01 Mobile Overview',
        platform: 'ios',
        w: 393,
        h: 852,
        x: 0,
        y: 0,
        html: `<ag-ios-frame device="iphone-16" appearance="light"><main data-ue-id="mob-root" style="box-sizing:border-box;padding:70px 20px;background:#F8FAFC;color:#0F172A;font-family:system-ui,sans-serif;height:852px;">
          <img src="../assets/mark.svg" width="24" height="24" alt="Mark">
          <h1 data-ue-id="mob-title" style="margin:0 0 8px;font-size:26px;font-weight:700;">Pulse Wallet</h1>
          <p data-ue-id="mob-sub" style="margin:0 0 20px;color:#475569;font-size:14px;">Total Balance · Updated live</p>
          <div data-ue-id="mob-card" style="padding:18px;border-radius:16px;background:#FFFFFF;border:1px solid #E2E8F0;">
            <div style="font-size:32px;font-weight:700;">$24,890.40</div>
            <div style="margin-top:6px;font-size:13px;color:#16A34A;">+4.8% this month</div>
          </div>
        </main></ag-ios-frame>`,
      });
      await callTool('design_upsert_board', { workspaceRoot: liveTmpRoot, id: '01-mobile-overview', x: 0, y: 0 });
      await callTool('design_upsert_board', {
        workspaceRoot: liveTmpRoot,
        id: '02-desktop-console',
        label: '02 Desktop Console',
        platform: 'web',
        w: 1280,
        h: 800,
        html: `<main data-ue-id="desk-root" style="padding:36px;background:#0F172A;color:#F8FAFC;font-family:system-ui,sans-serif;min-height:100%;">
          <h1 data-ue-id="desk-title" style="margin:0 0 12px;font-size:30px;font-weight:700;">Operations Console</h1>
          <p data-ue-id="desk-sub" style="margin:0 0 24px;color:#94A3B8;font-size:15px;">Cluster latency, throughput, and deployment health across regions.</p>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;">
            <div style="padding:20px;border-radius:12px;background:#1E293B;"><div style="font-size:12px;color:#94A3B8;">P95 Latency</div><div style="font-size:28px;font-weight:700;margin-top:6px;">18.4 ms</div></div>
            <div style="padding:20px;border-radius:12px;background:#1E293B;"><div style="font-size:12px;color:#94A3B8;">Availability</div><div style="font-size:28px;font-weight:700;margin-top:6px;">99.99%</div></div>
            <div style="padding:20px;border-radius:12px;background:#1E293B;"><div style="font-size:12px;color:#94A3B8;">Active Workers</div><div style="font-size:28px;font-weight:700;margin-top:6px;">42</div></div>
          </div>
        </main>`,
      });
      await callTool('design_upsert_board', {
        workspaceRoot: liveTmpRoot,
        id: '03-architecture-slide',
        label: '03 Architecture Slide',
        platform: 'deck',
        w: 1280,
        h: 720,
        html: `<section data-ue-id="slide-root" style="padding:56px;background:#FAF9F5;color:#18181B;font-family:system-ui,sans-serif;min-height:100%;">
          <div style="font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#2563EB;">System Architecture</div>
          <h1 data-ue-id="slide-title" style="margin:12px 0 16px;font-size:44px;font-weight:700;">4-Layer Modular Design Engine</h1>
          <p data-ue-id="slide-sub" style="margin:0;font-size:20px;color:#52525B;max-width:720px;">Tokens, reusable components, pure declarative views, and isolated logic controllers compiled offline.</p>
        </section>`,
      });

      // Verify zero AABB overlap in real MCP manifest
      const opened = await callTool('design_open_canvas', { workspaceRoot: liveTmpRoot });
      const manifestBoards = Object.values((opened.manifest && opened.manifest.boards) || {});
      if (manifestBoards.length !== 4) {
        throw new Error(`Expected 4 boards in manifest, got ${manifestBoards.length}`);
      }
      let overlapCount = 0;
      for (let i = 0; i < manifestBoards.length; i++) {
        const a = manifestBoards[i];
        for (let j = i + 1; j < manifestBoards.length; j++) {
          const b = manifestBoards[j];
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          if (ox >= 1 && oy >= 1) overlapCount++;
        }
      }
      if (overlapCount > 0) {
        throw new Error(`Detected ${overlapCount} board AABB overlap(s) in manifest`);
      }

      // 2. Render in real 600x900 Antigravity side-pane Chrome viewport
      await cdp.setViewport(600, 900, 2);
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=dark&mcp=live`);

      let sidePaneState = null;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        sidePaneState = await cdp.evaluate(`(() => {
          const doc = document.getElementById('studio').contentDocument;
          if (!doc) return null;
          const hosts = Array.from(doc.querySelectorAll('#world-layer .artboard-host'));
          const phone = hosts.find(h => h.dataset.boardId === '01-mobile-overview')?.shadowRoot;
          const frame = phone?.querySelector('ag-ios-frame')?.shadowRoot;
          const viewport = frame?.querySelector('.viewport');
          const hardware = frame?.querySelector('.hardware');
          const frameReady = viewport?.clientWidth === 393 && viewport.clientHeight === 852 &&
            viewport.scrollHeight === 852 && hardware?.offsetWidth === 429 && hardware.offsetHeight === 888 &&
            phone.querySelector('img')?.naturalWidth === 24;
          const boardSummaries = hosts.map((h) => {
            const sr = h.shadowRoot;
            const txt = sr ? (sr.textContent || '').replace(/\\s+/g, ' ').trim() : '';
            return { id: h.dataset.boardId, hasShadow: Boolean(sr), textLen: txt.length };
          });
          const zoomText = (doc.getElementById('zoom-badge')?.textContent || '').trim();
          const topbarSelects = doc.querySelectorAll('#topbar select').length;
          const rightPillButtons = doc.querySelectorAll('#topbar .glass-pill:last-child button').length;
          const dockButtons = doc.querySelectorAll('#canvas-dock button').length;
          const app = doc.getElementById('app');
          return {
            emptyCanvas: app?.dataset.emptyCanvas,
            isMobile: app?.dataset.mobile,
            mountedBoardCount: hosts.length,
            frameReady,
            boardSummaries,
            zoomText,
            topbarSelects,
            rightPillButtons,
            dockButtons,
          };
        })()`);
        if (
          sidePaneState &&
          sidePaneState.mountedBoardCount === 4 &&
          sidePaneState.frameReady &&
          sidePaneState.boardSummaries.every((b) => b.hasShadow && b.textLen >= 10)
        ) {
          break;
        }
        await sleep(100);
      }

      await maybeShot('sidepane-600x900-fixed.png');

      if (!sidePaneState || sidePaneState.mountedBoardCount !== 4) {
        throw new Error(
          `Expected 4 hydrated Shadow DOM boards in 600x900 side pane, got ${JSON.stringify(sidePaneState)}`,
        );
      }
      if (!sidePaneState.frameReady) throw new Error('Expected full-size iPhone viewport, external hardware and decoded local image');
      if (sidePaneState.topbarSelects !== 0 || sidePaneState.rightPillButtons !== 4 || sidePaneState.dockButtons !== 7) {
        throw new Error(`Simple & Beauty chrome counts mismatch: ${JSON.stringify(sidePaneState)}`);
      }
      const blankBoards = sidePaneState.boardSummaries.filter((b) => !b.hasShadow || b.textLen < 10);
      if (blankBoards.length > 0) {
        throw new Error(`Blank/unhydrated boards in 600x900 side pane: ${JSON.stringify(blankBoards)}`);
      }
      if (!/^\d+%$/.test(sidePaneState.zoomText) || sidePaneState.zoomText === '100%') {
        throw new Error(`Expected fitted zoom readout != '100%' on 4-board 600x900 fit, got "${sidePaneState.zoomText}"`);
      }
      if (cdp.exceptions.length > 0 || cdp.consoleErrors.length > 0) {
        throw new Error(`Runtime errors in 600x900 side pane: ${[...cdp.exceptions, ...cdp.consoleErrors].join('; ')}`);
      }
      await maybeAuditShot('01-mac600-dark-4boards.png');
      return `4/4 hydrated Shadow DOM boards (minText=${Math.min(...sidePaneState.boardSummaries.map((b) => b.textLen))} chars), 0 overlaps, 0 topbar selects, 4 right icons, 6+Ask dock, zoom=${sidePaneState.zoomText}`;
    });

    // B7: 9-State Apple macOS x Linear Simple & Beauty Audit (Share, More, Pages, Ask, Insert, Focus, Light, Mobile)
    await runCheck('B7', '9-State Simple & Beauty Craft Audit (Share/More/Pages/Tweaks popovers, >=4.5:1 contrast, in-bounds insert, Focus, Light & Mobile)', async () => {
      const contrastHelper = `
        function parseRgba(str) {
          const m = /rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)\\s*,\\s*(\\d+(?:\\.\\d+)?)(?:\\s*,\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)/.exec(str || '');
          if (!m) return [0, 0, 0, 0];
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        }
        function compositeRgb(fg, bg) {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
          ];
        }
        function relLum(rgb) {
          const ch = rgb.map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        }
        function contrastRatio(fgRgb, bgRgb) {
          const l1 = relLum(fgRgb);
          const l2 = relLum(bgRgb);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        }
        function effectiveBgRgb(el, win, fallbackRgb) {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            chain.push(parseRgba(win.getComputedStyle(cur).backgroundColor));
            cur = cur.parentElement;
          }
          let rgb = fallbackRgb.slice();
          for (let i = chain.length - 1; i >= 0; i--) {
            if (chain[i][3] > 0) rgb = compositeRgb(chain[i], rgb);
          }
          return rgb;
        }
      `;

      // Verify Comment textarea resize: none & Desktop side-pane data-mobile="false"
      const commentCheck = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        return {
          resize: win.getComputedStyle(doc.getElementById('comment-input')).resize,
          isMobile: doc.getElementById('app').dataset.mobile,
        };
      })()`);
      if (commentCheck.isMobile !== 'false' || commentCheck.resize !== 'none') {
        throw new Error(`Expected Desktop data-mobile="false" & comment resize="none", got ${JSON.stringify(commentCheck)}`);
      }

      // State 02: Share macOS floating popover (3 primary items: HTML, PDF, PNG + collapsible More formats)
      const shareInfo = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-top-share').click();
        const sheet = doc.getElementById('mobile-half-sheet');
        const r = sheet.getBoundingClientRect();
        const primaryBtns = Array.from(sheet.querySelectorAll('#mobile-sheet-body > .sheet-share-btn'));
        const moreDetails = doc.getElementById('share-more-formats');
        const moreBtns = moreDetails ? Array.from(moreDetails.querySelectorAll('.sheet-share-btn')) : [];
        const ratios = primaryBtns.map((btn) => {
          const title = btn.querySelector('.sheet-row-title') || btn;
          const fg = parseRgba(win.getComputedStyle(title).color).slice(0, 3);
          const bg = effectiveBgRgb(title, win, [14, 14, 16]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        return {
          open: sheet.dataset.open,
          sheet: sheet.dataset.sheet,
          width: Math.round(r.width),
          top: Math.round(r.top),
          right: Math.round(r.right),
          primaryCount: primaryBtns.length,
          moreCount: moreBtns.length,
          minContrast: ratios.length ? Math.min(...ratios) : 0,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('02-mac600-dark-share.png');
      if (shareInfo.open !== 'true' || shareInfo.sheet !== 'share' || shareInfo.primaryCount !== 3 || shareInfo.moreCount !== 4) {
        throw new Error(`Share popover mismatch: ${JSON.stringify(shareInfo)}`);
      }
      if (shareInfo.width > 360 || shareInfo.top > 120 || shareInfo.minContrast < 4.5) {
        throw new Error(`Share popover geometry/contrast failed: ${JSON.stringify(shareInfo)}`);
      }

      // State 03: More (⋯) macOS floating popover (Appearance, Layers, Compare Diff, New Artboard, Undo/Redo)
      const moreInfo = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-top-more').click();
        const sheet = doc.getElementById('mobile-half-sheet');
        const r = sheet.getBoundingClientRect();
        const btns = Array.from(sheet.querySelectorAll('.sheet-share-btn'));
        const ratios = btns.slice(0, 4).map((btn) => {
          const title = btn.querySelector('.sheet-row-title') || btn;
          const fg = parseRgba(win.getComputedStyle(title).color).slice(0, 3);
          const bg = effectiveBgRgb(title, win, [14, 14, 16]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        return {
          open: sheet.dataset.open,
          sheet: sheet.dataset.sheet,
          width: Math.round(r.width),
          top: Math.round(r.top),
          right: Math.round(r.right),
          hasTheme: Boolean(doc.getElementById('btn-more-theme')),
          hasLayers: Boolean(doc.getElementById('btn-more-layers')),
          hasDiff: Boolean(doc.getElementById('btn-more-diff')),
          hasNew: Boolean(doc.getElementById('btn-more-new')),
          hasUndo: Boolean(doc.getElementById('btn-more-undo')),
          hasRedo: Boolean(doc.getElementById('btn-more-redo')),
          minContrast: ratios.length ? Math.min(...ratios) : 0,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('03-mac600-dark-more.png');
      if (
        moreInfo.open !== 'true' ||
        moreInfo.sheet !== 'more' ||
        !moreInfo.hasTheme ||
        !moreInfo.hasLayers ||
        !moreInfo.hasDiff ||
        !moreInfo.hasNew ||
        !moreInfo.hasUndo ||
        !moreInfo.hasRedo
      ) {
        throw new Error(`More popover missing expected items: ${JSON.stringify(moreInfo)}`);
      }
      if (moreInfo.width > 360 || moreInfo.top > 120 || moreInfo.right < 560 || moreInfo.minContrast < 4.5) {
        throw new Error(`More popover alignment/contrast failed: ${JSON.stringify(moreInfo)}`);
      }

      // Also verify Live Tweaks popover opens cleanly (with live hydrated controls or empty state)
      const tweaksOk = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        doc.getElementById('btn-top-tweaks').click();
        const sheet = doc.getElementById('mobile-half-sheet');
        const controls = sheet.querySelectorAll('input, select, [role="switch"]').length;
        const hasCopy = (sheet.textContent || '').includes('No live tweaks yet');
        return { open: sheet.dataset.open, sheet: sheet.dataset.sheet, controls, hasCopy };
      })()`);
      if (tweaksOk.open !== 'true' || tweaksOk.sheet !== 'tweaks' || (tweaksOk.controls === 0 && !tweaksOk.hasCopy)) {
        throw new Error(`Tweaks popover check failed: ${JSON.stringify(tweaksOk)}`);
      }

      // State 04: Pages macOS floating popover (4 boards + "+ New artboard" + WCAG >= 4.5:1 row contrast)
      const pagesDark = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-toggle-library').click();
        const sheet = doc.getElementById('mobile-half-sheet');
        const r = sheet.getBoundingClientRect();
        const rows = Array.from(sheet.querySelectorAll('.sheet-board-row'));
        const ratios = rows.map((row) => {
          const title = row.querySelector('.sheet-row-title') || row;
          const fg = parseRgba(win.getComputedStyle(title).color).slice(0, 3);
          const bg = effectiveBgRgb(title, win, [14, 14, 16]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        return {
          open: sheet.dataset.open,
          sheet: sheet.dataset.sheet,
          width: Math.round(r.width),
          top: Math.round(r.top),
          rowCount: rows.length,
          hasNewArtboard: Boolean(doc.getElementById('btn-pages-new-artboard')),
          minContrast: ratios.length ? Math.min(...ratios) : 0,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('04-mac600-dark-pages.png');
      if (pagesDark.open !== 'true' || pagesDark.rowCount !== 4 || !pagesDark.hasNewArtboard) {
        throw new Error(`Pages popover missing 4 boards or + New artboard: ${JSON.stringify(pagesDark)}`);
      }
      if (pagesDark.width > 360 || pagesDark.top > 120) {
        throw new Error(`Desktop Pages popover degraded into bottom slab: w=${pagesDark.width}, top=${pagesDark.top}`);
      }
      if (pagesDark.minContrast < 4.5) {
        throw new Error(`Dark Pages row contrast too low: ${pagesDark.minContrast}:1 < 4.5:1`);
      }

      // State 05: Ask dark glass pill (mutual exclusion closes Pages, zero bright white bar)
      const askDark = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-ask-agent').click();
        const ask = doc.getElementById('ask-popover');
        const inp = doc.getElementById('ask-agent-input');
        const sheet = doc.getElementById('mobile-half-sheet');
        const inpBg = parseRgba(win.getComputedStyle(inp).backgroundColor);
        const popBg = effectiveBgRgb(ask, win, [14, 14, 16]);
        return {
          askHidden: ask.hidden,
          sheetOpen: sheet.dataset.open,
          inpBgAlpha: inpBg[3],
          popLum: Number(relLum(popBg).toFixed(3)),
          borderTopWidth: win.getComputedStyle(inp).borderTopWidth,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('05-mac600-dark-ask.png');
      if (askDark.askHidden || askDark.sheetOpen !== 'false') {
        throw new Error(`Mutual exclusion failed on Ask open: ${JSON.stringify(askDark)}`);
      }
      if (askDark.inpBgAlpha > 0.05 || askDark.popLum > 0.25) {
        throw new Error(`Ask popover still bright white on dark theme: ${JSON.stringify(askDark)}`);
      }

      // State 06: Insert sticky on 1280x720 slide -> strictly INSIDE board bounds!
      const insertCheck = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const app = doc.defaultView.__ANTIGRAVITY_CANVAS__;
        const slideHost = doc.querySelector('#world-layer .artboard-host[data-board-id="03-architecture-slide"]');
        if (!slideHost) return { error: 'missing slide host' };
        app.selectBoard('03-architecture-slide', null);
        const stickyBtn = doc.querySelector('#canvas-dock [data-dock-insert="sticky"]');
        if (!stickyBtn) return { error: 'missing sticky dock btn' };
        stickyBtn.click();
        const inserted = slideHost.shadowRoot?.querySelector('[data-ue-kind="sticky"]');
        if (!inserted) return { error: 'sticky not inserted' };
        const boardRect = slideHost.getBoundingClientRect();
        const elemRect = inserted.getBoundingClientRect();
        return {
          ueId: inserted.getAttribute('data-ue-id'),
          boardRect: { left: boardRect.left, top: boardRect.top, right: boardRect.right, bottom: boardRect.bottom },
          elemRect: { left: elemRect.left, top: elemRect.top, right: elemRect.right, bottom: elemRect.bottom },
          insideBounds:
            elemRect.left >= boardRect.left - 1 &&
            elemRect.top >= boardRect.top - 1 &&
            elemRect.right <= boardRect.right + 1 &&
            elemRect.bottom <= boardRect.bottom + 1,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('06-mac600-dark-insert.png');
      if (insertCheck.error || !insertCheck.insideBounds) {
        throw new Error(`Inserted sticky overflowed 1280x720 slide bounds: ${JSON.stringify(insertCheck)}`);
      }

      // State 07: Focus Pager 4/4 with floating glass chrome via unified #btn-top-play
      const focusInfo = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-top-play').click();
        const overlay = doc.getElementById('focus-pager-overlay');
        const header = doc.getElementById('focus-pager-header');
        const counter = (doc.getElementById('pager-counter')?.textContent || '').trim();
        const headerBg = win.getComputedStyle(header).backgroundColor;
        return { open: overlay.dataset.open, counter, headerBg };
      })()`);
      await sleep(280);
      await maybeAuditShot('07-mac600-dark-focus.png');
      if (focusInfo.open !== 'true' || !focusInfo.counter.includes('/ 4')) {
        throw new Error(`Focus Pager did not open cleanly: ${JSON.stringify(focusInfo)}`);
      }

      // State 08: Close pager, inject real Antigravity Dark-Host CSS variables, switch to Light mode via ⋯ More -> Appearance,
      // assert Light backdrop (#F5F5F7), More popover >= 7:1 contrast, Pages popover >= 4.5:1 contrast, and element selection hides .sel-label (zero rect-* pill)
      const pagesLight = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        doc.getElementById('btn-pager-close').click();
        // Simulate Antigravity Dark Host injecting dark --color-* variables onto :root
        doc.documentElement.style.setProperty('--color-background-primary', '#111112');
        doc.documentElement.style.setProperty('--color-background-secondary', '#161618');
        doc.documentElement.style.setProperty('--color-background-tertiary', '#1C1C1F');
        doc.documentElement.style.setProperty('--color-text-primary', '#F4F4F5');
        doc.documentElement.style.setProperty('--color-text-secondary', '#A1A1AA');
        // Insert a rectangle element and verify .sel-label is hidden (pure highlight, zero rect-* pill)
        doc.querySelector('#canvas-dock [data-dock-insert="rect"]').click();
        const selLabel = doc.querySelector('.sel-label');
        const selLabelDisplay = selLabel ? win.getComputedStyle(selLabel).display : 'missing';
        // Toggle to Light Mode via ⋯ More -> Appearance while dark host vars are active
        doc.getElementById('btn-top-more').click();
        doc.getElementById('btn-more-theme').click();
        const sheet = doc.getElementById('mobile-half-sheet');
        const moreTitles = Array.from(sheet.querySelectorAll('.sheet-row-title'));
        const moreRatios = moreTitles.map((el) => {
          const fg = parseRgba(win.getComputedStyle(el).color).slice(0, 3);
          const bg = effectiveBgRgb(el, win, [255, 255, 255]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        const app = doc.getElementById('app');
        const appBg = parseRgba(win.getComputedStyle(app).backgroundColor).slice(0, 3);
        const appIsLight = appBg[0] >= 230 && appBg[1] >= 230 && appBg[2] >= 230;
        doc.getElementById('btn-toggle-library').click();
        const rows = Array.from(sheet.querySelectorAll('.sheet-board-row'));
        const ratios = rows.map((row) => {
          const title = row.querySelector('.sheet-row-title') || row;
          const fg = parseRgba(win.getComputedStyle(title).color).slice(0, 3);
          const bg = effectiveBgRgb(title, win, [245, 245, 247]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        return {
          theme: app.dataset.theme,
          appBg,
          appIsLight,
          selLabelDisplay,
          moreMinContrast: moreRatios.length ? Math.min(...moreRatios) : 0,
          open: sheet.dataset.open,
          minContrast: ratios.length ? Math.min(...ratios) : 0,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('08-mac600-light-4boards-pages.png');
      if (
        pagesLight.theme !== 'light' ||
        !pagesLight.appIsLight ||
        pagesLight.moreMinContrast < 7.0 ||
        pagesLight.minContrast < 4.5 ||
        pagesLight.selLabelDisplay !== 'none'
      ) {
        throw new Error(`Light mode / element highlight audit failed under dark host CSS vars: ${JSON.stringify(pagesLight)}`);
      }

      // State 09: True mobile 390x844 Dark mode (5-tool bottom dock + half-sheet Pages contrast verified)
      await cdp.setViewport(390, 844, 2);
      await cdp.navigate(`${baseUrl}/?mode=aux_pane&theme=dark&mcp=live`);
      await sleep(360);
      const mobileSheet = await cdp.evaluate(`(() => {
        ${contrastHelper}
        const doc = document.getElementById('studio').contentDocument;
        const win = document.getElementById('studio').contentWindow;
        const mobileDockBtns = doc.querySelectorAll('#mobile-tool-dock [data-mobile-tool]').length;
        doc.getElementById('btn-toggle-library').click();
        const app = doc.getElementById('app');
        const sheet = doc.getElementById('mobile-half-sheet');
        const rows = Array.from(sheet.querySelectorAll('.sheet-board-row'));
        const ratios = rows.map((row) => {
          const title = row.querySelector('.sheet-row-title') || row;
          const fg = parseRgba(win.getComputedStyle(title).color).slice(0, 3);
          const bg = effectiveBgRgb(title, win, [14, 14, 16]);
          return Number(contrastRatio(fg, bg).toFixed(2));
        });
        return {
          isMobile: app.dataset.mobile,
          mobileDockBtns,
          open: sheet.dataset.open,
          rowCount: rows.length,
          minContrast: ratios.length ? Math.min(...ratios) : 0,
        };
      })()`);
      await sleep(260);
      await maybeAuditShot('09-mobile390-dark-sheet.png');
      if (
        mobileSheet.isMobile !== 'true' ||
        mobileSheet.mobileDockBtns !== 5 ||
        mobileSheet.open !== 'true' ||
        mobileSheet.minContrast < 4.5
      ) {
        throw new Error(`Mobile 390x844 dark sheet audit failed: ${JSON.stringify(mobileSheet)}`);
      }

      return `9/9 states OK (share=${shareInfo.minContrast}:1, more=${moreInfo.minContrast}:1, darkPages=${pagesDark.minContrast}:1, lightPages=${pagesLight.minContrast}:1, mobileSheet=${mobileSheet.minContrast}:1, mobileDock=5, stickyInBounds=true, focus=${focusInfo.counter})`;
    });
    await runCheck('B8', 'Mobile Use hardware preserves display bounds, input and posture', async () => {
      const result = await cdp.evaluate(`(() => {
        const doc = document.getElementById('studio').contentDocument;
        const win = doc.defaultView;
        const cases = [
          ['ios','apple-watch',208,248,'.watch-crown'],
          ['ios','apple-watch-ultra',205,251,'.hw-action'],
          ['ios','ipad-pro-11',834,1194,'.frame-lens'],
          ['ios','ipad-pro-11-m4',1210,834,'.frame-lens','landscape'],
          ['ios','iphone-duo',466,678,'.frame-spine'],
          ['ios','iphone-duo-unfolded',922,678,'.frame-crease'],
          ['android','pixel-9',412,915,'.bezel-notch'],
          ['android','pixel-fold',673,841,'.frame-crease'],
          ['android','pixel-tablet',800,1280,'.frame-lens'],
        ];
        for (const [platform, model, w, h, part, orientation] of cases) {
          const host = doc.createElement('ag-' + platform + '-frame');
          host.style.cssText = 'position:fixed;top:0;left:0;z-index:10000';
          host.setAttribute('device', model);
          if (orientation) host.setAttribute('orientation', orientation);
          host.innerHTML = '<button>Open</button>';
          doc.body.append(host);
          try {
            const root = host.shadowRoot;
            const viewport = root.querySelector('.viewport');
            const rect = viewport.getBoundingClientRect();
            const hw = root.querySelector('.hardware');
            if (rect.width !== w || rect.height !== h || rect.x !== 0 || rect.y !== 0 ||
                viewport.scrollHeight !== h || win.getComputedStyle(viewport).pointerEvents === 'none' ||
                !root.querySelector(part)?.offsetWidth || hw.offsetWidth <= w || hw.offsetHeight <= h) {
              throw new Error(model + ' layout: ' + JSON.stringify(rect));
            }
            if (model.includes('watch') && (root.querySelector('.status-bar,.home-pill') ||
                root.querySelectorAll('.hw-strap').length !== 2)) throw new Error(model + ' chrome');
            if (model === 'iphone-duo') {
              host.setAttribute('posture', 'unfolded');
              if (root.querySelector('.viewport').clientWidth !== 922 || !root.querySelector('.frame-crease').offsetWidth)
                throw new Error('Duo did not switch to the inner screen');
            }
            host.setAttribute('bezel', 'false');
            if (root.querySelector('.hardware') || root.querySelector('.viewport').clientHeight !== h)
              throw new Error(model + ' bezel override');
          } finally {
            host.remove();
          }
        }
        return cases.length;
      })()`);
      return result + ' device configurations checked';
    });
  } finally {
    await cdp.close();
    server.close();
    rmSync(liveTmpRoot, { recursive: true, force: true });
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
  const { requireBrowser, summaryMd, screenshotsDir, auditDir } = parseCliArgs(process.argv.slice(2));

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
      report = await runRealBrowserChecks(chromePath, canvasHtml, screenshotsDir, auditDir);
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
