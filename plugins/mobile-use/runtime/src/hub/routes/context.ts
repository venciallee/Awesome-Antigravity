import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { SetupRunner } from '../../cli/setup.ts';
import type { MobileUseProjectConfig } from '../../config/project.ts';
import type { MobileUseLocalConfig } from '../../config/state.ts';
import type { DriverRegistry } from '../../drivers/registry.ts';
import type { Platform } from '../../drivers/types.ts';
import { CredentialError, type HubCredentials } from '../../skydive/credentials.ts';
import type { SkyDiveEngine } from '../../skydive/engine.ts';
import type { SkyDivePublicConfig } from '../../skydive/types.ts';
import type { AgentActivityFeed } from '../agent-activity.ts';
import type { SharedStreamHub } from '../stream-hub.ts';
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
  apiVersion: number;
  hubDir: string;
  uiDir: string;
  uiHtmlPath: string;
  server: Server;
  drivers?: DriverRegistry;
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
  getProjectRoot(): string | undefined;
  resolveProject(): { path: string | null; config: MobileUseProjectConfig };
  publicSettings(cfg: MobileUseLocalConfig): Promise<MaskedLocalConfig>;
  stopManagedPreviewProcesses(options: {
    platform?: Platform;
    deviceId?: string;
    all?: boolean;
  }): { stoppedPids: number[]; remainingStreams: number; hubStopped: boolean };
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

export async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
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
