import assert from 'node:assert/strict';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver, Platform, StartedSimulator } from '../src/drivers/types.ts';
import { SimulatorLifecycle, simulatorIdleMs } from '../src/hub/simulator-lifecycle.ts';
import { identifyInstances, simulatorKey, simulatorProbe, type Instance } from '../src/hub/simulator-probe.ts';
import { HubClient } from '../src/hub/client.ts';
import { startPreviewHub } from '../src/hub/server.ts';
import { windowHeaders } from '../src/hub/access.ts';
import { openLease } from '../src/hub/lease-connection.ts';
import { isolateState, pageHeaders } from './support/hub-access.ts';
import { waitFor } from './support/mcp-window.ts';

function fixture(platform: Platform = 'ios') {
  const device: DeviceInfo = { id: platform === 'android' ? 'emulator-5554' : 'AA', platform,
    state: 'booted', isSimulator: true, name: 'Example', osVersion: '1' };
  const key = simulatorKey(device);
  const clock = { now: 10000 };
  const state = { attached: false, failing: false, busy: false, unverified: false, shutdowns: 0, probes: 0, onProbe: () => {} };
  const instance: Instance = { pid: 12, startedAt: 10000, parent: 1 };
  const driver = {
    platform, listDevices: async () => [device],
    bootDevice: async (_?: string, __?: number, started?: StartedSimulator) => {
      if (!state.attached) await started?.(device, { at: 10000, pid: 12 });
      return device;
    },
    shutdownDevice: async (id: string) => {
      assert.equal(id, device.id);
      state.shutdowns++;
      if (state.failing) throw new Error('busy');
      device.state = 'shutdown';
    },
  } as unknown as MobileDriver;
  const drivers = new DriverRegistry([driver]);
  const probe = async () => {
    state.probes++;
    state.onProbe();
    return new Map(state.unverified ? [] : [[key, { ...instance }]]);
  };
  const manager = new SimulatorLifecycle({ drivers, probe, now: () => clock.now, busy: () => state.busy ? 'agent' : undefined });
  const sweep = () => manager.sweep(new Map([[platform, new Set([device.id])]]));
  const read = async () => (await manager.describe([device])).get(key)!;
  const boot = () => manager.boot(platform, device.id, 30, { agent: 'Agent', task: 'Check', project: '/example/demo' });
  return { device, drivers, key, clock, state, instance, manager, sweep, read, boot, probe };
}

for (const platform of ['ios', 'android'] as const) {
  test(platform + ' only a verified cold boot expires, exactly once after 30 idle minutes', async () => {
    const f = fixture(platform);
    await f.boot();
    const before = await f.read();
    assert.equal(before.source?.project, 'demo');
    assert.equal(before.source?.task, 'Check');
    assert.equal(before.shutdownAt, 1810000);
    assert.equal(f.manager.pending, true);
    f.clock.now += 1799999;
    await f.sweep();
    assert.equal(f.state.shutdowns, 0);
    f.clock.now++;
    await Promise.all([f.sweep(), f.sweep()]);
    assert.equal(f.state.shutdowns, 1);
    assert.equal(f.manager.pending, false);
  });

  test(platform + ' never adopts an attached device, a physical phone or a changed instance', async () => {
    for (const kind of ['existing', 'physical', 'restart', 'missing', 'old']) {
      const f = fixture(platform);
      f.state.attached = kind === 'existing';
      f.device.isSimulator = kind !== 'physical';
      if (kind === 'old') f.instance.startedAt = 5000;
      await f.boot();
      if (kind === 'restart') f.instance.startedAt++;
      if (kind === 'missing') f.state.unverified = true;
      f.clock.now += 1900000;
      await f.sweep();
      assert.equal(f.state.shutdowns, 0, kind);
      if (kind !== 'missing') assert.equal((await f.read()).managed, false);
    }
  });
}

test('an emulator with a different launch PID is never claimed', async () => {
  const f = fixture('android');
  f.instance.pid++;
  await f.boot();
  assert.equal((await f.read()).managed, false);
});

test('agent, recording, testing, previews and an explicit hold postpone cleanup', async () => {
  const f = fixture();
  await f.boot();
  for (const reason of ['agent', 'recording', 'test', 'preview', 'held'] as const) {
    f.clock.now += 1900000;
    f.state.busy = reason === 'agent';
    f.instance.busy = reason === 'recording' || reason === 'test' ? reason : undefined;
    if (reason === 'preview') f.manager.touch(f.device.id, true);
    if (reason === 'held') f.manager.retain(f.key, true);
    await f.sweep();
    assert.equal((await f.read()).reason, reason);
    assert.equal((await f.read()).shutdownAt, null);
    assert.equal(f.state.shutdowns, 0);
  }
  f.manager.retain(f.key, false);
  assert.equal((await f.read()).shutdownAt, f.clock.now + 1800000);
});

