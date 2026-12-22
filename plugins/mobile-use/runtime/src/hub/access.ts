import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getStateBaseDir } from '../config/state.ts';

// Every user of this computer can reach the Hub's port, or open it first. The key is a file that only
// this user can read. With it, windows recognize their Hub and the Hub recognizes its windows. The key
// itself is never sent, and each signature is for one port, so a program on another port cannot pass it on.

const KEY_PATTERN = /^[a-f0-9]{64}$/;
const CHALLENGE_PATTERN = /^[a-f0-9]{32}$/;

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
