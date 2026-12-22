import assert from 'node:assert/strict';
import test from 'node:test';
import { planPreview, previewAddress } from '../src/mcp/preview-tabs.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import type { PreviewHubHandle } from '../src/hub/server.ts';

const baseUrl = 'http://127.0.0.1:3847';
const target = previewAddress(baseUrl, 'ios', 'SIM-1', 'new', undefined, 'com.example.reader');
function tab(id: string, used: number, app = id) {
  const url = previewAddress(baseUrl, 'ios', 'SIM-1', 'old', undefined, app);
  url.searchParams.set('used', String(used));
  return { id, url: url.href };
}

test('current window inventory spans tasks and MCP restarts, never shared between windows', async () => {
  const hub = { baseUrl, setProjectRoot() {} } as unknown as PreviewHubHandle;
  const { server } = createMobileUseServer({ hub, windowId: 'new' });
  for (const currentWindowTabs of [[tab('existing', 1, 'com.example.reader')], []]) {
    const response = await server.handleMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'mobile_ensure_preview', arguments: {
        platform: 'ios', deviceId: 'SIM-1', appId: 'com.example.reader', currentWindowTabs,
      } },
    });
    const { structuredContent } = response?.result as { structuredContent: { previewUrl: string; revealPreview: string; tabPlan: { action: string } } };
    assert.equal(structuredContent.previewUrl, target.href);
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
    { id: '2', url: target.href.replace('3847', '3848') },
    { id: '3', url: baseUrl + '/api/status' }], '1').action, 'open');
  assert.equal(planPreview(target, [tab('A', 1)], '1').action, 'navigate');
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
  planPreview(next, [{ id: 'a', url: tab('a', 1).url + '&scope=' + scope }]);
  assert.equal(next.searchParams.get('joinScope'), scope);
  const separate = new URL(target);
  planPreview(separate, []);
  assert.equal(separate.searchParams.has('joinScope'), false);
});
