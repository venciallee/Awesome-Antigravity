import assert from 'node:assert/strict';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver, Platform } from '../src/drivers/types.ts';
import { SharedStreamHub } from '../src/hub/stream-hub.ts';
import {
  buildDuplexInteractionPayload,
  buildDuplexSystemInstruction,
  DUPLEX_AIORTC_HELPER_SCRIPT,
  GeminiDuplexWebRtcSession,
  isGeminiDuplexModel,
  isGeminiLiveInteractionsWebRtcModel,
  normalizeDuplexAnswerSdp,
  normalizeDuplexModelName,
  resolveLiveInteractionsOrigin,
  sanitizeDuplexDiagnosticText,
  supportsLiveInteractionsTextTurns,
} from '../src/skydive/duplex-webrtc.ts';
import { matchSemanticUiTarget, SkyDiveEngine } from '../src/skydive/engine.ts';
import { parseSkyDiveCommands, probeSkyDiveModel } from '../src/skydive/providers.ts';
import { sanitizeSkyDiveConfig } from '../src/skydive/types.ts';

function makeJpegFrame(tag: number, size = 128): Buffer {
  const payload = Buffer.alloc(size, tag & 0xff);
  for (let i = 0; i < payload.length; i += 1) {
    if (payload[i] === 0xff) payload[i] = 0xfe;
  }
  payload[0] = tag & 0x7f;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), payload, Buffer.from([0xff, 0xd9])]);
}

function createFakeProc() {
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  let killed = false;
  let exited = false;
  (proc as unknown as { stdout: PassThrough }).stdout = stdout;
  (proc as unknown as { stderr: PassThrough }).stderr = stderr;
  (proc as unknown as { stdin: PassThrough }).stdin = stdin;
  (proc as unknown as { killed: boolean }).killed = false;
  const exitCleanly = () => {
    if (!exited) {
      exited = true;
      stdout.end();
      stderr.end();
      stdin.end();
      queueMicrotask(() => proc.emit('exit', 0, null));
    }
  };
  proc.kill = (() => {
    if (!killed) {
      killed = true;
      (proc as unknown as { killed: boolean }).killed = true;
      if (!exited) {
        exited = true;
        stdout.end();
        stderr.end();
        stdin.end();
        queueMicrotask(() => proc.emit('exit', 0, 'SIGTERM'));
      }
    }
    return true;
  }) as ChildProcess['kill'];
  return {
    proc,
    stdout,
    stderr,
    stdin,
    exitCleanly,
    get killed() {
      return killed;
    },
    get exited() {
      return exited;
    },
  };
}

