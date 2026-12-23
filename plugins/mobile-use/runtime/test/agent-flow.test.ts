import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { createMobileUseServer } from '../src/mcp/tools.ts';
import { inProcessHub } from './support/in-process-hub.ts';

test('agent mode executes through MCP, requires evidence and stops on failure', async t => {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-agent-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const events: string[] = [];
  const driver = {
    platform: 'watchos',
    async listDevices() { return [{ id: 'sim', state: 'booted' }]; },
    async tapPoint() { events.push('tap'); },
    async isAppRunning() { events.push('verify'); return true; },
    async getRawUiTree() { return []; },
    async takeScreenshot(_device: string, path: string) { writeFileSync(path, 'fixture'); },
  } as unknown as MobileDriver;
  const drivers = new DriverRegistry([driver]);
  const { server } = createMobileUseServer({ drivers, hub: inProcessHub(drivers) });
  const call = async (testSteps: unknown[], deviceId = 'sim') => {
    const reply = await server.handleMessage({
      id: 1, jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'mobile_skydive_run', arguments: {
        mode: 'agent', goal: 'check', platform: 'watchos', deviceId, testSteps,
      } },
    });
    return (reply?.result as { structuredContent: Record<string, unknown> }).structuredContent;
  };
  const tap = { action: 'tap', point: { x: 0.5, y: 0.5 } };
  const check = { action: 'assert', assertion: { type: 'app_running', packageOrBundleId: 'com.example.app' } };
  assert.equal((await call([tap, check], 'other')).ok, false);
  assert.equal((await call([tap])).ok, false);
  assert.equal((await call([tap, { action: 'assert', assertion: { type: 'text_present' } }])).ok, false);
  assert.deepEqual(events, []);
  const result = await call([tap, check]);
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'agent');
  assert.ok(result.screenshotPath);
  assert.deepEqual(events, ['tap', 'verify']);
  const missing = { action: 'assert', timeoutMs: 0, assertion: { type: 'text_absent', text: 'Error' } };
  const failure = await call([missing, tap, check]);
  assert.equal(failure.ok, false);
  assert.equal(failure.failedStep, 1);
  assert.ok(failure.screenshotPath);
  assert.deepEqual(events, ['tap', 'verify']);
  driver.tapPoint = async () => {
    await server.handleMessage({ id: 2, jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'mobile_skydive_stop' } });
  };
  assert.equal((await call([tap, check])).ok, false);
  assert.deepEqual(events, ['tap', 'verify']);
});
