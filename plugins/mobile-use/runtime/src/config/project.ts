import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface PlatformAppConfig {
  bundleId?: string;
  packageName?: string;
  deepLinkScheme?: string;
  defaultDevice?: string;
  launchArgs?: string[];
  env?: Record<string, string>;
}

export interface ProjectThresholds {
  jankyPercent?: number;
  p95Ms60Hz?: number;
  p95Ms120Hz?: number;
  hitchTimeRatioMsPerSec?: number;
  minPixelDiffRatio?: number;
  blankFrameMaxRatio?: number;
  minLuminanceStdDev?: number;
}

export interface ProjectScenario {
  id: string;
  name: string;
  category?: 'functional' | 'performance' | 'fault';
  description?: string;
  deepLink?: string;
  launchArgs?: string[];
  env?: Record<string, string>;
  expectedText?: string[];
  perfThresholds?: ProjectThresholds;
}

export interface MobileUseProjectConfig {
  schemaVersion?: number;
  projectName?: string;
  defaultPlatform?: 'ios' | 'watchos' | 'android';
  apps?: {
    ios?: PlatformAppConfig;
    watchos?: PlatformAppConfig;
    android?: PlatformAppConfig;
  };
  thresholds?: ProjectThresholds;
  scenarios?: ProjectScenario[];
}

export const DEFAULT_THRESHOLDS: Required<ProjectThresholds> = {
  jankyPercent: 5.0,
  p95Ms60Hz: 16.67,
  p95Ms120Hz: 8.33,
  hitchTimeRatioMsPerSec: 5.0,
  minPixelDiffRatio: 0.02,
  blankFrameMaxRatio: 0.94,
  minLuminanceStdDev: 4.0,
};

export function findProjectConfigPath(startDir?: string): string | null {
  let dir = resolve(startDir ?? process.cwd());
  for (let depth = 0; depth < 8; depth++) {
    const candidate = join(dir, '.agents', 'mobile-use.json');
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadProjectConfig(startDir?: string): {
  path: string | null;
  config: MobileUseProjectConfig;
} {
  const configPath = findProjectConfigPath(startDir);
  if (!configPath) {
    return { path: null, config: {} };
  }
  const raw = readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid .agents/mobile-use.json at ${configPath}: expected a JSON object`);
  }
  return {
    path: configPath,
    config: parsed as MobileUseProjectConfig,
  };
}

export function resolveThresholds(
  project?: ProjectThresholds,
  override?: ProjectThresholds,
): Required<ProjectThresholds> {
  return {
    ...DEFAULT_THRESHOLDS,
    ...(project ?? {}),
    ...(override ?? {}),
  };
}
