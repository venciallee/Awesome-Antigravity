import assert from 'node:assert/strict';
import test from 'node:test';
import type { KeyEvent } from '../src/drivers/types.ts';
import { InputQueue } from '../src/hub/input-queue.ts';
import { KeyHolds } from '../src/hub/key-holds.ts';

const down = (usage: number): KeyEvent => ({ usage, down: true });
const up = (usage: number): KeyEvent => ({ usage, down: false });

/** `result` says what the device answers to a request, given its number from 1. */
function keyboard(result: (request: number) => boolean = () => true) {
  const queue = new InputQueue();
  const holds = new KeyHolds(queue);
  const log: string[] = [];
  const press = (events: KeyEvent[], keyboardId = 'mine', signal?: AbortSignal) =>
    holds.handle({ deviceId: 'phone', keyboardId, events }, async (sent) => {
      log.push(sent.map((event) => `${event.down ? '+' : '-'}${event.usage}`).join(' '));
      return result(log.length);
    }, signal);
  return { queue, holds, log, press };
}

test('a press that is reported again reaches the device once', async () => {
  const { queue, log, press } = keyboard();
  assert.equal(await press([down(4)]), true);
  assert.equal(await press([down(4)]), true);
  assert.equal(await press([down(4), down(5), up(4)]), true);
  assert.equal(queue.busy, true, 'one key is still down');
  assert.equal(await press([up(5)]), true);
  assert.deepEqual(log, ['+4', '+5 -4', '-5']);
  assert.equal(queue.busy, false);
});

test('keys go up when their page falls silent, but not while it reports them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { queue, log, press } = keyboard();
  await press([down(225), down(4)]);
  for (let report = 0; report < 4; report++) {
    t.mock.timers.tick(2000);
    await press([down(225), down(4)]);
  }
  const waiting = queue.run('phone', async () => { log.push('other input'); });
  t.mock.timers.tick(2999);
  assert.deepEqual(log, ['+225 +4']);
  t.mock.timers.tick(1);
  await waiting;
  assert.deepEqual(log, ['+225 +4', '-225 -4', 'other input']);
});

test('a device without live keys gives up its turn and gets nothing more', async () => {
  const { queue, log, press } = keyboard(() => false);
  assert.equal(await press([down(4)]), false);
  assert.deepEqual([log, queue.busy], [['+4'], false]);
});

test('an interrupted request lifts every key that may be down', async () => {
  const { queue, log, press } = keyboard((request) => {
    if (request === 2) throw new Error('interrupted');
    return true;
  });
  await press([down(225)]);
  await assert.rejects(press([down(4), up(4), down(5)]), /interrupted/);
  assert.deepEqual(log, ['+225', '+4 -4 +5', '-225 -4 -5']);
  assert.equal(queue.busy, false);
});

test('a release never waits, and a press that is dropped while it waits still sends its releases', async () => {
  const { queue, log, press } = keyboard();
  const release = await queue.acquire('phone');
  assert.equal(await press([up(4)]), true);
  const page = new AbortController();
  const waiting = press([down(5), up(4)], 'mine', page.signal);
  page.abort(new Error('closed'));
  await assert.rejects(waiting, /closed/);
  assert.deepEqual(log, ['-4', '-4']);
  release();
  assert.equal(queue.busy, false);
});

test('a late release from another keyboard leaves the keys of this one down', async () => {
  const { queue, log, press } = keyboard();
  await press([down(225)]);
  assert.equal(await press([up(225), up(4)], 'other page'), true);
  assert.equal(await press([up(225)], 'other page'), true);
  assert.deepEqual(log, ['+225', '-4']);
  assert.equal(queue.busy, true);
});

test('a key that goes down while another request is out keeps the turn', async () => {
  const { queue, log, press } = keyboard();
  await press([down(225)]);
  await Promise.all([press([up(225)]), press([down(5)])]);
  assert.equal(queue.busy, true, 'key 5 is still down');
  await press([up(5)]);
  assert.deepEqual([log, queue.busy], [['+225', '-225', '+5', '-5'], false]);
});
