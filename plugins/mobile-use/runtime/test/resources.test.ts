import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findOrphanIdbCompanions, reapOrphanIdbCompanions, simulatorUsage } from '../src/hub/resources.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { pageHeaders } from './support/hub-access.ts';
import { waitFor } from './support/mcp-window.ts';
import { AndroidDriver } from '../src/drivers/android.ts';
import { IosDriver } from '../src/drivers/ios.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { CommandRunner } from '../src/utils/exec.ts';

test('attribute descendants by device root, excluding unrelated processes and arguments', () => {
  const base = { state: 'booted', isSimulator: true, name: 'Example', osVersion: '1' } as const;
  const rows = simulatorUsage([
    { ...base, platform: 'ios', id: 'AA' },
    { ...base, platform: 'watchos', id: 'BB' },
    { ...base, platform: 'android', id: 'emulator-5554' },
  ], [
    ' 5 4 2.5 100 /bin/sample --ignored',
    ' 4 3 1.0 50 worker',
    ' 3 1 0.5 10 launchd_sim /Devices/AA/data/bootstrap',
    ' 6 1 2.0 90 emulator',
    ' 7 1 5.0 900 other /Devices/AA/data/bootstrap',
  ].join('\n'), new Map([['emulator-5554', 6]]));
  assert.equal(rows[0]?.usage?.cpu, 4);
  assert.equal(rows[0]?.usage?.rssKiB, 160);
  assert.deepEqual(rows[0]?.usage?.processes.map(p => p.name), ['sample', 'worker', 'launchd_sim']);
  assert.equal(rows[1]?.usage, null);
  assert.equal(rows[2]?.usage?.processes.length, 1);
});

test('shutdown targets one simulator only and rejects broad selectors and physical phones', async () => {
  const calls: string[][] = [];
  const runner: CommandRunner = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { stdout: '', stderr: '', exitCode: 0 };
  };
  const apple = new IosDriver({ runner });
  const android = new AndroidDriver({ runner });
  await assert.rejects(apple.shutdownDevice('all'));
  await assert.rejects(android.shutdownDevice('phone'));
  const id = '00000000-0000-4000-8000-000000000001';
  await apple.shutdownDevice(id);
  await android.shutdownDevice('emulator-5554');
  assert.deepEqual(calls, [['xcrun', 'simctl', 'shutdown', id], ['adb', '-s', 'emulator-5554', 'emu', 'kill']]);
});

test('findOrphanIdbCompanions targets only dead-simulator and PID-1 TCP orphans', async () => {
  const ps = [
    ' 101 1 /usr/local/bin/idb_companion --udid AAAA-1111 --grpc-domain-sock /tmp/idb/a.sock --only simulator',
    ' 102 1 /usr/local/bin/idb_companion --udid BBBB-2222 --grpc-domain-sock /tmp/idb/b.sock --only simulator',
    ' 103 1 idb_companion --udid AAAA-1111 --grpc-port 59162',
    ' 104 999 idb_companion --udid AAAA-1111 --grpc-port 55649',
    ' 105 999 idb_companion --udid BBBB-2222 --grpc-port 51635',
    ' 106 1 node standalone.js --udid BBBB-2222',
  ].join('\n');
  const booted = new Set(['aaaa-1111']);
  const found = findOrphanIdbCompanions(ps, booted);
  assert.deepEqual(found, [
    { pid: 102, udid: 'BBBB-2222', reason: 'dead_simulator' },
    { pid: 103, udid: 'AAAA-1111', reason: 'orphaned_tcp_companion' },
  ]);

  const killed: number[] = [];
  const reaped = await reapOrphanIdbCompanions(booted, {
    runner: async () => ({ stdout: ps, stderr: '', exitCode: 0 }),
    killPid: (pid) => { killed.push(pid); return true; },
  });
  assert.deepEqual(killed, [102, 103]);
  assert.equal(reaped.length, 2);
});

