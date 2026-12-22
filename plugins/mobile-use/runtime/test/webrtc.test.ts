import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { DriverRegistry } from '../src/drivers/registry.ts';
import type { DeviceInfo, MobileDriver, Platform } from '../src/drivers/types.ts';
import { SharedStreamHub } from '../src/hub/stream-hub.ts';
import {
  AIORTC_HELPER_SCRIPT,
  buildSanitizedHelperEnv,
  filterLoopbackAnswerSdp,
  isLoopbackAddress,
  LocalWebRtcManager,
  probeAiortcAvailability,
  validateLocalSignalingRequest,
  validateLoopbackSdp,
  WEBRTC_INSTALL_COMMAND,
} from '../src/hub/webrtc.ts';

function makeJpegFrame(tag: number, size = 96): Buffer {
  const payload = Buffer.alloc(size, tag & 0xff);
  for (let i = 0; i < payload.length; i += 1) {
    if (payload[i] === 0xff) payload[i] = 0xfe;
  }
  payload[0] = tag & 0x7f;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), payload, Buffer.from([0xff, 0xd9])]);
}

function createMockProcess() {
  const proc = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  let killed = false;
  (proc as unknown as { stdout: PassThrough }).stdout = stdout;
  (proc as unknown as { stderr: PassThrough }).stderr = stderr;
  (proc as unknown as { stdin: PassThrough }).stdin = stdin;
  (proc as unknown as { killed: boolean }).killed = false;
  proc.kill = (() => {
    if (!killed) {
      killed = true;
      (proc as unknown as { killed: boolean }).killed = true;
      stdout.end();
      stderr.end();
      stdin.end();
      queueMicrotask(() => proc.emit('exit', 0, 'SIGTERM'));
    }
    return true;
  }) as ChildProcess['kill'];
  return {
    proc,
    stdout,
    stderr,
    stdin,
    get killed() {
      return killed;
    },
  };
}

function createStreamDriver(platform: Platform, startMjpegStream: (deviceId: string) => Promise<ChildProcess>): MobileDriver {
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
    async bootDevice(deviceId = 'dev-1'): Promise<DeviceInfo> {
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
    async takeScreenshot() {
      throw new Error('takeScreenshot should not be called by WebRTC preview');
    },
    async getRawUiTree() {
      return [];
    },
    async tapPoint() {},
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
    startMjpegStream,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor timed out');
}

const RAW_CANDIDATELESS_OFFER_SDP = [
  'v=0',
  'o=- 12345 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 0.0.0.0',
  'a=recvonly',
  '',
].join('\r\n');

const VALID_LOOPBACK_OFFER_SDP = [
  'v=0',
  'o=- 12345 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 127.0.0.1',
  'a=candidate:1 1 UDP 2122252543 127.0.0.1 54321 typ host',
  'a=end-of-candidates',
  '',
].join('\r\n');

const VALID_LOOPBACK_ANSWER_SDP = [
  'v=0',
  'o=- 67890 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 127.0.0.1',
  'a=candidate:1 1 UDP 2122252543 127.0.0.1 54322 typ host',
  'a=candidate:2 1 UDP 1686052607 192.0.2.50 54323 typ host',
  'a=candidate:3 1 UDP 1686052606 203.0.113.9 54324 typ srflx raddr 127.0.0.1 rport 54322',
  '',
].join('\r\n');

test('buildSanitizedHelperEnv strips all secrets and API keys from helper environment', () => {
  const env = buildSanitizedHelperEnv({
    PATH: '/usr/bin:/bin',
    HOME: '/tmp/mobile-use-test-home',
    LANG: 'en_US.UTF-8',
    GEMINI_API_KEY: 'secret-gemini-key',
    OPENAI_API_KEY: 'secret-openai-key',
    ANTHROPIC_API_KEY: 'secret-anthropic-key',
    SKYDIVE_API_KEY: 'secret-skydive-key',
    AWS_SECRET_ACCESS_KEY: 'secret-aws-key',
    GITHUB_TOKEN: 'secret-gh-token',
    CUSTOM_PASSWORD: 'secret-password',
  });
  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.HOME, '/tmp/mobile-use-test-home');
  assert.equal(env.PYTHONUNBUFFERED, '1');
  assert.equal('GEMINI_API_KEY' in env, false);
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.equal('ANTHROPIC_API_KEY' in env, false);
  assert.equal('SKYDIVE_API_KEY' in env, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in env, false);
  assert.equal('GITHUB_TOKEN' in env, false);
  assert.equal('CUSTOM_PASSWORD' in env, false);
});

