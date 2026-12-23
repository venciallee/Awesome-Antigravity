import assert from 'node:assert/strict';
import test from 'node:test';
import { InputQueue } from '../src/hub/input-queue.ts';

const settle = () => new Promise((done) => setImmediate(done));

/** Work that runs until the test finishes it. */
function job(log: string[], name: string) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  return { finish, work: async () => { log.push(`${name} start`); await done; log.push(`${name} end`); return name; } };
}

test('work for one device runs one at a time in arrival order', async () => {
  const queue = new InputQueue();
  const log: string[] = [];
  const jobs = ['a', 'b', 'c'].map((name) => job(log, name));
  const results = jobs.map(({ work }) => queue.run('phone', work));
  await settle();
  assert.deepEqual(log, ['a start']);
  for (const { finish } of jobs) { finish(); await settle(); }
  assert.deepEqual(await Promise.all(results), ['a', 'b', 'c']);
  assert.deepEqual(log, ['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
  assert.equal(queue.busy, false);
});

test('different devices do not wait for each other', async () => {
  const queue = new InputQueue();
  const log: string[] = [];
  const [phone, watch] = [job(log, 'phone'), job(log, 'watch')];
  const results = [queue.run('phone', phone.work), queue.run('watch', watch.work)];
  await settle();
  assert.deepEqual(log, ['phone start', 'watch start']);
  phone.finish();
  watch.finish();
  await Promise.all(results);
});

test('failed work gives the turn to the next item', async () => {
  const queue = new InputQueue();
  const failed = queue.run('phone', async () => { throw new Error('tap failed'); });
  const next = queue.run('phone', async () => 'ran');
  await assert.rejects(failed, /tap failed/);
  assert.equal(await next, 'ran');
});

test('an aborted item is dropped while it waits, and never runs', async () => {
  const queue = new InputQueue();
  const log: string[] = [];
  const first = job(log, 'first');
  const running = queue.run('phone', first.work);
  const closed = new AbortController();
  const dropped = queue.run('phone', job(log, 'dropped').work, closed.signal);
  const last = queue.run('phone', async () => 'last');
  closed.abort(new Error('window closed'));
  await assert.rejects(dropped, /window closed/);
  first.finish();
  assert.equal(await running, 'first');
  assert.equal(await last, 'last');
  assert.deepEqual(log, ['first start', 'first end']);
});

test('an item that waits too long fails as busy without running', async () => {
  const queue = new InputQueue({ maxWaitMs: 20 });
  const release = await queue.acquire('phone');
  let ran = false;
  await assert.rejects(queue.run('phone', async () => { ran = true; }), { code: 'DEVICE_BUSY' });
  release();
  await settle();
  assert.equal(ran, false);
  assert.equal(queue.busy, false);
});

test('draining waits for running work, holds new work back and then turns it away', async () => {
  const queue = new InputQueue();
  const release = await queue.acquire('phone');
  const waiting = queue.run('phone', async () => 'never');
  const drained = queue.drain(1000);
  const fresh = queue.run('watch', async () => 'never');
  release();
  assert.equal(await drained, true);
  queue.close();
  for (const item of [waiting, fresh, queue.run('phone', async () => 'never')]) {
    await assert.rejects(item, { code: 'HUB_REPLACED' });
  }
});

test('draining that takes too long gives up and work continues', async () => {
  const queue = new InputQueue();
  const release = await queue.acquire('phone');
  const waiting = queue.run('phone', async () => 'phone ran');
  const draining = queue.drain(20);
  const other = queue.run('watch', async () => 'watch ran');
  assert.equal(await draining, false);
  assert.equal(await other, 'watch ran');
  release();
  release();
  assert.equal(await waiting, 'phone ran');
});
