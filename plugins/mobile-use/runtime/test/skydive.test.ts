import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLocalConfig, writeLocalConfig } from '../src/config/state.ts';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver } from '../src/drivers/types.ts';
import { SkyDiveEngine } from '../src/skydive/engine.ts';
import { computeSampledDiff } from '../src/skydive/frame-buffer.ts';
import {
  buildGeminiLiveSetupMessage,
  parseSkyDiveCommands,
} from '../src/skydive/providers.ts';
import {
  formatSkyDiveGoalWithPlan,
  maskApiKey,
  sanitizeSkyDiveConfig,
  toPublicSkyDiveConfig,
} from '../src/skydive/types.ts';

function createMockDriver(calls: string[]): MobileDriver {
  let shotSeq = 0;
  return {
    platform: 'ios',
    async listDevices() {
      return [];
    },
    async takeScreenshot(_deviceId, outputPath) {
      shotSeq += 1;
      const buf = Buffer.alloc(1024, shotSeq % 250);
      writeFileSync(outputPath, buf);
      return {
        platform: 'ios',
        deviceId: 'sim-1',
        path: outputPath,
        bytes: buf.length,
        capturedAt: new Date().toISOString(),
      };
    },
    async getUiTree() {
      return {
        platform: 'ios',
        deviceId: 'sim-1',
        source: 'idb',
        nodes: [],
      };
    },
    async tapPoint(_deviceId, pt) {
      calls.push(`tap:${pt.x.toFixed(2)},${pt.y.toFixed(2)}`);
    },
    async swipe(_deviceId, opts) {
      calls.push(`swipe:${opts.from.x.toFixed(2)},${opts.from.y.toFixed(2)}->${opts.to.x.toFixed(2)},${opts.to.y.toFixed(2)}`);
    },
    async typeText(_deviceId, text) {
      calls.push(`type:${text}`);
    },
    async pressKey(_deviceId, key) {
      calls.push(`key:${key ?? 'none'}`);
      return 'ok';
    },
    async appAction() {
      return { action: 'launch', ok: true, detail: 'ok' };
    },
    async runScrollPerfBench() {
      throw new Error('not implemented');
    },
  };
}

test('maskApiKey and toPublicSkyDiveConfig never leak raw API keys', () => {
  assert.equal(maskApiKey(''), undefined);
  assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-1…cdef');
  const pub = toPublicSkyDiveConfig(
    sanitizeSkyDiveConfig({
      provider: 'openai-compatible',
      model: 'deepseek-flash',
      apiKey: 'sk-secret-key-9999',
      fps: 3,
      maxActionsPerBatch: 2,
    }),
  );
  assert.equal(pub.hasApiKey, true);
  assert.equal(pub.apiKeyMasked, 'sk-s…9999');
  assert.equal('apiKey' in pub, false);
});

test('parseSkyDiveCommands extracts batched actions from fenced JSON and clamps coords', () => {
  const raw = '```json\n{"thought":"Tap search then scroll","commands":[{"type":"tap","x":1.4,"y":-0.2,"label":"Search"},{"type":"swipe","from":{"x":0.5,"y":0.8},"to":{"x":0.5,"y":0.2}},{"type":"done","reason":"Finished"}]}\n```';
  const parsed = parseSkyDiveCommands(raw, 2);
  assert.equal(parsed.thought, 'Tap search then scroll');
  assert.equal(parsed.commands.length, 2);
  assert.deepEqual(parsed.commands[0], { type: 'tap', x: 1, y: 0, label: 'Search' });
  assert.equal(parsed.commands[1].type, 'swipe');
});

test('computeSampledDiff detects unchanged vs changed frame buffers', () => {
  const a = Buffer.alloc(512, 10);
  const b = Buffer.alloc(512, 10);
  const c = Buffer.alloc(512, 200);
  assert.equal(computeSampledDiff(a, b), 0);
  assert.ok(computeSampledDiff(a, c) > 0.9);
});

