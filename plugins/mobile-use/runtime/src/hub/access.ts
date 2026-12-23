import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { dirname, join } from 'node:path';
import { getStateBaseDir } from '../config/state.ts';

// Every user of this computer can reach the Hub's port, or open it first. The key is a file that only
// this user can read. With it, windows recognize their Hub and the Hub recognizes its windows and pages. The
// key itself is never sent, and each signature is for one port, so a program on another port cannot pass it on.

const KEY_PATTERN = /^[a-f0-9]{64}$/;
const CHALLENGE_PATTERN = /^[a-f0-9]{32}$/;
/** 128 bits. Agents copy preview links, so the page's key is short. */
const PAGE_KEY_LENGTH = 32;
/** Enough for a request that waits until the browser has a free connection. */
const SIGNED_READ_MS = 60_000;

function createKey(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const draft = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(draft, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    // Linking fails if another process was faster, and never shows a half-written key.
    linkSync(draft, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    rmSync(draft, { force: true });
  }
}

function readKey(): string {
  const path = join(getStateBaseDir(), 'hub.key');
  let key: string;
  try {
    key = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    createKey(path);
    key = readFileSync(path, 'utf8');
  }
  if (!KEY_PATTERN.test(key)) throw new Error(`${path} is damaged. Delete it, and close all windows that use Mobile Use.`);
  return key;
}

function sign(...parts: readonly (string | number)[]): string {
  return createHmac('sha256', readKey()).update(parts.join(':')).digest('hex');
}

function isEqual(actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  const [a, b] = [Buffer.from(actual), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface HubChallenge {
  readonly value: string;
  /** Whether the reply came from this user's Hub on this port. */
  isAnsweredBy(proof: unknown, port: number): boolean;
}

export function createHubChallenge(): HubChallenge {
  const value = randomBytes(16).toString('hex');
  return { value, isAnsweredBy: (proof, port) => isEqual(proof, sign('hub', port, value)) };
}

export function answerHubChallenge(challenge: string, port: number): string | undefined {
  return CHALLENGE_PATTERN.test(challenge) ? sign('hub', port, challenge) : undefined;
}

/** Headers for a request that only windows and Hubs may send. */
export function windowHeaders(baseUrl: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${sign('window', new URL(baseUrl).port)}`,
  };
}

export function isWindowRequest(authorization: string | undefined, port: number): boolean {
  return isEqual(authorization, `Bearer ${sign('window', port)}`);
}

function pageKey(port: number | string): string {
  return sign('page', port).slice(0, PAGE_KEY_LENGTH);
}

/**
 * The address of a preview page that may show and control devices. Its key is in the fragment, which browsers send
 * neither to servers nor to other websites. Whoever opens the page without this link, or shows it in a frame on
 * another website, gets a page that shows nothing of the device.
 *
 * Only for a Hub that was recognized. A program of another user could be on the port, and its page could read the key.
 */
export function pageUrl(baseUrl: string, query: Record<string, string>): URL {
  const url = new URL(baseUrl);
  url.search = new URLSearchParams(query).toString();
  url.hash = `page=${pageKey(url.port)}`;
  return url;
}

/** Whether a request comes from a preview page or a window of this user. */
export function isUserRequest(authorization: string | undefined, port: number): boolean {
  return isEqual(authorization, `Bearer ${pageKey(port)}`) || isWindowRequest(authorization, port);
}

/**
 * Whether a preview page of this user has just signed this address. Images, event streams and downloads cannot
 * send headers, so the page adds `at=<time>&sig=<HMAC of everything before it>` to what it reads. The key is not
 * in the address, and the signature is no use for another address or later. Only for requests that change nothing,
 * because it covers neither the method nor the body.
 */
export function isSignedRead(address: string, port: number): boolean {
  const end = address.lastIndexOf('&sig=');
  if (end < 0) return false;
  const signed = address.slice(0, end);
  const at = Number(new URLSearchParams(signed.slice(signed.indexOf('?'))).get('at'));
  if (!(Math.abs(Date.now() - at) < SIGNED_READ_MS)) return false;
  return isEqual(address.slice(end + '&sig='.length), createHmac('sha256', pageKey(port)).update(signed).digest('hex'));
}

/**
 * Browsers let any website send requests to this computer. This refuses them, also if the website's name was
 * pointed at this computer. It does not stop other programs, because they can send any header.
 */
export function isSameOriginRequest(headers: IncomingHttpHeaders, port: number): boolean {
  const { host, origin } = headers;
  return (host === `127.0.0.1:${port}` || host === `localhost:${port}`) &&
    (!origin || origin === `http://${host}`) &&
    headers['sec-fetch-site'] !== 'cross-site';
}
