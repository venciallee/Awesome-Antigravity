import type { MobileKey, Platform } from '../drivers/types.ts';

export type SkyDiveProviderId = 'gemini-live' | 'openai-compatible' | 'openrouter';

export type SkyDiveTransportMode = 'fast-stream' | 'live-webrtc' | 'live-ws';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const GOOGLE_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';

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
  /** Opt-in synchronous post-action frame verification in live-webrtc mode (default false) */
  verifyScreenChange?: boolean;
  /** Opt-in: keep Live WebRTC session warm between consecutive runs on gemini-live-1 (default false) */
  keepWarmSession?: boolean;
  /** Idle timeout in ms before closing a warm Live WebRTC session (default 60000 when keepWarmSession=true) */
  warmSessionIdleMs?: number;
  /** Conditional compact AX diff piggybacking on Live WebRTC critical steps (default true) */
  duplexAxPiggyback?: boolean;
  /** Responses backend model that GPT-Live delegates `mobile_act` planning to */
  liveBackendModel?: string;
  /** Reasoning effort for the GPT-Live Responses backend (supported values depend on the model) */
  liveBackendEffort?: LiveBackendEffort;
}

export const LIVE_BACKEND_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type LiveBackendEffort = (typeof LIVE_BACKEND_EFFORTS)[number];

const LIVE_BACKEND_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function normalizeLiveBackendModel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const model = raw.trim().replace(/^openai\//i, '');
  return LIVE_BACKEND_MODEL_RE.test(model) ? model : undefined;
}

function normalizeLiveBackendEffort(raw: unknown): LiveBackendEffort | undefined {
  return LIVE_BACKEND_EFFORTS.find((effort) => effort === raw);
}

export interface SkyDivePublicConfig {
  provider: SkyDiveProviderId;
  model: string;
  transportMode: SkyDiveTransportMode;
  baseUrl?: string;
  hasApiKey: boolean;
  scope?: string;
  inSession?: boolean;
  persisted?: boolean;
  fps: number;
  maxActionsPerBatch: number;
}

export type SkyDiveCommand =
  | { type: 'tap'; x?: number; y?: number; target?: string; label?: string }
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
  /** Live WebRTC only: last `function_result` sent -> next `function_call` received */
  lastTurnGapMs: number | null;
  avgTurnGapMs: number | null;
  lastExecMs: number | null;
  avgExecMs: number | null;
  ttftMs: number | null;
  firstActionMs: number | null;
  effectiveFps: number;
  startedAt: string | null;
  promptTokens: number;
  cachedTokens: number;
  axKeyframes: number;
  axDiffs: number;
}

export interface SkyDiveEvidenceEntry {
  monotonicUs: string;
  at: string;
  kind:
    | 'session'
    | 'stage_timing'
    | 'dc_diagnostics'
    | 'rtp_stats'
    | 'frame_sent'
    | 'ax_update'
    | 'usage'
    | 'ttft'
    | 'first_action'
    | 'tool_call'
    | 'action_start'
    | 'action_end'
    | 'tool_result'
    | 'interaction_complete';
  frameSeq?: number;
  streamSeq?: number;
  bytes?: number;
  diffRatio?: number;
  packetsSent?: number;
  bytesSent?: number;
  framesSent?: number;
  framesEncoded?: number;
  callId?: string;
  toolName?: string;
  actionType?: string;
  ok?: boolean;
  latencyMs?: number;
  turnGapMs?: number;
  ttftMs?: number;
  firstActionMs?: number;
  skippedReason?: string;
  droppedReason?: string;
  beforeFrameSeq?: number;
  afterFrameSeq?: number;
  screenChanged?: boolean;
  workerReused?: boolean;
  sessionReused?: boolean;
  promptTokens?: number;
  cachedTokens?: number;
  axKind?: 'keyframe' | 'diff';
  axVersion?: number;
  axNodes?: number;
  axChanged?: number;
  detail?: string;
}

export interface SkyDiveSessionSnapshot {
  sessionId: string | null;
  status: SkyDiveSessionStatus;
  platform: Platform | null;
  deviceId: string | null;
  goal: string;
  provider: SkyDiveProviderId;
  model: string;
  transportMode: SkyDiveTransportMode;
  lastThought: string | null;
  lastError: string | null;
  stats: SkyDiveStats;
  recentEvents: SkyDiveEvent[];
  timelineEvidence: SkyDiveEvidenceEntry[];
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
  /** Monotonic sequence number from the underlying shared live stream when sourced from video */
  streamSeq?: number;
  bytes: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
  capturedAtMs: number;
  monotonicUs: bigint;
  diffRatio: number;
}

export const SKYDIVE_DEFAULT_MODELS: Record<SkyDiveProviderId, string> = {
  'gemini-live': 'gemini-live-1',
  'openai-compatible': 'deepseek-flash',
  openrouter: 'openai/gpt-6.1-terra',
};

// Realtime WebSockets and batch jobs cannot execute a synchronous vision turn.
export function isOpenRouterChatModel(model: string): boolean {
  return /^[^/\s]+\/[^/\s]+$/.test(model) &&
    !/^(?:google\/gemini-(?:live|[\d.]+-live)|openai\/gpt-(?:live|realtime)|fish-audio\/realtime)|:batch$/i.test(model);
}