test('buildGeminiLiveSetupMessage builds valid BidiGenerateContent setup payload', () => {
  const cfg = sanitizeSkyDiveConfig({
    provider: 'gemini-live',
    model: 'gemini-live-1',
    apiKey: 'test-key',
  });
  const msg = buildGeminiLiveSetupMessage(cfg, 'Open Settings') as {
    setup: {
      model: string;
      tools: Array<{ functionDeclarations: Array<{ name: string }> }>;
    };
  };
  assert.equal(msg.setup.model, 'models/gemini-live-1');
  assert.equal(msg.setup.tools[0].functionDeclarations[0].name, 'mobile_act');
});

test('SkyDiveEngine executes mocked HTTP loop with batched actions, steer, and done', async () => {
  const calls: string[] = [];
  const driver = createMockDriver(calls);
  const registry = new DriverRegistry([driver]);
  let turnCount = 0;

  const engine = new SkyDiveEngine({
    drivers: registry,
    customTurnRunner: async () => {
      turnCount += 1;
      if (turnCount === 1) {
        return {
          thought: 'Tap settings icon',
          commands: [
            { type: 'tap', x: 0.5, y: 0.4, label: 'Settings' },
            { type: 'swipe', from: { x: 0.5, y: 0.8 }, to: { x: 0.5, y: 0.3 }, durationMs: 120 },
          ],
          rttMs: 42,
        };
      }
      return {
        thought: 'Settings opened, done',
        commands: [{ type: 'done', reason: 'Goal achieved' }],
        rttMs: 30,
      };
    },
  });

  const events: string[] = [];
  const unsub = engine.subscribe((ev) => events.push(ev.kind));

  await engine.start({
    platform: 'ios',
    deviceId: 'sim-1',
    goal: 'Open Settings and scroll down',
    config: {
      provider: 'openai-compatible',
      model: 'deepseek-flash',
      fps: 4,
      maxActionsPerBatch: 2,
    },
  });

  const steered = engine.steer('Also scroll down once');
  assert.equal(steered, true);

  // Wait up to 2.5s for the mock engine to finish
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && engine.getSnapshot().status !== 'completed') {
    await new Promise((r) => setTimeout(r, 40));
  }

  unsub();
  const snap = engine.getSnapshot();
  assert.equal(snap.status, 'completed');
  assert.equal(snap.stats.actionsExecuted >= 2, true);
  assert.equal(calls[0], 'tap:0.50,0.40');
  assert.equal(calls[1], 'swipe:0.50,0.80->0.50,0.30');
  assert.ok(events.includes('frame'));
  assert.ok(events.includes('model'));
  assert.ok(events.includes('exec'));
  assert.ok(events.includes('steer'));
  engine.stop();
});

test('formatSkyDiveGoalWithPlan formats ordered steps, stopCondition, and guardrails', () => {
  const formatted = formatSkyDiveGoalWithPlan('Verify model switching', {
    steps: ['Open model picker', 'Select Carbon', 'Switch back to Neon'],
    stopCondition: 'Picker shows Neon with no error toast',
    guardrails: ['Never log out'],
  });
  assert.ok(formatted.includes('Goal: Verify model switching'));
  assert.ok(formatted.includes('1. Open model picker'));
  assert.ok(formatted.includes('3. Switch back to Neon'));
  assert.ok(formatted.includes('Stop Condition'));
  assert.ok(formatted.includes('- Never log out'));
});

test('SkyDiveEngine enforces maxActions guardrail and stops cleanly', async () => {
  const calls: string[] = [];
  const driver = createMockDriver(calls);
  const registry = new DriverRegistry([driver]);
  const engine = new SkyDiveEngine({
    drivers: registry,
    customTurnRunner: async () => ({
      thought: 'Keep tapping',
      commands: [
        { type: 'tap', x: 0.5, y: 0.5 },
        { type: 'tap', x: 0.5, y: 0.6 },
        { type: 'tap', x: 0.5, y: 0.7 },
      ],
      rttMs: 15,
    }),
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'sim-1',
    goal: 'Tap repeatedly',
    maxActions: 2,
    timeoutSec: 10,
    config: { provider: 'openai-compatible', model: 'deepseek-flash', fps: 4, maxActionsPerBatch: 3 },
  });

  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && engine.getSnapshot().status !== 'error') {
    await new Promise((r) => setTimeout(r, 40));
  }

  const snap = engine.getSnapshot();
  assert.equal(snap.status, 'error');
  assert.equal(snap.stats.actionsExecuted, 2);
  assert.ok((snap.lastError ?? '').includes('maxActions limit (2)'));
  engine.stop();
});

