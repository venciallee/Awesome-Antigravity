import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Platform } from '../drivers/types.ts';
import type {
  SharedStreamFrame,
  SharedStreamHub,
  SharedStreamLease,
} from './stream-hub.ts';

export const WEBRTC_INSTALL_COMMAND = 'python3 -m pip install aiortc av pillow';
export const WEBRTC_INSTALL_STEPS = [
  'Install optional local WebRTC dependencies manually (never auto-installed):',
  `  ${WEBRTC_INSTALL_COMMAND}`,
  'Restart Preview Hub or switch preview transport to WebRTC.',
] as const;

const HELPER_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'PYTHONPATH',
  'PYTHONHOME',
] as const;

/**
 * Builds a minimal, sanitized environment for the optional local aiortc helper.
 * Uses an explicit allowlist so API keys, tokens, and other secrets are never leaked.
 */
export function buildSanitizedHelperEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
  };
  for (const key of HELPER_ENV_ALLOWLIST) {
    const val = sourceEnv[key];
    if (typeof val === 'string' && val.length > 0) {
      clean[key] = val;
    }
  }
  return clean;
}

export function isLoopbackAddress(raw: string | undefined | null): boolean {
  if (!raw) return false;
  const addr = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr === 'localhost'
  );
}

export interface SignalingValidationResult {
  ok: boolean;
  status: number;
  error?: string;
}

/**
 * Enforces loopback-only, same-origin HTTP signaling for WebRTC endpoints.
 */
export function validateLocalSignalingRequest(
  req: Pick<IncomingMessage, 'headers' | 'socket'>,
  expectedPort: number,
  options: { requireOrigin?: boolean } = {},
): SignalingValidationResult {
  const remote = req.socket?.remoteAddress;
  if (remote && !isLoopbackAddress(remote)) {
    return {
      ok: false,
      status: 403,
      error: 'WebRTC signaling is restricted to loopback clients.',
    };
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return {
      ok: false,
      status: 403,
      error: 'Cross-site WebRTC signaling is not allowed.',
    };
  }

  const hostHeader = req.headers.host;
  if (!hostHeader || typeof hostHeader !== 'string') {
    return {
      ok: false,
      status: 403,
      error: 'Missing Host header on WebRTC signaling request.',
    };
  }

  let parsedHost: URL;
  try {
    parsedHost = new URL(`http://${hostHeader}`);
  } catch {
    return {
      ok: false,
      status: 403,
      error: 'Invalid Host header on WebRTC signaling request.',
    };
  }

  const hostPort = Number(parsedHost.port || 80);
  if (!isLoopbackAddress(parsedHost.hostname) || hostPort !== expectedPort) {
    return {
      ok: false,
      status: 403,
      error: 'WebRTC signaling requires a matching loopback Host header.',
    };
  }

  const originHeader = req.headers.origin;
  if (options.requireOrigin && (!originHeader || typeof originHeader !== 'string')) {
    return {
      ok: false,
      status: 403,
      error: 'Same-origin loopback Origin header is required for WebRTC signaling.',
    };
  }

  if (typeof originHeader === 'string' && originHeader.length > 0) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originHeader);
    } catch {
      return {
        ok: false,
        status: 403,
        error: 'Invalid Origin header on WebRTC signaling request.',
      };
    }
    const originPort = Number(parsedOrigin.port || (parsedOrigin.protocol === 'https:' ? 443 : 80));
    if (
      parsedOrigin.protocol !== 'http:' ||
      !isLoopbackAddress(parsedOrigin.hostname) ||
      originPort !== expectedPort
    ) {
      return {
        ok: false,
        status: 403,
        error: 'WebRTC signaling rejected non-loopback or cross-origin Origin.',
      };
    }
  }

  return { ok: true, status: 200 };
}

export interface SdpValidationResult {
  ok: boolean;
  error?: string;
  rejectedCandidates?: string[];
  loopbackCandidateCount: number;
}

/**
 * Validates that an SDP offer/answer contains only loopback host ICE candidates
 * and no external/LAN addresses or STUN/TURN (`srflx`, `relay`, `prflx`) candidates.
 */
