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

write('py/idb/__init__.py', `
import os, time
while os.environ.get("FAKE_IMPORT_HANG"): time.sleep(0.05)
`);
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
import asyncio, os, time
from idb.common.types import IdbConnectionException, IdbException
class StreamTerminatedError(Exception): pass
def log(line):
    with open(os.environ["FAKE_DEVICE_LOG"], "a") as f: f.write(line + "\\n")
def companion_is(port, state):
    try:
        with open(os.environ["FAKE_DEVICE_LOG"] + f".{port}") as f: return f.read() == state
    except FileNotFoundError: return False
class Size: width_points = 400; height_points = 800
class Description: screen_dimensions = Size()
class FakeClient:
    def __init__(self, port): self.port = port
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
    async def stream_video(self, fps):
        while True:
            if not companion_is(self.port, "silent"): yield b"frame"
            await asyncio.sleep(1 / fps)
class Client:
    @staticmethod
    def build(address, logger):
        gate = os.environ.get("FAKE_START_GATE")
        while gate and not os.path.exists(gate): time.sleep(0.05)
        if companion_is(address.port, "refuses"): raise IdbException("refused")
        while companion_is(address.port, "silent") or companion_is(address.port, "streams only"): time.sleep(0.05)
        return FakeClient(address.port)
`);
write('bin/idb', `#!${python}
import os, sys
with open(os.environ["FAKE_DEVICE_LOG"], "a") as f: f.write("cli " + " ".join(sys.argv[1:]) + "\\n")
`, 0o755);
write('bin/idb_companion', `#!/bin/sh
echo "companion $2 $$" >> "$FAKE_DEVICE_LOG"
case "$2" in DEAF*) trap '' TERM ;; esac
[ "$2" = SILENT ] || echo grpc_port
exec sleep 60 # Longer than until() waits, so a companion never seems replaced because it ended.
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

