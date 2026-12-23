import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { MobileDriver, RawUiNode } from '../src/drivers/types.ts';
import { AxDiffTracker } from '../src/skydive/ax-diff.ts';
import { StreamLineCommandParser } from '../src/skydive/command-parser.ts';
import { SkyDiveEngine, type SkyDiveEngineOptions } from '../src/skydive/engine.ts';
import type { SkyDiveCommand, SkyDiveConfig, SkyDiveSessionSnapshot } from '../src/skydive/types.ts';

const DEVICE = 'sim-turns';
const GATE_TIMEOUT_MS = 2500;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface ChatMessage {
  role: string;
  content: unknown;
}

interface ModelRequest {
  body: { messages: ChatMessage[]; stream_options?: unknown };
  /** True once the server has sent the whole reply, false if the client hung up first. */
  sentWholeReply: boolean;
  closed: boolean;
}

type ReplyStep =
  | { text: string; finish?: string }
  | { finish: string }
  | { usage: Record<string, unknown> }
  /** Holds the rest of the reply until the condition is true, or the gate times out. */
  | { until: () => boolean };
type Reply = { status: number } | ReplyStep[];

async function until(condition: () => boolean, timeoutMs = GATE_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) return false;
    await sleep(3);
  }
  return true;
}

/** A real HTTP server that speaks chat-completions SSE, so cancelled streams are cancelled for real. */
async function startModel(reply: (turn: number, request: ModelRequest) => Reply) {
  const requests: ModelRequest[] = [];
  const server = createServer(async (req, res) => {
    // Other local programs probe open ports. Their requests are not part of the test.
    if (req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    const request: ModelRequest = { body: JSON.parse(raw), sentWholeReply: false, closed: false };
    requests.push(request);
    res.on('close', () => {
      request.closed = true;
    });
    const out = reply(requests.length, request);
    if ('status' in out) {
      res.writeHead(out.status).end('{}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    for (const step of out) {
      if (res.destroyed) return;
      if ('until' in step) {
        await until(() => step.until() || res.destroyed);
        continue;
      }
      const payload =
        'text' in step
          ? { choices: [{ delta: { content: step.text }, finish_reason: step.finish ?? null }] }
          : 'finish' in step
            ? { choices: [{ delta: {}, finish_reason: step.finish }] }
            : { choices: [], usage: step.usage };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
    if (res.destroyed) return;
    request.sentWholeReply = true;
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const fetchImpl: typeof fetch = (_url, init) => fetch(url, init);
  return {
    requests,
    fetchImpl,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function control(id: string, label: string, row: number, role = 'Button'): RawUiNode {
  return {
    role,
    testId: id,
    label,
    visible: true,
    enabled: true,
    interactive: true,
    bounds: { x: 0.1, y: 0.05 + row * 0.055, width: 0.3, height: 0.05 },
  };
}

const FOUR_BUTTONS = [
  control('a', 'Alpha', 0),
  control('b', 'Beta', 3),
  control('c', 'Gamma', 6),
  control('d', 'Delta', 9),
];

function refsOf(nodes: RawUiNode[]): Record<string, string> {
  const { nodes: stable } = new AxDiffTracker().update(nodes, { platform: 'ios', deviceId: DEVICE });
  return Object.fromEntries(stable.map((n) => [n.testId, n.ref]));
}

function makeDriver(overrides: Partial<MobileDriver>): MobileDriver {
  let shots = 0;
  const base: Partial<MobileDriver> = {
    platform: 'ios',
    async getScreenSize() {
      return { width: 390, height: 844 };
    },
    async getRawUiTree() {
      return FOUR_BUTTONS;
    },
    async tapPoint() {},
    async swipe() {},
    async typeText() {},
    async pressKey() {
      return 'ok';
    },
    async takeScreenshot() {},
    async previewJpeg() {
      shots += 1;
      const jpeg = Buffer.alloc(256, (shots * 41) & 0xff);
      jpeg[0] = 0xff;
      jpeg[1] = 0xd8;
      return jpeg;
    },
  };
  return { ...base, ...overrides } as MobileDriver;
}

async function runSession(
  model: Awaited<ReturnType<typeof startModel>>,
  driver: MobileDriver,
  options: {
    config?: Partial<SkyDiveConfig>;
    engine?: Partial<SkyDiveEngineOptions>;
    during?: (engine: SkyDiveEngine) => Promise<void>;
    timeoutMs?: number;
  } = {},
): Promise<SkyDiveSessionSnapshot> {
  const engine = new SkyDiveEngine({
    drivers: new DriverRegistry([driver]),
    fetchImpl: model.fetchImpl,
    httpBurstSettleMs: 10,
    postActionSettleMs: 5,
    ...options.engine,
  });
  try {
    await engine.start({
      platform: 'ios',
      deviceId: DEVICE,
      goal: 'Finish the task',
      maxActions: 100,
      config: {
        provider: 'openai-compatible',
        model: 'test-model',
        baseUrl: 'https://example.com/v1',
        apiKey: 'test-key',
        maxActionsPerBatch: 1,
        ...options.config,
      },
    });
    await options.during?.(engine);
    await until(() => ['completed', 'error', 'idle'].includes(engine.getSnapshot().status), options.timeoutMs ?? 10_000);
    return engine.getSnapshot();
  } finally {
    engine.dispose();
    model.close();
  }
}

function assertCompleted(snapshot: SkyDiveSessionSnapshot): void {
  assert.equal(snapshot.status, 'completed', `status ${snapshot.status}: ${snapshot.lastError}`);
}

const DONE: Reply = [{ text: 'done "ok"\n' }];
const textOf = (message: ChatMessage | undefined): string => String(message?.content ?? '');
const sentText = (request: ModelRequest): string => request.body.messages.slice(1).map(textOf).join('\n---\n');

test('steering mid-turn keeps the screen, the finished tap and the cached prefix', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let taps = 0;
  const model = await startModel((turn) =>
    turn === 1 ? [{ text: `tap ${refs.a}\n` }, { until: () => false }, { text: `tap ${refs.b}\n` }] : DONE,
  );
  const snapshot = await runSession(
    model,
    makeDriver({
      async tapPoint() {
        taps += 1;
      },
    }),
    {
      config: { maxActionsPerBatch: 3 },
      during: async (engine) => {
        assert.ok(await until(() => engine.getSnapshot().stats.actionsExecuted === 1));
        engine.steer('Use Delta instead');
      },
    },
  );
  assertCompleted(snapshot);
  assert.equal(taps, 1);

  const [first, second] = model.requests as [ModelRequest, ModelRequest];
  assert.equal(first.sentWholeReply, false, 'steering must cancel the reply that is still arriving');
  assert.deepEqual(second.body.messages.slice(0, 2), first.body.messages, 'the cached prefix must survive steering');
  assert.match(textOf(second.body.messages[1]), /^\[AX_KEYFRAME v=1 nodes=4\]/);
  assert.equal(textOf(second.body.messages[2]), `tap ${refs.a}`);
  assert.match(textOf(second.body.messages[3]), /Live user steering:\nUse Delta instead/);
});

test('steering before the model acts sends the whole screen again, not a diff', async () => {
  const model = await startModel((turn) => (turn === 1 ? [{ until: () => false }] : DONE));
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      assert.ok(await until(() => model.requests.length === 1));
      engine.steer('Use Delta instead');
    },
  });
  assertCompleted(snapshot);
  const messages = model.requests[1]!.body.messages;
  assert.equal(messages.length, 2, 'a turn without actions must not leave an empty assistant message');
  assert.match(textOf(messages[1]), /^\[AX_KEYFRAME v=\d+ nodes=4\]/);
  assert.match(textOf(messages[1]), /Use Delta instead/);
});

test('a second steer does not lose the first', async () => {
  const model = await startModel((turn) => (turn < 3 ? [{ until: () => false }] : DONE));
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      for (const [turn, note] of [[1, 'FIRST-NOTE'], [2, 'SECOND-NOTE']] as const) {
        assert.ok(await until(() => model.requests.length === turn));
        engine.steer(note);
      }
    },
  });
  assertCompleted(snapshot);
  assert.match(sentText(model.requests[2]!), /FIRST-NOTE\nSECOND-NOTE/);
});