test('IosDriver.reapIdleHelpers cleans idle and shutdown devices while preserving active ones', () => {
  const ios = new IosDriver({ runner: async () => ({ stdout: '', stderr: '', exitCode: 0 }) });
  const killed: string[] = [];
  const makeEntry = (tag: string) => ({
    proc: { kill: () => { killed.push(tag); return true; } },
    port: 50000,
    ready: Promise.resolve(true),
  });
  const internals = ios as unknown as {
    companions: Map<string, unknown>;
    lastUsedAt: Map<string, number>;
  };
  const now = Date.now();
  internals.companions.set('SIM-ACTIVE', makeEntry('active'));
  internals.lastUsedAt.set('SIM-ACTIVE', now - 10 * 60_000);
  internals.companions.set('SIM-IDLE', makeEntry('idle'));
  internals.lastUsedAt.set('SIM-IDLE', now - 10 * 60_000);
  internals.companions.set('SIM-FRESH', makeEntry('fresh'));
  internals.lastUsedAt.set('SIM-FRESH', now - 5_000);
  internals.companions.set('SIM-SHUTDOWN', makeEntry('shutdown'));
  internals.lastUsedAt.set('SIM-SHUTDOWN', now - 1_000);

  const res = ios.reapIdleHelpers(
    5 * 60_000,
    new Set(['SIM-ACTIVE']),
    new Set(['SIM-ACTIVE', 'SIM-IDLE', 'SIM-FRESH']),
  );
  assert.deepEqual(res.reapedDevices.sort(), ['SIM-IDLE', 'SIM-SHUTDOWN']);
  assert.deepEqual(killed.sort(), ['idle', 'shutdown']);
  assert.equal(internals.companions.has('SIM-ACTIVE'), true);
  assert.equal(internals.companions.has('SIM-FRESH'), true);
  assert.equal(internals.companions.has('SIM-IDLE'), false);
  assert.equal(internals.companions.has('SIM-SHUTDOWN'), false);
});

test('Preview Hub periodic sweep reaps idle helpers and triggers standalone idle shutdown', async (t) => {
  const prevStateDir = process.env.MOBILE_USE_STATE_DIR;
  const tmpDir = mkdtempSync(join(tmpdir(), 'mobile-use-maint-'));
  process.env.MOBILE_USE_STATE_DIR = tmpDir;
  t.after(() => {
    if (prevStateDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevStateDir;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  let reapCalls = 0;
  let stopReason: string | undefined;
  const fakeDriver = {
    platform: 'ios' as const,
    capabilities: {
      streamProxy: false,
      nativeGfxInfo: false,
      animationHitchesTrace: false,
      networkFaultInjection: false,
      permissionFaultInjection: false,
      memoryWarningInjection: false,
      appearanceToggle: false,
    },
    listDevices: async () => [],
    bootDevice: async () => { throw new Error('unused'); },
    getScreenSize: async () => ({ width: 390, height: 844 }),
    screenshot: async () => Buffer.alloc(0),
    getUiTree: async () => [],
    tapPoint: async () => {},
    swipe: async () => {},
    typeText: async () => {},
    pressKey: async () => {},
    appAction: async () => ({ action: 'launch' as const, ok: true, detail: '' }),
    getLogs: async () => [],
    injectFault: async () => ({ fault: 'memory_warning' as const, applied: false, supported: false, detail: '' }),
    reapIdleHelpers: () => {
      reapCalls += 1;
      return { reapedDevices: reapCalls === 1 ? ['SIM-OLD'] : [] };
    },
  };
  let hub;
  try {
    hub = await startPreviewHub({
      port: 0,
      drivers: new DriverRegistry([fakeDriver]),
      keyStore: {
        available: false,
        has: async () => false,
        get: async () => undefined,
        set: async () => {},
        remove: async () => {},
      },
      maintenanceIntervalMs: 30,
      helperIdleMs: 10,
      idleShutdownMs: 300,
      onStop: (reason) => { stopReason = reason; },
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      t.skip('Local sandbox forbids TCP listen().');
      return;
    }
    throw err;
  }
  try {
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(reapCalls >= 1, 'Expected periodic maintenance sweep to invoke reapIdleHelpers');
    assert.equal(stopReason, undefined, 'The Hub must not stop before idleShutdownMs');
    const res = await fetch(`${hub.baseUrl}/api/status`, { headers: pageHeaders(hub.baseUrl) });
    const data = (await res.json()) as {
      diagnostics?: { maintenance?: { lastSweepAt: string | null; reapedIdleHelpers: number } };
    };
    assert.ok(data.diagnostics?.maintenance?.lastSweepAt);
    assert.equal(data.diagnostics?.maintenance?.reapedIdleHelpers, 1);
    await waitFor('the idle Hub to stop', () => stopReason);
    assert.equal(stopReason, 'idle');
    assert.equal((await fetch(`${hub.baseUrl}/api/health`)).status, 503, 'a stopping Hub takes no new windows');
  } finally {
    await hub.close();
  }
});
