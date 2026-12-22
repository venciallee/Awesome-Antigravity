import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { IosIdbBridge } from '../src/drivers/ios-bridge.ts';
import { IosDriver } from '../src/drivers/ios.ts';

// Real bridge script and driver, with a fake idb package, idb CLI and companion that only log.
const root = mkdtempSync(join(tmpdir(), 'mobile-use-bridge-'));
const logPath = join(root, 'device.log');
const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
const companionPids: number[] = [];

function write(path: string, content: string, mode = 0o644): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, mode);
}

write('py/idb/__init__.py', '');
write('py/idb/common/__init__.py', '');
write('py/idb/common/types.py', `
import enum
class TCPAddress:
    def __init__(self, host, port): self.host, self.port = host, port
class HIDButtonType(enum.Enum):
    HOME = 1
    LOCK = 2
class IdbException(Exception): pass
class IdbConnectionException(Exception): pass
`);
write('py/idb/grpc/__init__.py', '');
write('py/idb/grpc/client.py', `
import asyncio, os
from idb.common.types import IdbConnectionException, IdbException
class StreamTerminatedError(Exception): pass
def log(line):
    with open(os.environ["FAKE_DEVICE_LOG"], "a") as f: f.write(line + "\\n")
class Size: width_points = 400; height_points = 800
class Description: screen_dimensions = Size()
class FakeClient:
    async def __aenter__(self): return self
    async def __aexit__(self, *_): pass
    async def describe(self): return Description()
    async def tap(self, x, y, duration=None):
        if x == 1:
            try: raise ConnectionRefusedError(61, "refused")
            except OSError as e: raise IdbConnectionException(e.strerror)
        log(f"bridge tap {x}")
        if x == 2:
            try: raise StreamTerminatedError("lost")
            except StreamTerminatedError as e: raise IdbException(e.args) from e
        if x == 3: await asyncio.sleep(20)
        if x == 4: os._exit(1)
        await asyncio.sleep(duration or 0)
    async def swipe(self, p_start, p_end, duration=None):
        log(f"bridge swipe {duration}")
        await asyncio.sleep(duration or 0)
class Client:
    @staticmethod
    def build(address, logger): return FakeClient()
`);
write('bin/idb', `#!${python}
import os, sys
with open(os.environ["FAKE_DEVICE_LOG"], "a") as f: f.write("cli " + " ".join(sys.argv[1:]) + "\\n")
`, 0o755);
write('bin/idb_companion', `#!/bin/sh
echo "companion $2 $$" >> "$FAKE_DEVICE_LOG"
echo grpc_port
exec sleep 20
`, 0o755);

Object.assign(process.env, {
  HOME: join(root, 'home'),
  MOBILE_USE_DTUHID: '0',
  MOBILE_USE_STATE_DIR: join(root, 'state'),
  FAKE_DEVICE_LOG: logPath,
  PYTHONPATH: join(root, 'py'),
  PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
});

function lines(pattern: RegExp): string[] {
  const all = existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean) : [];
  return all.filter((line) => pattern.test(line));
}

async function connected(deviceId: string, bridge = new IosIdbBridge({ disabled: false })): Promise<IosIdbBridge> {
  for (let i = 0; i < 5; i++) {
    if ((await bridge.sendQuery(deviceId, { op: 'describe' })).ok) return bridge;
    // On a busy machine a bridge can miss its start-up time, and then stays unusable. Its process would also
    // keep this test file open for good.
    bridge.dispose();
  }
  throw new Error(`Fake bridge did not start: ${bridge.lastBridgeError}`);
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

after(() => {
  for (const line of lines(/^companion /)) companionPids.push(Number(line.split(' ')[2]));
  for (const pid of companionPids) if (isAlive(pid)) process.kill(pid, 'SIGTERM');
  rmSync(root, { recursive: true, force: true });
});

test('a gesture longer than the bridge timeout reaches the device once', async () => {
  const driver = new IosDriver();
  try {
    // Without a running bridge, the driver would use the CLI.
    await connected('LONG', (driver as unknown as { idbBridge: IosIdbBridge }).idbBridge);
    await driver.getScreenSize('LONG');
    await driver.swipe('LONG', { from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.2 }, durationMs: 4600 });
    assert.deepEqual(lines(/swipe/), ['bridge swipe 4.6']);
  } finally {
    driver.dispose();
  }
});

