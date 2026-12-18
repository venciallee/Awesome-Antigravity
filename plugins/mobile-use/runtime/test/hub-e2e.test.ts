import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver } from '../src/drivers/types.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { encodePng } from '../src/utils/png.ts';

function makeFakeDriver(platform: 'ios' | 'android', devices: DeviceInfo[]): MobileDriver {
  return {
    platform,
    capabilities: {
      streamProxy: false,
      nativeGfxInfo: platform === 'android',
      animationHitchesTrace: platform === 'ios',
      networkFaultInjection: platform === 'android',
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices() {
      return devices;
    },
    async bootDevice(deviceId?: string) {
      const target = devices.find((d) => !deviceId || d.id === deviceId) ?? devices[0];
      if (!target) throw new Error(`No ${platform} device available`);
      target.state = 'booted';
      return target;
    },
    async getScreenSize() {
      return { width: 390, height: 844 };
    },
    async appAction(_deviceId, req) {
      return { action: req.action, target: req.target, detail: 'ok' };
    },
    async isAppRunning() {
      return true;
    },
    async takeScreenshot(_deviceId, outputPath) {
      const png = encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(200) });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(outputPath, png);
    },
    async getRawUiTree() {
      return [];
    },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey(_deviceId, key, appearance) {
      return `${key ?? ''}:${appearance ?? ''}`;
    },
    async getRawLogs() {
      return '';
    },
    async injectFault(_deviceId, req) {
      return { fault: req.fault, applied: true, supported: true, detail: 'ok' };
    },
  };
}

test('Preview Hub UI HTML has valid inline script syntax and Linear device picker markup', () => {
  const htmlPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'hub', 'ui', 'index.html');
  const html = readFileSync(htmlPath, 'utf8');

  // Ensure native <select id="device-select"> is gone and custom picker exists
  assert.ok(!html.includes('id="device-select"'), 'Old native device <select> should be removed');
  assert.ok(!html.includes('pkill -f'), 'End-user UI should not expose raw pkill commands');
  assert.ok(html.includes('id="picker-trigger"'), 'Custom device picker trigger missing');
  assert.ok(html.includes('id="picker-menu"'), 'Custom device picker popover missing');
  assert.ok(html.includes('id="perf-chip-text">Perf<'), 'Perf chip should be clearly labeled Perf');

  // Verify inline <script> parses cleanly without syntax errors
  const match = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match && match[1], 'Inline <script> block missing');
  assert.doesNotThrow(() => new Function(match[1]!));
});

test('Preview Hub end-to-end HTTP endpoints (health, doctor, devices, config, setup, tap, key, snapshot)', async (t) => {
  const prevStateDir = process.env.MOBILE_USE_STATE_DIR;
  const tmpDir = mkdtempSync(join(tmpdir(), 'mobile-use-e2e-'));
  process.env.MOBILE_USE_STATE_DIR = tmpDir;

  const iosDevices: DeviceInfo[] = [
    { id: 'SIM-1', name: 'iPhone 18 Pro', platform: 'ios', osVersion: 'iOS 27.3', state: 'shutdown', isSimulator: true },
  ];
  const drivers = new DriverRegistry([
    makeFakeDriver('ios', iosDevices),
    makeFakeDriver('android', []),
  ]);

  let hub;
  try {
    hub = await startPreviewHub({ port: 0, drivers });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      t.skip('Local sandbox forbids TCP listen(); run outside sandbox or on Cloud VM for live socket test.');
      if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
      else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
      rmSync(tmpDir, { recursive: true, force: true });
      return;
    }
    throw err;
  }

  try {
    // 1. HTML page & health
    const htmlRes = await fetch(`${hub.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('picker-trigger'));

    const health = await (await fetch(`${hub.baseUrl}/api/health`)).json() as { ok: boolean; apiVersion: number };
    assert.equal(health.ok, true);
    assert.equal(health.apiVersion, 2);

    // 2. Doctor & devices
    const docRes = await (await fetch(`${hub.baseUrl}/api/doctor`)).json() as { ok: boolean; report: { checks: unknown[] } };
    assert.equal(docRes.ok, true);
    assert.ok(Array.isArray(docRes.report.checks));

    const devRes1 = await (await fetch(`${hub.baseUrl}/api/devices`)).json() as { ok: boolean; devices: DeviceInfo[] };
    assert.equal(devRes1.ok, true);
    assert.equal(devRes1.devices.length, 1);
    assert.equal(devRes1.devices[0]?.state, 'shutdown');

    // 3. Config GET & POST
    const cfgSave = await (await fetch(`${hub.baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preferredPlatform: 'ios', androidSdkRoot: '/tmp/fake-sdk' }),
    })).json() as { ok: boolean; config: { preferredPlatform: string; androidSdkRoot: string } };
    assert.equal(cfgSave.ok, true);
    assert.equal(cfgSave.config.preferredPlatform, 'ios');

    const cfgGet = await (await fetch(`${hub.baseUrl}/api/config`)).json() as { ok: boolean; config: { androidSdkRoot: string } };
    assert.equal(cfgGet.config.androidSdkRoot, '/tmp/fake-sdk');

    // 4. One-click boot_device via /api/setup/action & /api/setup/status
    const bootRes = await fetch(`${hub.baseUrl}/api/setup/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'boot_device', platform: 'ios', deviceId: 'SIM-1' }),
    });
    assert.equal(bootRes.status, 202);
    await new Promise((r) => setTimeout(r, 40));

    const jobsRes = await (await fetch(`${hub.baseUrl}/api/setup/status`)).json() as { ok: boolean; jobs: Array<{ status: string }> };
    assert.equal(jobsRes.ok, true);
    assert.equal(jobsRes.jobs[0]?.status, 'done');

    const devRes2 = await (await fetch(`${hub.baseUrl}/api/devices`)).json() as { devices: DeviceInfo[] };
    assert.equal(devRes2.devices[0]?.state, 'booted');

    // 5. Snapshot, tap, key
    const snapRes = await fetch(`${hub.baseUrl}/api/snapshot?platform=ios&device=SIM-1`);
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.headers.get('content-type'), 'image/png');

    const tapRes = await fetch(`${hub.baseUrl}/api/tap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'ios', deviceId: 'SIM-1', x: 0.5, y: 0.5 }),
    });
    assert.equal(tapRes.status, 200);

    const keyRes = await fetch(`${hub.baseUrl}/api/key`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'ios', deviceId: 'SIM-1', appearance: 'dark' }),
    });
    assert.equal(keyRes.status, 200);
  } finally {
    await hub.close();
    if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
