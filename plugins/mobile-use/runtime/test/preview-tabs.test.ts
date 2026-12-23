import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { PREVIEW_APP_MIME_TYPE, PREVIEW_APP_URI } from '../src/mcp/preview-app.ts';
import { planPreview, previewAddress } from '../src/mcp/preview-tabs.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { pageUrl } from '../src/hub/access.ts';
import { hubUrl, resolveHubPort } from '../src/hub/discovery.ts';
import { inProcessHub } from './support/in-process-hub.ts';

// Preview links contain a key from the state directory. This one is not the user's.
const stateDir = mkdtempSync(join(tmpdir(), 'mobile-use-tabs-'));
process.env.MOBILE_USE_STATE_DIR = stateDir;
after(() => rmSync(stateDir, { recursive: true, force: true }));

const hubPort = resolveHubPort();
const baseUrl = hubUrl(hubPort);
const target = previewAddress(baseUrl, 'ios', 'SIM-1', 'new', undefined, 'com.example.reader');
function tab(id: string, used: number, app = id) {
  const url = previewAddress(baseUrl, 'ios', 'SIM-1', 'old', undefined, app);
  url.searchParams.set('used', String(used));
  return { id, url: url.href };
}

test('current window inventory spans tasks and MCP restarts, never shared between windows', async () => {
  const { server } = createMobileUseServer({ hub: inProcessHub(new DriverRegistry([]), baseUrl), windowId: 'new' });
  for (const currentWindowTabs of [[tab('existing', 1, 'com.example.reader')], []]) {
    const response = await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'mobile_ensure_preview', arguments: {
        platform: 'ios', deviceId: 'SIM-1', appId: 'com.example.reader', currentWindowTabs,
      } },
    });
    const { structuredContent } = response?.result as { structuredContent: { previewUrl: string; revealPreview: string; tabPlan: { action: string } } };
    assert.equal(structuredContent.previewUrl, target.href);
    assert.match(structuredContent.revealPreview, /aux_pane MCP App/);
    assert.match(structuredContent.revealPreview, /open_in_codex/);
    assert.equal(structuredContent.tabPlan.action, currentWindowTabs.length ? 'focus' : 'open');
  }
});

test('sixth app navigates the least recently viewed tab, same app wins even at capacity', () => {
  const tabs = [tab('A', 8), tab('B', 2), tab('C', 4), tab('D', 6), tab('E', 5)];
  assert.equal(planPreview(target, tabs.slice(1), '5').action, 'open');
  assert.deepEqual(planPreview(target, tabs, 'invalid'), { action: 'navigate', tabId: 'B', reason: 'lru', maxTabs: 5 });
  tabs[1] = tab('B', 9);
  assert.equal(planPreview(target, tabs, '5').tabId, 'C');
  tabs[0] = tab('A', 8, 'com.example.reader');
  target.searchParams.set('device', 'SIM-2');
  assert.deepEqual(planPreview(target, tabs, '2'), { action: 'navigate', tabId: 'A', reason: 'same-target', maxTabs: 2 });
  target.searchParams.set('device', 'SIM-1');
});

test('ignore unrelated tabs, support device fallback and missing inventory', () => {
  assert.equal(planPreview(target, undefined).action, 'inspect');
  const legacy = new URL(target);
  legacy.searchParams.delete('app');
  assert.equal(planPreview(legacy, [{ id: '1', url: legacy.href }]).action, 'focus');
  assert.equal(planPreview(target, [null, { id: '1', url: 'invalid' },
    { id: '2', url: target.href.replace(String(hubPort), String(hubPort + 1)) },
    { id: '3', url: baseUrl + '/api/status' }], '1').action, 'open');
  assert.equal(planPreview(target, [tab('A', 1)], '1').action, 'navigate');
});

test('a tab without the current page key gets the new link, because it can only show the device', () => {
  const current = tab('A', 1, 'com.example.reader');
  assert.equal(planPreview(target, [current]).action, 'focus');
  for (const hash of ['', '#page=0123456789abcdef0123456789abcdef']) {
    const old = new URL(current.url);
    old.hash = hash;
    assert.deepEqual(planPreview(target, [{ id: 'A', url: old.href }]), { action: 'navigate', tabId: 'A', reason: 'same-target', maxTabs: 5 });
  }
});