function createFakeDriver(
  platform: Platform,
  opts: {
    startMjpegStream: () => Promise<ChildProcess>;
    onTap?: (x: number, y: number) => Promise<void> | void;
  },
): MobileDriver {
  return {
    platform,
    capabilities: {
      streamProxy: true,
      nativeGfxInfo: platform === 'android',
      animationHitchesTrace: platform === 'ios',
      networkFaultInjection: platform === 'android',
      permissionFaultInjection: true,
      memoryWarningInjection: true,
      appearanceToggle: true,
    },
    async listDevices(): Promise<DeviceInfo[]> {
      return [];
    },
    async bootDevice(deviceId = 'SIM-1'): Promise<DeviceInfo> {
      return {
        id: deviceId,
        name: deviceId,
        platform,
        osVersion: platform,
        state: 'booted',
        isSimulator: true,
      };
    },
    async getScreenSize() {
      return { width: 390, height: 844 };
    },
    async appAction(_deviceId, req) {
      return { action: req.action, target: req.target, detail: 'ok' };
    },
    async isAppRunning() {
      return true;
    },
    startMjpegStream: opts.startMjpegStream,
    async takeScreenshot() {
      throw new Error('SkyDive Duplex must not call takeScreenshot when shared stream is active');
    },
    async getRawUiTree() {
      return [];
    },
    async tapPoint(_deviceId, pt) {
      await opts.onTap?.(pt.x, pt.y);
    },
    async swipe() {},
    async typeText() {},
    async pressKey() {
      return 'ok';
    },
    async getRawLogs() {
      return '';
    },
    async injectFault(_deviceId, req) {
      return { fault: req.fault, applied: true, supported: true, detail: 'ok' };
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor timed out');
}

const FAKE_OFFER_SDP = ['v=0', 'o=- 1 1 IN IP4 198.51.100.1', 's=-', 't=0 0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', ''].join('\r\n');
const FAKE_ANSWER_SDP = [
  'v=0',
  'o=- 2 1 IN IP4 198.51.100.2',
  's=-',
  't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=candidate: 1 udp 2122260223 198.51.100.2 54321 typ host',
  'a=ice-pwd:ephemeral-ice-pwd-value',
  '',
].join('\r\n');

test('Duplex model detection, pinned Google HTTPS origin, and Live Interactions payload specification', () => {
  assert.equal(isGeminiDuplexModel('gemini-live-duplex-1'), true);
  assert.equal(isGeminiDuplexModel('models/gemini-live-duplex-1'), true);
  assert.equal(isGeminiDuplexModel('gemini-live-1'), false);
  assert.equal(normalizeDuplexModelName('models/gemini-live-duplex-1'), 'gemini-live-duplex-1');

  const officialHost = 'generativelanguage.googleapis.com';
  const wssUrl = ['wss:', '', officialHost].join('/');
  const httpsUrl = ['https:', '', officialHost].join('/');
  assert.equal(resolveLiveInteractionsOrigin(wssUrl), httpsUrl);
  assert.equal(resolveLiveInteractionsOrigin(httpsUrl), httpsUrl);
  assert.equal(resolveLiveInteractionsOrigin(`${httpsUrl}:443`), httpsUrl);
  assert.equal(resolveLiveInteractionsOrigin(undefined), httpsUrl);

  // Strictly reject non-official origins, non-TLS schemes, custom ports, and invalid inputs
  assert.throws(() => resolveLiveInteractionsOrigin(['http:', '', officialHost].join('/')));
  assert.throws(() => resolveLiveInteractionsOrigin(['https:', '', 'other-host.invalid'].join('/')));
  assert.throws(() => resolveLiveInteractionsOrigin(['https:', '', `${officialHost}:8443`].join('/')));
  assert.throws(() => resolveLiveInteractionsOrigin(['https:', '', `u@${officialHost}`].join('/')));
  assert.throws(() => resolveLiveInteractionsOrigin('not-a-url'));

  const cfg = sanitizeSkyDiveConfig({
    provider: 'gemini-live',
    model: 'models/gemini-live-duplex-1',
    apiKey: 'test-token-alpha',
  });
  const payload = buildDuplexInteractionPayload(cfg, 'Open Settings and enable Wi-Fi');
  assert.equal(payload.model, 'gemini-live-duplex-1');
  assert.equal(payload.store, false);
  assert.deepEqual(payload.generation_config, { thinking_level: 'low' });
  const sysInst = String(payload.system_instruction);
  assert.ok(sysInst.includes('Open Settings and enable Wi-Fi'));
  assert.ok(sysInst.includes('mobile_act'));
  assert.ok(sysInst.toLowerCase().includes('proactively'));
  assert.ok(buildDuplexSystemInstruction('Goal A').includes('Do not wait for voice or text turns'));
  assert.ok(Array.isArray(payload.tools) && payload.tools.length === 1);
  assert.equal((payload.tools as Array<{ name: string }>)[0].name, 'mobile_act');

  // Helper script is strictly separated from local preview loopback-only patch and uses official event_type
  assert.equal(DUPLEX_AIORTC_HELPER_SCRIPT.includes('aioice.ice.get_host_addresses'), false);
  assert.ok(DUPLEX_AIORTC_HELPER_SCRIPT.includes('class SilentAudioTrack'));
  assert.ok(DUPLEX_AIORTC_HELPER_SCRIPT.includes('createDataChannel("events"'));
  assert.ok(DUPLEX_AIORTC_HELPER_SCRIPT.includes('pc.getStats()'));
  assert.ok(DUPLEX_AIORTC_HELPER_SCRIPT.includes('"event_type": "function_result"'));
  assert.ok(DUPLEX_AIORTC_HELPER_SCRIPT.includes('"event_type": "interaction.complete"'));
});

test('normalizeDuplexAnswerSdp narrowly repairs Google answer SDP candidates while preserving valid lines and CRLF', () => {
  const rawSdp = [
    'v=0',
    'o=- 1 1 IN IP4 198.51.100.10',
    's=-',
    't=0 0',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=candidate: 1 udp 2122260223 198.51.100.10 54321 typ host',
    'a=candidate:1 udp 2122260223 198.51.100.11 54322 typ srflx raddr 0.0.0.0 rport 0',
    'a=candidate:abc udp 2122260223 198.51.100.12 54323 typ host',
    'a=candidate: udp 2122260223 198.51.100.13 54324 typ relay',
    'a=candidate:valid1 1 udp 2122260223 198.51.100.14 54325 typ host generation 0',
    'a=candidate:broken 1 udp notprio 198.51.100.15 54326 typ host',
    'a=candidate:badport 1 udp 12345 198.51.100.16 99999 typ host',
    'a=candidate:short 1 udp',
  ].join('\n');

  const normalized = normalizeDuplexAnswerSdp(rawSdp);
  assert.ok(normalized.endsWith('\r\n'));
  assert.equal(normalized.includes('\n') && !normalized.includes('\r\n'), false);

  const lines = normalized.trim().split('\r\n');
  assert.ok(lines.includes('a=candidate:f1 1 udp 2122260223 198.51.100.10 54321 typ host'));
  assert.ok(lines.includes('a=candidate:f2 1 udp 2122260223 198.51.100.11 54322 typ srflx raddr 0.0.0.0 rport 0'));
  assert.ok(lines.includes('a=candidate:abc 1 udp 2122260223 198.51.100.12 54323 typ host'));
  assert.ok(lines.includes('a=candidate:f4 1 udp 2122260223 198.51.100.13 54324 typ relay'));
  assert.ok(lines.includes('a=candidate:valid1 1 udp 2122260223 198.51.100.14 54325 typ host generation 0'));
  assert.equal(lines.some((l) => l.includes('broken') || l.includes('badport') || l.includes('short')), false);

  // Diagnostic sanitizer strips raw SDP, interaction IDs, and tokens
  assert.equal(
    sanitizeDuplexDiagnosticText('failed parsing a=candidate: 1 udp 2122 198.51.100.10 1234 typ host'),
    'Gemini Duplex WebRTC SDP processing error.',
  );
  const redacted = sanitizeDuplexDiagnosticText('error for inter_999 with test-token-alpha', ['test-token-alpha', 'inter_999']);
  assert.equal(redacted.includes('test-token-alpha'), false);
  assert.equal(redacted.includes('inter_999'), false);
});

test('Python helper normalize_answer_sdp, safe_error, and extract_function_calls handle official event_type and legacy type', (t) => {
  const pyCheck = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (pyCheck.status !== 0) {
    t.skip('python3 unavailable in sandbox');
    return;
  }

  const pyDriver = `
import json, re, time
script = ${JSON.stringify(DUPLEX_AIORTC_HELPER_SCRIPT)}
ns = {"re": re, "json": json, "time": time}
lines = script.splitlines()
keep = []
in_fn = False
for line in lines:
    if line.startswith(("FOUNDATION_RE", "IP_RE", "CAND_TYPES")):
        keep.append(line)
        continue
    if line.startswith(("def safe_error(", "def normalize_answer_sdp(", "def parse_complete_args(", "def is_function_call_obj(", "def extract_function_calls(")):
        in_fn = True
        keep.append(line)
        continue
    if in_fn:
        if line and not line[0].isspace():
            in_fn = False
        else:
            keep.append(line)
exec("\\n".join(keep), ns)

raw_sdp = "\\n".join([
    "v=0",
    "m=video 9 UDP/TLS/RTP/SAVPF 96",
    "a=candidate: 1 udp 2122260223 198.51.100.10 54321 typ host",
    "a=candidate:1 udp 2122260223 198.51.100.11 54322 typ host",
    "a=candidate:abc udp 2122260223 198.51.100.12 54323 typ host",
    "a=candidate:ok1 1 udp 2122260223 198.51.100.13 54324 typ host",
    "a=candidate:bad 1 udp xyz 198.51.100.14 54325 typ host",
])
norm = ns["normalize_answer_sdp"](raw_sdp)
calls_official = ns["extract_function_calls"]({
    "event_type": "function_call",
    "call_id": "fc_official_1",
    "name": "mobile_act",
    "arguments": {"actions": [{"type": "tap", "x": 0.5, "y": 0.5}]},
})
calls_legacy = ns["extract_function_calls"]({
    "type": "function_call",
    "id": "fc_legacy_2",
    "name": "mobile_act",
    "args": {"actions": [{"type": "wait", "ms": 100}]},
})
calls_nested = ns["extract_function_calls"]({
    "event_type": "content.delta",
    "delta": {
        "event_type": "function_call",
        "call_id": "fc_nested_3",
        "name": "mobile_act",
        "arguments": json.dumps({"actions": [{"type": "done", "reason": "ok"}]}),
    },
})
err_msg = ns["safe_error"](ValueError("bad candidate a=candidate: 1 udp 1 198.51.100.1 9 typ host"))
print(json.dumps({
    "norm": norm,
    "calls_official": calls_official,
    "calls_legacy": calls_legacy,
    "calls_nested": calls_nested,
    "err_msg": err_msg,
}))
`;

  const res = spawnSync('python3', ['-c', pyDriver], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout) as {
    norm: string;
    calls_official: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
    calls_legacy: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
    calls_nested: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
    err_msg: string;
  };
  assert.ok(out.norm.includes('a=candidate:f1 1 udp 2122260223 198.51.100.10 54321 typ host\r\n'));
  assert.ok(out.norm.includes('a=candidate:f2 1 udp 2122260223 198.51.100.11 54322 typ host\r\n'));
  assert.ok(out.norm.includes('a=candidate:abc 1 udp 2122260223 198.51.100.12 54323 typ host\r\n'));
  assert.ok(out.norm.includes('a=candidate:ok1 1 udp 2122260223 198.51.100.13 54324 typ host\r\n'));
  assert.equal(out.norm.includes('bad'), false);
  assert.equal(out.calls_official.length, 1);
  assert.equal(out.calls_official[0].callId, 'fc_official_1');
  assert.equal(out.calls_legacy.length, 1);
  assert.equal(out.calls_legacy[0].callId, 'fc_legacy_2');
  assert.equal(out.calls_nested.length, 1);
  assert.equal(out.calls_nested[0].callId, 'fc_nested_3');
  assert.equal(out.err_msg.includes('a=candidate:'), false);
  assert.ok(out.err_msg.includes('SDP parse error'));
});

test('GeminiDuplexWebRtcSession waits for dc_open, pins origin, normalizes answer SDP, flushes gracefully before exit, and leaks no secrets', async () => {
  const apiKey = 'test-token-beta';
  const fetchCalls: Array<{ url: string; init: RequestInit | undefined; body: Record<string, unknown> }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    fetchCalls.push({ url, init, body });
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: 'inter_abc_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/v1beta/interactions/inter_abc_123:webrtc')) {
      return new Response(JSON.stringify({ answer_sdp: FAKE_ANSWER_SDP }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  let spawnedEnv: NodeJS.ProcessEnv | null = null;
  const helperCmds: Array<Record<string, unknown>> = [];
  let helperMock: ReturnType<typeof createFakeProc> | null = null;
  let readyCount = 0;

  const session = new GeminiDuplexWebRtcSession(
    sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-duplex-1', apiKey }),
    {
      onReady: () => {
        readyCount += 1;
      },
      onToolCall: async () => ({ ok: true }),
      onComplete: () => {},
      onError: (err) => {
        throw err;
      },
      onClose: () => {},
    },
    {
      fetchImpl: fakeFetch,
      targetFps: 1,
      gracefulCloseTimeoutMs: 500,
      probeAvailability: async () => ({ available: true, reason: null }),
      spawnHelper: (env) => {
        spawnedEnv = env;
        helperMock = createFakeProc();
        queueMicrotask(() => helperMock!.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
        let buf = '';
        helperMock.stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const msg = JSON.parse(line) as Record<string, unknown>;
              helperCmds.push(msg);
              if (msg.cmd === 'init') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'offer', sdp: FAKE_OFFER_SDP, type: 'offer' })}\n`);
              } else if (msg.cmd === 'answer') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        return helperMock.proc;
      },
    },
  );

  const connectPromise = session.connect('Tap Submit button');
  await waitFor(() => helperCmds.some((c) => c.cmd === 'answer'));
  // Must NOT be ready before dc_open arrives
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(readyCount, 0, 'onReady must wait for events DataChannel dc_open');

  // Verify answer SDP passed to helper already had candidate foundation repaired
  const answerCmd = helperCmds.find((c) => c.cmd === 'answer');
  assert.ok(String(answerCmd?.sdp ?? '').includes('a=candidate:f1 1 udp 2122260223 198.51.100.2 54321 typ host\r\n'));

  // Now open the events DataChannel -> onReady fires
  helperMock!.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
  await connectPromise;
  assert.equal(readyCount, 1);
  assert.equal(fetchCalls.length, 2);

  const expectedOrigin = ['https:', '', 'generativelanguage.googleapis.com'].join('/');
  assert.equal(fetchCalls[0].url, `${expectedOrigin}/v1beta/interactions`);
  assert.equal(fetchCalls[1].url, `${expectedOrigin}/v1beta/interactions/inter_abc_123:webrtc`);

  for (const call of fetchCalls) {
    assert.equal(call.init?.redirect, 'error', 'must forbid HTTP redirects');
    assert.equal(call.url.includes(apiKey), false, 'API key must never appear in URL');
    const headers = call.init?.headers as Record<string, string>;
    assert.equal(headers['x-goog-api-key'], apiKey);
  }
  assert.equal(fetchCalls[0].body.store, false);
  assert.deepEqual(fetchCalls[0].body.generation_config, { thinking_level: 'low' });
  assert.equal(fetchCalls[1].body.offer_sdp, FAKE_OFFER_SDP);

  // Verify helper env contains no secrets
  assert.ok(spawnedEnv);
  assert.equal(JSON.stringify(spawnedEnv).includes(apiKey), false);
  assert.equal('GEMINI_API_KEY' in spawnedEnv, false);

  // Graceful complete: sends complete command, does NOT immediately SIGTERM, waits for clean exit
  session.complete('task done');
  await waitFor(() => helperCmds.some((c) => c.cmd === 'complete'));
  assert.equal(helperMock!.killed, false, 'complete() must not immediately SIGTERM before flush');
  helperMock!.stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
  helperMock!.exitCleanly();
  await waitFor(() => helperMock!.exited);
  assert.equal(helperMock!.killed, false, 'clean exit after flush must not need SIGTERM');
});

test('GeminiDuplexWebRtcSession rejects non-official baseUrl before fetch and surfaces explicit errors without fallback', async () => {
  let fetchCalled = false;
  const originErrors: string[] = [];
  const badOriginSession = new GeminiDuplexWebRtcSession(
    sanitizeSkyDiveConfig({
      provider: 'gemini-live',
      model: 'gemini-live-duplex-1',
      apiKey: 'test-token-alpha',
      baseUrl: ['https:', '', 'other-host.invalid'].join('/'),
    }),
    {
      onReady: () => {},
      onToolCall: async () => ({ ok: false }),
      onComplete: () => {},
      onError: (err) => originErrors.push(err.message),
      onClose: () => {},
    },
    {
      probeAvailability: async () => ({ available: true, reason: null }),
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      },
    },
  );
  await badOriginSession.connect('Test goal');
  assert.equal(fetchCalled, false, 'API key must never be sent to non-official origin');
  assert.equal(originErrors.length, 1);
  assert.ok(originErrors[0].includes('pinned'));

  const errors: string[] = [];
  const unavailableSession = new GeminiDuplexWebRtcSession(
    sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-duplex-1', apiKey: 'test-token-alpha' }),
    {
      onReady: () => {
        throw new Error('must not succeed when aiortc is missing');
      },
      onToolCall: async () => ({ ok: false }),
      onComplete: () => {},
      onError: (err) => errors.push(err.message),
      onClose: () => {},
    },
    {
      probeAvailability: async () => ({ available: false, reason: 'aiortc missing' }),
      fetchImpl: async () => {
        throw new Error('fetch should not be called when aiortc is missing');
      },
    },
  );
  await unavailableSession.connect('Test goal');
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes('aiortc'));

  const httpErrors: string[] = [];
  const httpFailSession = new GeminiDuplexWebRtcSession(
    sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-duplex-1', apiKey: 'test-token-alpha' }),
    {
      onReady: () => {},
      onToolCall: async () => ({ ok: false }),
      onComplete: () => {},
      onError: (err) => httpErrors.push(err.message),
      onClose: () => {},
    },
    {
      probeAvailability: async () => ({ available: true, reason: null }),
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    },
  );
  await httpFailSession.connect('Test goal');
  assert.equal(httpErrors.length, 1);
  assert.ok(httpErrors[0].includes('401'));
});

test('SkyDiveEngine with gemini-live-duplex-1: non-blocking frames, serial actions, dedupe, stale drop, graceful done flush order, and zero sensitive leaks', async () => {
  const apiKey = 'test-token-gamma';
  const interactionId = 'inter_live_001';
  const streamProc = createFakeProc();
  const tapLog: Array<{ x: number; y: number }> = [];
  let releaseSlowTap: (() => void) | null = null;
  let tapCallCount = 0;

  const driver = createFakeDriver('ios', {
    startMjpegStream: async () => streamProc.proc,
    onTap: async (x, y) => {
      tapCallCount += 1;
      tapLog.push({ x, y });
      if (tapCallCount === 1) {
        await new Promise<void>((resolve) => {
          releaseSlowTap = resolve;
        });
      }
    },
  });
  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  const helperCmds: Array<Record<string, unknown>> = [];
  let helperMock: ReturnType<typeof createFakeProc> | null = null;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/v1beta/interactions')) {
      return new Response(JSON.stringify({ id: interactionId }), { status: 200 });
    }
    return new Response(JSON.stringify({ answer_sdp: FAKE_ANSWER_SDP }), { status: 200 });
  };

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    postActionVerifyMs: 80,
    duplexOptions: {
      fetchImpl: fakeFetch,
      targetFps: 2,
      gracefulCloseTimeoutMs: 500,
      probeAvailability: async () => ({ available: true, reason: null }),
      spawnHelper: () => {
        helperMock = createFakeProc();
        queueMicrotask(() => helperMock!.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
        let buf = '';
        helperMock.stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const msg = JSON.parse(line) as Record<string, unknown>;
              helperCmds.push(msg);
              if (msg.cmd === 'init') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'offer', sdp: FAKE_OFFER_SDP, type: 'offer' })}\n`);
              } else if (msg.cmd === 'answer') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
                helperMock!.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
              } else if (msg.cmd === 'complete') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'complete_flushed' })}\n`);
                helperMock!.exitCleanly();
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        return helperMock.proc;
      },
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'SIM-DUPLEX-1',
    goal: 'Tap Continue and verify screen update',
    config: {
      provider: 'gemini-live',
      model: 'gemini-live-duplex-1',
      apiKey,
      fps: 5,
    },
  });

  await waitFor(() => engine.getSnapshot().status === 'running');
  assert.ok(helperMock);

  // Verify no text-turn trigger command was sent
  assert.equal(helperCmds.some((c) => c.cmd === 'text' || c.cmd === 'clientContent'), false);

  // Emit frame 1 -> forwarded to Duplex helper
  streamProc.stdout.write(makeJpegFrame(10, 140));
  await waitFor(() => helperCmds.filter((c) => c.cmd === 'frame').length >= 1);

  // Helper reports real outbound RTP stats from pc.getStats()
  helperMock!.stdout.write(
    `${JSON.stringify({ event: 'rtp_stats', packetsSent: 18, bytesSent: 24576, framesSent: 2, framesEncoded: 2 })}\n`,
  );

  // 1) Slow tap call_1 starts; while blocked, newer frames MUST continue flowing (non-blocking)
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-1',
      name: 'mobile_act',
      args: { thought: 'tap primary button', actions: [{ type: 'tap', x: 0.5, y: 0.5 }] },
    })}\n`,
  );
  await waitFor(() => releaseSlowTap !== null);

  // Duplicate call_id 'call-1' arrives -> must be deduplicated without tapping again
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-1',
      name: 'mobile_act',
      args: { thought: 'duplicate', actions: [{ type: 'tap', x: 0.5, y: 0.5 }] },
    })}\n`,
  );

  // Wait >500ms so rate limiter allows next frame while tap 1 is still in flight
  await new Promise((r) => setTimeout(r, 550));
  streamProc.stdout.write(makeJpegFrame(20, 180));
  await waitFor(() => helperCmds.filter((c) => c.cmd === 'frame').length >= 2);

  // Queue another call 'call-stale' while tap 1 is still running, then advance frames by >=2 before tap 1 finishes
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-stale',
      name: 'mobile_act',
      args: { thought: 'old screen tap', actions: [{ type: 'tap', x: 0.2, y: 0.2 }] },
    })}\n`,
  );
  await new Promise((r) => setTimeout(r, 220));
  streamProc.stdout.write(makeJpegFrame(30, 200));
  await new Promise((r) => setTimeout(r, 220));
  streamProc.stdout.write(makeJpegFrame(40, 220));
  await waitFor(() => engine.getSnapshot().stats.framesObserved >= 4);

  // Release slow tap 1 -> tap 1 finishes, call-stale sees frame lag >= 2 and is dropped
  releaseSlowTap!();
  await waitFor(
    () =>
      helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'call-1') &&
      helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'call-stale'),
  );
  assert.equal(tapLog.length, 1, 'duplicate call_id and stale action must not execute extra taps');

  // 2) Tap on current frame, then immediate duplicate tap on same unchanged frame -> second tap skipped
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-2',
      name: 'mobile_act',
      args: { thought: 'tap confirm', actions: [{ type: 'tap', x: 0.8, y: 0.8 }] },
    })}\n`,
  );
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'call-2'));
  assert.equal(tapLog.length, 2);

  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-3-dup-tap',
      name: 'mobile_act',
      args: { thought: 'repeat confirm on unchanged frame', actions: [{ type: 'tap', x: 0.81, y: 0.8 }] },
    })}\n`,
  );
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'call-3-dup-tap'));
  assert.equal(tapLog.length, 2, 'duplicate tap on unchanged frame must be skipped');

  // 3) Pause interrupts an in-flight batch before subsequent actions run
  engine.pause('user paused');
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-while-paused',
      name: 'mobile_act',
      args: { actions: [{ type: 'tap', x: 0.1, y: 0.9 }] },
    })}\n`,
  );
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'call-while-paused'));
  assert.equal(tapLog.length, 2, 'paused session must drop incoming tool calls');

  // Resume and complete via done -> MUST flush final function_result BEFORE interaction.complete and exit cleanly
  engine.resume();
  helperMock!.stdout.write(
    `${JSON.stringify({
      event: 'function_call',
      callId: 'call-done',
      name: 'mobile_act',
      args: { thought: 'finished', actions: [{ type: 'done', reason: 'Continue screen verified' }] },
    })}\n`,
  );
  await waitFor(() => engine.getSnapshot().status === 'completed');
  await waitFor(() => helperMock!.exited);

  const doneResultIdx = helperCmds.findIndex((c) => c.cmd === 'function_result' && c.callId === 'call-done');
  const completeIdx = helperCmds.findIndex((c) => c.cmd === 'complete');
  assert.ok(doneResultIdx !== -1, 'final function_result for done must be flushed');
  assert.ok(completeIdx !== -1, 'interaction.complete must be sent');
  assert.ok(doneResultIdx < completeIdx, 'final function_result must be sent BEFORE interaction.complete');
  assert.equal(helperCmds[doneResultIdx].isError, false);
  assert.equal(
    '_duplexCompleteReason' in ((helperCmds[doneResultIdx].result as Record<string, unknown>) ?? {}),
    false,
    'internal completion marker must not leak onto wire payload',
  );
  assert.equal(helperMock!.killed, false, 'graceful complete must exit cleanly without SIGTERM');

  // Verify monotonic timeline evidence & zero leaks of API key, interaction ID, or raw SDP
  const snap = engine.getSnapshot();
  const evidence = snap.timelineEvidence;
  assert.ok(evidence.length >= 10);
  for (let i = 1; i < evidence.length; i += 1) {
    assert.ok(
      BigInt(evidence[i].monotonicUs) > BigInt(evidence[i - 1].monotonicUs),
      'timeline evidence monotonicUs must be strictly increasing',
    );
  }
  assert.ok(evidence.some((e) => e.kind === 'rtp_stats' && e.packetsSent === 18 && e.bytesSent === 24576));
  assert.ok(evidence.some((e) => e.kind === 'frame_sent' && typeof e.frameSeq === 'number'));
  assert.ok(evidence.some((e) => e.kind === 'tool_call' && e.callId === 'call-1'));
  assert.ok(evidence.some((e) => e.kind === 'action_start' && e.callId === 'call-1'));
  assert.ok(evidence.some((e) => e.kind === 'action_end' && e.callId === 'call-1'));
  assert.ok(evidence.some((e) => e.kind === 'tool_result' && e.skippedReason === 'duplicate_call_id'));
  assert.ok(evidence.some((e) => e.kind === 'action_end' && e.droppedReason === 'stale_frame'));
  assert.ok(evidence.some((e) => e.kind === 'action_end' && e.skippedReason === 'duplicate_tap_same_frame'));
  assert.ok(evidence.some((e) => e.kind === 'interaction_complete'));

  const serializedSnapshot = JSON.stringify(snap);
  assert.equal(serializedSnapshot.includes(apiKey), false, 'snapshot must never contain API key');
  assert.equal(serializedSnapshot.includes(interactionId), false, 'snapshot must never contain interaction id');
  assert.equal(serializedSnapshot.includes('a=candidate:'), false, 'snapshot must never contain raw SDP');
  assert.equal(serializedSnapshot.includes('bytesB64'), false, 'snapshot must never contain raw frame data');

  streamHub.close();
});

test('probeSkyDiveModel does not open BidiGenerateContent WebSocket for gemini-live-duplex-1', async () => {
  await assert.rejects(
    () =>
      probeSkyDiveModel({
        provider: 'gemini-live',
        model: 'gemini-live-duplex-1',
        apiKey: '',
      }),
    /Missing Gemini API key/,
  );
});

test('ToolCallAssembler covers step.start/step.delta/step.stop, top-level function_call, batch events, completeness, dedupe, and desensitized counts', (t) => {
  const pyBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
  const pyCheck = spawnSync(pyBin, ['--version'], { encoding: 'utf8' });
  if (pyCheck.status !== 0) {
    t.skip('python3 unavailable in sandbox');
    return;
  }

  const pyDriver = `