async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await done()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out: ${what}`);
}

/** On a busy machine the first calls can come before the bridge is ready. */
async function connected(deviceId: string, bridge = new IosIdbBridge({ disabled: false })): Promise<IosIdbBridge> {
  try {
    await until(async () => (await bridge.sendQuery(deviceId, { op: 'describe' })).ok, 'fake bridge start');
    return bridge;
  } catch (error) {
    bridge.dispose(); // A running bridge would keep this test file open.
    throw error;
  }
}

/** Fake bridges started inside `work` are not ready until it calls `open`. */
async function withStartGate(work: (open: () => void) => Promise<void>): Promise<void> {
  const gate = join(root, 'start-gate');
  process.env.FAKE_START_GATE = gate;
  try {
    await work(() => writeFileSync(gate, ''));
  } finally {
    delete process.env.FAKE_START_GATE;
    rmSync(gate, { force: true });
  }
}

/** Without a state, the fake companion answers everything. */
function setCompanion(port: number, state: 'silent' | 'streams only' | 'refuses' | ''): void {
  writeFileSync(`${logPath}.${port}`, state);
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

after(() => {
  for (const line of lines(/^companion /)) companionPids.push(Number(line.split(' ')[2]));
  for (const pid of companionPids) if (isAlive(pid)) process.kill(pid, 'SIGKILL');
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
    await connected('LOST', bridge);
    assert.equal((await bridge.sendQuery('LOST', { op: 'tap', x: 9, y: 0 })).ok, true);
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
  await until(() => !isAlive(pid), 'companion stop');
  await until(() => process.listenerCount('exit') <= listeners, 'exit listeners must not pile up');
});

test('a bridge that starts too slowly is used once it is ready, and input runs once', async () => {
  const driver = new IosDriver();
  const { idbBridge } = driver as unknown as { idbBridge: IosIdbBridge };
  const tap = (x: number) => driver.tapPoint('SLOW', { x, y: 0.5 });
  try {
    await withStartGate(async (open) => {
      await tap(0.1);
      const { proc } = idbBridge.bridges.get('SLOW')!;
      assert.equal(lines(/^cli ui tap .*SLOW/).length, 1, 'input goes through the CLI until the bridge is ready');

      open();
      await connected('SLOW', idbBridge);
      assert.equal(idbBridge.bridges.get('SLOW')?.proc, proc, 'the late bridge is used, not a second one');
      await tap(0.2);
    });
    assert.equal(lines(/^cli ui tap .*SLOW/).length, 1);
    assert.deepEqual(lines(/^bridge tap (39|40|80)$/), ['bridge tap 80']);
  } finally {
    driver.dispose();
  }
});

test('a bridge that never gets ready is stopped, and the next call starts another one', async () => {
  const bridge = new IosIdbBridge({ disabled: false, startLimitMs: 500 });
  try {
    await withStartGate(async () => {
      const first = bridge.ensureBridge('STUCK');
      await until(() => bridge.bridges.has('STUCK'), 'first bridge');
      const { proc } = bridge.bridges.get('STUCK')!;
      assert.equal(await first, null);
      await until(() => !isAlive(proc.pid!), 'stuck bridge stop');

      const second = bridge.ensureBridge('STUCK');
      await until(() => bridge.bridges.has('STUCK'), 'second bridge');
      const replacement = bridge.bridges.get('STUCK')!.proc;
      assert.notEqual(replacement.pid, proc.pid);
      bridge.dispose();
      assert.equal(await second, null);
      await until(() => !isAlive(replacement.pid!), 'replacement stop');
    });
  } finally {
    bridge.dispose();
  }
});

test('a companion that never reports its start is still used', async () => {
  const bridge = new IosIdbBridge({ disabled: false });
  try {
    const port = await bridge.ensureCompanionPort('SILENT');
    assert.ok(port);
    assert.equal(await bridge.ensureCompanionPort('SILENT'), port);
    await connected('SILENT', bridge);
  } finally {
    bridge.dispose();
  }
});

const stops: Record<string, (bridge: IosIdbBridge, deviceId: string) => void> = {
  stopDevice: (bridge, deviceId) => bridge.stopDevice(deviceId),
  dispose: (bridge) => bridge.dispose(),
  reapIdle: (bridge, deviceId) => assert.deepEqual(bridge.reapIdle(0).reapedDevices, [deviceId]),
};

for (const [name, stop] of Object.entries(stops)) {
  test(`${name} during a start leaves no process behind, and a new call still works`, async () => {
    const bridge = new IosIdbBridge({ disabled: false });
    const nothingRuns = () => assert.deepEqual([bridge.companions.size, bridge.bridges.size], [0, 0]);
    try {
      // The companion is not running yet.
      const cold = `COLD-${name}`;
      const starts = [bridge.ensureCompanionPort(cold), bridge.ensureBridge(cold), bridge.startMjpegStream(cold)];
      stop(bridge, cold);
      assert.deepEqual((await Promise.all<unknown>(starts)).map((result) => result === null), [true, true, true]);
      nothingRuns();
      assert.deepEqual(lines(new RegExp(`^companion ${cold} `)), []);

      // The companion is running, and its bridge or stream is not.
      const warm = `WARM-${name}`;
      for (const start of [() => bridge.ensureBridge(warm), () => bridge.startMjpegStream(warm)]) {
        assert.ok(await bridge.ensureCompanionPort(warm));
        const started = start();
        stop(bridge, warm);
        assert.ok((await started) === null);
        nothingRuns();
      }

      // A new call does not wait for the stopped start, and that start does not disturb the new one.
      const again = `AGAIN-${name}`;
      const stopped = bridge.ensureBridge(again);
      stop(bridge, again);
      const first = bridge.ensureBridge(again);
      assert.ok((await stopped) === null);
      const second = bridge.ensureBridge(again);
      assert.ok((await first) === (await second));
      await connected(again, bridge);
      const companions = () => lines(new RegExp(`^companion ${again} `)).length;
      await until(() => companions() > 0, 'companion log');
      assert.equal(companions(), 1);

      // The bridge waits for a companion that is stuck and ignores SIGTERM.
      const deaf = `DEAF-${name}`;
      setCompanion((await bridge.ensureCompanionPort(deaf))!, 'silent');
      const { proc } = bridge.companions.get(deaf)!;
      const waiting = bridge.ensureBridge(deaf);
      await until(() => bridge.hasBridge(deaf), 'waiting bridge');
      if (name === 'reapIdle') bridge.stopDevice(again);
      stop(bridge, deaf);
      assert.ok((await waiting) === null);
      await until(() => !isAlive(proc.pid!), 'stuck companion stop');
    } finally {
      bridge.dispose();
    }
  });
}

test('a companion that never answers is replaced, even if it ignores SIGTERM', async () => {
  const bridge = new IosIdbBridge({ disabled: false, startLimitMs: 2000 });
  try {
    const port = await bridge.ensureCompanionPort('DEAF');
    setCompanion(port!, 'silent');
    const { proc } = bridge.companions.get('DEAF')!;
    await until(async () => {
      await bridge.ensureBridge('DEAF');
      return !isAlive(proc.pid!);
    }, 'stuck companion stop');
    await connected('DEAF', bridge);
    assert.notEqual(await bridge.ensureCompanionPort('DEAF'), port);
  } finally {
    bridge.dispose();
    // The replacement ignores SIGTERM too, and would keep this test file open.
    for (const line of lines(/^companion DEAF /)) {
      const pid = Number(line.split(' ')[2]);
      if (isAlive(pid)) process.kill(pid, 'SIGKILL');
    }
  }
});

test('a companion that keeps refusing connections is replaced, but not one that starts slowly', async () => {
  const patient = new IosIdbBridge({ disabled: false });
  const bridge = new IosIdbBridge({ disabled: false, startLimitMs: 2000 });
  try {
    const slowPort = await patient.ensureCompanionPort('LISTENS-LATE');
    setCompanion(slowPort!, 'refuses');
    assert.equal(await patient.ensureBridge('LISTENS-LATE'), null);
    setCompanion(slowPort!, '');
    await connected('LISTENS-LATE', patient);
    assert.equal(await patient.ensureCompanionPort('LISTENS-LATE'), slowPort);

    const port = await bridge.ensureCompanionPort('REFUSES');
    setCompanion(port!, 'refuses');
    await connected('REFUSES', bridge);
    assert.notEqual(await bridge.ensureCompanionPort('REFUSES'), port);
  } finally {
    patient.dispose();
    bridge.dispose();
  }
});

test('a companion that serves a working stream is replaced only after the stream stops working', async () => {
  const bridge = new IosIdbBridge({ disabled: false, startLimitMs: 2000 });
  let stream: Awaited<ReturnType<IosIdbBridge['startMjpegStream']>> = null;
  try {
    stream = await bridge.startMjpegStream('STREAM');
    let frames = 0;
    stream!.stdout!.on('data', () => { frames += 1; });
    await until(() => frames > 0, 'first frame');
    await connected('STREAM', bridge);
    const companion = bridge.companions.get('STREAM')!;

    /** The bridge ends, and its replacement gets no answer until the start limit. */
    const loseBridge = async () => {
      const { proc } = bridge.bridges.get('STREAM')!;
      proc.kill('SIGTERM');
      await until(() => !isAlive(proc.pid!), 'bridge stop');
      const start = bridge.ensureBridge('STREAM');
      await until(() => bridge.bridges.has('STREAM'), 'next bridge');
      const next = bridge.bridges.get('STREAM')!.proc;
      assert.equal(await start, null);
      await until(() => !isAlive(next.pid!), 'next bridge stop');
    };

    setCompanion(companion.port, 'streams only');
    await loseBridge();
    assert.equal(bridge.companions.get('STREAM'), companion);
    assert.ok(isAlive(companion.proc.pid!));
    const before = frames;
    await until(() => frames > before, 'frames after the bridge was stopped');

    setCompanion(companion.port, 'silent');
    await connected('STREAM', bridge);
    assert.notEqual(bridge.companions.get('STREAM'), companion);
    await until(() => !isAlive(companion.proc.pid!), 'silent companion stop');
  } finally {
    stream?.kill('SIGTERM');
    bridge.dispose();
  }
});

test('a bridge that is stuck before it connects does not cost the companion', async () => {
  const bridge = new IosIdbBridge({ disabled: false, startLimitMs: 500 });
  process.env.FAKE_IMPORT_HANG = '1';
  try {
    const port = await bridge.ensureCompanionPort('IMPORT');
    assert.equal(await bridge.ensureBridge('IMPORT'), null);
    await until(() => !bridge.hasBridge('IMPORT'), 'stuck bridge stop');
    assert.equal(await bridge.ensureCompanionPort('IMPORT'), port);
  } finally {
    delete process.env.FAKE_IMPORT_HANG;
    bridge.dispose();
  }
});
