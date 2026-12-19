import type { MobileKey, Platform } from '../drivers/types.ts';

export type SkyDiveProviderId = 'gemini-live' | 'openai-compatible';

export interface SkyDiveConfig {
  provider: SkyDiveProviderId;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  /** Target observation frame rate (1..5 FPS) */
  fps?: number;
  /** Max batched commands executed per model turn */
  maxActionsPerBatch?: number;
  /** Extra instructions appended to the SkyDive system prompt */
  systemPrompt?: string;
}

export interface SkyDivePublicConfig {
  provider: SkyDiveProviderId;
  model: string;
  baseUrl?: string;
  hasApiKey: boolean;
  apiKeyMasked?: string;
  fps: number;
  maxActionsPerBatch: number;
}

export type SkyDiveCommand =
  | { type: 'tap'; x: number; y: number; label?: string }
  | {
      type: 'swipe';
      from: { x: number; y: number };
      to: { x: number; y: number };
      durationMs?: number;
      label?: string;
    }
  | { type: 'type'; text: string; submit?: boolean; label?: string }
  | { type: 'key'; key: MobileKey; label?: string }
  | { type: 'wait'; ms?: number; label?: string }
  | { type: 'done'; reason?: string };

export type SkyDiveSessionStatus =
  | 'idle'
  | 'connecting'
  | 'running'
  | 'paused'
  | 'completed'
  | 'error';

export interface SkyDiveStats {
  framesObserved: number;
  framesSent: number;
  modelTurns: number;
  actionsExecuted: number;
  lastRttMs: number | null;
  avgRttMs: number | null;
  lastExecMs: number | null;
  avgExecMs: number | null;
  effectiveFps: number;
  startedAt: string | null;
}

export interface SkyDiveSessionSnapshot {
  sessionId: string | null;
  status: SkyDiveSessionStatus;
  platform: Platform | null;
  deviceId: string | null;
  goal: string;
  provider: SkyDiveProviderId;
  model: string;
  lastThought: string | null;
  lastError: string | null;
  stats: SkyDiveStats;
  recentEvents: SkyDiveEvent[];
}

export type SkyDiveEvent =
  | {
      kind: 'session';
      at: string;
      status: SkyDiveSessionStatus;
      goal: string;
      provider: SkyDiveProviderId;
      model: string;
      error?: string;
    }
  | {
      kind: 'frame';
      at: string;
      seq: number;
      diffRatio: number;
      bytes: number;
      sentToModel: boolean;
    }
  | {
      kind: 'model';
      at: string;
      rttMs: number;
      thought: string;
      commands: SkyDiveCommand[];
    }
  | {
      kind: 'exec';
      at: string;
      command: SkyDiveCommand;
      ok: boolean;
      latencyMs: number;
      monotonicUs: string;
      error?: string;
    }
  | {
      kind: 'steer';
      at: string;
      text: string;
    }
  | {
      kind: 'log';
      at: string;
      level: 'info' | 'warn' | 'error';
      message: string;
    };

export interface CapturedFrame {
  seq: number;
  bytes: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
  capturedAtMs: number;
  monotonicUs: bigint;
  diffRatio: number;
}

export const SKYDIVE_DEFAULT_MODELS: Record<SkyDiveProviderId, string> = {
  'gemini-live': 'gemini-live-1',
  'openai-compatible': 'deepseek-flash',
};

export function getDefaultBaseUrl(provider: SkyDiveProviderId): string {
  if (provider === 'gemini-live') {
    return ['wss:', '', 'generativelanguage.googleapis.com'].join('/');
  }
  return ['https:', '', 'api.deepseek.com', 'v1'].join('/');
}

export function maskApiKey(key?: string): string | undefined {
  if (!key || key.trim().length === 0) return undefined;
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

export function sanitizeSkyDiveConfig(raw?: Partial<SkyDiveConfig>): SkyDiveConfig {
  const provider: SkyDiveProviderId =
    raw?.provider === 'gemini-live' ? 'gemini-live' : 'openai-compatible';
  const fps = typeof raw?.fps === 'number' && Number.isFinite(raw.fps)
    ? Math.max(1, Math.min(5, Math.round(raw.fps)))
    : 2;
  const maxActionsPerBatch =
    typeof raw?.maxActionsPerBatch === 'number' && Number.isFinite(raw.maxActionsPerBatch)
      ? Math.max(1, Math.min(4, Math.round(raw.maxActionsPerBatch)))
      : 2;
  return {
    provider,
    model: raw?.model?.trim() || SKYDIVE_DEFAULT_MODELS[provider],
    baseUrl: raw?.baseUrl?.trim() || getDefaultBaseUrl(provider),
    apiKey: raw?.apiKey?.trim() || undefined,
    fps,
    maxActionsPerBatch,
    systemPrompt: raw?.systemPrompt?.trim() || undefined,
  };
}

// Credentials belong to one protocol and endpoint. An empty key explicitly clears it.
export function mergeSkyDiveConfig(previous: SkyDiveConfig | undefined, patch: Partial<SkyDiveConfig>): SkyDiveConfig {
  const changed = patch.provider !== undefined && patch.provider !== previous?.provider;
  const next = sanitizeSkyDiveConfig({ ...(changed ? {} : previous), ...patch });
  if (changed || next.baseUrl !== previous?.baseUrl || patch.apiKey !== undefined) {
    next.apiKey = patch.apiKey?.trim() || undefined;
  }
  return next;
}

export function toPublicSkyDiveConfig(config: SkyDiveConfig = sanitizeSkyDiveConfig()): SkyDivePublicConfig {
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    hasApiKey: Boolean(config.apiKey),
    apiKeyMasked: maskApiKey(config.apiKey),
    fps: config.fps ?? 2,
    maxActionsPerBatch: config.maxActionsPerBatch ?? 2,
  };
}

export interface SkyDiveTaskPlan {
  steps?: string[];
  stopCondition?: string;
  guardrails?: string[];
  maxActions?: number;
  timeoutSec?: number;
}

export function formatSkyDiveGoalWithPlan(goal: string, plan?: SkyDiveTaskPlan): string {
  const cleanGoal = goal.trim();
  const lines: string[] = [`Goal: ${cleanGoal}`];
  const steps = (plan?.steps ?? []).map((s) => s.trim()).filter(Boolean);
  if (steps.length > 0) {
    lines.push("Ordered Steps:");
    steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`));
  }
  if (plan?.stopCondition?.trim()) {
    lines.push(`Stop Condition (emit {"type":"done"} immediately once satisfied): ${plan.stopCondition.trim()}`);
  }
  const guardrails = (plan?.guardrails ?? []).map((g) => g.trim()).filter(Boolean);
  if (guardrails.length > 0) {
    lines.push("Guardrails (NEVER violate):");
    guardrails.forEach((g) => lines.push(`- ${g}`));
  }
  return lines.join("\n");
}
