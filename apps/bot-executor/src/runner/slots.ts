// Slots of one executor (docs/06 §5.3a): how many rounds it fixes at once, and how many of the heavy
// runs inside them — browsers, builds, video encodes — may go at the same time. The defaults come from
// the machine (the reference tiers of §5.3a); each can be set in the executor's config. A run that finds
// its kind full waits in line for it (first come, first served) instead of starting anyway; the
// heartbeat offers no new round while memory is above the pause line.

export const SLOT_KINDS = ['fix', 'browser', 'build', 'transcode'] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];
export type SlotLimits = Record<SlotKind, number>;

/** below the compact tier (under 4 cores or 8 GB): one of each */
const SMALL: SlotLimits = { fix: 1, browser: 1, build: 1, transcode: 1 };
/** The reference tiers of 06 §5.3a, largest first: the first one the machine reaches counts. */
const TIERS: { cpus: number; memoryGb: number; slots: SlotLimits }[] = [
  { cpus: 16, memoryGb: 32, slots: { fix: 10, browser: 3, build: 2, transcode: 2 } },
  { cpus: 8, memoryGb: 16, slots: { fix: 5, browser: 2, build: 2, transcode: 1 } },
  { cpus: 4, memoryGb: 8, slots: { fix: 2, browser: 1, build: 1, transcode: 1 } },
];

/**
 * The slots a machine of this size gets, before the executor's own settings. Memory is what the system
 * reports in whole GB, so an 8 GB machine that reports 7.x still counts as one.
 */
export function defaultSlots(cpus: number, memoryGb: number): SlotLimits {
  const t = TIERS.find((x) => cpus >= x.cpus && Math.round(memoryGb) >= x.memoryGb);
  return { ...(t?.slots ?? SMALL) };
}

/**
 * AI 同事电脑在这台团队执行器上的默认并发（06 §16.8 AC8c）：按机器核数和内存分档，给修单留出余量。
 * 管理员可以在「设置 → 执行器」覆盖。
 */
export function defaultComputerSlots(
  cpus: number,
  memoryGb: number,
): { personal: number; task: number } {
  const gb = Math.round(memoryGb);
  if (cpus >= 8 && gb >= 32) return { personal: 4, task: 3 };
  if (cpus >= 4 && gb >= 16) return { personal: 2, task: 2 };
  return { personal: 1, task: 1 };
}

/** A run waiting for its kind. */
interface Waiter {
  grant(): void;
  signal?: AbortSignal;
}

/** Counting semaphores, one per kind; the fix slots are counted by the main loop. */
export class SlotPool {
  readonly limits: SlotLimits;
  readonly #used: SlotLimits = { fix: 0, browser: 0, build: 0, transcode: 0 };
  readonly #queue: Record<SlotKind, Waiter[]> = { fix: [], browser: [], build: [], transcode: [] };

  constructor(limits: SlotLimits) {
    this.limits = limits;
  }

  /**
   * Takes a slot of `kind`, waiting in line when they are all in use; resolves with the function that
   * gives it back (once). Rejects when `signal` aborts while it waits.
   */
  take(kind: SlotKind, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    const give = () => {
      let given = false;
      return () => {
        if (given) return;
        given = true;
        this.#used[kind] -= 1;
        this.#next(kind);
      };
    };
    if (this.#used[kind] < this.limits[kind] && this.#queue[kind].length === 0) {
      this.#used[kind] += 1;
      return Promise.resolve(give());
    }
    return new Promise((resolve, reject) => {
      const w: Waiter = {
        signal,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          this.#used[kind] += 1;
          resolve(give());
        },
      };
      const onAbort = () => {
        this.#queue[kind] = this.#queue[kind].filter((x) => x !== w);
        reject(signal!.reason instanceof Error ? signal!.reason : new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#queue[kind].push(w);
    });
  }

  /** Runs `fn` holding a slot of `kind`. */
  async hold<T>(kind: SlotKind, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    const free = await this.take(kind, signal);
    try {
      return await fn();
    } finally {
      free();
    }
  }

  #next(kind: SlotKind) {
    while (this.#used[kind] < this.limits[kind] && this.#queue[kind].length) {
      const w = this.#queue[kind].shift()!;
      if (!w.signal?.aborted) w.grant();
    }
  }
}