export function validateLoopbackSdp(sdp: string): SdpValidationResult {
  if (!sdp || typeof sdp !== 'string' || !sdp.includes('v=0')) {
    return {
      ok: false,
      error: 'Invalid SDP payload.',
      loopbackCandidateCount: 0,
    };
  }

  const rejectedCandidates: string[] = [];
  let loopbackCandidateCount = 0;
  const lines = sdp.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('c=IN ')) {
      const parts = line.split(/\s+/);
      const addr = (parts[2] ?? '').split('/')[0] ?? '';
      if (addr !== '0.0.0.0' && addr !== '::' && !isLoopbackAddress(addr)) {
        rejectedCandidates.push(`c=${addr}`);
      }
      continue;
    }

    if (line.startsWith('a=candidate:')) {
      const tokens = line.slice('a=candidate:'.length).trim().split(/\s+/);
      const addr = tokens[4] ?? '';
      const typIdx = tokens.indexOf('typ');
      const candType = typIdx >= 0 ? (tokens[typIdx + 1] ?? '') : '';
      if (candType !== 'host' || !isLoopbackAddress(addr)) {
        rejectedCandidates.push(`${addr || 'unknown'} (${candType || 'unknown'})`);
      } else {
        loopbackCandidateCount += 1;
      }
    }
  }

  if (rejectedCandidates.length > 0) {
    return {
      ok: false,
      error: `Non-loopback ICE candidate rejected: ${rejectedCandidates.join(', ')}`,
      rejectedCandidates,
      loopbackCandidateCount,
    };
  }

  return {
    ok: true,
    loopbackCandidateCount,
  };
}

/**
 * Strips any non-loopback ICE candidate lines from an answer SDP produced by the local helper.
 */
export function filterLoopbackAnswerSdp(sdp: string): string {
  const lines = sdp.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('a=candidate:')) {
      const tokens = trimmed.slice('a=candidate:'.length).trim().split(/\s+/);
      const addr = tokens[4] ?? '';
      const typIdx = tokens.indexOf('typ');
      const candType = typIdx >= 0 ? (tokens[typIdx + 1] ?? '') : '';
      if (candType !== 'host' || !isLoopbackAddress(addr)) {
        continue;
      }
    }
    kept.push(trimmed);
  }
  return `${kept.join('\r\n')}\r\n`;
}

/**
 * Optional local Python aiortc helper script.
 * Receives latest complete JPEG/PNG frames over stdin from SharedStreamHub and serves
 * a decodable WebRTC video track over IPv4 loopback-only ICE (iceServers=[]).
 * Patches aioice.ice.get_host_addresses to bind 127.0.0.1 directly and learn
 * peer-reflexive candidates from browser ICE checks.
 */
