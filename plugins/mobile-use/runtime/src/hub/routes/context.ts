import type { SimulatorLifecycle } from '../simulator-lifecycle.ts';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { SetupRunner } from '../../cli/setup.ts';
import type { MobileUseProjectConfig } from '../../config/project.ts';
import type { MobileUseLocalConfig } from '../../config/state.ts';
import type { DriverRegistry } from '../../drivers/registry.ts';
import type { MobileDriver, Platform } from '../../drivers/types.ts';
import { CredentialError, type HubCredentials } from '../../skydive/credentials.ts';
import type { SkyDiveEngine } from '../../skydive/engine.ts';
import type { SkyDivePublicConfig } from '../../skydive/types.ts';
import type { AgentActivityFeed } from '../agent-activity.ts';
import type { InputQueue } from '../input-queue.ts';
import type { InputStep } from '../input-steps.ts';
import type { WindowLeases } from '../leases.ts';
import type { HubStopReason } from '../server.ts';
import type { SharedStreamHub } from '../stream-hub.ts';
import type { KeyInput } from '../key-holds.ts';
import type { TouchGestures } from '../touch-gestures.ts';
import type { VideoStreamHub } from '../video-hub.ts';
import type { LocalWebRtcManager } from '../webrtc.ts';

export interface MaintenanceDiagnostics {
  lastSweepAt: string | null;
  reapedIdleHelpers: number;
  reapedOrphanCompanions: number;
}

export interface MaskedLocalConfig {
  executionMode: NonNullable<MobileUseLocalConfig['executionMode']>;
  preferredPlatform: MobileUseLocalConfig['preferredPlatform'];
  androidSdkRoot: MobileUseLocalConfig['androidSdkRoot'];
  androidAvdHome: MobileUseLocalConfig['androidAvdHome'];
  xcodeDeveloperDir: MobileUseLocalConfig['xcodeDeveloperDir'];
  skydive: SkyDivePublicConfig;
}

export interface HubRouteContext {
  host: string;
  port: number;
  basePort: number;
  apiVersion: number;
  hubDir: string;
  uiDir: string;
  uiHtmlPath: string;
  server: Server;
  /** Input through these drivers waits its turn in `inputQueue`. */
  drivers?: DriverRegistry;
  lifecycle?: SimulatorLifecycle;
  inputQueue: InputQueue;
  leases: WindowLeases;
  touches: TouchGestures;
  setupRunner: SetupRunner;
  streamHub: SharedStreamHub;
  videoHub: VideoStreamHub;
  activityFeed: AgentActivityFeed;
  webrtcManager: LocalWebRtcManager;
  skydiveEngine: SkyDiveEngine;
  credentials: HubCredentials;
  upstreams: Partial<Record<Platform, { host: string; port: number }>>;
  maintenanceDiag: MaintenanceDiagnostics;
  getActualPort(): number;
  getBaseUrl(): string;
  resolveProject(windowId: string | null): { path: string | null; config: MobileUseProjectConfig };
  publicSettings(cfg: MobileUseLocalConfig): Promise<MaskedLocalConfig>;
  /** Runs all steps in one turn, so nothing can come between them. */
  runInput(platform: Platform, deviceId: string, steps: readonly InputStep[], signal: AbortSignal): Promise<unknown[]>;
  /** Keeps the turn while keys are down. Resolves to false if the device has no live keyboard. */
  sendKeys(platform: Platform, input: KeyInput, signal: AbortSignal): Promise<boolean>;
  hasActiveSetup(): boolean;
  /** A SkyDive session or a setup job. A new Hub could not continue either of them. */
  hasActiveWork(): boolean;
  canStop: boolean;
  /** Windows cannot join yet. */
  isStarting(): boolean;
  isStopping(): boolean;
  /** Turns new requests away now, and stops the Hub once this response has been sent. */
  stopAfter(res: ServerResponse, reason: HubStopReason): void;
  getVideoClients(): number;
  incrementVideoClients(): void;
  decrementVideoClients(): void;
  getEventClients(): number;
  incrementEventClients(): void;
  decrementEventClients(): void;
}

export type HubRouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: HubRouteContext,
) => Promise<boolean> | boolean;

export function maskLocalConfigForClient(
  cfg: MobileUseLocalConfig,
  skydive: SkyDivePublicConfig,
): MaskedLocalConfig {
  return {
    executionMode: cfg.executionMode ?? 'auto',
    preferredPlatform: cfg.preferredPlatform,
    androidSdkRoot: cfg.androidSdkRoot,
    androidAvdHome: cfg.androidAvdHome,
    xcodeDeveloperDir: cfg.xcodeDeveloperDir,
    skydive,
  };
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/** Aborts when the caller goes away, so that its waiting input is dropped. */
export function closedSignal(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error('The caller closed the connection.'));
  if (res.destroyed) abort();
  else res.once('close', abort);
  return controller.signal;
}

/** Input from a page that closes while it waits is dropped. */
export function inputDriver(drivers: DriverRegistry, platform: Platform, res: ServerResponse): MobileDriver {
  const driver = drivers.get(platform);
  return driver.withSignal?.(closedSignal(res)) ?? driver;
}

/** Far above any real request. The largest ones are typed text and WebRTC offers. */
export const MAX_BODY_BYTES = 1024 * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super('The request is too large.');
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (req.destroyed) throw new Error('The caller closed the connection.');
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // The rest is read but not kept, so that the caller can finish sending and see the answer.
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        reject(new BodyTooLargeError());
      } else {
        chunks.push(chunk);
      }
    });
    req.once('end', () => resolve(Buffer.concat(chunks)));
    req.once('error', reject);
    req.once('close', () => reject(new Error('The caller closed the connection.')));
  });
}

export async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const raw = (await readBody(req)).toString('utf8');
  return (raw ? JSON.parse(raw) : {}) as T;
}

export function openSseStream(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  });
}

export function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

export function sendHubError(req: IncomingMessage, res: ServerResponse, error: unknown): void {
  if (error instanceof BodyTooLargeError) {
    sendJson(res, 413, { ok: false, code: 'BODY_TOO_LARGE', error: error.message });
    return;
  }
  const sensitive = req.url?.startsWith('/api/skydive') || req.url?.startsWith('/api/config');
  sendJson(res, error instanceof CredentialError ? 400 : 500, {
    ok: false,
    error:
      error instanceof CredentialError
        ? error.message
        : sensitive
          ? 'Unable to process settings. Check the model and Keychain.'
          : error instanceof Error
            ? error.message
            : String(error),
  });
}