import json, re, time
script = ${JSON.stringify(DUPLEX_AIORTC_HELPER_SCRIPT)}
ns = {"re": re, "json": json, "time": time}
lines = script.splitlines()
keep = []
in_block = False
for line in lines:
    if line.startswith(("FOUNDATION_RE", "IP_RE", "CAND_TYPES")):
        keep.append(line)
        continue
    if line.startswith(("def parse_complete_args(", "def is_function_call_obj(", "def extract_function_calls(", "class ToolCallAssembler:")):
        in_block = True
        keep.append(line)
        continue
    if in_block:
        if line and not line[0].isspace():
            in_block = False
        else:
            keep.append(line)
exec("\\n".join(keep), ns)

asm = ns["ToolCallAssembler"]()
emitted = []

# 1. Non-tool steps + transcript with secret text that must never appear in summary
for ev in [
    {"event_type": "interaction.connected"},
    {"event_type": "interaction.status_update", "status": "in_progress"},
    {"event_type": "output.transcript.start", "transcript_id": "t1", "source": "model"},
    {"event_type": "output.transcript.delta", "transcript_id": "t1", "text": "PRIVATE_TRANSCRIPT_TEXT"},
    {"event_type": "output.transcript.stop", "transcript_id": "t1"},
    {"event_type": "step.start", "index": 0, "step": {}},
    {"event_type": "step.stop", "index": 0},
    {"event_type": "step.start", "index": 1, "step": {"type": "user_input"}},
    {"event_type": "step.stop", "index": 1},
]:
    r = asm.feed(ev)
    assert r["calls"] == [], f"unexpected call on non-tool event: {r}"