export const AIORTC_HELPER_SCRIPT = [
  'import asyncio, base64, io, json, sys, time',
  'from fractions import Fraction',
  'from PIL import Image',
  'from av import VideoFrame',
  'import aioice',
  'import aioice.ice',
  'def _loopback_only_addresses(use_ipv4=True, use_ipv6=True):',
  '    return ["127.0.0.1"] if use_ipv4 else []',
  'aioice.ice.get_host_addresses = _loopback_only_addresses',
  'if hasattr(aioice, "get_host_addresses"):',
  '    aioice.get_host_addresses = _loopback_only_addresses',
  'from aiortc import MediaStreamTrack, RTCConfiguration, RTCPeerConnection, RTCSessionDescription',
  '',
  'def emit(obj):',
  '    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\\n")',
  '    sys.stdout.flush()',
  '',
  'def is_loopback_sdp_line(line):',
  '    s = line.strip()',
  '    if not s.startswith("a=candidate:"):',
  '        return True',
  '    toks = s[len("a=candidate:"):].strip().split()',
  '    if len(toks) < 8:',
  '        return False',
  '    addr = toks[4].lower().strip("[]")',
  '    try:',
  '        typ = toks[toks.index("typ") + 1]',
  '    except Exception:',
  '        typ = ""',
  '    return typ == "host" and addr in ("127.0.0.1", "::1", "localhost")',
  '',
  'class SharedFrameVideoTrack(MediaStreamTrack):',
  '    kind = "video"',
  '    def __init__(self):',
  '        super().__init__()',
  '        self._latest_bytes = None',
  '        self._last_frame = None',
  '        self._event = asyncio.Event()',
  '        self._closed = False',
  '        self._start = time.monotonic()',
  '    def push_frame(self, raw_bytes):',
  '        self._latest_bytes = raw_bytes',
  '        self._event.set()',
  '    def stop(self):',
  '        self._closed = True',
  '        self._event.set()',
  '        super().stop()',
  '    async def recv(self):',
  '        if self._closed:',
  '            raise asyncio.CancelledError()',
  '        if self._latest_bytes is None:',
  '            try:',
  '                await asyncio.wait_for(self._event.wait(), timeout=0.5)',
  '            except asyncio.TimeoutError:',
  '                pass',
  '        self._event.clear()',
  '        raw = self._latest_bytes',
  '        if raw is not None:',
  '            self._latest_bytes = None',
  '            img = Image.open(io.BytesIO(raw)).convert("RGB")',
  '            frame = VideoFrame.from_image(img)',
  '            self._last_frame = frame',
  '        elif self._last_frame is not None:',
  '            frame = self._last_frame',
  '            await asyncio.sleep(0.05)',
  '        else:',
  '            img = Image.new("RGB", (360, 640), (14, 16, 22))',
  '            frame = VideoFrame.from_image(img)',
  '            await asyncio.sleep(0.05)',
  '        pts = int((time.monotonic() - self._start) * 90000)',
  '        frame.pts = pts',
  '        frame.time_base = Fraction(1, 90000)',
  '        return frame',
  '',
  'async def main():',
  '    sessions = {}',
  '    emit({"event": "ready", "version": 1})',
  '    loop = asyncio.get_running_loop()',
  '    async def close_session(sid):',
  '        entry = sessions.pop(sid, None)',
  '        if not entry:',
  '            return',
  '        pc, track = entry',
  '        try:',
  '            track.stop()',
  '        except Exception:',
  '            pass',
  '        try:',
  '            await pc.close()',
  '        except Exception:',
  '            pass',
  '    async def handle_line(raw_line):',
  '        if not raw_line:',
  '            return True',
  '        msg = json.loads(raw_line)',
  '        cmd = msg.get("cmd")',
  '        sid = msg.get("sessionId")',
  '        if cmd == "shutdown":',
  '            for k in list(sessions.keys()):',
  '                await close_session(k)',
  '            return False',
  '        if cmd == "close" and sid:',
  '            await close_session(sid)',
  '            return True',
  '        if cmd == "frame" and sid:',
  '            entry = sessions.get(sid)',
  '            if entry:',
  '                entry[1].push_frame(base64.b64decode(msg["bytesB64"]))',
  '            return True',
  '        if cmd == "offer" and sid:',
  '            await close_session(sid)',
  '            pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))',
  '            track = SharedFrameVideoTrack()',
  '            sessions[sid] = (pc, track)',
  '            @pc.on("connectionstatechange")',
  '            async def on_state():',
  '                st = pc.connectionState',
  '                emit({"event": "peer_state", "sessionId": sid, "state": st})',
  '                if st in ("failed", "closed"):',
  '                    await close_session(sid)',
  '            pc.addTrack(track)',
  '            await pc.setRemoteDescription(RTCSessionDescription(sdp=msg["sdp"], type=msg.get("type", "offer")))',
  '            answer = await pc.createAnswer()',
  '            await pc.setLocalDescription(answer)',
  '            while pc.iceGatheringState != "complete":',
  '                await asyncio.sleep(0.02)',
  '            kept_lines = [l.strip() for l in pc.localDescription.sdp.splitlines() if l.strip() and is_loopback_sdp_line(l)]',
  '            filtered = "\\r\\n".join(kept_lines) + "\\r\\n"',
  '            emit({"event": "answer", "sessionId": sid, "sdp": filtered, "type": pc.localDescription.type})',
  '            return True',
  '        return True',
  '    while True:',
  '        line = await loop.run_in_executor(None, sys.stdin.readline)',
  '        if not line:',
  '            break',
  '        try:',
  '            keep = await handle_line(line.strip())',
  '            if not keep:',
  '                break',
  '        except Exception as exc:',
  '            emit({"event": "error", "error": str(exc)})',
  '    for k in list(sessions.keys()):',
  '        await close_session(k)',
  '',
  'if __name__ == "__main__":',
  '    asyncio.run(main())',
].join('\n');

