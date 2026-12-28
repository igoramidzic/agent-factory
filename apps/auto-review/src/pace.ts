/** How fast one account may call GitLab: as fast as GitLab takes it, and no faster. */

import type { GitLabApiOptions } from "@af/scm-gitlab";

/** gitlab.com takes 60 new comments a minute from one account. The rest is for other processes. */
export const NOTES_A_MINUTE = 50;
const MINUTE_MS = 60_000;
/** A call waits this long. After that its review makes room for another one. */
const WAIT_MS = 5 * MINUTE_MS;

/** GitLab takes no more calls from the account for now. */
export class RateLimitedError extends Error {
  constructor(
    /** Until it is worth trying again. */
    readonly seconds: number,
  ) {
    super("The code host asked to wait.");
    this.name = "RateLimitedError";
  }
}

/** Rejects as soon as the caller stops. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Calls that count towards one limit. When GitLab refuses one, all of them wait. */
class Lane {
  private pausedUntil = 0;
  /** When the last calls were made, as many as fit in a minute. */
  private readonly made: number[] = [];
  constructor(private readonly aMinute = Infinity) {}

  pause(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
  }

  async turn(deadline: number, signal: AbortSignal | undefined): Promise<void> {
    for (;;) {
      signal?.throwIfAborted();
      const now = Date.now();
      const full = this.made.length >= this.aMinute ? this.made[0]! + MINUTE_MS : 0;
      const free = Math.max(this.pausedUntil, full);
      if (free <= now) break;
      if (free > deadline) throw new RateLimitedError(Math.ceil((free - now) / 1000));
      await pause(free - now, signal);
    }
    if (this.aMinute === Infinity) return;
    this.made.push(Date.now());
    if (this.made.length > this.aMinute) this.made.shift();
  }
}

/** GitLab says it in seconds. */
function retryAfter(response: Response): number {
  const seconds = Number(response.headers.get("retry-after") ?? NaN);
  return Number.isFinite(seconds) ? Math.max(seconds * 1000, 1000) : MINUTE_MS;
}

const NEW_NOTE = /\/merge_requests\/\d+\/(?:discussions|notes)$/;

/** Shared by all calls of one account. New comments have a limit of their own at GitLab. */
export function gitlabPace(): NonNullable<GitLabApiOptions["attempt"]> {
  const notes = new Lane(NOTES_A_MINUTE);
  const others = new Lane();
  return async (send, { method, path, signal }) => {
    const lane = method === "POST" && NEW_NOTE.test(path) ? notes : others;
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      await lane.turn(deadline, signal);
      const response = await send();
      // GitLab did nothing about a call that it refuses like this, so it can be made again.
      if (response.status !== 429) return response;
      lane.pause(retryAfter(response));
      await response.body?.cancel();
    }
  };
}
