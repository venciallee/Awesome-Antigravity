import type { IncomingMessage } from 'node:http';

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