export interface WebRtcAvailability {
  available: boolean;
  reason: string | null;
}

export interface WebRtcStatus {
  available: boolean;
  reason: string | null;
  installCommand: string;
  installSteps: readonly string[];
  activeSessions: number;
  maxSessions: number;
  droppedFrames: number;
  framesForwarded: number;
  iceServers: [];
  loopbackOnly: true;
  helperRunning: boolean;
}

export interface WebRtcOfferRequest {
  platform: Platform;
  deviceId: string;
  sdp: string;
  type?: 'offer';
  clientId?: string;
}

export interface WebRtcOfferResult {
  ok: true;
  sessionId: string;
  sdp: string;
  type: 'answer';
  iceServers: [];
}

export interface WebRtcOfferError {
  ok: false;
  status: number;
  error: string;
  fallback: 'mjpeg';
  installCommand?: string;
  installSteps?: readonly string[];
}

export interface LocalWebRtcOptions {
  /** Max concurrent WebRTC preview peer sessions (default 2) */
  maxSessions?: number;
  /** Max time waiting for helper SDP answer (default 8000ms) */
  handshakeTimeoutMs?: number;
  /** Reclaim session if peer stays disconnected or idle beyond this duration (default 30000ms) */
  idleTimeoutMs?: number;
  /** Max time for async Python aiortc availability probe (default 15000ms) */
  probeTimeoutMs?: number;
  /** Python binary path (defaults to MOBILE_USE_WEBRTC_PYTHON or python3) */
  pythonBin?: string;
  /** Optional probe override for offline testing */
  probeAvailability?: () => Promise<WebRtcAvailability> | WebRtcAvailability;
  /** Optional helper spawner override for offline testing */
  spawnHelper?: (env: NodeJS.ProcessEnv) => ChildProcess;
}

interface WebRtcPeerSession {
  sessionId: string;
  clientId?: string;
  platform: Platform;
  deviceId: string;
  lease: SharedStreamLease;
  state: 'connecting' | 'connected' | 'disconnected';
  pendingFrame: SharedStreamFrame | null;
  lastSentSeq: number;
  lastActivityAtMs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
}