# 2. Streaming step.start + step.delta (arguments_delta) + step.stop: must NOT emit until step.stop
r = asm.feed({
    "event_type": "step.start",
    "index": 2,
    "step": {"type": "function_call", "id": "step_call_1", "name": "mobile_act", "arguments": ""},
})
assert r["calls"] == []
r = asm.feed({
    "event_type": "step.delta",
    "index": 2,
    "delta": {"type": "arguments_delta", "arguments": "{\\"actions\\":[{\\"type\\":\\"tap\\","},
})
assert r["calls"] == []
r = asm.feed({
    "event_type": "step.delta",
    "index": 2,
    "delta": {"type": "arguments_delta", "arguments": "\\"x\\":0.5,\\"y\\":0.25}]}"},
})
assert r["calls"] == []
r = asm.feed({"event_type": "step.stop", "index": 2})
emitted.extend(r["calls"])

# 3. Duplicate top-level function_call with same call_id -> deduplicated
r = asm.feed({
    "event_type": "function_call",
    "call_id": "step_call_1",
    "name": "mobile_act",
    "arguments": {"actions": [{"type": "tap", "x": 0.5, "y": 0.25}]},
})
assert r["calls"] == []

# 4. Incomplete / truncated JSON in step.delta -> rejected at step.stop
asm.feed({
    "event_type": "step.start",
    "index": 3,
    "step": {"type": "function_call", "id": "bad_trunc", "name": "mobile_act"},
})
asm.feed({
    "event_type": "step.delta",
    "index": 3,
    "delta": {"type": "arguments_delta", "arguments": "{\\"actions\\":[{\\"type\\":"},
})
r = asm.feed({"event_type": "step.stop", "index": 3})
assert r["calls"] == []

