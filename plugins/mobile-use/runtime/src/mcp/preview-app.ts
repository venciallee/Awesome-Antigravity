import { pageUrl } from '../hub/access.ts';
import { hubPorts, hubUrl, resolveHubPort } from '../hub/discovery.ts';

export const PREVIEW_APP_URI = 'ui://mobile-use/preview.html';
export const PREVIEW_APP_MIME_TYPE = 'text/html;profile=mcp-app';

/** The host reads these before the Hub's port is known, so they cover each port that it can use. */
function hubOrigins(): string[] {
  return hubPorts(resolveHubPort()).map(hubUrl);
}

export function previewAppResourceMeta(): Record<string, unknown> {
  const origins = hubOrigins();
  return {
    ui: {
      prefersBorder: false,
      csp: {
        frameDomains: origins,
        connectDomains: origins.flatMap((origin) => [origin, origin.replace('http:', 'ws:')]),
        resourceDomains: origins,
      },
    },
  };
}

export function previewToolMeta(): Record<string, unknown> {
  return {
    ui: {
      resourceUri: PREVIEW_APP_URI,
    },
    'com.google.antigravity/ui': {
      entrypoints: [
        {
          type: 'aux_pane',
          title: 'Mobile Use',
          hideFloatingComposer: true,
        },
      ],
    },
  };
}