test('input with an unknown outcome is reported and never repeated through the CLI', async () => {
  const bridge = await connected('LOST');
  try {
    const timedOut = await bridge.sendQuery('LOST', { op: 'tap', x: 3, y: 0 }, 300);
    assert.deepEqual(timedOut, { ok: false, uncertain: true });
    // A stuck bridge is replaced, so the next input still works.
    assert.equal((await connectedQuery(bridge, 'LOST', 9)).ok, true);
    assert.deepEqual(await bridge.sendQuery('LOST', { op: 'tap', x: 2, y: 0 }), { ok: false, uncertain: true });
    assert.deepEqual(await bridge.sendQuery('LOST', { op: 'tap', x: 4, y: 0 }), { ok: false, uncertain: true });
  } finally {
    bridge.dispose();
  }

  const driver = new IosDriver();
  try {
    Object.assign(driver, { sendBridgeQuery: async (_: string, payload: { op: string }) => (
      payload.op === 'describe' ? { ok: true, data: { width: 400, height: 800 } } : { ok: false, uncertain: true }
    ) });
    const point = { x: 0.5, y: 0.5 };
    await assert.rejects(driver.tapPoint('LOST', point), /not repeated/);
    await assert.rejects(driver.swipe('LOST', { from: point, to: point }), /not repeated/);
    await assert.rejects(driver.typeText('LOST', 'hello'), /not repeated/);
    await assert.rejects(driver.pressKey('LOST', 'enter'), /not repeated/);
    await assert.rejects(driver.sendTouch('LOST', 'down', point), /not repeated/);
    assert.deepEqual(lines(/^cli .*LOST/), []);
  } finally {
    driver.dispose();
  }
});

async function connectedQuery(bridge: IosIdbBridge, deviceId: string, x: number) {
  for (let i = 0; i < 20; i++) {
    const result = await bridge.sendQuery(deviceId, { op: 'tap', x, y: 0 });
    if (result.ok || result.uncertain) return result;
  }
  return { ok: false };
}

test('input that never left the bridge still falls back to the CLI', async () => {
  const bridge = await connected('UNSENT');
  try {
    assert.deepEqual(await bridge.sendQuery('UNSENT', { op: 'tap', x: 1, y: 0 }), { ok: false });
    assert.deepEqual(await bridge.sendQuery('UNSENT', { op: 'nonsense' }), { ok: false });
  } finally {
    bridge.dispose();
  }

  const driver = new IosDriver();
  try {
    Object.assign(driver, { sendBridgeQuery: async () => ({ ok: false }) });
    await driver.tapPoint('UNSENT', { x: 0.5, y: 0.5 });
    assert.equal(lines(/^cli ui tap .*UNSENT/).length, 1);
  } finally {
    driver.dispose();
  }
});

test('queued input does not time out while an earlier gesture is still running', async () => {
  const bridge = await connected('QUEUE');
  try {
    // The second timeout is shorter than the first gesture, and long enough for a busy machine.
    const slow = bridge.sendQuery('QUEUE', { op: 'tap', x: 70, y: 0, duration: 2 }, 8000);
    const next = bridge.sendQuery('QUEUE', { op: 'tap', x: 71, y: 0 }, 1500);
    assert.deepEqual((await Promise.all([slow, next])).map((r) => r.ok), [true, true]);
    assert.deepEqual(lines(/tap 7\d/), ['bridge tap 70', 'bridge tap 71']);
  } finally {
    bridge.dispose();
  }
});

test('concurrent first use starts one companion and one bridge, and dispose stops them', async () => {
  const listeners = process.listenerCount('exit');
  const bridge = new IosIdbBridge({ disabled: false });
  const ports = await Promise.all([bridge.ensureCompanionPort('RACE'), bridge.ensureCompanionPort('RACE')]);
  const entries = await Promise.all([bridge.ensureBridge('RACE'), bridge.ensureBridge('RACE')]);
  assert.equal(ports[0], ports[1]);
  assert.equal(entries[0], entries[1]);
  const started = lines(/^companion RACE/);
  assert.equal(started.length, 1);
  const pid = Number(started[0]!.split(' ')[2]);
  bridge.dispose();
  const stopped = () => !isAlive(pid) && process.listenerCount('exit') <= listeners;
  for (let i = 0; i < 60 && !stopped(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(isAlive(pid), false);
  assert.ok(process.listenerCount('exit') <= listeners, 'exit listeners must not pile up');
});