test('a steer survives a reply that contains no command', async () => {
  const model = await startModel((turn) =>
    turn === 1 ? [{ until: () => false }] : turn === 2 ? [{ text: 'thinking about it\n' }] : DONE,
  );
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      assert.ok(await until(() => model.requests.length === 1));
      engine.steer('KEEP-ME');
    },
  });
  assertCompleted(snapshot);
  const last = model.requests[2]!.body.messages.at(-1)!;
  assert.match(JSON.stringify(last.content), /KEEP-ME/);
});

test('steering while a tap is on the device records that tap and reads the screen after it', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  const events: string[] = [];
  let tapped = false;
  const model = await startModel((turn) => (turn === 1 ? [{ text: `tap ${refs.a}\ntap ${refs.b}\n` }] : DONE));
  const snapshot = await runSession(
    model,
    makeDriver({
      async tapPoint() {
        events.push('tap-start');
        await sleep(150);
        tapped = true;
        events.push('tap-end');
      },
      async getRawUiTree() {
        return tapped ? [...FOUR_BUTTONS, control('sheet', 'Sheet opened', 12)] : FOUR_BUTTONS;
      },
    }),
    {
      config: { maxActionsPerBatch: 3 },
      during: async (engine) => {
        assert.ok(await until(() => events.includes('tap-start')));
        engine.steer('Use Delta instead');
      },
    },
  );
  assertCompleted(snapshot);
  assert.deepEqual(events, ['tap-start', 'tap-end'], 'the tap queued behind the steer must not run');
  const messages = model.requests[1]!.body.messages;
  assert.equal(textOf(messages[2]), `tap ${refs.a}`, 'only the tap that reached the device belongs in history');
  assert.match(textOf(messages[3]), /Sheet opened/);
  assert.equal(snapshot.stats.actionsExecuted, 1, 'the finished tap counts towards maxActions');
  const execEvents = snapshot.recentEvents.filter((e) => e.kind === 'exec' && e.command.type === 'tap');
  assert.deepEqual(execEvents.map((e) => e.kind === 'exec' && e.ok), [true], 'the finished tap is reported once');
});

