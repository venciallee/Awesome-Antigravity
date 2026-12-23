import type { NormalizedPoint } from '../drivers/types.ts';
import type { InputQueue, ReleaseTurn } from './input-queue.ts';

export const TOUCH_PHASES = ['down', 'move', 'up', 'cancel'] as const;
export type TouchPhase = (typeof TOUCH_PHASES)[number];

export interface TouchInput {
  deviceId: string;
  /** Tells one drag from another, so two pages cannot mix their movements. */
  gestureId: string;
  phase: TouchPhase;
  point: NormalizedPoint;
}

/** Resolves to false when the device has no live touch and nothing was sent. */
export type SendTouch = (phase: TouchPhase, point: NormalizedPoint) => Promise<boolean>;

interface Gesture {
  readonly id: string;
  readonly send: SendTouch;
  readonly release: ReleaseTurn;
  point: NormalizedPoint;
  timer?: NodeJS.Timeout;
}

/** The drivers use the same limit for a drag that stops moving. */
const IDLE_MS = 3000;

/** A drag on the preview page is many requests but one input, so it keeps its turn from down to up. */
export class TouchGestures {
  private readonly queue: InputQueue;
  private readonly idleMs: number;
  private readonly active = new Map<string, Gesture>();

  constructor(queue: InputQueue, options: { idleMs?: number } = {}) {
    this.queue = queue;
    this.idleMs = options.idleMs ?? IDLE_MS;
  }

  async handle(touch: TouchInput, send: SendTouch, signal?: AbortSignal): Promise<boolean> {
    if (touch.phase === 'down') return this.begin(touch, send, signal);
    const gesture = this.active.get(touch.deviceId);
    if (!gesture || gesture.id !== touch.gestureId) return false;
    return touch.phase === 'move' ? this.move(touch, gesture) : this.end(touch.deviceId, gesture, touch.phase, touch.point);
  }

  private async begin(touch: TouchInput, send: SendTouch, signal?: AbortSignal): Promise<boolean> {
    const release = await this.queue.acquire(touch.deviceId, signal);
    let sent = false;
    try {
      sent = await send('down', touch.point);
    } finally {
      if (!sent) release();
    }
    if (!sent) return false;
    const gesture: Gesture = { id: touch.gestureId, send, release, point: touch.point };
    this.active.set(touch.deviceId, gesture);
    this.cancelWhenIdle(touch.deviceId, gesture);
    return true;
  }

  private async move(touch: TouchInput, gesture: Gesture): Promise<boolean> {
    clearTimeout(gesture.timer);
    gesture.point = touch.point;
    try {
      return await gesture.send('move', touch.point);
    } finally {
      this.cancelWhenIdle(touch.deviceId, gesture);
    }
  }

  private async end(
    deviceId: string,
    gesture: Gesture,
    phase: 'up' | 'cancel',
    point: NormalizedPoint,
  ): Promise<boolean> {
    clearTimeout(gesture.timer);
    this.active.delete(deviceId);
    try {
      return await gesture.send(phase, point);
    } finally {
      gesture.release();
    }
  }

  private cancelWhenIdle(deviceId: string, gesture: Gesture): void {
    clearTimeout(gesture.timer);
    if (this.active.get(deviceId) !== gesture) return;
    gesture.timer = setTimeout(() => {
      // The page is gone or stuck. The driver may already have ended the touch itself.
      void this.end(deviceId, gesture, 'cancel', gesture.point).catch(() => {});
    }, this.idleMs);
    gesture.timer.unref();
  }
}