test('input during the final process probe cancels shutdown and failures back off', async () => {
  const f = fixture();
  await f.boot();
  f.clock.now += 1900000;
  f.state.onProbe = () => { if (f.state.probes === 3) f.manager.touch(f.device.id); };
  await f.sweep();
  assert.equal(f.state.shutdowns, 0);
  f.clock.now += 1900000;
  f.state.failing = true;
  await f.sweep();
  await f.sweep();
  assert.equal(f.state.shutdowns, 1);
  assert.equal((await f.read()).reason, 'failed');
});

test('no broad shutdown on enumeration failure, invalid settings or disabled timer', async () => {
  const f = fixture();
  await f.boot();
  f.clock.now += 1900000;
  await f.manager.sweep(new Map());
  assert.equal(f.state.shutdowns, 0);
  assert.equal(simulatorIdleMs('0'), 0);
  assert.equal(simulatorIdleMs('-5'), 1800000);
  assert.equal(simulatorIdleMs('invalid'), 1800000);
  const disabled = new SimulatorLifecycle({ drivers: f.drivers, idleMs: 0, probe: f.probe, busy: () => undefined, now: () => f.clock.now });
  await disabled.boot('ios');
  f.clock.now += 1900000;
  await disabled.sweep(new Map([['ios', new Set(['AA'])]]));
  assert.equal(f.state.shutdowns, 0);
});

test('process evidence matches the root and test or recording without exposing arguments', () => {
  const ios = fixture().device, android = fixture('android').device;
  const ps = ['launchd_sim /Devices/AA/data/launchd.plist', '/bin/qemu-system-aarch64 -avd example',
    'xcodebuild test-without-building -destination id=AA', 'adb -s emulator-5554 shell screenrecord movie']
    .map((args, i) => (10 + i) + ' 1 Fri Dec 25 10:00:00 2026 ' + args).join('\n');
  const instances = identifyInstances([ios, android], ps, new Map([[android.id, 11]]));
  assert.equal(instances.get('ios:AA')?.busy, 'test');
  assert.equal(instances.get('android:emulator-5554')?.busy, 'recording');
  assert.doesNotMatch(JSON.stringify([...instances]), /movie|launchd|example/);
});

test('a second window protects work and only a window can initiate a managed boot', async t => {
  isolateState(t);
  const f = fixture();
  const hub = await startPreviewHub({ port: 0, drivers: f.drivers, simulatorIdleMs: 70, maintenanceIntervalMs: 20, simulatorProbe: f.probe });
  t.after(() => hub.close());
  const url = hub.baseUrl;
  const one = await openLease(url, { windowId: 'one', previews: [] }, { onClosed() {}, onReplacing() {} });
  const two = await openLease(url, { windowId: 'two', previews: [], work: [{ platform: 'ios', deviceId: 'AA' }] }, { onClosed() {}, onReplacing() {} });
  t.after(() => { one.close(); two.close(); });
  const boot = (headers: Record<string,string>) => fetch(url + '/api/simulators/boot', {
    method: 'POST', headers, body: JSON.stringify({ windowId: 'one', platform: 'ios' }),
  });
  assert.equal((await boot(pageHeaders(url))).status, 403);
  assert.equal((await boot(windowHeaders(url))).status, 200);
  await new Promise(done => setTimeout(done, 160));
  assert.equal(f.state.shutdowns, 0);
  two.close();
  await waitFor('automatic release', async () => f.state.shutdowns === 1);
});

test('a readiness timeout still tracks a proven iOS launch, while an already-booted race never does', async () => {
  const { IosDriver } = await import('../src/drivers/ios.ts');
  for (const success of [true, false]) {
    const f = fixture();
    f.instance.startedAt = Date.now();
    const driver = new IosDriver({ runner: async (_command, args, options) => {
      const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
      if (args[1] === 'list') return ok(JSON.stringify({ devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-27-3': [{ udid: 'AA', name: 'Example', state: 'Shutdown' }],
      } }));
      if (args[1] === 'boot') {
        assert.equal(options?.timeoutMs, 90000);
        return success ? ok('') : { stdout: '', stderr: 'Unable to boot device in current state: Booted', exitCode: 1 };
      }
      throw new Error('Readiness timed out');
    } });
    const lifecycle = new SimulatorLifecycle({ drivers: new DriverRegistry([driver]), probe: f.probe, busy: () => undefined });
    await assert.rejects(lifecycle.boot('ios', 'AA', 90), /Readiness timed out/);
    assert.equal(lifecycle.pending, success);
  }
});