test('validateLocalSignalingRequest enforces loopback and same-origin boundaries', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.0.2.10'), false);
  assert.equal(isLoopbackAddress('198.51.100.8'), false);

  const localOrigin = ['http:', '', '127.0.0.1:4310'].join('/');
  const foreignOrigin = ['https:', '', 'other.invalid'].join('/');

  const ok = validateLocalSignalingRequest({
    headers: { host: '127.0.0.1:4310', origin: localOrigin, 'sec-fetch-site': 'same-origin' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as import('node:http').IncomingMessage, 4310, { requireOrigin: true });
  assert.equal(ok.ok, true);

  const remoteBad = validateLocalSignalingRequest({
    headers: { host: '127.0.0.1:4310', origin: localOrigin },
    socket: { remoteAddress: '198.51.100.5' },
  } as unknown as import('node:http').IncomingMessage, 4310, { requireOrigin: true });
  assert.equal(remoteBad.ok, false);
  assert.equal(remoteBad.status, 403);

  const originBad = validateLocalSignalingRequest({
    headers: { host: '127.0.0.1:4310', origin: foreignOrigin },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as import('node:http').IncomingMessage, 4310, { requireOrigin: true });
  assert.equal(originBad.ok, false);
  assert.equal(originBad.status, 403);

  const crossSiteBad = validateLocalSignalingRequest({
    headers: { host: '127.0.0.1:4310', 'sec-fetch-site': 'cross-site' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as import('node:http').IncomingMessage, 4310);
  assert.equal(crossSiteBad.ok, false);
  assert.equal(crossSiteBad.status, 403);

  const hostBad = validateLocalSignalingRequest({
    headers: { host: '192.0.2.20:4310' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as import('node:http').IncomingMessage, 4310);
  assert.equal(hostBad.ok, false);
  assert.equal(hostBad.status, 403);
});

test('validateLoopbackSdp accepts raw candidate-less offer, rejects non-loopback/STUN/TURN, and filterLoopbackAnswerSdp enforces CRLF', () => {
  const rawCheck = validateLoopbackSdp(RAW_CANDIDATELESS_OFFER_SDP);
  assert.equal(rawCheck.ok, true);
  assert.equal(rawCheck.loopbackCandidateCount, 0);

  const validCheck = validateLoopbackSdp(VALID_LOOPBACK_OFFER_SDP);
  assert.equal(validCheck.ok, true);
  assert.equal(validCheck.loopbackCandidateCount, 1);

  const externalConnOffer = RAW_CANDIDATELESS_OFFER_SDP.replace('c=IN IP4 0.0.0.0', 'c=IN IP4 198.51.100.44');
  assert.equal(validateLoopbackSdp(externalConnOffer).ok, false);

  const lanOffer = VALID_LOOPBACK_OFFER_SDP.replace('127.0.0.1 54321 typ host', '192.0.2.44 54321 typ host');
  assert.equal(validateLoopbackSdp(lanOffer).ok, false);

  const srflxOffer = VALID_LOOPBACK_OFFER_SDP.replace('typ host', 'typ srflx');
  assert.equal(validateLoopbackSdp(srflxOffer).ok, false);

  const relayOffer = VALID_LOOPBACK_OFFER_SDP.replace('typ host', 'typ relay');
  assert.equal(validateLoopbackSdp(relayOffer).ok, false);

  const filtered = filterLoopbackAnswerSdp(VALID_LOOPBACK_ANSWER_SDP.replace(/\r\n/g, '\n'));
  assert.ok(filtered.endsWith('\r\n'), 'filtered answer SDP must end with CRLF');
  assert.ok(filtered.includes('127.0.0.1 54322 typ host'));
  assert.equal(filtered.includes('192.0.2.50'), false);
  assert.equal(filtered.includes('203.0.113.9'), false);
});

test('AIORTC_HELPER_SCRIPT patches aioice.ice.get_host_addresses to IPv4 loopback only and emits CRLF answers', () => {
  assert.ok(AIORTC_HELPER_SCRIPT.includes('aioice.ice.get_host_addresses = _loopback_only_addresses'));
  assert.ok(AIORTC_HELPER_SCRIPT.includes('return ["127.0.0.1"] if use_ipv4 else []'));
  assert.ok(AIORTC_HELPER_SCRIPT.includes('iceServers=[]'));
  assert.ok(AIORTC_HELPER_SCRIPT.includes('"\\r\\n".join(kept_lines) + "\\r\\n"'));
});

test('LocalWebRtcManager async probe does not permanently cache failure and coalesces concurrent probes', async () => {
  const registry = new DriverRegistry([]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  let probeCalls = 0;
  let shouldSucceed = false;

  const manager = new LocalWebRtcManager(streamHub, {
    probeAvailability: async () => {
      probeCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return shouldSucceed
        ? { available: true, reason: null }
        : { available: false, reason: 'cold import slow' };
    },
  });

  // Two concurrent calls coalesce into 1 probe
  const [firstA, firstB] = await Promise.all([manager.checkAvailability(), manager.checkAvailability()]);
  assert.equal(firstA.available, false);
  assert.equal(firstB.available, false);
  assert.equal(probeCalls, 1, 'concurrent probes must coalesce');

  // Failure is NOT permanently cached: next call retries and succeeds
  shouldSucceed = true;
  const second = await manager.checkAvailability();
  assert.equal(second.available, true);
  assert.equal(probeCalls, 2, 'failed probe must remain retryable');

  // Positive availability IS cached
  const third = await manager.checkAvailability();
  assert.equal(third.available, true);
  assert.equal(probeCalls, 2);

  manager.close();
  streamHub.close();
});

test('LocalWebRtcManager returns clear manual install steps and MJPEG fallback when aiortc is unavailable', async () => {
  const registry = new DriverRegistry([]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });
  let spawned = 0;
  const manager = new LocalWebRtcManager(streamHub, {
    probeAvailability: async () => ({ available: false, reason: 'aiortc not installed' }),
    spawnHelper: () => {
      spawned += 1;
      return createMockProcess().proc;
    },
  });

  const status = await manager.getStatus();
  assert.equal(status.available, false);
  assert.equal(status.installCommand, WEBRTC_INSTALL_COMMAND);
  assert.ok(status.installSteps.length >= 2);
  assert.equal(status.iceServers.length, 0);

  const offerRes = await manager.createOfferAnswer({
    platform: 'ios',
    deviceId: 'SIM-1',
    sdp: RAW_CANDIDATELESS_OFFER_SDP,
    type: 'offer',
  });
  assert.equal(offerRes.ok, false);
  assert.equal(offerRes.status, 503);
  assert.equal(offerRes.fallback, 'mjpeg');
  assert.equal(offerRes.installCommand, WEBRTC_INSTALL_COMMAND);
  assert.equal(spawned, 0, 'must never auto-install or spawn helper when unavailable');

  manager.close();
  streamHub.close();
});

test('LocalWebRtcManager rejects helper answer with zero loopback candidates (502) and cleans up session', async () => {
  const streamProc = createMockProcess();
  const iosDriver = createStreamDriver('ios', async () => streamProc.proc);
  const registry = new DriverRegistry([iosDriver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  const answerWithoutLoopback = [
    'v=0',
    'o=- 67890 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'c=IN IP4 127.0.0.1',
    'a=candidate:2 1 UDP 1686052607 192.0.2.50 54323 typ host',
    '',
  ].join('\r\n');

  const manager = new LocalWebRtcManager(streamHub, {
    handshakeTimeoutMs: 2000,
    probeAvailability: async () => ({ available: true, reason: null }),
    spawnHelper: () => {
      const mock = createMockProcess();
      queueMicrotask(() => mock.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
      let buf = '';
      mock.stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            if (msg.cmd === 'offer') {
              mock.stdout.write(`${JSON.stringify({ event: 'answer', sessionId: msg.sessionId, sdp: answerWithoutLoopback })}\n`);
            }
          }
          idx = buf.indexOf('\n');
        }
      });
      return mock.proc;
    },
  });

  const res = await manager.createOfferAnswer({
    platform: 'ios',
    deviceId: 'SIM-BAD-ANS',
    sdp: RAW_CANDIDATELESS_OFFER_SDP,
    type: 'offer',
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 502);
  assert.equal(res.fallback, 'mjpeg');
  assert.equal(manager.getDiagnostics().activeSessions, 0);

  manager.close();
  streamHub.close();
});

test('LocalWebRtcManager shares SharedStreamHub stream, caps concurrency & backlog, and cleans up on switch/stopDevice/close', async () => {
  const streamProc1 = createMockProcess();
  const streamProc2 = createMockProcess();
  let streamStarts = 0;
  const iosDriver = createStreamDriver('ios', async (deviceId) => {
    streamStarts += 1;
    return deviceId === 'SIM-1' ? streamProc1.proc : streamProc2.proc;
  });
  const registry = new DriverRegistry([iosDriver]);
  const streamHub = new SharedStreamHub(registry, { graceMs: 0 });

  const helperProcs: Array<{
    mock: ReturnType<typeof createMockProcess>;
    env: NodeJS.ProcessEnv;
    receivedFrames: number;
    closedSessionIds: string[];
  }> = [];

  const manager = new LocalWebRtcManager(streamHub, {
    maxSessions: 1,
    handshakeTimeoutMs: 2000,
    idleTimeoutMs: 5000,
    probeAvailability: async () => ({ available: true, reason: null }),
    spawnHelper: (env) => {
      const mock = createMockProcess();
      const record = { mock, env, receivedFrames: 0, closedSessionIds: [] as string[] };
      helperProcs.push(record);
      queueMicrotask(() => {
        mock.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`);
      });
      let buf = '';
      mock.stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            if (msg.cmd === 'offer') {
              mock.stdout.write(
                `${JSON.stringify({ event: 'answer', sessionId: msg.sessionId, sdp: VALID_LOOPBACK_ANSWER_SDP })}\n`,
              );
            } else if (msg.cmd === 'frame') {
              record.receivedFrames += 1;
            } else if (msg.cmd === 'close' && typeof msg.sessionId === 'string') {
              record.closedSessionIds.push(msg.sessionId);
            }
          }
          idx = buf.indexOf('\n');
        }
      });
      return mock.proc;
    },
  });

  // Pre-acquire a shared stream lease (simulating SkyDive or MJPEG already active)
  const existingLease = await streamHub.acquire('ios', 'SIM-1');
  assert.ok(existingLease);
  assert.equal(streamStarts, 1);

  // Create WebRTC session for SIM-1 using raw candidate-less offer: must reuse existing SharedStreamHub stream
  const res1 = await manager.createOfferAnswer({
    platform: 'ios',
    deviceId: 'SIM-1',
    sdp: RAW_CANDIDATELESS_OFFER_SDP,
    type: 'offer',
    clientId: 'client-a',
  });
  assert.equal(res1.ok, true);
  assert.equal(streamStarts, 1, 'WebRTC must reuse the existing SharedStreamHub stream');
  assert.equal(res1.sdp?.includes('127.0.0.1 54322 typ host'), true);
  assert.equal(res1.sdp?.endsWith('\r\n'), true);
  assert.equal(res1.sdp?.includes('192.0.2.50'), false, 'non-loopback answer candidates must be stripped');
  assert.equal('GEMINI_API_KEY' in helperProcs[0].env, false);

  // Second distinct client exceeds maxSessions=1 -> 429
  const resCap = await manager.createOfferAnswer({
    platform: 'ios',
    deviceId: 'SIM-1',
    sdp: RAW_CANDIDATELESS_OFFER_SDP,
    type: 'offer',
    clientId: 'client-b',
  });
  assert.equal(resCap.ok, false);
  assert.equal(resCap.status, 429);

  // Push a burst of frames: helper receives frames from the shared stream
  for (let i = 1; i <= 5; i += 1) {
    streamProc1.stdout.write(makeJpegFrame(i));
  }
  await waitFor(() => helperProcs[0].receivedFrames >= 1);

  // Same client switching to SIM-2 replaces SIM-1 session cleanly
  const res2 = await manager.createOfferAnswer({
    platform: 'ios',
    deviceId: 'SIM-2',
    sdp: RAW_CANDIDATELESS_OFFER_SDP,
    type: 'offer',
    clientId: 'client-a',
  });
  assert.equal(res2.ok, true);
  assert.ok(res1.sessionId && helperProcs[0].closedSessionIds.includes(res1.sessionId), 'previous session must be closed on device switch');
  assert.equal(manager.getDiagnostics().activeSessions, 1);

  // stopDevice('ios', 'SIM-2') cleans up the WebRTC session and releases SIM-2 stream
  const stopped = manager.stopDevice('ios', 'SIM-2');
  assert.equal(stopped, 1);
  assert.ok(res2.sessionId && helperProcs[0].closedSessionIds.includes(res2.sessionId));
  assert.equal(manager.getDiagnostics().activeSessions, 0);

  existingLease.release();
  await waitFor(() => streamHub.getActiveStreamCount() === 0);
  manager.close();
  assert.equal(helperProcs[0].mock.killed, true, 'helper process must be killed on manager.close()');
  streamHub.close();
});

test('Preview Hub UI sends raw candidate-less createOffer SDP, exposes WebRTC selector, loopback iceServers, independent negotiation timeout, post-answer first-frame countdown, and MJPEG fallback', () => {
  const uiDir = join(import.meta.dirname, '..', 'src', 'hub', 'ui');
  const html = readFileSync(join(uiDir, 'index.html'), 'utf8');
  const css = readFileSync(join(uiDir, 'styles.css'), 'utf8');
  const previewJs = readFileSync(join(uiDir, 'js', 'preview-webrtc.js'), 'utf8');

  assert.ok(html.includes('id="transport-mjpeg"'));
  assert.ok(html.includes('id="transport-webrtc"'));
  assert.ok(html.includes('id="webrtc-status-pill"'));
  // Transport toggle lives inside the settings sheet, keeping the top header unclogged
  const headerMatch = html.match(/<header>[\s\S]*?<\/header>/);
  assert.ok(headerMatch, 'Preview Hub UI must have a top <header>');
  assert.equal(headerMatch[0].includes('id="transport-webrtc"'), false, 'WebRTC toggle must not crowd the top header');
  const sheetTransportIdx = html.indexOf('id="sheet-transport-bar"');
  const webrtcBtnIdx = html.indexOf('id="transport-webrtc"');
  assert.ok(sheetTransportIdx !== -1 && webrtcBtnIdx > sheetTransportIdx, 'WebRTC toggle must live in the settings sheet transport bar');
  // Device picker trigger must stay bounded inside .picker-wrap so it never overlaps .top-right controls
  const pickerCssMatch = css.match(/\.picker-trigger\s*\{[\s\S]*?\}/);
  assert.ok(pickerCssMatch && pickerCssMatch[0].includes('max-width: 100%'), '.picker-trigger must cap width to 100% of .picker-wrap');
  assert.ok(previewJs.includes('new RTCPeerConnection({ iceServers: [] })'));
  assert.ok(previewJs.includes('const rawOfferSdp = offer && offer.sdp;'));
  assert.ok(previewJs.includes('sdp: rawOfferSdp'));
  assert.ok(previewJs.includes("'/api/webrtc/offer'"));
  assert.ok(previewJs.includes("'/api/webrtc/close'"));
  assert.ok(previewJs.includes('fallbackToMjpeg'));

  // Negotiation must have its own finite timeout, and first-frame countdown must start AFTER setRemoteDescription
  const negTimerIdx = previewJs.indexOf('webrtcNegotiationTimer = setTimeout');
  const setRemoteIdx = previewJs.indexOf("await pc.setRemoteDescription({ type: data.type || 'answer', sdp: data.sdp })");
  const firstFrameIdx = previewJs.indexOf('webrtcFirstFrameTimer = setTimeout');
  assert.ok(negTimerIdx !== -1, 'local WebRTC negotiation must have an independent finite timeout');
  assert.ok(setRemoteIdx !== -1, 'local WebRTC preview must apply remote answer SDP');
  assert.ok(firstFrameIdx !== -1, 'local WebRTC preview must arm a first-frame timeout');
  assert.ok(negTimerIdx < setRemoteIdx, 'negotiation timeout must be armed before signaling completes');
  assert.ok(setRemoteIdx < firstFrameIdx, 'first-frame countdown must start only after applying answer SDP');
});

test('Optional non-mock aiortc loopback acceptance: raw candidate-less offer -> loopback answer -> decoded video frame', async (t) => {
  const pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
  const avail = await probeAiortcAvailability(pythonBin, 15_000);
  if (!avail.available) {
    t.skip(`Optional aiortc not installed locally (${avail.reason ?? 'unavailable'})`);
    return;
  }

  // Run an isolated loopback-only peer test with a real aiortc helper + real aiortc client peer.
  const acceptanceScript = [
    'import asyncio, base64, io, json, sys',
    'from PIL import Image',
    'import aioice, aioice.ice',
    'def _lo(use_ipv4=True, use_ipv6=True):',
    '    return ["127.0.0.1"] if use_ipv4 else []',
    'aioice.ice.get_host_addresses = _lo',
    'if hasattr(aioice, "get_host_addresses"): aioice.get_host_addresses = _lo',
    'from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription',
    'async def run():',
    '    client_pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))',
    '    client_pc.addTransceiver("video", direction="recvonly")',
    '    raw_offer = await client_pc.createOffer()',
    '    await client_pc.setLocalDescription(raw_offer)',
    '    got_frame = asyncio.Event()',
    '    @client_pc.on("track")',
    '    async def on_track(track):',
    '        frame = await asyncio.wait_for(track.recv(), timeout=10.0)',
    '        if frame.width > 0 and frame.height > 0:',
    '            got_frame.set()',
    '    helper_code = sys.stdin.read()',
    '    proc = await asyncio.create_subprocess_exec(sys.executable, "-c", helper_code, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)',
    '    ready_line = await asyncio.wait_for(proc.stdout.readline(), timeout=15.0)',
    '    assert json.loads(ready_line.decode())["event"] == "ready"',
    '    proc.stdin.write((json.dumps({"cmd":"offer","sessionId":"s1","sdp":raw_offer.sdp,"type":"offer"})+"\\n").encode())',
    '    await proc.stdin.drain()',
    '    ans_msg = None',
    '    for _ in range(10):',
    '        line = await asyncio.wait_for(proc.stdout.readline(), timeout=15.0)',
    '        msg = json.loads(line.decode())',
    '        if msg.get("event") == "answer":',
    '            ans_msg = msg',
    '            break',
    '    assert ans_msg is not None and "127.0.0.1" in ans_msg["sdp"] and ans_msg["sdp"].endswith("\\r\\n")',
    '    await client_pc.setRemoteDescription(RTCSessionDescription(sdp=ans_msg["sdp"], type="answer"))',
    '    buf = io.BytesIO()',
    '    Image.new("RGB", (64, 64), (20, 140, 220)).save(buf, format="JPEG")',
    '    proc.stdin.write((json.dumps({"cmd":"frame","sessionId":"s1","bytesB64":base64.b64encode(buf.getvalue()).decode()})+"\\n").encode())',
    '    await proc.stdin.drain()',
    '    await asyncio.wait_for(got_frame.wait(), timeout=10.0)',
    '    proc.stdin.write((json.dumps({"cmd":"shutdown"})+"\\n").encode())',
    '    await proc.stdin.drain()',
    '    await client_pc.close()',
    '    await proc.wait()',
    '    print("ACCEPTANCE_OK")',
    'asyncio.run(run())',
  ].join('\n');

  const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const proc = spawn(pythonBin, ['-c', acceptanceScript], {
      env: buildSanitizedHelperEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    proc.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    proc.stdin?.end(AIORTC_HELPER_SCRIPT);
    proc.on('exit', (code) => resolve({ code, stdout, stderr }));
    proc.on('error', (err) => resolve({ code: -1, stdout, stderr: err.message }));
  });

  if (result.code !== 0 && /Operation not permitted|PermissionError|EPERM|EACCES/i.test(result.stderr)) {
    t.skip('Loopback UDP socket binding blocked by sandbox');
    return;
  }
  assert.equal(result.code, 0, `Real aiortc loopback acceptance failed: ${result.stderr}`);
  assert.ok(result.stdout.includes('ACCEPTANCE_OK'));
});