test('an interrupted wait is not recorded as an action that ran', async () => {
  const model = await startModel((turn) => (turn === 1 ? [{ text: 'wait 2000\n' }] : DONE));
  let steeredAt = 0;
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      const waiting = () =>
        engine.getSnapshot().timelineEvidence.some((e) => e.kind === 'action_start' && e.actionType === 'wait');
      assert.ok(await until(waiting));
      steeredAt = Date.now();
      engine.steer('Use Delta instead');
      assert.ok(await until(() => model.requests.length === 2));
    },
  });
  assertCompleted(snapshot);
  assert.ok(Date.now() - steeredAt < 1500, 'steering must not sit out the rest of the wait');
  assert.equal(model.requests[1]!.body.messages.length, 2);
  assert.match(textOf(model.requests[1]!.body.messages[1]), /^\[AX_KEYFRAME [^]*Use Delta instead/);
});

test('a tap left over from the previous run does not touch the next run', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let finishOldTap = () => {};
  const oldTap = new Promise<void>((r) => {
    finishOldTap = r;
  });
  const treeReads: string[] = [];
  const model = await startModel((turn) => (turn === 1 ? [{ text: `tap ${refs.a}\n` }] : [{ until: () => false }]));
  const driver = makeDriver({
    async getRawUiTree(deviceId) {
      treeReads.push(deviceId);
      return FOUR_BUTTONS;
    },
    tapPoint: () => oldTap,
  });
  await runSession(model, driver, {
    timeoutMs: 1,
    during: async (engine) => {
      const tapping = () => engine.getSnapshot().timelineEvidence.some((e) => e.kind === 'action_start');
      assert.ok(await until(tapping));
      await engine.start({
        platform: 'ios',
        deviceId: 'second-device',
        goal: 'Another task',
        config: { provider: 'openai-compatible', model: 'test-model', baseUrl: 'https://example.com/v1', apiKey: 'k' },
      });
      assert.ok(await until(() => model.requests.length === 2));
      treeReads.length = 0;
      finishOldTap();
      await sleep(120);
      assert.equal(engine.getSnapshot().stats.actionsExecuted, 0, 'the old tap must not count in the new run');
      assert.deepEqual(treeReads, [], 'the old tap must not refresh the screen of the old device');
    },
  });
});