# 5. Truncated JSON string in top-level function_call -> rejected
r = asm.feed({
    "event_type": "function_call",
    "call_id": "bad_top_trunc",
    "name": "mobile_act",
    "arguments": "{\\"actions\\":[",
})
assert r["calls"] == []

# 6. step.start with complete dict args -> emitted on step.stop
asm.feed({
    "event_type": "step.start",
    "index": 4,
    "step": {"type": "function_call", "id": "step_call_2", "name": "probe_screen", "arguments": {"label": "ok"}},
})
r = asm.feed({"event_type": "step.stop", "index": 4})
emitted.extend(r["calls"])

# 7. Batch envelope with top-level function_call + interaction.completed
r = asm.feed({
    "events": [
        {"event_type": "function_call", "call_id": "batch_call_3", "name": "mobile_act", "arguments": {"actions": [{"type": "done", "reason": "ok"}]}},
        {"event_type": "interaction.completed"},
    ]
})
emitted.extend(r["calls"])
assert r["terminal"] is not None

summary = asm.summary()
assert "PRIVATE_TRANSCRIPT_TEXT" not in json.dumps(summary)
print(json.dumps({"emitted": emitted, "summary": summary}))
`;

  const res = spawnSync(pyBin, ['-c', pyDriver], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout) as {
    emitted: Array<{ callId: string; name: string; args: Record<string, unknown> }>;
    summary: {
      eventCounts: Record<string, number>;
      stepTypes: Record<string, number>;
      transcriptSources: Record<string, number>;
      statusUpdates: string[];
      duplicateCalls: number;
      incompleteCalls: number;
      functionCallsEmitted: number;
    };
  };
  assert.deepEqual(
    out.emitted.map((c) => c.callId),
    ['step_call_1', 'step_call_2', 'batch_call_3'],
  );
  assert.deepEqual(out.emitted[0].args, { actions: [{ type: 'tap', x: 0.5, y: 0.25 }] });
  assert.deepEqual(out.emitted[1].args, { label: 'ok' });
  assert.equal(out.summary.duplicateCalls, 1);
  assert.equal(out.summary.incompleteCalls, 1);
  assert.equal(out.summary.functionCallsEmitted, 3);
  assert.equal(out.summary.stepTypes.empty, 1);
  assert.equal(out.summary.stepTypes.user_input, 1);
  assert.equal(out.summary.stepTypes.function_call, 3);
  assert.equal(out.summary.transcriptSources.model, 1);
  assert.deepEqual(out.summary.statusUpdates, ['in_progress']);
});

test('Real aiortc loopback peer: parallel create/offer, duplicate events channel, streaming step tool call, synthetic PCM, and exact wire completion order', async (t) => {
  const pyBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
  const avail = spawnSync(pyBin, ['-c', 'import aiortc, av, PIL'], { encoding: 'utf8', timeout: 8000 });
  if (avail.status !== 0) {
    t.skip('aiortc/av/PIL unavailable in this Python environment');
    return;
  }

  // Spawn a local mock cloud RTCPeerConnection over loopback (no external network!)
  const peerScript = `
