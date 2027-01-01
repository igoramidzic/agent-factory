import { setTimeout as sleep } from "node:timers/promises";

/** How often to ask the database whether something is due. */
const TICK_MS = 15_000;
/** What is due already can be held by another service for a moment. It is not asked for without a pause. */
const PAUSE_MS = 100;

export interface WorkLoop {
  /** Looks for work now instead of at the next tick. */
  wake(): void;
  /** Ends when what was running has. */
  stop(): Promise<void>;
}

/**
 * Does what is due, a few pieces at a time. The database hands out the work, so several services
 * can share it.
 */
export function startWorkLoop<T>({
  claim,
  dueIn,
  work,
  atOnce,
  failed,
  tickMs = TICK_MS,
}: {
  /** The next piece that is due, held for the caller. */
  claim: () => Promise<T | null>;
  /** Milliseconds until the next piece is due, so that it need not wait for a tick. */
  dueIn?: () => Promise<number | null>;
  /** `stopped` ends when the service does, and the piece should be handed back. */
  work: (piece: T, stopped: AbortSignal) => Promise<void>;
  /** Asked again before each piece when it can change. */
  atOnce: number | (() => number);
  /** Told when a piece ended without saying why, or, with no piece, when none could be claimed. */
  failed: (error: unknown, piece?: T) => void;
  tickMs?: number;
}): WorkLoop {
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  const places = typeof atOnce === "number" ? () => atOnce : atOnce;
  let claiming = false;
  let again = false;
  let next: NodeJS.Timeout | undefined;

  async function drain(): Promise<void> {
    while (!stop.signal.aborted && active.size < places()) {
      const piece = await claim();
      if (!piece) {
        const wait = await dueIn?.();
        // Later ones are left to a tick, which asks again.
        if (typeof wait === "number" && wait < tickMs && !stop.signal.aborted) {
          clearTimeout(next);
          next = setTimeout(wake, wait > 0 ? wait : PAUSE_MS);
          next.unref();
        }
        return;
      }
      const job = work(piece, stop.signal)
        .catch((error: unknown) => failed(error, piece))
        .finally(() => {
          active.delete(job);
          wake();
        });
      active.add(job);
    }
  }

  let scanning: Promise<void> | undefined;
  function wake() {
    if (stop.signal.aborted) return;
    if (claiming) {
      again = true;
      return;
    }
    claiming = true;
    scanning = drain()
      .catch((error: unknown) => failed(error))
      .finally(() => {
        claiming = false;
        if (again) {
          again = false;
          wake();
        }
      });
  }
  const timer = setInterval(wake, tickMs);
  timer.unref();
  wake();
  return {
    wake,
    async stop() {
      stop.abort();
      clearInterval(timer);
      clearTimeout(next);
      await scanning;
      await Promise.all(active);
    },
  };
}

/**
 * For a process that is there only for what waits now: lets the loop work until nothing waits or
 * runs any more. `open`: whether something still does.
 */
export async function workOff(
  loop: WorkLoop,
  {
    open,
    stopped,
    everyMs = 1000,
  }: { open: () => Promise<boolean>; stopped: AbortSignal; everyMs?: number },
): Promise<void> {
  try {
    while (!stopped.aborted && (await open()))
      await sleep(everyMs, undefined, { signal: stopped }).catch(() => undefined);
  } finally {
    await loop.stop();
  }
}