test('pausing mid-turn and resuming sends the whole screen again', async () => {
  const model = await startModel((turn) => (turn === 1 ? [{ until: () => false }] : DONE));
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      assert.ok(await until(() => model.requests.length === 1));
      engine.pause();
      assert.ok(await until(() => model.requests[0]!.closed), 'pausing must cancel the reply');
      engine.resume();
    },
  });
  assertCompleted(snapshot);
  assert.match(textOf(model.requests[1]!.body.messages.at(-1)), /^\[AX_KEYFRAME v=\d+ nodes=4\]/);
});

test('steering while a failed request waits to retry does not end the session', async () => {
  const model = await startModel((turn) => (turn === 1 ? { status: 503 } : DONE));
  let steerToRequestMs = Infinity;
  const snapshot = await runSession(model, makeDriver({}), {
    during: async (engine) => {
      assert.ok(await until(() => model.requests.length === 1 && model.requests[0]!.closed));
      await sleep(30);
      const steeredAt = Date.now();
      engine.steer('Use Delta instead');
      assert.ok(await until(() => model.requests.length === 2));
      steerToRequestMs = Date.now() - steeredAt;
    },
  });
  assertCompleted(snapshot);
  assert.ok(steerToRequestMs < 350, `steering must cut the 500 ms retry pause short, took ${steerToRequestMs} ms`);
  assert.match(sentText(model.requests[1]!), /Use Delta instead/);
});

test('reaching the action limit ends the turn without waiting for the rest of the reply', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  const model = await startModel((turn) =>
    turn === 1
      ? [{ text: `tap ${refs.a}\n` }, { until: () => false }, { text: 'more words\n' }]
      : DONE,
  );
  assertCompleted(await runSession(model, makeDriver({})));
  const [first, second] = model.requests as [ModelRequest, ModelRequest];
  assert.equal(first.sentWholeReply, false);
  assert.deepEqual(second.body.messages.slice(0, 2), first.body.messages);
  assert.equal(textOf(second.body.messages[2]), `tap ${refs.a}`);
});

test('token usage that arrives right after the last allowed action is still counted', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let taps = 0;
  const usage = { prompt_tokens: 1200, prompt_tokens_details: { cached_tokens: 1000 } };
  const model = await startModel((turn) =>
    turn === 1 ? [{ text: `tap ${refs.a}\n` }, { until: () => taps === 1 }, { usage }] : DONE,
  );
  const snapshot = await runSession(
    model,
    makeDriver({
      async tapPoint() {
        taps += 1;
      },
    }),
  );
  assertCompleted(snapshot);
  assert.equal(snapshot.stats.promptTokens, 1200);
  assert.equal(snapshot.stats.cachedTokens, 1000);
});