interface PendingOfferWaiter {
  resolve: (answer: { sdp: string; type: 'answer' }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Optional local WebRTC preview bridge backed exclusively by `SharedStreamHub`.
 * Keeps SkyDive memory frame reads untouched, enforces loopback-only signaling & ICE,
 * caps concurrency and frame backlog (latest-frame-only), and cleans up on disconnect,
 * device switch, timeout, and shutdown.
 */
/**
 * Asynchronously probes whether Python aiortc + av + pillow are importable.
 * Never blocks the Node event loop and tolerates slow cold imports (~7s+).
 */
export async function probeAiortcAvailability(
  pythonBin = process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3',
  timeoutMs = 15_000,
): Promise<WebRtcAvailability> {
  return await new Promise<WebRtcAvailability>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (res: WebRtcAvailability) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    let proc: ChildProcess;
    try {
      proc = spawn(pythonBin, ['-c', 'import aiortc, av, PIL; print("ok")'], {
        env: buildSanitizedHelperEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({
        available: false,
        reason: `Python helper unavailable: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
      finish({
        available: false,
        reason: `Timed out probing Python aiortc/av/pillow after ${timeoutMs}ms.`,
      });
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      finish({
        available: false,
        reason: `Python helper unavailable: ${err.message}`,
      });
    });
    proc.on('exit', (code) => {
      if (code === 0 && stdout.includes('ok')) {
        finish({ available: true, reason: null });
      } else {
        const errDetail = stderr.trim().split('\n')[0] || 'aiortc/av/pillow not installed';
        finish({
          available: false,
          reason: `Optional local WebRTC helper requires Python aiortc, av, and pillow (${errDetail}).`,
        });
      }
    });
  });
}

export class LocalWebRtcManager {
  private readonly streamHub: SharedStreamHub;
  private readonly maxSessions: number;
  private readonly handshakeTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly pythonBin: string;
  private readonly probeOverride?: () => Promise<WebRtcAvailability> | WebRtcAvailability;
  private readonly spawnOverride?: (env: NodeJS.ProcessEnv) => ChildProcess;

  private availabilityCache: WebRtcAvailability | null = null;
  private inFlightProbe: Promise<WebRtcAvailability> | null = null;
  private helper: ChildProcess | null = null;
  private helperReadyPromise: Promise<void> | null = null;
  private helperStdoutBuf = '';
  private helperWriteBlocked = false;
  private disposed = false;

  private readonly sessions = new Map<string, WebRtcPeerSession>();
  private readonly pendingOffers = new Map<string, PendingOfferWaiter>();
  private droppedFrames = 0;
  private framesForwarded = 0;

  constructor(streamHub: SharedStreamHub, options: LocalWebRtcOptions = {}) {
    this.streamHub = streamHub;
    this.maxSessions = Math.max(1, options.maxSessions ?? 2);
    this.handshakeTimeoutMs = Math.max(500, options.handshakeTimeoutMs ?? 15_000);
    this.idleTimeoutMs = Math.max(1000, options.idleTimeoutMs ?? 30_000);
    this.probeTimeoutMs = Math.max(500, options.probeTimeoutMs ?? 15_000);
    this.pythonBin = options.pythonBin ?? process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
    this.probeOverride = options.probeAvailability;
    this.spawnOverride = options.spawnHelper;
  }

  async checkAvailability(force = false): Promise<WebRtcAvailability> {
    // Only cache positive availability durably; failures remain retryable.
    if (!force && this.availabilityCache?.available) {
      return this.availabilityCache;
    }
    if (this.inFlightProbe) {
      return await this.inFlightProbe;
    }
    const runProbe = async (): Promise<WebRtcAvailability> => {
      try {
        const res = this.probeOverride
          ? await this.probeOverride()
          : await probeAiortcAvailability(this.pythonBin, this.probeTimeoutMs);
        if (res.available) {
          this.availabilityCache = res;
        } else {
          this.availabilityCache = null;
        }
        return res;
      } finally {
        this.inFlightProbe = null;
      }
    };
    this.inFlightProbe = runProbe();
    return await this.inFlightProbe;
  }

  async getStatus(): Promise<WebRtcStatus> {
    const avail = await this.checkAvailability();
    return {
      available: avail.available,
      reason: avail.reason,
      installCommand: WEBRTC_INSTALL_COMMAND,
      installSteps: WEBRTC_INSTALL_STEPS,
      activeSessions: this.sessions.size,
      maxSessions: this.maxSessions,
      droppedFrames: this.droppedFrames,
      framesForwarded: this.framesForwarded,
      iceServers: [],
      loopbackOnly: true,
      helperRunning: Boolean(this.helper && !this.helper.killed),
    };
  }

  getDiagnostics() {
    return {
      available: this.availabilityCache?.available ?? null,
      activeSessions: this.sessions.size,
      maxSessions: this.maxSessions,
      droppedFrames: this.droppedFrames,
      framesForwarded: this.framesForwarded,
      helperRunning: Boolean(this.helper && !this.helper.killed),
      loopbackOnly: true,
    };
  }

  async createOfferAnswer(
    req: WebRtcOfferRequest,
  ): Promise<WebRtcOfferResult | WebRtcOfferError> {
    if (this.disposed) {
      return {
        ok: false,
        status: 503,
        error: 'Preview Hub is shutting down.',
        fallback: 'mjpeg',
      };
    }

    const sdpCheck = validateLoopbackSdp(req.sdp);
    if (!sdpCheck.ok) {
      return {
        ok: false,
        status: 400,
        error: sdpCheck.error ?? 'Non-loopback SDP rejected.',
        fallback: 'mjpeg',
      };
    }

    const avail = await this.checkAvailability();
    if (!avail.available) {
      return {
        ok: false,
        status: 503,
        error: avail.reason ?? 'Optional local WebRTC helper is not installed.',
        fallback: 'mjpeg',
        installCommand: WEBRTC_INSTALL_COMMAND,
        installSteps: WEBRTC_INSTALL_STEPS,
      };
    }

    // Reclaim any prior session from the same browser client (e.g. device switch or reconnect).
    if (req.clientId) {
      this.closeSessionsByClient(req.clientId, 'Replaced by new WebRTC session');
    }

    if (this.sessions.size >= this.maxSessions) {
      return {
        ok: false,
        status: 429,
        error: `Too many concurrent WebRTC preview sessions (limit ${this.maxSessions}).`,
        fallback: 'mjpeg',
      };
    }

    try {
      await this.ensureHelper();
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error: err instanceof Error ? err.message : 'Failed to start local WebRTC helper.',
        fallback: 'mjpeg',
        installCommand: WEBRTC_INSTALL_COMMAND,
        installSteps: WEBRTC_INSTALL_STEPS,
      };
    }

    const sessionId = randomUUID();
    let session: WebRtcPeerSession | null = null;

    const lease = await this.streamHub.acquire(req.platform, req.deviceId, {
      isCancelled: () => this.disposed,
      onFrame: (frame) => {
        if (session) {
          this.enqueueLatestFrame(session, frame);
        }
      },
      onClose: (reason) => {
        this.closeSession(sessionId, `Shared stream closed: ${reason}`);
      },
    });

    if (!lease) {
      return {
        ok: false,
        status: 503,
        error: 'Shared live video stream unavailable for this device.',
        fallback: 'mjpeg',
      };
    }

    session = {
      sessionId,
      clientId: req.clientId,
      platform: req.platform,
      deviceId: req.deviceId,
      lease,
      state: 'connecting',
      pendingFrame: null,
      lastSentSeq: 0,
      lastActivityAtMs: Date.now(),
      idleTimer: null,
      disconnectTimer: null,
    };
    this.sessions.set(sessionId, session);
    this.armIdleTimer(session);

    try {
      const answer = await this.sendOfferToHelper(sessionId, req.sdp, req.type ?? 'offer');
      const filteredSdp = filterLoopbackAnswerSdp(answer.sdp);
      const answerCheck = validateLoopbackSdp(filteredSdp);
      if (!answerCheck.ok || answerCheck.loopbackCandidateCount < 1) {
        this.closeSession(sessionId, 'Helper produced invalid loopback SDP');
        return {
          ok: false,
          status: 502,
          error: answerCheck.ok
            ? 'Helper returned no loopback ICE candidates.'
            : (answerCheck.error ?? 'Helper returned non-loopback ICE candidates.'),
          fallback: 'mjpeg',
        };
      }

      // Immediately seed the newly connected track with the latest shared in-memory frame if present.
      const existing = lease.getLatestFrame();
      if (existing) {
        this.enqueueLatestFrame(session, existing);
      }

      return {
        ok: true,
        sessionId,
        sdp: filteredSdp,
        type: 'answer',
        iceServers: [],
      };
    } catch (err) {
      this.closeSession(sessionId, err instanceof Error ? err.message : 'WebRTC offer failed');
      return {
        ok: false,
        status: 504,
        error: err instanceof Error ? err.message : 'WebRTC handshake failed.',
        fallback: 'mjpeg',
      };
    }
  }

  closeSession(sessionId: string, _reason = 'Closed'): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);

    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
      session.idleTimer = null;
    }
    if (session.disconnectTimer) {
      clearTimeout(session.disconnectTimer);
      session.disconnectTimer = null;
    }
    session.pendingFrame = null;

    const pendingOffer = this.pendingOffers.get(sessionId);
    if (pendingOffer) {
      this.pendingOffers.delete(sessionId);
      clearTimeout(pendingOffer.timer);
      pendingOffer.reject(new Error('WebRTC session closed before handshake completed.'));
    }

    try {
      session.lease.release();
    } catch {
      // Ignore lease cleanup errors
    }

    this.writeToHelper({ cmd: 'close', sessionId });
    return true;
  }

  closeSessionsByClient(clientId: string, reason = 'Client replaced'): number {
    let closed = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.clientId === clientId) {
        if (this.closeSession(session.sessionId, reason)) closed += 1;
      }
    }
    return closed;
  }

  stopDevice(platform: Platform, deviceId: string): number {
    let closed = 0;
    for (const session of Array.from(this.sessions.values())) {
      if (session.platform === platform && session.deviceId === deviceId) {
        if (this.closeSession(session.sessionId, 'Device stopped')) closed += 1;
      }
    }
    return closed;
  }

  close(): void {
    this.disposed = true;
    for (const sid of Array.from(this.sessions.keys())) {
      this.closeSession(sid, 'Preview Hub closed');
    }
    for (const [sid, waiter] of Array.from(this.pendingOffers.entries())) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Preview Hub closed'));
      this.pendingOffers.delete(sid);
    }
    this.stopHelper();
  }

  private armIdleTimer(session: WebRtcPeerSession): void {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      if (Date.now() - session.lastActivityAtMs >= this.idleTimeoutMs) {
        this.closeSession(session.sessionId, 'WebRTC session idle timeout');
      } else if (this.sessions.has(session.sessionId)) {
        this.armIdleTimer(session);
      }
    }, this.idleTimeoutMs);
    session.idleTimer.unref?.();
  }

  private enqueueLatestFrame(session: WebRtcPeerSession, frame: SharedStreamFrame): void {
    if (!this.sessions.has(session.sessionId)) return;
    if (frame.seq <= session.lastSentSeq) return;
    session.lastActivityAtMs = Date.now();

    // Strict single-slot backlog cap: overwrite any unforwarded older frame.
    if (session.pendingFrame) {
      this.droppedFrames += 1;
    }
    session.pendingFrame = frame;
    this.flushPendingFrames();
  }

  private flushPendingFrames(): void {
    if (this.helperWriteBlocked || !this.helper?.stdin || this.helper.stdin.destroyed) {
      return;
    }

    for (const session of this.sessions.values()) {
      const frame = session.pendingFrame;
      if (!frame) continue;
      session.pendingFrame = null;
      session.lastSentSeq = frame.seq;
      this.framesForwarded += 1;

      const ok = this.writeToHelper({
        cmd: 'frame',
        sessionId: session.sessionId,
        seq: frame.seq,
        mimeType: frame.mimeType,
        capturedAtMs: frame.capturedAtMs,
        bytesB64: frame.bytes.toString('base64'),
      });
      if (!ok) {
        this.helperWriteBlocked = true;
        break;
      }
    }
  }

  private writeToHelper(payload: Record<string, unknown>): boolean {
    const stdin = this.helper?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      return stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      return false;
    }
  }

  private async ensureHelper(): Promise<void> {
    if (this.helper && !this.helper.killed && this.helperReadyPromise) {
      return await this.helperReadyPromise;
    }

    const env = buildSanitizedHelperEnv();
    const proc = this.spawnOverride
      ? this.spawnOverride(env)
      : spawn(this.pythonBin, ['-c', AIORTC_HELPER_SCRIPT], {
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
        });

    this.helper = proc;
    this.helperStdoutBuf = '';
    this.helperWriteBlocked = false;

    this.helperReadyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let settled = false;
      const readyTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.stopHelper();
        rejectReady(new Error('Timed out starting local WebRTC helper process.'));
      }, this.handshakeTimeoutMs);
      readyTimer.unref?.();

      const markReady = () => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        resolveReady();
      };

      const markFailed = (reason: string) => {
        if (!settled) {
          settled = true;
          clearTimeout(readyTimer);
          rejectReady(new Error(reason));
        }
        this.handleHelperExit(reason);
      };

      proc.stdin?.on('drain', () => {
        this.helperWriteBlocked = false;
        this.flushPendingFrames();
      });

      proc.stdout?.on('data', (chunk: Buffer) => {
        this.helperStdoutBuf += chunk.toString('utf8');
        let idx = this.helperStdoutBuf.indexOf('\n');
        while (idx >= 0) {
          const line = this.helperStdoutBuf.slice(0, idx).trim();
          this.helperStdoutBuf = this.helperStdoutBuf.slice(idx + 1);
          if (line) {
            this.handleHelperMessage(line, markReady);
          }
          idx = this.helperStdoutBuf.indexOf('\n');
        }
      });

      proc.on('error', (err) => markFailed(`Local WebRTC helper error: ${err.message}`));
      proc.on('exit', (code, signal) =>
        markFailed(`Local WebRTC helper exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`),
      );
    });

    return await this.helperReadyPromise;
  }

  private handleHelperMessage(line: string, onReady: () => void): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const event = msg.event;
    const sid = typeof msg.sessionId === 'string' ? msg.sessionId : '';

    if (event === 'ready') {
      onReady();
      return;
    }

    if (event === 'answer' && sid && typeof msg.sdp === 'string') {
      const waiter = this.pendingOffers.get(sid);
      if (waiter) {
        this.pendingOffers.delete(sid);
        clearTimeout(waiter.timer);
        waiter.resolve({ sdp: msg.sdp, type: 'answer' });
      }
      return;
    }

    if (event === 'error' && sid) {
      const waiter = this.pendingOffers.get(sid);
      if (waiter) {
        this.pendingOffers.delete(sid);
        clearTimeout(waiter.timer);
        waiter.reject(new Error(typeof msg.error === 'string' ? msg.error : 'WebRTC helper error'));
      }
      return;
    }

    if (event === 'peer_state' && sid && typeof msg.state === 'string') {
      const session = this.sessions.get(sid);
      if (!session) return;
      session.lastActivityAtMs = Date.now();
      if (msg.state === 'connected') {
        session.state = 'connected';
        if (session.disconnectTimer) {
          clearTimeout(session.disconnectTimer);
          session.disconnectTimer = null;
        }
      } else if (msg.state === 'disconnected') {
        session.state = 'disconnected';
        if (!session.disconnectTimer) {
          session.disconnectTimer = setTimeout(() => {
            session.disconnectTimer = null;
            this.closeSession(sid, 'WebRTC peer disconnected');
          }, 5000);
          session.disconnectTimer.unref?.();
        }
      } else if (msg.state === 'failed' || msg.state === 'closed') {
        this.closeSession(sid, `WebRTC peer ${msg.state}`);
      }
    }
  }

  private sendOfferToHelper(
    sessionId: string,
    sdp: string,
    type: 'offer',
  ): Promise<{ sdp: string; type: 'answer' }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOffers.delete(sessionId);
        reject(new Error('WebRTC SDP handshake timed out.'));
      }, this.handshakeTimeoutMs);
      timer.unref?.();

      this.pendingOffers.set(sessionId, { resolve, reject, timer });
      const written = this.writeToHelper({ cmd: 'offer', sessionId, sdp, type });
      if (!written && (!this.helper?.stdin || this.helper.stdin.destroyed)) {
        clearTimeout(timer);
        this.pendingOffers.delete(sessionId);
        reject(new Error('Local WebRTC helper stdin is not writable.'));
      }
    });
  }

  private handleHelperExit(reason: string): void {
    this.helper = null;
    this.helperReadyPromise = null;
    this.helperWriteBlocked = false;
    for (const [sid, waiter] of Array.from(this.pendingOffers.entries())) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
      this.pendingOffers.delete(sid);
    }
    for (const sid of Array.from(this.sessions.keys())) {
      this.closeSession(sid, reason);
    }
  }

  private stopHelper(): void {
    const proc = this.helper;
    this.helper = null;
    this.helperReadyPromise = null;
    this.helperWriteBlocked = false;
    if (!proc) return;
    try {
      if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
        proc.stdin.write(`${JSON.stringify({ cmd: 'shutdown' })}\n`);
        proc.stdin.end();
      }
    } catch {
      // Ignore write error during shutdown
    }
    try {
      proc.kill('SIGTERM');
    } catch {
      // Process may have already exited
    }
  }
}
