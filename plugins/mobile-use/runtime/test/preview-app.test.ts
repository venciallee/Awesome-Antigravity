import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { pageUrl } from '../src/hub/access.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import { hubUrl, resolveHubPort } from '../src/hub/discovery.ts';
import { PREVIEW_APP_URI } from '../src/mcp/preview-app.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { isolateState } from './support/hub-access.ts';
import { inProcessHub } from './support/in-process-hub.ts';

const baseUrl = hubUrl(resolveHubPort());

/** Runs the script of the MCP App page, which hosts show in their own frame around the preview. */
async function openApp(windowId: string, runningHub: string | null = baseUrl) {
  const hub = { ...inProcessHub(new DriverRegistry([]), baseUrl), locate: async () => runningHub };
  const { server } = createMobileUseServer({ hub, windowId });
  const reply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: PREVIEW_APP_URI } });
  const html = (reply?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
  const timers: Array<() => void> = [];
  const elements = new Map<string, any>();
  const listeners = new Map<string, (event: unknown) => void>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) {
      const run = new Map<string, () => void>();
      elements.set(id, {
        style: {}, textContent: '', src: '', classList: { add() {}, remove() {}, contains: () => false },
        addEventListener: (type: string, listener: () => void) => run.set(type, listener),
        click: () => run.get('click')!(),
      });
    }
    return elements.get(id);
  };
  const window = {
    parent: { postMessage() {} },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  const context = createContext({
    window, URL, document: { getElementById, documentElement: { style: {} } }, setTimeout: (run: () => void) => timers.push(run),
  });
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) runInContext(script!, context);
  return {
    html,
    frame: getElementById('hub-frame') as { src: string },
    hint: getElementById('status-hint') as { textContent: string },
    reload: () => getElementById('reload-btn').click() as void,
    result: (previewUrl: string) => listeners.get('message')!({
      data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: { previewUrl } } },
    }),
    wait: () => timers.forEach((run) => run()),
  };
}

test('the MCP App frame opens the preview with the page key, also before a tool result arrives', async (t) => {
  isolateState(t);
  const app = await openApp('window 1');
  app.wait();
  const fallback = pageUrl(baseUrl, { window: 'window 1' });
  assert.match(fallback.hash, /^#page=[a-f0-9]{32}$/);
  assert.equal(app.frame.src, fallback.href);

  const link = pageUrl(baseUrl, { platform: 'ios', device: 'SIM-1', window: 'window 1' });
  app.result(link.href);
  assert.equal(app.frame.src, link.href);
  assert.equal(app.hint.textContent, link.href.split('#')[0], 'the key is not shown');
  app.result('https://example.com/');
  assert.equal(new URL(app.frame.src).origin, baseUrl, 'other addresses are not opened');
});

test('the reload button of the MCP App loads the page again and keeps the key', async (t) => {
  isolateState(t);
  const app = await openApp('w');
  const link = pageUrl(baseUrl, { platform: 'ios', device: 'SIM-1', window: 'w' });
  app.result(link.href);
  app.reload();
  // The browser would only scroll if the address had changed after the "#" alone, or not at all.
  const reloaded = new URL(app.frame.src);
  assert.notEqual(reloaded.search, link.search);
  assert.equal(reloaded.searchParams.get('device'), 'SIM-1');
  assert.equal(reloaded.hash, link.hash);
});

test('the MCP App has no page key while no Hub of this user runs, because another program could be on the port', async (t) => {
  isolateState(t);
  const app = await openApp('window 1', null);
  assert.doesNotMatch(app.html, /page=[a-f0-9]/);
  app.wait();
  assert.equal(app.frame.src, `${baseUrl}/?window=window+1`);
  // The tool result comes from a Hub that this window has checked.
  const link = pageUrl(baseUrl, { window: 'window 1' });
  app.result(link.href);
  const opened = new URL(app.frame.src);
  assert.equal(opened.hash, link.hash);
  assert.ok(opened.searchParams.has('reload'), 'a frame that found no Hub before must load again');
});