test('a last line without a newline runs as soon as the model reports that it finished', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let taps = 0;
  let ranBeforeEnd = false;
  const model = await startModel((turn) =>
    turn === 1
      ? [
          { text: `tap ${refs.a}` },
          { finish: 'stop' },
          { until: () => (ranBeforeEnd = taps === 1) },
        ]
      : DONE,
  );
  const snapshot = await runSession(
    model,
    makeDriver({
      async tapPoint() {
        taps += 1;
      },
    }),
    { config: { maxActionsPerBatch: 3 } },
  );
  assertCompleted(snapshot);
  assert.equal(taps, 1);
  assert.ok(ranBeforeEnd, 'the tap must run before the stream ends');
});

test('an endpoint that stamps a finish reason on every chunk never gets a half-received line run', async () => {
  const typed: string[] = [];
  const model = await startModel((turn) =>
    turn === 1
      ? [{ text: 'type "hel', finish: 'stop' }, { finish: 'stop' }, { text: 'lo"\n', finish: 'stop' }]
      : DONE,
  );
  const snapshot = await runSession(
    model,
    makeDriver({
      async typeText(_deviceId, text) {
        typed.push(text);
      },
    }),
  );
  assertCompleted(snapshot);
  assert.deepEqual(typed, ['hello']);
});

test('each action in a JSON reply runs as soon as it is complete', async () => {
  let taps = 0;
  let ranBeforeSecond = false;
  const model = await startModel((turn) =>
    turn === 1
      ? [
          { text: '{"thought":"two taps","actions":[{"type":"tap","target":"a"}' },
          { until: () => (ranBeforeSecond = taps === 1) },
          { text: ',{"type":"tap","target":"b"}]}' },
        ]
      : DONE,
  );
  const snapshot = await runSession(
    model,
    makeDriver({
      async tapPoint() {
        taps += 1;
      },
    }),
    { config: { maxActionsPerBatch: 3 } },
  );
  assertCompleted(snapshot);
  assert.equal(taps, 2, 'no action may run twice');
  assert.ok(ranBeforeSecond, 'the first tap must run before the second one arrives');
});

test('an endpoint that rejects the optional parameters is asked only once per session', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let accepted = 0;
  const model = await startModel((_turn, request) => {
    if (request.body.stream_options) return { status: 400 };
    accepted += 1;
    return accepted > 5 ? DONE : [{ text: `tap ${accepted % 2 ? refs.a : refs.c}\n` }];
  });
  assertCompleted(await runSession(model, makeDriver({})));
  assert.equal(accepted, 6);
  assert.equal(model.requests.length, 7);
});

test('every request in a 24-turn run starts with the previous request', async () => {
  let step = 0;
  const screen = () => [
    control('title', `Step ${step}`, 0, 'StaticText'),
    ...Array.from({ length: 14 }, (_, i) => control(`row-${i}`, `Row ${i} item`, i + 1)),
    control('status', `Done ${step} of 24`, 15, 'StaticText'),
  ];
  const refs = refsOf(screen());
  const model = await startModel((turn) => (turn > 24 ? DONE : [{ text: `tap ${refs[`row-${(turn * 5) % 14}`]}\n` }]));
  const snapshot = await runSession(
    model,
    makeDriver({
      async getRawUiTree() {
        return screen();
      },
      async tapPoint() {
        step += 1;
      },
    }),
  );
  assertCompleted(snapshot);
  assert.equal(model.requests.length, 25);
  for (let i = 1; i < model.requests.length; i++) {
    const previous = model.requests[i - 1]!.body.messages;
    assert.deepEqual(model.requests[i]!.body.messages.slice(0, previous.length), previous, `request ${i + 1}`);
  }
  assert.ok(snapshot.stats.axDiffs > snapshot.stats.axKeyframes * 3, 'most turns must send only what changed');
});

