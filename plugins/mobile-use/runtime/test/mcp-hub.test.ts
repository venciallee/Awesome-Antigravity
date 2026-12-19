import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';

test('MCP server advertises all 20 tools and handles initialize, mobile_setup, and STALE_REF errors', async () => {
  const fakeDriver = {
    platform: 'ios' as const,
    async listDevices() {
      return [
        {
          id: 'SIM-MOCK',
          name: 'iPhone 16',
          platform: 'ios' as const,
          osVersion: 'iOS 18.2',
          state: 'booted' as const,
          isSimulator: true,
        },
      ];
    },
    async bootDevice() {
      return {
        id: 'SIM-MOCK',
        name: 'iPhone 16',
        platform: 'ios' as const,
        osVersion: 'iOS 18.2',
        state: 'booted' as const,
        isSimulator: true,
      };
    },
  } as unknown as MobileDriver;

  const { server } = createMobileUseServer({
    drivers: new DriverRegistry([fakeDriver]),
  });

  const initRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.equal((initRes?.result as { serverInfo: { name: string } }).serverInfo.name, 'mobile-use');

  const listRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  });
  const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 20);
  const names = new Set(tools.map((t) => t.name));
  for (const expected of [
    'mobile_doctor',
    'mobile_setup',
    'mobile_list_devices',
    'mobile_boot',
    'mobile_app_action',
    'mobile_ensure_preview',
    'mobile_stop_preview',
    'mobile_skydive_run',
    'mobile_skydive_steer',
    'mobile_skydive_stop',
    'mobile_screenshot',
    'mobile_ui_tree',
    'mobile_tap',
    'mobile_swipe',
    'mobile_type',
    'mobile_press_key',
    'mobile_assert',
    'mobile_perf_scroll_bench',
    'mobile_get_logs',
    'mobile_fault_inject',
  ]) {
    assert.ok(names.has(expected), `Missing tool ${expected}`);
  }

  // mobile_setup with boot_device runs through shared SetupRunner and returns job + previewFallbackUrl
  const setupRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 21,
    method: 'tools/call',
    params: {
      name: 'mobile_setup',
      arguments: { platform: 'ios', action: 'boot_device', wait: true },
    },
  });
  const setupStructured = (
    setupRes?.result as {
      isError?: boolean;
      structuredContent: { ok: boolean; job: { status: string; action: string }; previewFallbackUrl: string };
    }
  ).structuredContent;
  assert.equal(setupStructured.ok, true);
  assert.equal(setupStructured.job.status, 'done');
  assert.equal(setupStructured.job.action, 'boot_device');
  assert.ok(setupStructured.previewFallbackUrl.includes('127.0.0.1:'));

  // Calling mobile_tap with an uncached ref must return STALE_REF error envelope
  const staleRes = await server.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'mobile_tap',
      arguments: { platform: 'ios', deviceId: 'SIM-MOCK', ref: '@e99' },
    },
  });
  const callResult = staleRes?.result as { isError: boolean; structuredContent: { code: string } };
  assert.equal(callResult.isError, true);
  assert.equal(callResult.structuredContent.code, 'STALE_REF');
});

test('Preview Hub binds to 127.0.0.1 and reverse-proxies /ios to upstream', async (t) => {
  const upstream = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ proxiedPath: req.url }));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject);
      upstream.listen(0, '127.0.0.1', () => {
        upstream.removeListener('error', reject);
        resolve();
      });
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM') {
      t.skip('Local sandbox forbids TCP listen(); skipping live socket proxy test.');
      return;
    }
    throw err;
  }
  const upAddr = upstream.address();
  assert.ok(typeof upAddr === 'object' && upAddr);

  const hub = await startPreviewHub({
    port: 0,
    upstreams: { ios: { host: '127.0.0.1', port: upAddr.port } },
  });

  try {
    assert.equal(hub.host, '127.0.0.1');

    const health = await fetch(`${hub.baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.upstreams.ios, true);

    const proxied = await fetch(`${hub.baseUrl}/ios/info?foo=1`).then((r) => r.json());
    assert.equal(proxied.proxiedPath, '/info?foo=1');

    const html = await fetch(`${hub.baseUrl}/`).then((r) => r.text());
    assert.ok(html.includes('Mobile Use — Live Preview Hub'));
  } finally {
    await hub.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
