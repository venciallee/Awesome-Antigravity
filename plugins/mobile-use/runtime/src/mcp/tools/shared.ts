import type { Boot } from '../../hub/simulator-lifecycle.ts';
import type { SetupRunner } from '../../cli/setup.ts';
import { readLocalConfig } from '../../config/state.ts';
import type { DriverRegistry } from '../../drivers/registry.ts';
import type { Platform } from '../../drivers/types.ts';
import type { UiTreeCache } from '../../drivers/ui-tree.ts';
import { windowHeaders } from '../../hub/access.ts';
import type { HubConnection } from '../../hub/client.ts';
import { HubCredentials } from '../../skydive/credentials.ts';
import type { SkyDivePublicConfig } from '../../skydive/types.ts';

export interface MobileUseContext {
  /** Read from the device here, and send input through the Hub. Tools use these. */
  drivers: DriverRegistry;
  /** Drivers that act on the device directly. Input through them would not wait for other windows. */
  localDrivers: DriverRegistry;
  uiCache: UiTreeCache;
  setup: SetupRunner;
  boot: Boot;
  hub: HubConnection;
  windowId: string;
}

export const assertionSchema = {
  type: 'object',
  required: ['type'],
  properties: {
    type: {
      type: 'string',
      enum: [
        'element_visible',
        'element_not_visible',
        'text_present',
        'text_absent',
        'screen_text',
        'screen_not_blank',
        'screen_changed',
        'no_crash_logs',
        'app_running',
      ],
    },
    text: { type: 'string' },
    testId: { type: 'string' },
    role: { type: 'string' },
    regex: { type: 'string' },
    baselineScreenshotPath: { type: 'string' },
    minPixelDiffRatio: { type: 'number' },
    packageOrBundleId: { type: 'string' },
    sinceSec: { type: 'number', description: 'For no_crash_logs: how many seconds to look back. Default: 60.' },
  },
};

export function asPlatform(value: unknown): Platform {
  if (value === 'ios' || value === 'watchos' || value === 'android') return value;
  throw new Error(`Invalid platform "${String(value)}". Expected "ios", "watchos" or "android".`);
}

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing required string parameter "${field}".`);
  }
  return value.trim();
}

export async function currentModelConfig(context: MobileUseContext): Promise<SkyDivePublicConfig> {
  try {
    const baseUrl = await context.hub.locate();
    if (!baseUrl) return await new HubCredentials().status();
    const response = await fetch(`${baseUrl}/api/skydive/status`, {
      headers: windowHeaders(baseUrl),
      redirect: 'error',
      signal: AbortSignal.timeout(1200),
    });
    if (response.ok) {
      const { config } = (await response.json()) as { config?: SkyDivePublicConfig };
      if (config) return config;
    }
  } catch {
    /* The Hub has just stopped. */
  }
  return new HubCredentials().status();
}

export async function getExecutionModeRouting(context: MobileUseContext) {
  const cfg = readLocalConfig();
  const executionMode = cfg.executionMode ?? 'auto';
  const skydiveConfigured = (await currentModelConfig(context)).hasApiKey;
  const recommendedExecutionPolicy =
    executionMode === 'skydive'
      ? skydiveConfigured
        ? 'User selected SkyDive mode: default to mobile_skydive_run for UI interaction flows (still use mobile_assert/mobile_logs/mobile_perf_scroll for deterministic checks; fall back to traditional MCP only if fallbackToTraditionalMcp=true).'
        : 'Use mobile_skydive_run with mode=agent and explicit testSteps ending in an assertion, or use single-step MCP tools.'
      : executionMode === 'mobile-use'
        ? 'User selected traditional Mobile Use mode: use single-step MCP tools (mobile_ui_tree, mobile_tap, mobile_swipe, mobile_screenshot); do NOT call mobile_skydive_run unless the user explicitly asks for SkyDive.'
        : skydiveConfigured
          ? 'User selected Auto mode (SkyDive API key configured): choose mobile_skydive_run for 3+ consecutive UI steps (with explicit steps and stopCondition) and traditional single-step MCP for 1-2 steps or deterministic assertions/logs/perf.'
          : 'Use keyless mobile_skydive_run with mode=agent and testSteps for tests, or single-step MCP tools.';
  return { executionMode, skydiveConfigured, recommendedExecutionPolicy };
}
