export type InputQueueErrorCode = 'DEVICE_BUSY' | 'HUB_REPLACED';

/** The input never reached the device. */
export class InputQueueError extends Error {
  readonly code: InputQueueErrorCode;

  constructor(code: InputQueueErrorCode, message: string) {
    super(message);
    this.name = 'InputQueueError';
    this.code = code;
  }
}

interface Waiter {
  grant(): void;
  reject(error: unknown): void;
}

interface Lane {
  held: boolean;
  readonly waiting: Waiter[];
}

export type ReleaseTurn = () => void;

const MAX_WAIT_MS = 30_000;

/** Gives out one turn at a time per device, in arrival order, so two inputs can never overlap. */
export class InputQueue {
  private readonly maxWaitMs: number;
  private readonly lanes = new Map<string, Lane>();
  private readonly drained = new Set<() => void>();
  private paused = false;
  private closed = false;

  constructor(options: { maxWaitMs?: number } = {}) {
    this.maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
  }

  onUse?: (deviceId: string) => void;

  inUse(deviceId: string): boolean {
    return this.lanes.has(deviceId);
  }

  get busy(): boolean {
    return this.lanes.size > 0;
  }

  /** `signal` drops the work while it waits. Work that has started always finishes. */
  async run<T>(deviceId: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(deviceId, signal);
    try {
      return await work();
    } finally {
      release();
    }
  }

  async acquire(deviceId: string, signal?: AbortSignal): Promise<ReleaseTurn> {
    signal?.throwIfAborted();
    if (this.closed) throw this.replaced();
    this.onUse?.(deviceId);
    const lane = this.lanes.get(deviceId) ?? { held: false, waiting: [] };
    this.lanes.set(deviceId, lane);
    if (lane.held || this.paused) await this.wait(lane, deviceId, signal);
    else lane.held = true;
    return this.turn(deviceId, lane);
  }

  /** Stops giving out turns. Returns false, and carries on as before, if running work outlasts the time. */
  async drain(timeoutMs: number): Promise<boolean> {
    this.paused = true;
    if (!this.anyHeld()) return true;
    let timer: NodeJS.Timeout | undefined;
    let onDrained!: () => void;
    const finished = await new Promise<boolean>((resolve) => {
      onDrained = () => resolve(true);
      this.drained.add(onDrained);
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    clearTimeout(timer);
    this.drained.delete(onDrained);
    if (!finished) this.resume();
    return finished;
  }

  resume(): void {
    this.paused = false;
    for (const [deviceId, lane] of [...this.lanes]) this.advance(deviceId, lane);
  }

  /** Turns away waiting and new work. Its senders can safely use the next Hub. */
  close(): void {
    this.closed = true;
    for (const lane of [...this.lanes.values()]) {
      for (const waiter of [...lane.waiting]) waiter.reject(this.replaced());
    }
  }

  private wait(lane: Lane, deviceId: string, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const index = lane.waiting.indexOf(waiter);
        if (index >= 0) lane.waiting.splice(index, 1);
      };
      const waiter: Waiter = {
        grant: () => { leave(); lane.held = true; resolve(); },
        reject: (error) => { leave(); this.forgetIfUnused(deviceId, lane); reject(error); },
      };
      const onAbort = () => waiter.reject(signal?.reason);
      const timer = setTimeout(() => waiter.reject(new InputQueueError(
        'DEVICE_BUSY',
        `Device ${deviceId} was still handling other input after ${Math.round(this.maxWaitMs / 1000)} s. This input was not sent. Try again later.`,
      )), this.maxWaitMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      lane.waiting.push(waiter);
    });
  }

  private turn(deviceId: string, lane: Lane): ReleaseTurn {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.onUse?.(deviceId);
      lane.held = false;
      this.advance(deviceId, lane);
      if (!this.anyHeld()) for (const notify of [...this.drained]) notify();
    };
  }

  private advance(deviceId: string, lane: Lane): void {
    if (!lane.held && !this.paused) lane.waiting[0]?.grant();
    this.forgetIfUnused(deviceId, lane);
  }

  private forgetIfUnused(deviceId: string, lane: Lane): void {
    if (!lane.held && lane.waiting.length === 0) this.lanes.delete(deviceId);
  }

  private anyHeld(): boolean {
    return [...this.lanes.values()].some((lane) => lane.held);
  }

  private replaced(): InputQueueError {
    return new InputQueueError('HUB_REPLACED', 'The Preview Hub is being replaced. This input was not sent.');
  }
}