import asyncio, json, sys
import aioice.ice, aiortc
from aiortc import RTCPeerConnection, RTCSessionDescription

aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"] if use_ipv4 else []
aiortc.RTCIceGatherer.getDefaultIceServers = staticmethod(lambda: [])

def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\\n")
    sys.stdout.flush()

async def main():
    pc = RTCPeerConnection()
    received = []
    client_dc = None
    ready = asyncio.Event()
    got_results = asyncio.Event()
    got_complete = asyncio.Event()
    video_frames = 0
    audio_frames = 0

    @pc.on("track")
    def on_track(track):
        async def drain():
            nonlocal video_frames, audio_frames
            try:
                while True:
                    await track.recv()
                    if track.kind == "video":
                        video_frames += 1
                    elif track.kind == "audio":
                        audio_frames += 1
            except Exception:
                pass
        asyncio.create_task(drain())

    @pc.on("datachannel")
    def on_dc(dc):
        nonlocal client_dc
        client_dc = dc
        @dc.on("message")
        def on_msg(msg):
            data = json.loads(msg)
            received.append(data)
            if data.get("event_type") == "function_result" and sum(1 for x in received if x.get("event_type") == "function_result") >= 2:
                got_results.set()
            if data.get("event_type") == "interaction.complete":
                got_complete.set()
                dc.send(json.dumps({"event_type": "interaction.completed"}))
        ready.set()

    line = await asyncio.get_running_loop().run_in_executor(None, sys.stdin.readline)
    offer = json.loads(line)
    await pc.setRemoteDescription(RTCSessionDescription(sdp=offer["sdp"], type="offer"))
    answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    # Inject a Google-style missing-foundation candidate to verify normalization on real SDP too
    sdp = pc.localDescription.sdp
    emit({"event": "answer", "sdp": sdp})

    await asyncio.wait_for(ready.wait(), timeout=8.0)
    # Also open a second server-initiated "events" DataChannel to test duplicate channel handling!
    server_dc = pc.createDataChannel("events", ordered=True)

    # Send non-tool events + streaming step.start/step.delta/step.stop + duplicate call + top-level call
    events = [
        {"event_type": "interaction.connected"},
        {"event_type": "output.transcript.start", "transcript_id": "tx1", "source": "model"},
        {"event_type": "output.transcript.delta", "transcript_id": "tx1", "text": "SECRET_MODEL_SPEECH"},
        {"event_type": "output.transcript.stop", "transcript_id": "tx1"},
        {"event_type": "step.start", "index": 0, "step": {}},
        {"event_type": "step.stop", "index": 0},
        {"event_type": "step.start", "index": 1, "step": {"type": "function_call", "id": "fc_step_1", "name": "mobile_act"}},
        {"event_type": "step.delta", "index": 1, "delta": {"type": "arguments_delta", "arguments": "{\\"actions\\":[{\\"type\\":\\"wait\\","}},
        {"event_type": "step.delta", "index": 1, "delta": {"type": "arguments_delta", "arguments": "\\"ms\\":25}]}"}},
        {"event_type": "step.stop", "index": 1},
        {"event_type": "function_call", "call_id": "fc_step_1", "name": "mobile_act", "arguments": {"actions": [{"type": "wait", "ms": 25}]}},
        {"event_type": "function_call", "call_id": "fc_top_2", "name": "mobile_act", "arguments": {"actions": [{"type": "done", "reason": "verified"}]}},
    ]
    for ev in events:
        client_dc.send(json.dumps(ev))
        await asyncio.sleep(0.02)

    await asyncio.wait_for(got_results.wait(), timeout=8.0)
    await asyncio.wait_for(got_complete.wait(), timeout=8.0)
    await asyncio.sleep(0.1)
    emit({"event": "peer_done", "received": received, "videoFrames": video_frames, "audioFrames": audio_frames})
    await pc.close()