test('executionMode persists auto / mobile-use / skydive without losing skydive API key', () => {
  const prevDir = process.env.MOBILE_USE_STATE_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'mobile-use-mode-'));
  process.env.MOBILE_USE_STATE_DIR = dir;
  try {
    assert.equal(readLocalConfig().executionMode, 'auto');
    writeLocalConfig({ skydive: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'sk-keep-me' } });
    writeLocalConfig({ executionMode: 'skydive' });
    const c1 = readLocalConfig();
    assert.equal(c1.executionMode, 'skydive');
    assert.equal(c1.skydive?.apiKey, 'sk-keep-me');
    writeLocalConfig({ executionMode: 'mobile-use' });
    assert.equal(readLocalConfig().executionMode, 'mobile-use');
    writeLocalConfig({ executionMode: 'auto' });
    assert.equal(readLocalConfig().executionMode, 'auto');
  } finally {
    if (prevDir === undefined) delete process.env.MOBILE_USE_STATE_DIR;
    else process.env.MOBILE_USE_STATE_DIR = prevDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('provider probe checks a synthetic image without running driver actions', async () => {
  const { probeSkyDiveModel } = await import('../src/skydive/providers.ts');
  const { decodePng } = await import('../src/utils/png.ts');
  const config = sanitizeSkyDiveConfig({
    model: 'vision', apiKey: 'fixture', baseUrl: 'https://example.com/v1', systemPrompt: 'private prompt',
  });
  const result = await probeSkyDiveModel(config, async (url, init) => {
    assert.equal(url, 'https://example.com/v1/chat/completions');
    assert.equal(init?.redirect, 'error');
    assert.ok(!String(init?.body).includes('private prompt'));
    const body = JSON.parse(String(init?.body));
    const data = body.messages[1].content[1].image_url.url.split(',')[1];
    const frame = decodePng(Buffer.from(data, 'base64'));
    const x = frame.data[0] === 255 ? .25 : .75;
    const content = JSON.stringify({ actions: [{ type: 'tap', x, y: .5 }] });
    return Response.json({ choices: [{ message: { content } }] });
  });
  assert.equal(result.check, 'image_action');
  await assert.rejects(probeSkyDiveModel(config, async () => Response.json({ choices: [] })), /No valid tap/);
});

test('invalid model coordinates never synthesize a center tap or swipe', () => {
  for (const action of [{ type: 'tap' }, { type: 'swipe', from: {} }]) {
    assert.deepEqual(parseSkyDiveCommands(JSON.stringify({ actions: [action] })).commands, []);
  }
});

test('steering invalidates a pending model response before it touches the device', async () => {
  const calls: string[] = [];
  let unblock!: () => void;
  const delay = new Promise<void>(resolve => { unblock = resolve; });
  let started!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  let count = 0;
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([createMockDriver(calls)]),
    customTurnRunner: async () => {
      if (++count === 1) {
        started();
        await delay;
        return { commands: [{ type: 'tap', x: .5, y: .2 }], thought: 'old', rttMs: 10 };
      }
      return { commands: [{ type: 'done', reason: 'revised' }], thought: 'new', rttMs: 1 };
    },
  });
  try {
    await engine.start({ platform: 'ios', deviceId: 'sim', config: {}, goal: 'initial' });
    await pending;
    engine.steer('stop tapping');
    unblock();
    const end = Date.now() + 2000;
    while (engine.getSnapshot().status === 'running' && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(engine.getSnapshot().status, 'completed');
    assert.deepEqual(calls, []);
  } finally { engine.stop(); }
});
