import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { encodePacket, VIDEO_PACKET, VideoPacketParser, VideoStreamHub, type VideoViewer } from '../src/hub/video-hub.ts';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fakeHelper() {
  const stdout = new PassThrough();
  const commands: string[] = [];
  const stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write: (text: string) => commands.push(text) > 0,
  });
  let kills = 0;
  const proc = Object.assign(new EventEmitter(), {
    stdout, stdin, kill: () => { kills += 1; return true; },
  }) as unknown as ChildProcess;
  return { proc, stdout, commands, kills: () => kills };
}

function setup(options: { graceMs?: number; firstPacketMs?: number } = {}) {
  const helpers: ReturnType<typeof fakeHelper>[] = [];
  const sizes: Array<[string, number, number]> = [];
  const driver = {
    platform: 'ios',
    startVideoStream: async () => {
      const helper = fakeHelper();
      helpers.push(helper);
      return helper.proc;
    },
    observePreviewSize: (id: string, width: number, height: number) => sizes.push([id, width, height]),
  } as unknown as MobileDriver;
  return { hub: new VideoStreamHub(new DriverRegistry([driver]), options), helpers, sizes };
}

function fakeViewer() {
  const seen: number[] = [];
  const state = { backlog: 0, closed: '' };
  const viewer: VideoViewer = {
    write: (bytes) => { seen.push(bytes[4]!); },
    backlog: () => state.backlog,
    close: (reason) => { state.closed = reason; },
  };
  return { viewer, seen, state };
}

const { config, key, delta } = VIDEO_PACKET;
// 100 x 200, followed by an avcC record too short to rewrite.
const configPacket = encodePacket(config, Buffer.from([0, 100, 0, 200, 1, 2, 3]));
const packet = (type: number) => encodePacket(type, Buffer.from([1, 2, 3]));

test('Packets survive any split of the byte stream', () => {
  const bytes = Buffer.concat([configPacket, packet(key), packet(delta)]);
  for (const step of [1, 7, 16, bytes.length]) {
    const parser = new VideoPacketParser();
    const types: number[] = [];
    for (let at = 0; at < bytes.length; at += step) {
      types.push(...parser.push(bytes.subarray(at, at + step)).map(({ type }) => type));
    }
    assert.deepEqual(types, [config, key, delta], `split every ${step} bytes`);
  }
});

test('A corrupt packet length is rejected', () => {
  assert.throws(() => new VideoPacketParser().push(Buffer.alloc(32, 0xff)), /Corrupt/);
  assert.throws(() => new VideoPacketParser().push(Buffer.alloc(32)), /Corrupt/);
});

test('Viewers of one device share a helper, and a late one starts at a keyframe', async (t) => {
  const { hub, helpers, sizes } = setup();
  t.after(() => hub.close());
  const first = fakeViewer();
  await hub.attach('ios', 'SIM-1', first.viewer);
  helpers[0]!.stdout.write(Buffer.concat([configPacket, packet(key), packet(delta)]));
  await pause(5);
  assert.deepEqual(first.seen, [config, key, delta]);
  assert.deepEqual(sizes, [['SIM-1', 100, 200]]);

  const late = fakeViewer();
  await hub.attach('ios', 'SIM-1', late.viewer);
  assert.deepEqual(late.seen, [config], 'the known format arrives at once');
  assert.deepEqual(helpers[0]!.commands, ['k'], 'a keyframe is requested for it');
  helpers[0]!.stdout.write(Buffer.concat([packet(delta), packet(key), packet(delta)]));
  await pause(5);
  assert.deepEqual(late.seen, [config, key, delta]);
  assert.equal(helpers.length, 1);
  assert.deepEqual(hub.getActiveStreamKeys(), ['ios:SIM-1']);
});

test('A viewer that falls behind skips ahead instead of playing late video', async (t) => {
  const { hub, helpers } = setup();
  t.after(() => hub.close());
  const { viewer, seen, state } = fakeViewer();
  const attached = await hub.attach('ios', 'SIM-1', viewer);
  helpers[0]!.stdout.write(Buffer.concat([configPacket, packet(key)]));
  await pause(5);
  state.backlog = 10 * 1024 * 1024;
  helpers[0]!.stdout.write(Buffer.concat([packet(delta), packet(delta)]));
  await pause(5);
  assert.deepEqual(seen, [config, key]);
  assert.equal(hub.getDiagnostics().droppedForSlowViewer, 1);
  // Another viewer can ask for key frames at any time. A stalled one must not collect them.
  helpers[0]!.stdout.write(packet(key));
  await pause(5);
  assert.deepEqual(seen, [config, key]);
  state.backlog = 0;
  attached!.resume();
  assert.deepEqual(helpers[0]!.commands, ['k']);
});

test('Stopping a device also stops a helper that is still starting', async (t) => {
  const { hub, helpers } = setup();
  t.after(() => hub.close());
  hub.warm('ios', 'SIM-1');
  assert.equal(hub.stopDevice('ios', 'SIM-1'), true);
  await pause(5);
  assert.equal(helpers[0]!.kills(), 1);
  assert.equal(hub.getDiagnostics().sessions, 0);
  assert.equal(hub.stopDevice('ios', 'SIM-1'), false);
});

test('A helper that sends nothing is replaced for the next viewer', async (t) => {
  const { hub, helpers } = setup({ firstPacketMs: 20 });
  t.after(() => hub.close());
  const { viewer, state } = fakeViewer();
  await hub.attach('ios', 'SIM-1', viewer);
  await pause(40);
  assert.match(state.closed, /sent nothing/);
  assert.equal(helpers[0]!.kills(), 1);

  const next = fakeViewer();
  await hub.attach('ios', 'SIM-1', next.viewer);
  helpers[1]!.stdout.write(configPacket);
  await pause(40);
  assert.deepEqual(next.seen, [config]);
  assert.equal(next.state.closed, '', 'a working helper stays, even when the screen is still');
});

test('The helper outlives a short gap between viewers, then stops', async (t) => {
  const { hub, helpers } = setup({ graceMs: 40 });
  t.after(() => hub.close());
  const attached = await hub.attach('ios', 'SIM-1', fakeViewer().viewer);
  attached!.detach();
  await pause(10);
  const again = await hub.attach('ios', 'SIM-1', fakeViewer().viewer);
  await pause(50);
  assert.equal(helpers.length, 1);
  assert.equal(helpers[0]!.kills(), 0);
  again!.detach();
  await pause(60);
  assert.equal(helpers[0]!.kills(), 1);
  assert.equal(hub.getDiagnostics().sessions, 0);
});

test('Corrupt output closes the viewers', async (t) => {
  const { hub, helpers } = setup();
  t.after(() => hub.close());
  const { viewer, state } = fakeViewer();
  await hub.attach('ios', 'SIM-1', viewer);
  helpers[0]!.stdout.write(Buffer.alloc(32, 0xff));
  await pause(5);
  assert.match(state.closed, /Corrupt/);
});