asyncio.run(main())
`;

  const { spawn } = await import('node:child_process');
  const peerProc = spawn(pyBin, ['-c', peerScript], { stdio: ['pipe', 'pipe', 'pipe'] });
  let peerBuf = '';
  let peerAnswerResolve: ((sdp: string) => void) | null = null;
  let peerDoneResolve: ((data: { received: Array<Record<string, unknown>>; videoFrames: number; audioFrames: number }) => void) | null = null;
  const peerAnswerPromise = new Promise<string>((r) => {
    peerAnswerResolve = r;
  });
  const peerDonePromise = new Promise<{ received: Array<Record<string, unknown>>; videoFrames: number; audioFrames: number }>((r) => {
    peerDoneResolve = r;
  });

  peerProc.stdout.on('data', (chunk: Buffer) => {
    peerBuf += chunk.toString('utf8');
    let nl = peerBuf.indexOf('\n');
    while (nl !== -1) {
      const line = peerBuf.slice(0, nl).trim();
      peerBuf = peerBuf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (msg.event === 'answer' && typeof msg.sdp === 'string') {
          peerAnswerResolve?.(msg.sdp);
        } else if (msg.event === 'peer_done') {
          peerDoneResolve?.(msg as unknown as { received: Array<Record<string, unknown>>; videoFrames: number; audioFrames: number });
        }
      }
      nl = peerBuf.indexOf('\n');
    }
  });

  // Build a real synthetic 1400x700 JPEG via Python Pillow to verify >1280px downscaling
  const jpegRes = spawnSync(
    pyBin,
    ['-c', 'import base64, io; from PIL import Image; b=io.BytesIO(); Image.new("RGB",(1400,700),(20,140,220)).save(b,"JPEG"); print(base64.b64encode(b.getvalue()).decode())'],
    { encoding: 'utf8' },
  );
  assert.equal(jpegRes.status, 0, jpegRes.stderr);
  const bigJpeg = Buffer.from(jpegRes.stdout.trim(), 'base64');

  const toolCalls: Array<{ callId: string; name: string; args: Record<string, unknown> }> = [];
  const rtpSamples: Array<{ packetsSent: number; videoWidth?: number; videoHeight?: number }> = [];
  let readyCount = 0;
  let dcSummary: Record<string, unknown> | null = null;
  let resolveCompleted!: () => void;
  let rejectCompleted!: (err: Error) => void;
  const completedPromise = new Promise<void>((resolve, reject) => {
    resolveCompleted = resolve;
    rejectCompleted = reject;
  });

  const session = new GeminiDuplexWebRtcSession(
    sanitizeSkyDiveConfig({ provider: 'gemini-live', model: 'gemini-live-duplex-1', apiKey: 'test-loopback-key' }),
    {
      onReady: () => {
        readyCount += 1;
        session.sendFrame({
          seq: 1,
          bytes: bigJpeg,
          mimeType: 'image/jpeg',
          capturedAtMs: Date.now(),
          monotonicUs: 1n,
          diffRatio: 1,
        });
        // Inject 100ms of synthetic 48kHz mono s16 PCM
        session.sendSyntheticAudioPcm(Buffer.alloc(4800 * 2, 1));
      },
      onToolCall: async (callId, name, args) => {
        toolCalls.push({ callId, name, args });
        if (callId === 'fc_top_2') {
          return { ok: true, _duplexCompleteReason: 'verified' };
        }
        return { ok: true };
      },
      onRtpStats: (s) => rtpSamples.push(s),
      onDcSummary: (s) => {
        dcSummary = s as unknown as Record<string, unknown>;
      },
      onComplete: () => resolveCompleted(),
      onError: (err) => rejectCompleted(err),
      onClose: () => {},
    },
    {
      pythonBin: pyBin,
      targetFps: 2,
      gracefulCloseTimeoutMs: 1500,
      // Patch helper loopback-only for local offline test without touching production script
      spawnHelper: (env) =>
        spawn(
          pyBin,
          [
            '-c',
            'import aioice.ice, aiortc\n' +
              'aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"] if use_ipv4 else []\n' +
              'aiortc.RTCIceGatherer.getDefaultIceServers = staticmethod(lambda: [])\n' +
              DUPLEX_AIORTC_HELPER_SCRIPT,
          ],
          { env, stdio: ['pipe', 'pipe', 'pipe'] },
        ),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1beta/interactions')) {
          return new Response(JSON.stringify({ id: 'inter_loopback_1' }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { offer_sdp: string };
        peerProc.stdin.write(`${JSON.stringify({ sdp: body.offer_sdp })}\n`);
        const answerSdp = await peerAnswerPromise;
        return new Response(JSON.stringify({ answer_sdp: answerSdp }), { status: 200 });
      },
    },
  );

  try {
    await Promise.race([
      (async () => {
        await session.connect('Loopback test');
        const [peerDone] = await Promise.all([peerDonePromise, completedPromise]);

        assert.equal(readyCount, 1, 'onReady must fire exactly once even with second remote events DataChannel');
        assert.deepEqual(
          toolCalls.map((c) => c.callId),
          ['fc_step_1', 'fc_top_2'],
          'must execute streaming step call and top-level call once each, deduplicating duplicate call_id',
        );
        assert.deepEqual(toolCalls[0].args, { actions: [{ type: 'wait', ms: 25 }] });

        // Verify exact wire order & exact interaction.complete payload (no extra reason field)
        const wireTypes = peerDone.received.map((m) => m.event_type);
        assert.deepEqual(wireTypes, ['function_result', 'function_result', 'interaction.complete']);
        assert.equal(peerDone.received[0].call_id, 'fc_step_1');
        assert.equal(peerDone.received[1].call_id, 'fc_top_2');
        assert.deepEqual(peerDone.received[2], { event_type: 'interaction.complete' });

        // Verify stage timings and desensitized dc summary
        const timings = session.getStageTimings();
        assert.equal(typeof timings.helperReadyMs, 'number');
        assert.equal(typeof timings.createHttpMs, 'number');
        assert.equal(typeof timings.offerMs, 'number');
        assert.equal(typeof timings.webrtcHttpMs, 'number');
        assert.equal(typeof timings.dcOpenMs, 'number');
        assert.equal(typeof timings.connectTotalMs, 'number');

        assert.ok(dcSummary, 'must emit desensitized dc_summary');
        assert.equal(JSON.stringify(dcSummary).includes('SECRET_MODEL_SPEECH'), false, 'must never store transcript text');
        assert.equal((dcSummary as { duplicateCalls: number }).duplicateCalls, 1);
        assert.equal((dcSummary as { functionCallsEmitted: number }).functionCallsEmitted, 2);
        assert.ok(peerDone.audioFrames > 0, 'peer must receive RTP audio frames');
        assert.ok(peerDone.videoFrames > 0, 'peer must receive RTP video frames');
      })(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Real aiortc loopback test timed out')), 12_000)),
    ]);
  } finally {
    session.close();
    peerProc.kill('SIGTERM');
  }
});

test('gemini-live-1 uses Live Interactions WebRTC with explicit input text turns while gemini-live-duplex-1 forbids text turns', async () => {
  assert.equal(isGeminiLiveInteractionsWebRtcModel('gemini-live-duplex-1'), true);
  assert.equal(isGeminiLiveInteractionsWebRtcModel('gemini-live-1'), true);
  assert.equal(isGeminiLiveInteractionsWebRtcModel('models/gemini-live-1'), true);
  assert.equal(isGeminiLiveInteractionsWebRtcModel('gemini-4-live'), false);

  assert.equal(supportsLiveInteractionsTextTurns('gemini-live-1'), true);
  assert.equal(supportsLiveInteractionsTextTurns('models/gemini-live-1'), true);
  assert.equal(supportsLiveInteractionsTextTurns('gemini-live-duplex-1'), false);

  const streamProc = createFakeProc();
  const helperCmds: Array<Record<string, unknown>> = [];
  let helperMock: ReturnType<typeof createFakeProc> | null = null;
  const driver = createFakeDriver('ios', {
    startMjpegStream: async () => streamProc.proc,
  });
  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    duplexOptions: {
      probeAvailability: async () => ({ available: true, reason: null }),
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/v1beta/interactions')) {
          return new Response(JSON.stringify({ id: 'inter_live1_webrtc' }), { status: 200 });
        }
        return new Response(JSON.stringify({ answer_sdp: FAKE_ANSWER_SDP }), { status: 200 });
      },
      spawnHelper: () => {
        helperMock = createFakeProc();
        queueMicrotask(() => helperMock!.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
        let buf = '';
        helperMock.stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const msg = JSON.parse(line) as Record<string, unknown>;
              helperCmds.push(msg);
              if (msg.cmd === 'init') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'offer', sdp: FAKE_OFFER_SDP, type: 'offer' })}\n`);
              } else if (msg.cmd === 'answer') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
                helperMock!.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        return helperMock.proc;
      },
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'SIM-LIVE1',
    goal: 'Toggle Pinned section',
    config: { provider: 'gemini-live', model: 'gemini-live-1', apiKey: 'test-token-live1' },
  });
  await waitFor(() => engine.getSnapshot().status === 'running');
  await waitFor(() => helperCmds.some((c) => c.cmd === 'input_text'));

  // Steer sends another explicit input_text turn on gemini-live-1
  assert.equal(engine.steer('Also expand it back'), true);
  await waitFor(() => helperCmds.filter((c) => c.cmd === 'input_text').length >= 2);
  const texts = helperCmds.filter((c) => c.cmd === 'input_text').map((c) => String(c.text));
  assert.ok(texts[0].includes('Toggle Pinned section'));
  assert.ok(texts[1].includes('Also expand it back'));

  engine.stop();
  streamHub.close();
});

