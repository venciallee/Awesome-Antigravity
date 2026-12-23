import type { Platform } from '../drivers/types.ts';

/** What an agent is doing on a device. Never carries typed text or screen content. */
export const AGENT_ACTIONS = [
  'read', 'screenshot', 'tap', 'press', 'swipe', 'type', 'key', 'app', 'logs', 'fault', 'think', 'done',
] as const;
export type AgentAction = (typeof AGENT_ACTIONS)[number];

export interface AgentActivityInput {
  platform: Platform;
  deviceId: string;
  /** Pairs the start and the end of one action. */
  id: string;
  action: AgentAction;
  state: 'start' | 'end';
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  durationMs?: number;
  /** A fixed identifier such as a key or app action name. */
  detail?: string;
  ok?: boolean;
}

export interface AgentActivity extends AgentActivityInput {
  seq: number;
  at: number;
}

const HISTORY_LIMIT = 64;
const PLATFORMS: readonly string[] = ['ios', 'watchos', 'android'];

function optionalNumber(value: unknown, max: number): number | undefined {
  return typeof value === 'number' && value >= 0 && value <= max ? value : undefined;
}

/** Keeps only known fields with valid values. Null when the event is not usable. */
export function parseAgentActivity(raw: unknown): AgentActivityInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const { platform, deviceId, id, action, state, detail, ok } = value;
  if (typeof platform !== 'string' || !PLATFORMS.includes(platform)) return null;
  if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 128) return null;
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  if (!AGENT_ACTIONS.includes(action as AgentAction) || (state !== 'start' && state !== 'end')) return null;
  const optional = {
    x: optionalNumber(value.x, 1),
    y: optionalNumber(value.y, 1),
    toX: optionalNumber(value.toX, 1),
    toY: optionalNumber(value.toY, 1),
    durationMs: optionalNumber(value.durationMs, 60_000),
    detail: typeof detail === 'string' && /^[a-z_]{1,24}$/.test(detail) ? detail : undefined,
    ok: typeof ok === 'boolean' ? ok : undefined,
  };
  return {
    platform: platform as Platform,
    deviceId,
    id,
    action: action as AgentAction,
    state,
    ...Object.fromEntries(Object.entries(optional).filter(([, field]) => field !== undefined)),
  };
}

type Listener = (activity: AgentActivity) => void;

/** Recent agent actions, fanned out to every open preview of the same device. */
export class AgentActivityFeed {
  private seq = 0;
  private history: readonly AgentActivity[] = [];
  private readonly listeners = new Set<Listener>();

  get lastSeq(): number {
    return this.seq;
  }

  publish(input: AgentActivityInput): AgentActivity {
    const activity: AgentActivity = { ...input, seq: ++this.seq, at: Date.now() };
    this.history = [...this.history, activity].slice(-HISTORY_LIMIT);
    for (const listener of [...this.listeners]) {
      try {
        listener(activity);
      } catch {
        // One broken preview must not hide activity from the others.
      }
    }
    return activity;
  }

  since(seq: number, platform: Platform, deviceId: string): AgentActivity[] {
    return this.history.filter((a) => a.seq > seq && a.platform === platform && a.deviceId === deviceId);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