test('the panel can pause and resume management but cannot register an external boot', async t => {
  isolateState(t);
  const f = fixture('android');
  const hub = await startPreviewHub({ port: 0, drivers: f.drivers, simulatorProbe: f.probe, maintenanceIntervalMs: 0 });
  t.after(() => hub.close());
  const url = hub.baseUrl;
  const headers = { ...pageHeaders(url), origin: url, 'x-mobile-use': 'retain' };
  const retain = (held: boolean, origin = url) => fetch(url + '/api/simulators/retain', {
    method: 'POST', headers: { ...headers, origin }, body: JSON.stringify({ platform: 'android', id: f.device.id, held }),
  });
  assert.equal((await retain(false)).status, 409);
  const setup = await fetch(url + '/api/setup/action', {
    method: 'POST', headers, body: JSON.stringify({ action: 'boot_device', platform: 'android', deviceId: f.device.id }),
  });
  assert.equal(setup.status, 202);
  assert.equal((await retain(true, 'https://example.com')).status, 403);
  await waitFor('registered boot', async () => (await retain(true)).ok);
  const status = async () => {
    const response = await fetch(url + '/api/simulators', { headers: pageHeaders(url) });
    return (await response.json() as any).devices[0].lifecycle;
  };
  assert.equal((await status()).reason, 'held');
  assert.equal((await status()).source.agent, 'Preview');
  assert.equal((await retain(false)).status, 200);
  assert.ok((await status()).shutdownAt > Date.now());
});

test('device reuse at the last check cancels the pending shutdown', async () => {
  const f = fixture('android');
  await f.boot();
  f.clock.now += 1900000;
  f.state.onProbe = () => { if (f.state.probes === 3) f.instance.pid++; };
  await f.sweep();
  assert.equal(f.state.shutdowns, 0);
  assert.equal(f.manager.pending, false);
});

test('closing the last preview preserves an active test and the idle timer outlives its window', async t => {
  isolateState(t);
  const f = fixture();
  const hub = await startPreviewHub({
    port: 0, drivers: f.drivers, simulatorProbe: f.probe, simulatorIdleMs: 60000, maintenanceIntervalMs: 0,
    onStop: () => assert.fail('the Hub must stay up to manage the simulator'),
  });
  const previous = process.env.MOBILE_USE_HUB_PORT;
  process.env.MOBILE_USE_HUB_PORT = String(hub.port);
  const client = new HubClient('test');
  t.after(async () => {
    client.dispose();
    if (previous === undefined) delete process.env.MOBILE_USE_HUB_PORT;
    else process.env.MOBILE_USE_HUB_PORT = previous;
    await hub.close();
  });
  const status = async () => {
    const response = await fetch(hub.baseUrl + '/api/simulators', { headers: pageHeaders(hub.baseUrl) });
    return (await response.json() as any).devices[0].lifecycle;
  };
  const target = { platform: 'ios', deviceId: f.device.id } as const;
  await client.boot('ios', f.device.id, 30, { task: 'Check', agent: 'Example', project: '/demo/app' });
  assert.equal((await status()).source.project, 'app');
  await client.ensure({ preview: target });
  await client.withDevice(target, async () => {
    assert.equal((await client.release()).hubStopped, false);
    assert.equal((await status()).reason, 'agent');
  });
  assert.ok((await status()).shutdownAt > Date.now());
});

test('Android checks on-device recordings and tests after their host command exits', async () => {
  const f = fixture('android');
  for (const expected of ['recording', 'test', 'unknown', undefined]) {
    const probe = simulatorProbe(async (cmd, args) => {
      const ok = (stdout: string) => ({ stdout, stderr: '', exitCode: 0 });
      if (cmd === 'lsof') return ok('12');
      if (cmd === 'ps') return ok('12 1 Fri Dec 25 10:00:00 2026 /bin/qemu-system-aarch64');
      if (args.includes('ps')) return ok(expected === 'recording' ? 'screenrecord' : 'init');
      if (expected === 'unknown') return ok('Permission denied');
      return ok('ACTIVITY MANAGER RUNNING PROCESSES' + (expected === 'test' ? ' InstrumentationRecord{' : ''));
    });
    assert.equal((await probe([f.device])).get(f.key)?.busy, expected);
  }
});