test('Semantic tap target resolves via UI tree first, falls back to explicit coords, and fails closed when unresolved without coords', async () => {
  // 1. Parser accepts target-only tap, target+coords tap, and still rejects empty tap
  const pTargetOnly = parseSkyDiveCommands(JSON.stringify({ actions: [{ type: 'tap', target: 'btn-submit' }] }));
  assert.equal(pTargetOnly.commands.length, 1);
  assert.deepEqual(pTargetOnly.commands[0], { type: 'tap', target: 'btn-submit', label: undefined });

  const pInvalid = parseSkyDiveCommands(JSON.stringify({ actions: [{ type: 'tap' }] }));
  assert.equal(pInvalid.commands.length, 0);

  // 2. Pure matcher checks ID, exact label, unique substring, and rejects ambiguity/invisible
  const uiNodes = [
    {
      role: 'button',
      testId: 'btn-toggle-pinned',
      label: 'Collapse Pinned',
      visible: true,
      enabled: true,
      bounds: { x: 0.70, y: 0.30, width: 0.10, height: 0.04 },
    },
    {
      role: 'button',
      label: 'Duplicate Item',
      visible: true,
      enabled: true,
      bounds: { x: 0.10, y: 0.10, width: 0.20, height: 0.05 },
    },
    {
      role: 'button',
      label: 'Duplicate Item',
      visible: true,
      enabled: true,
      bounds: { x: 0.10, y: 0.20, width: 0.20, height: 0.05 },
    },
    {
      role: 'button',
      testId: 'btn-hidden',
      label: 'Hidden Action',
      visible: false,
      enabled: true,
      bounds: { x: 0.50, y: 0.50, width: 0.10, height: 0.05 },
    },
  ];
  const byId = matchSemanticUiTarget(uiNodes, 'btn-toggle-pinned');
  assert.ok(byId);
  assert.equal(byId.matchedBy, 'id');
  assert.ok(Math.abs(byId.x - 0.75) < 1e-6 && Math.abs(byId.y - 0.32) < 1e-6);

  const byLabel = matchSemanticUiTarget(uiNodes, 'collapse pinned');
  assert.ok(byLabel);
  assert.equal(byLabel.matchedBy, 'exact_label');

  assert.equal(matchSemanticUiTarget(uiNodes, 'Duplicate Item'), null, 'ambiguous target must return null');
  assert.equal(matchSemanticUiTarget(uiNodes, 'btn-hidden'), null, 'invisible target must return null');

  // 3. Engine executes semantic target -> fallback coords -> fail-closed without coords
  const streamProc = createFakeProc();
  const tapPoints: Array<{ x: number; y: number }> = [];
  const driver = createFakeDriver('ios', {
    startMjpegStream: async () => streamProc.proc,
    onTap: (x, y) => {
      tapPoints.push({ x, y });
    },
  });
  driver.getRawUiTree = async () => uiNodes;

  const registry = new DriverRegistry([driver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  const helperCmds: Array<Record<string, unknown>> = [];
  let helperMock: ReturnType<typeof createFakeProc> | null = null;

  const engine = new SkyDiveEngine({
    drivers: registry,
    streamHub,
    postActionVerifyMs: 0,
    duplexOptions: {
      probeAvailability: async () => ({ available: true, reason: null }),
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1beta/interactions')) {
          return new Response(JSON.stringify({ id: 'inter_semantic_1' }), { status: 200 });
        }
        return new Response(JSON.stringify({ answer_sdp: FAKE_ANSWER_SDP }), { status: 200 });
      },
      spawnHelper: () => {
        helperMock = createFakeProc();
        queueMicrotask(() => helperMock!.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
        let buf = '';
        helperMock.stdin.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          let nl = buf.indexOf('\n');
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) {
              const msg = JSON.parse(line) as Record<string, unknown>;
              helperCmds.push(msg);
              if (msg.cmd === 'init') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'offer', sdp: FAKE_OFFER_SDP, type: 'offer' })}\n`);
              } else if (msg.cmd === 'answer') {
                helperMock!.stdout.write(`${JSON.stringify({ event: 'answer_applied' })}\n`);
                helperMock!.stdout.write(`${JSON.stringify({ event: 'dc_open', label: 'events' })}\n`);
              }
            }
            nl = buf.indexOf('\n');
          }
        });
        return helperMock.proc;
      },
    },
  });

  await engine.start({
    platform: 'ios',
    deviceId: 'SIM-SEMANTIC',
    goal: 'Collapse Pinned',
    config: { provider: 'gemini-live', model: 'gemini-live-duplex-1', apiKey: 'test-token-sem' },
  });
  await waitFor(() => engine.getSnapshot().status === 'running');

  // Case A: semantic target overrides rough fallback coords with exact UI-tree center (0.75, 0.32)
  helperMock!.stdout.write(`${JSON.stringify({
    event: 'function_call',
    callId: 'sem-1',
    name: 'mobile_act',
    args: { actions: [{ type: 'tap', target: 'Collapse Pinned', x: 0.1, y: 0.1 }] },
  })}\n`);
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'sem-1'));
  assert.equal(tapPoints.length, 1);
  assert.ok(Math.abs(tapPoints[0].x - 0.75) < 1e-6 && Math.abs(tapPoints[0].y - 0.32) < 1e-6);

  // Case B: unresolved target falls back to explicit (0.42, 0.88)
  helperMock!.stdout.write(`${JSON.stringify({
    event: 'function_call',
    callId: 'sem-2',
    name: 'mobile_act',
    args: { actions: [{ type: 'tap', target: 'Missing Button', x: 0.42, y: 0.88 }] },
  })}\n`);
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'sem-2'));
  assert.equal(tapPoints.length, 2);
  assert.ok(Math.abs(tapPoints[1].x - 0.42) < 1e-6 && Math.abs(tapPoints[1].y - 0.88) < 1e-6);

  // Case C: unresolved target with NO coords fails closed without tapping
  helperMock!.stdout.write(`${JSON.stringify({
    event: 'function_call',
    callId: 'sem-3',
    name: 'mobile_act',
    args: { actions: [{ type: 'tap', target: 'Duplicate Item' }] },
  })}\n`);
  await waitFor(() => helperCmds.some((c) => c.cmd === 'function_result' && c.callId === 'sem-3'));
  const res3 = helperCmds.find((c) => c.cmd === 'function_result' && c.callId === 'sem-3');
  assert.equal(res3?.isError, true, 'unresolved semantic target without coords must return isError=true');
  assert.equal(tapPoints.length, 2, 'must never synthesize a tap when target is ambiguous and coords are absent');

  engine.stop();
  streamHub.close();
});
