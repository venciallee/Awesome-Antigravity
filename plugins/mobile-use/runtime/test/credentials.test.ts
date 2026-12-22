import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubCredentials, type KeyStore } from '../src/skydive/credentials.ts';
import { getLocalConfigFilePath, writeLocalConfig } from '../src/config/state.ts';

test('legacy migration cannot rebind a key and independent credentials survive a restart', async t => {
  const previous = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-vault-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const items = new Map<string, string>();
  let locked = true;
  const store: KeyStore = {
    has: async id => items.has(id),
    get: async id => items.get(id),
    async set(id, value) {
      if (locked) throw Error('locked');
      items.set(id, value);
    },
    async remove(id) { items.delete(id); },
  };
  const keys = new HubCredentials(store);
  const google = { provider: 'gemini-live' as const, baseUrl: '' };
  const deep = { provider: 'openai-compatible' as const, baseUrl: 'https://api.deepseek.com/v1' };
  const router = { provider: 'openrouter' as const };
  const file = getLocalConfigFilePath();
  const old = JSON.stringify({ skydive: { ...google, apiKey: 'fixture-google' } });
  writeFileSync(file, old, { mode: 0o600 });
  await assert.rejects(keys.save({ ...deep, apiKey: 'fixture-tmp', persistence: 'session' }), /locked/);
  assert.throws(() => writeLocalConfig({ executionMode: 'auto' }), /migration/);
  assert.equal(readFileSync(file, 'utf8'), old);
  locked = false;
  items.set('vendor:google', 'another');
  await assert.rejects(keys.status(), /conflicts/);
  assert.equal(items.get('vendor:google'), 'another');
  items.clear();
  await keys.save({ ...deep, apiKey: 'fixture-deep' });
  await keys.save({ ...router, apiKey: 'fixture-router' });
  assert.equal((await keys.resolve(google)).apiKey, 'fixture-google');
  assert.equal((await keys.resolve({ ...deep, baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' })).apiKey, 'fixture-google');
  assert.equal((await keys.resolve({ ...deep, baseUrl: 'https://example.com/v1' })).apiKey, undefined);
  await keys.save({ ...deep, apiKey: 'fixture-tmp', persistence: 'session' });
  assert.equal((await keys.resolve(deep)).apiKey, 'fixture-tmp');
  const next = new HubCredentials(store);
  assert.equal((await next.resolve(deep)).apiKey, 'fixture-deep');
  await assert.rejects(next.save({ ...deep, clearApiKey: true, expectedScope: 'vendor:google' }));
  assert.equal((await next.resolve(deep)).apiKey, 'fixture-deep');
  await next.save({ ...google, clearApiKey: true });
  assert.equal((await next.resolve(google)).apiKey, undefined);
  assert.equal((await next.resolve(router)).apiKey, 'fixture-router');
  assert.ok(!readFileSync(file, 'utf8').includes('fixture-'));
  await assert.rejects(keys.resolve({ ...google, baseUrl: 'wss://example.com' }));
  await assert.rejects(keys.resolve({ ...deep, baseUrl: 'https://example.com/?key=fixture' }));
});