test('reveal uses the provider ID of the exact tab selected for focus or navigation', () => {
  const older = { ...tab('1', 2, 'com.example.reader'), providerTabId: 'panel-a' };
  const newer = { ...tab('2', 9, 'com.example.reader'), providerTabId: 'panel-b' };
  const tabs = [older, newer];
  const focus = planPreview(target, tabs, '2');
  assert.equal(focus.tabId, '2');
  assert.equal(focus.providerTabId, 'panel-b');
  const replacement = previewAddress(baseUrl, 'ios', 'SIM-1', 'new', undefined, 'com.example.notes');
  const navigate = planPreview(replacement, tabs, '2');
  assert.equal(navigate.tabId, '1');
  assert.equal(navigate.providerTabId, 'panel-a');
  assert.equal(planPreview(target, [tab('3', 1, 'com.example.reader')]).providerTabId, undefined);
  assert.equal(planPreview(target, []).providerTabId, undefined);
});

test('a preview inherits the group from current window tabs only', () => {
  const scope = crypto.randomUUID();
  const next = new URL(target);
  const grouped = new URL(tab('a', 1).url);
  grouped.searchParams.set('scope', scope);
  planPreview(next, [{ id: 'a', url: grouped.href }]);
  assert.equal(next.searchParams.get('joinScope'), scope);
  const separate = new URL(target);
  planPreview(separate, []);
  assert.equal(separate.searchParams.has('joinScope'), false);
});

test('mobile_ensure_preview exposes Antigravity aux_pane MCP App resource and supports empty {} launch', async () => {
  const fakeDriver = {
    platform: 'ios' as const,
    async listDevices() {
      return [
        {
          id: 'SIM-BOOTED',
          name: 'iPhone 18 Pro',
          platform: 'ios' as const,
          osVersion: 'iOS 27.3',
          state: 'booted' as const,
          isSimulator: true,
        },
      ];
    },
  } as unknown as MobileDriver;
  const drivers = new DriverRegistry([fakeDriver]);
  const { server } = createMobileUseServer({
    drivers,
    hub: inProcessHub(drivers, baseUrl),
    windowId: 'appwin',
  });

  const initRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  const caps = (initRes?.result as { capabilities: { tools?: unknown; resources?: unknown } }).capabilities;
  assert.ok(caps.tools);
  assert.ok(caps.resources);

  const listToolsRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  });
  const tools = (listToolsRes?.result as { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }).tools;
  const ensureTool = tools.find((t) => t.name === 'mobile_ensure_preview');
  assert.ok(ensureTool);
  const uiMeta = ensureTool._meta?.ui as { resourceUri?: string } | undefined;
  const agyMeta = ensureTool._meta?.['com.google.antigravity/ui'] as {
    entrypoints?: Array<{ type: string; title?: string; hideFloatingComposer?: boolean }>;
  } | undefined;
  assert.equal(uiMeta?.resourceUri, PREVIEW_APP_URI);
  assert.equal(agyMeta?.entrypoints?.[0]?.type, 'aux_pane');
  assert.equal(agyMeta?.entrypoints?.[0]?.title, 'Mobile Use');

  const listRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'resources/list',
    params: {},
  });
  const resources = (listRes?.result as { resources: Array<{ uri: string; mimeType: string }> }).resources;
  assert.equal(resources.length, 1);
  assert.equal(resources[0]?.uri, PREVIEW_APP_URI);
  assert.equal(resources[0]?.mimeType, PREVIEW_APP_MIME_TYPE);

  const readRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'resources/read',
    params: { uri: PREVIEW_APP_URI },
  });
  const contents = (
    readRes?.result as {
      contents: Array<{
        uri: string;
        mimeType: string;
        text: string;
        _meta?: { ui?: { csp?: { frameDomains?: string[] } } };
      }>;
    }
  ).contents;
  assert.equal(contents.length, 1);
  assert.equal(contents[0]?.mimeType, PREVIEW_APP_MIME_TYPE);
  assert.match(contents[0]?.text ?? '', /ui\/initialize/);
  assert.match(contents[0]?.text ?? '', /ui\/notifications\/initialized/);
  assert.match(contents[0]?.text ?? '', /ui\/notifications\/tool-result/);
  assert.deepEqual(contents[0]?._meta?.ui?.csp?.frameDomains, [baseUrl, hubUrl(hubPort + 1)]);

  // Launching via Antigravity side-pane "+" entrypoint passes {}
  const emptyLaunch = await server.handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'mobile_ensure_preview', arguments: {} },
  });
  const emptyResult = (
    emptyLaunch?.result as {
      isError?: boolean;
      structuredContent: { ok: boolean; platform: string; deviceId: string; previewUrl: string };
    }
  ).structuredContent;
  assert.equal(emptyResult.ok, true);
  assert.equal(emptyResult.platform, 'ios');
  assert.equal(emptyResult.deviceId, 'SIM-BOOTED');
  assert.equal(emptyResult.previewUrl, pageUrl(baseUrl, { platform: 'ios', device: 'SIM-BOOTED', window: 'appwin' }).href);
});
