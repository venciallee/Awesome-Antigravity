import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface ManagedProcessState {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  command?: string;
}

export interface MobileUseState {
  hub?: ManagedProcessState;
  streams: Record<string, ManagedProcessState>;
  lastPerf?: Record<string, {
    updatedAt: string;
    platform: string;
    deviceId: string;
    passed: boolean;
    summary: string;
    metrics: Record<string, unknown>;
  }>;
}

import { mergeSkyDiveConfig, sanitizeSkyDiveConfig, type SkyDiveConfig } from '../skydive/types.ts';

export type ExecutionMode = 'auto' | 'mobile-use' | 'skydive';

export interface MobileUseLocalConfig {
  executionMode?: ExecutionMode;
  preferredPlatform?: 'auto' | 'ios' | 'android';
  androidSdkRoot?: string;
  androidAvdHome?: string;
  xcodeDeveloperDir?: string;
  skydive?: SkyDiveConfig;
}

export function getStateBaseDir(): string {
  return process.env.MOBILE_USE_STATE_DIR
    ?? join(homedir(), '.gemini', 'antigravity', 'mobile-use');
}

export function getStateFilePath(): string {
  return join(getStateBaseDir(), 'state.json');
}

export function getLocalConfigFilePath(): string {
  return join(getStateBaseDir(), 'config.json');
}

export function getArtifactsDir(): string {
  const dir = join(getStateBaseDir(), 'artifacts');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readLegacyKey(): (SkyDiveConfig & { apiKey: string }) | undefined {
  const path = getLocalConfigFilePath();
  if (!existsSync(path)) return;
  const raw = JSON.parse(readFileSync(path, 'utf8')).skydive;
  if (!raw?.apiKey) return;
  if (!['gemini-live', 'openai-compatible', 'openrouter'].includes(raw.provider) ||
      (raw.provider === 'openai-compatible' && !raw.baseUrl)) throw new Error('Legacy key has no verified provider.');
  return { ...sanitizeSkyDiveConfig(raw), apiKey: raw.apiKey };
}

export function readLocalConfig(): MobileUseLocalConfig {
  const filePath = getLocalConfigFilePath();
  if (!existsSync(filePath)) {
    return { executionMode: 'auto', preferredPlatform: 'auto' };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<MobileUseLocalConfig>;
    return {
      executionMode:
        parsed.executionMode === 'mobile-use' || parsed.executionMode === 'skydive'
          ? parsed.executionMode
          : 'auto',
      preferredPlatform:
        parsed.preferredPlatform === 'ios' || parsed.preferredPlatform === 'android'
          ? parsed.preferredPlatform
          : 'auto',
      androidSdkRoot: typeof parsed.androidSdkRoot === 'string' && parsed.androidSdkRoot.trim()
        ? parsed.androidSdkRoot.trim()
        : undefined,
      androidAvdHome: typeof parsed.androidAvdHome === 'string' && parsed.androidAvdHome.trim()
        ? parsed.androidAvdHome.trim()
        : undefined,
      xcodeDeveloperDir: typeof parsed.xcodeDeveloperDir === 'string' && parsed.xcodeDeveloperDir.trim()
        ? parsed.xcodeDeveloperDir.trim()
        : undefined,
      skydive: parsed.skydive ? sanitizeSkyDiveConfig({ ...parsed.skydive, apiKey: undefined }) : undefined,
    };
  } catch {
    return { executionMode: 'auto', preferredPlatform: 'auto' };
  }
}

export function writeLocalConfig(config: MobileUseLocalConfig, verifiedLegacyKey?: string): MobileUseLocalConfig {
  const legacy = readLegacyKey();
  if (legacy?.apiKey !== verifiedLegacyKey) throw new Error('Keychain migration required. Configuration unchanged.');
  const existing = readLocalConfig();
  const nextSkydive = config.skydive !== undefined
    ? mergeSkyDiveConfig(existing.skydive, { ...config.skydive, apiKey: undefined })
    : existing.skydive;
  const sanitized: MobileUseLocalConfig = {
    executionMode:
      config.executionMode === 'auto' || config.executionMode === 'mobile-use' || config.executionMode === 'skydive'
        ? config.executionMode
        : (existing.executionMode ?? 'auto'),
    preferredPlatform:
      config.preferredPlatform === 'ios' || config.preferredPlatform === 'android'
        ? config.preferredPlatform
        : (config.preferredPlatform === undefined ? existing.preferredPlatform ?? 'auto' : 'auto'),
    androidSdkRoot:
      config.androidSdkRoot !== undefined
        ? (config.androidSdkRoot.trim() || undefined)
        : existing.androidSdkRoot,
    androidAvdHome:
      config.androidAvdHome !== undefined
        ? (config.androidAvdHome.trim() || undefined)
        : existing.androidAvdHome,
    xcodeDeveloperDir:
      config.xcodeDeveloperDir !== undefined
        ? (config.xcodeDeveloperDir.trim() || undefined)
        : existing.xcodeDeveloperDir,
    skydive: nextSkydive,
  };
  const filePath = getLocalConfigFilePath();
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(sanitized, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
  return sanitized;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function readState(): MobileUseState {
  const filePath = getStateFilePath();
  if (!existsSync(filePath)) {
    return { streams: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<MobileUseState>;
    return {
      hub: parsed.hub,
      streams: parsed.streams && typeof parsed.streams === 'object' ? parsed.streams : {},
      lastPerf: parsed.lastPerf && typeof parsed.lastPerf === 'object' ? parsed.lastPerf : {},
    };
  } catch {
    return { streams: {} };
  }
}

export function writeState(state: MobileUseState): void {
  const filePath = getStateFilePath();
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function pruneDeadProcesses(state: MobileUseState): MobileUseState {
  const next: MobileUseState = {
    hub: state.hub && isProcessAlive(state.hub.pid) ? state.hub : undefined,
    streams: {},
    lastPerf: state.lastPerf ?? {},
  };
  for (const [key, proc] of Object.entries(state.streams)) {
    if (isProcessAlive(proc.pid)) {
      next.streams[key] = proc;
    }
  }
  return next;
}

export function stopPid(pid: number): boolean {
  if (!isProcessAlive(pid)) return false;
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}