/**
 * Matches OpenAI GPT-Live full-duplex WebRTC models (e.g. gpt-live-1.2, gpt-live-1.1).
 */
export function isOpenAiLiveModel(model?: string): boolean {
  if (!model) return false;
  const trimmed = model.trim().replace(/^openai\//i, '');
  return /^gpt-live(?:$|-)/i.test(trimmed);
}

/**
 * Matches Google Gemini Flash HTTP models (e.g. gemini-3.1-flash-lite, gemini-3.5-flash-lite,
 * gemini-2.5-flash) while excluding Gemini Live WebSocket/WebRTC/native-audio models.
 */
export function isGoogleFlashHttpModel(model?: string): boolean {
  if (!model) return false;
  const trimmed = model.trim().replace(/^models\//i, '');
  if (/(?:^|-)live(?:$|-)|native-audio|realtime/i.test(trimmed)) return false;
  return /^gemini-[\w.-]*flash[\w.-]*$/i.test(trimmed);
}

/**
 * Automatically selects the optimal SkyDive transport mode based on provider + model name:
 * - gemini-live-1 / gemini-live-duplex-1 -> 'live-webrtc'
 * - gemini-*-flash* HTTP models (even under provider 'gemini-live'), deepseek-flash,
 *   OpenAI-compatible vision models, and OpenRouter chat models -> 'fast-stream'
 * - Legacy non-Interactions gemini-live models -> 'live-ws'
 */
export function resolveSkyDiveTransportMode(
  config: Pick<SkyDiveConfig, 'provider' | 'model'>,
): SkyDiveTransportMode {
  const model = (config.model ?? '').trim().replace(/^models\//i, '');
  if (/^gemini-live-(?:duplex|1)(?:$|-)/i.test(model)) {
    return 'live-webrtc';
  }
  if (config.provider !== 'openrouter' && isOpenAiLiveModel(model)) {
    return 'live-webrtc';
  }
  if (isGoogleFlashHttpModel(model)) {
    return 'fast-stream';
  }
  if (config.provider === 'gemini-live') {
    return 'live-ws';
  }
  return 'fast-stream';
}

export function getDefaultBaseUrl(provider: SkyDiveProviderId): string {
  if (provider === 'openrouter') return OPENROUTER_BASE_URL;
  if (provider === 'gemini-live') {
    return ['wss:', '', 'generativelanguage.googleapis.com'].join('/');
  }
  return ['https:', '', 'api.deepseek.com', 'v1'].join('/');
}

export function sanitizeSkyDiveConfig(raw?: Partial<SkyDiveConfig>): SkyDiveConfig {
  const provider: SkyDiveProviderId =
    raw?.provider === 'gemini-live' || raw?.provider === 'openrouter' ? raw.provider : 'openai-compatible';
  const fps = typeof raw?.fps === 'number' && Number.isFinite(raw.fps)
    ? Math.max(1, Math.min(5, Math.round(raw.fps)))
    : 2;
  const maxActionsPerBatch =
    typeof raw?.maxActionsPerBatch === 'number' && Number.isFinite(raw.maxActionsPerBatch)
      ? Math.max(1, Math.min(6, Math.round(raw.maxActionsPerBatch)))
      : 3;
  const liveBackendModel = normalizeLiveBackendModel(raw?.liveBackendModel);
  const liveBackendEffort = normalizeLiveBackendEffort(raw?.liveBackendEffort);
  return {
    provider,
    model: raw?.model?.trim() || SKYDIVE_DEFAULT_MODELS[provider],
    baseUrl: provider === 'openrouter' ? OPENROUTER_BASE_URL : raw?.baseUrl?.trim() || getDefaultBaseUrl(provider),
    apiKey: raw?.apiKey?.trim() || undefined,
    fps,
    maxActionsPerBatch,
    systemPrompt: raw?.systemPrompt?.trim() || undefined,
    ...(raw?.verifyScreenChange !== undefined ? { verifyScreenChange: Boolean(raw.verifyScreenChange) } : {}),
    ...(raw?.keepWarmSession !== undefined ? { keepWarmSession: Boolean(raw.keepWarmSession) } : {}),
    ...(typeof raw?.warmSessionIdleMs === 'number' && Number.isFinite(raw.warmSessionIdleMs)
      ? { warmSessionIdleMs: Math.max(0, Math.min(600_000, Math.round(raw.warmSessionIdleMs))) }
      : {}),
    ...(raw?.duplexAxPiggyback !== undefined ? { duplexAxPiggyback: Boolean(raw.duplexAxPiggyback) } : {}),
    ...(liveBackendModel ? { liveBackendModel } : {}),
    ...(liveBackendEffort ? { liveBackendEffort } : {}),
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
    transportMode: resolveSkyDiveTransportMode(config),
    baseUrl: config.baseUrl,
    hasApiKey: Boolean(config.apiKey),
    fps: config.fps ?? 2,
    maxActionsPerBatch: config.maxActionsPerBatch ?? 3,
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