/** `hub` is the address of a Hub that proved to be this user's. */
export function renderPreviewAppHtml(windowId: string, hub: string): string {
  const origins = [...new Set([hub, ...hubOrigins()])];
  const fallback = pageUrl(hub, { window: windowId });
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Mobile Use — Live Preview</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--color-background-primary, #111317);
      --fg: var(--color-text-primary, #e6e8ec);
      --muted: var(--color-text-secondary, #9aa3b2);
      --border: var(--color-border-primary, rgba(255, 255, 255, 0.12));
    }
    * { box-sizing: border-box; }
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      padding: 0;
      overflow: hidden;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    }
    #frame-wrap {
      position: relative;
      width: 100%;
      height: 100%;
    }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      background: var(--bg);
    }
    #status {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 20px;
      text-align: center;
      background: var(--bg);
      transition: opacity 0.18s ease;
    }
    #status.hidden {
      opacity: 0;
      pointer-events: none;
    }
    .spinner {
      width: 22px;
      height: 22px;
      border: 2px solid var(--border);
      border-top-color: var(--fg);
      border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    .hint {
      font-size: 12px;
      color: var(--muted);
      max-width: 340px;
      word-break: break-all;
    }
    button {
      margin-top: 4px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--fg);
      font-size: 12px;
      cursor: pointer;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div id="frame-wrap">
    <iframe id="hub-frame" allow="clipboard-read; clipboard-write" title="Mobile Use Live Preview Hub"></iframe>
    <div id="status">
      <div class="spinner" aria-hidden="true"></div>
      <div id="status-title">Connecting to Mobile Use Preview Hub…</div>
      <div id="status-hint" class="hint"></div>
      <button id="reload-btn" type="button" style="display:none">Reload preview</button>
    </div>
  </div>
  <script>
    (function () {
      const ALLOWED_ORIGINS = ${JSON.stringify(origins)};
      const FALLBACK_URL = ${JSON.stringify(fallback.href)};
      const frame = document.getElementById('hub-frame');
      const statusEl = document.getElementById('status');
      const titleEl = document.getElementById('status-title');
      const hintEl = document.getElementById('status-hint');
      const reloadBtn = document.getElementById('reload-btn');

      let currentUrl = '';
      let receivedToolResult = false;
      let initRequestId = 1;

      function applyHostContext(ctx) {
        if (!ctx || typeof ctx !== 'object') return;
        if (ctx.theme === 'light' || ctx.theme === 'dark') {
          document.documentElement.style.colorScheme = ctx.theme;
        }
        const vars = ctx.styles && ctx.styles.variables;
        if (vars && typeof vars === 'object') {
          for (const [key, val] of Object.entries(vars)) {
            if (typeof key === 'string' && key.startsWith('--') && typeof val === 'string') {
              document.documentElement.style.setProperty(key, val);
            }
          }
        }
      }

      function normalizeLoopbackUrl(raw) {
        if (typeof raw !== 'string' || !raw.trim()) return '';
        try {
          const u = new URL(raw);
          if (!ALLOWED_ORIGINS.includes(u.origin) || u.pathname !== '/' || u.username || u.password) return '';
          // Some hosts return only the address before '#'. Never transfer a key between ports.
          const fallback = new URL(FALLBACK_URL);
          if (!u.hash && u.origin === fallback.origin) u.hash = fallback.hash;
          if (!/^#page=[a-f0-9]{32}$/.test(u.hash)) return '';
          return u.href;
        } catch {
          return '';
        }
      }

      function loadPreview(url, force) {
        const safeUrl = normalizeLoopbackUrl(url) || currentUrl || FALLBACK_URL;
        if (!force && safeUrl === currentUrl) return;
        const next = new URL(safeUrl);
        const [address] = safeUrl.split('#');
        // The browser does not load the page again if at most the part after the "#" is new.
        if (address === currentUrl.split('#')[0]) next.searchParams.set('reload', String(Date.now()));
        currentUrl = safeUrl;
        hintEl.textContent = address;
        statusEl.classList.remove('hidden');
        reloadBtn.style.display = 'none';
        frame.src = next.href;
      }

      function extractPreviewUrl(payload) {
        if (!payload || typeof payload !== 'object') return '';
        if (payload.structuredContent && typeof payload.structuredContent.previewUrl === 'string') {
          return payload.structuredContent.previewUrl;
        }
        if (typeof payload.previewUrl === 'string') {
          return payload.previewUrl;
        }
        if (Array.isArray(payload.content)) {
          for (const item of payload.content) {
            if (item && item.type === 'text' && typeof item.text === 'string') {
              try {
                const parsed = JSON.parse(item.text);
                if (parsed && typeof parsed.previewUrl === 'string') return parsed.previewUrl;
              } catch {}
            }
          }
        }
        return '';
      }

      frame.addEventListener('load', () => {
        statusEl.classList.add('hidden');
      });

      reloadBtn.addEventListener('click', () => {
        loadPreview(currentUrl || FALLBACK_URL, true);
      });

      window.addEventListener('message', (event) => {
        if (event.source !== window.parent) return;
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

        // Respond to host ping requests
        if (msg.method === 'ping' && msg.id !== undefined) {
          window.parent.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
          return;
        }

        // Complete SEP-1865 ui/initialize handshake
        if (msg.id === initRequestId && Object.prototype.hasOwnProperty.call(msg, 'result')) {
          if (msg.result && msg.result.hostContext) {
            applyHostContext(msg.result.hostContext);
          }
          window.parent.postMessage(
            { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} },
            '*',
          );
          return;
        }

        if (msg.method === 'ui/notifications/host-context-changed') {
          applyHostContext(msg.params);
          return;
        }

        if (msg.method === 'ui/notifications/tool-input') {
          const args = msg.params && msg.params.arguments;
          if (!currentUrl && args && typeof args === 'object') {
            titleEl.textContent = args.platform
              ? 'Starting Mobile Use preview (' + args.platform + ')…'
              : 'Starting Mobile Use preview…';
          }
          return;
        }

        if (msg.method === 'ui/notifications/tool-result') {
          receivedToolResult = true;
          const url = extractPreviewUrl(msg.params);
          if (url) {
            loadPreview(url, false);
          } else if (!currentUrl) {
            loadPreview(FALLBACK_URL, false);
          }
          return;
        }

        if (msg.method === 'ui/notifications/tool-cancelled') {
          titleEl.textContent = 'Preview request cancelled';
          reloadBtn.style.display = 'inline-block';
        }
      });

      // Initiate SEP-1865 handshake immediately
      try {
        window.parent.postMessage(
          {
            jsonrpc: '2.0',
            id: initRequestId,
            method: 'ui/initialize',
            params: {
              appInfo: { name: 'Mobile Use', version: '0.1.0' },
              appCapabilities: { availableDisplayModes: ['inline'] },
              protocolVersion: '2026-01-26',
            },
          },
          '*',
        );
      } catch {}

      // Fallback if opened directly or before a tool result arrives
      setTimeout(() => {
        if (!receivedToolResult && !currentUrl) {
          loadPreview(FALLBACK_URL, false);
        }
      }, 650);

      // Show reload button if iframe stays hidden after a few seconds
      setTimeout(() => {
        if (!statusEl.classList.contains('hidden')) {
          reloadBtn.style.display = 'inline-block';
        }
      }, 4500);
    })();
  </script>
</body>
</html>`;
}
