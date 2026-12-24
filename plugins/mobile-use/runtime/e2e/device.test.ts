// Drives a real simulator or emulator through the built MCP server, the way an agent does:
// boot, open Settings, read the screen, tap a row, and check that its page opened.
//
//   npm run build
//   E2E_PLATFORM=android node --test e2e/device.test.ts     (or ios)
//
// E2E_DEVICE picks a device by ID. Otherwise a booted one is used, or else the first in the list.
// The Preview Hub gets a port and a state directory of its own, so a preview you have open stays up.
import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

type Json = Record<string, any>;

// `row` is on the first screen of Settings. `inside` is only on the page that the row opens.
const APPS: Record<string, { id: string; row: string; inside: string }> = {
  android: { id: 'com.android.settings', row: 'Network & internet', inside: 'Airplane mode' },
  ios: { id: 'com.apple.Preferences', row: 'General', inside: 'About' },
};
const platform = process.env.E2E_PLATFORM ?? '';
const app = APPS[platform];
// The longest that a check waits for the screen. A CI machine can need over 30 seconds for one command.
const CHECK_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 2 * CHECK_TIMEOUT_MS;
const BOOT_TIMEOUT_MS = 300_000;

class Client {
  private readonly server: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, { resolve: (reply: Json) => void; reject: (error: Error) => void }>();
  private lastId = 0;

  constructor(stateDir: string) {
    const entry = fileURLToPath(new URL('../dist/mcp-server.js', import.meta.url));
    this.server = spawn(process.execPath, [entry], {
      env: { ...process.env, MOBILE_USE_STATE_DIR: stateDir, MOBILE_USE_HUB_PORT: '3987' },
    });
    this.server.stderr.pipe(process.stderr);
    createInterface({ input: this.server.stdout }).on('line', (line) => {
      const reply = JSON.parse(line) as Json;
      this.waiting.get(reply.id)?.resolve(reply);
      this.waiting.delete(reply.id);
    });
    this.server.on('exit', (code) => {
      for (const { reject } of this.waiting.values()) reject(new Error(`The MCP server ended with ${code}`));
      this.waiting.clear();
    });
  }

  async request(method: string, params: Json, timeoutMs = CALL_TIMEOUT_MS): Promise<Json> {
    const id = ++this.lastId;
    const reply = await new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} took over ${timeoutMs} ms`)), timeoutMs);
      const settle = <T>(done: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        done(value);
      };
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    assert.equal(reply.error, undefined, `${method}: ${JSON.stringify(reply.error)}`);
    return reply.result;
  }

  /** The tool's result as it is, including a refusal. */
  call(name: string, args: Json, timeoutMs?: number): Promise<Json> {
    return this.request('tools/call', { name, arguments: args }, timeoutMs);
  }

  /** The tool's data. Fails when the tool did. */
  async ok(name: string, args: Json, timeoutMs?: number): Promise<Json> {
    const result = await this.call(name, args, timeoutMs);
    assert.ok(!result.isError && result.structuredContent?.ok, `${name}: ${JSON.stringify(result.structuredContent)}`);
    return result.structuredContent;
  }

  async close(): Promise<void> {
    const ended = new Promise((resolve) => this.server.once('exit', resolve));
    this.server.stdin.end();
    this.server.kill();
    await ended;
  }
}

async function connect(t: TestContext): Promise<Client> {
  const stateDir = mkdtempSync(join(tmpdir(), 'mobile-use-e2e-'));
  const client = new Client(stateDir);
  t.after(async () => {
    await client.close();
    rmSync(stateDir, { recursive: true, force: true });
  });
  await client.request('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e', version: '1' },
  });
  return client;
}

async function boot(client: Client): Promise<string> {
  const { devices, warnings } = await client.ok('mobile_list_devices', { platform });
  const wanted = process.env.E2E_DEVICE;
  const device = wanted ? devices.find((d: Json) => d.id === wanted)
    : (devices.find((d: Json) => d.state === 'booted') ?? devices[0]);
  assert.ok(device, `No ${platform} device to test on: ${JSON.stringify({ wanted, devices, warnings })}`);
  const booted = await client.ok('mobile_boot', {
    platform, deviceId: device.id, waitReadySec: BOOT_TIMEOUT_MS / 1000,
  }, BOOT_TIMEOUT_MS + CALL_TIMEOUT_MS);
  assert.equal(booted.device.state, 'booted');
  return device.id;
}

test(`An agent can operate Settings on a real ${platform} device`, { timeout: 600_000 }, async (t) => {
  assert.ok(app, `Set E2E_PLATFORM to one of: ${Object.keys(APPS).join(', ')}`);
  const client = await connect(t);
  const device = { platform, deviceId: await boot(client) };
  const expectText = (text: string) =>
    client.ok('mobile_assert', { ...device, assertion: { type: 'text_present', text }, timeoutMs: CHECK_TIMEOUT_MS });

  await t.test('opens the app from a clean start', async () => {
    await client.call('mobile_app_action', { ...device, action: 'terminate', target: app.id });
    await client.ok('mobile_app_action', { ...device, action: 'launch', target: app.id });
    await client.ok('mobile_assert', {
      ...device, assertion: { type: 'app_running', packageOrBundleId: app.id }, timeoutMs: CHECK_TIMEOUT_MS,
    });
    await expectText(app.row);
  });

  await t.test('takes a screenshot that shows something', async () => {
    const shot = await client.ok('mobile_screenshot', device);
    assert.ok(shot.originalSize.width > 300 && shot.originalSize.height > 300, JSON.stringify(shot.originalSize));
    await client.ok('mobile_assert', { ...device, assertion: { type: 'screen_not_blank' }, timeoutMs: CHECK_TIMEOUT_MS });
  });

  await t.test('taps a row it found on the screen, and its page opens', async () => {
    const tree = await client.ok('mobile_ui_tree', device);
    assert.ok(tree.returnedNodes > 5, tree.lines?.join('\n'));
    const row = tree.nodes.find((node: Json) => JSON.stringify(node).includes(app.row));
    assert.ok(row?.ref, tree.lines.join('\n'));
    await client.ok('mobile_tap', { ...device, ref: row.ref });
    const again = await client.call('mobile_tap', { ...device, ref: row.ref });
    assert.ok(again.isError, 'After a tap, refs from before it must be refused');
    await expectText(app.inside);
  });

  await t.test('serves the live preview, and stops it with its last window', async () => {
    const { previewUrl } = await client.ok('mobile_ensure_preview', { ...device, currentWindowTabs: [] });
    assert.equal(new URL(previewUrl).hostname, '127.0.0.1');
    const page = await fetch(previewUrl);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);
    await client.ok('mobile_stop_preview', { all: true });
    const deadline = Date.now() + 20_000;
    while (await fetch(previewUrl).then(() => true, () => false)) {
      assert.ok(Date.now() < deadline, 'The preview must be gone after it is stopped');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  });
});