test('a diff never follows a compaction that dropped the screen from history', async () => {
  const refs = refsOf(FOUR_BUTTONS);
  let treeFails = false;
  let step = 0;
  // History is compacted at 160 messages, which is turn 81.
  const model = await startModel((turn) => {
    treeFails = turn === 80;
    return turn > 81 ? DONE : [{ text: `tap ${turn % 2 ? refs.a : refs.c}\n` }];
  });
  const snapshot = await runSession(
    model,
    makeDriver({
      async getRawUiTree() {
        if (treeFails) throw new Error('tree unavailable');
        return [...FOUR_BUTTONS, control('status', `Step ${step}`, 12, 'StaticText')];
      },
      async tapPoint() {
        step += 1;
      },
    }),
    { engine: { uiTreeCacheTtlMs: 0 }, timeoutMs: 20_000 },
  );
  assertCompleted(snapshot);
  assert.match(textOf(model.requests[80]!.body.messages[1]), /^\[PROGRESS_CHECKPOINT completed=80\]/);
  assert.match(textOf(model.requests[81]!.body.messages.at(-1)), /^\[AX_KEYFRAME v=\d+ nodes=5\]/);
});

/** Feeds a reply in pieces and returns what ran while streaming and in total. */
function parseInPieces(reply: string, size: number, maxActions = 3) {
  const parser = new StreamLineCommandParser({ maxActions });
  const streamed: SkyDiveCommand[] = [];
  for (let i = 0; i < reply.length; i += size) streamed.push(...parser.feed(reply.slice(i, i + size)).commands);
  const flushed = parser.flush();
  assert.deepEqual([...streamed, ...flushed.commands], flushed.allCommands, 'each command is returned exactly once');
  return { streamed, all: flushed.allCommands, thought: flushed.thought, usedJson: flushed.usedJsonFallback };
}

test('streamed JSON gives the same commands however it is split', () => {
  const tricky = { type: 'type', text: 'a "quoted" } ] \\ {"type":"tap"} 你好', submit: true };
  const object = { thought: 'braces } and ] in "text"', actions: [tricky, { type: 'tap', x: 0.5, y: 0.25 }] };
  for (const reply of [JSON.stringify(object), JSON.stringify(object, null, 2), `\`\`\`json\n${JSON.stringify(object)}\n\`\`\``]) {
    for (const size of [1, 3, 7, reply.length]) {
      const out = parseInPieces(reply, size);
      assert.deepEqual(out.all.map((c) => c.type), ['type', 'tap'], `size ${size}: ${reply}`);
      assert.equal(out.all[0]!.type === 'type' && out.all[0]!.text, tricky.text);
      assert.equal(out.streamed.length, 2, `size ${size}: both actions must be returned while streaming`);
      assert.equal(out.thought, object.thought);
      assert.equal(out.usedJson, true);
    }
  }
});

test('streamed JSON respects the action limit, stops at a broken action and keeps done', () => {
  const tap = { type: 'tap', x: 0.5, y: 0.5 };
  const parse = (value: unknown, maxActions?: number) => parseInPieces(JSON.stringify(value), 4, maxActions).all.map((c) => c.type);
  assert.deepEqual(parse({ actions: [tap, tap, tap] }, 2), ['tap', 'tap']);
  assert.deepEqual(parse({ actions: [tap, { type: 'tap' }, tap] }), ['tap'], 'nothing may run after a broken action');
  assert.deepEqual(parse({ actions: [{ type: 'tap' }, tap] }), []);
  assert.deepEqual(parse({ actions: [tap], done: true }), ['tap', 'done']);
  assert.deepEqual(parse({ commands: [tap] }), ['tap']);
  assert.deepEqual(parse({ meta: [tap], actions: [] }), [], 'objects outside the action list are not actions');
});

test('a JSON reply cut off by the token limit still runs its complete actions', () => {
  const out = parseInPieces('{"thought":"go","actions":[{"type":"tap","x":0.5,"y":0.5},{"type":"ta', 5);
  assert.deepEqual(out.all.map((c) => c.type), ['tap']);
});

test('line commands inside a code fence still run line by line', () => {
  for (const size of [1, 4, 50]) {
    const out = parseInPieces('```\ntap 0.5 0.5\nkey back\n```', size);
    assert.deepEqual(out.streamed.map((c) => c.type), ['tap', 'key'], `size ${size}`);
  }
});
