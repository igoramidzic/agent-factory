/** How a review stands, as a reaction to its request: 👀 while it runs, then 👍 or 😕. */

import type { ReviewAccess } from "./access";
import type { Progress } from "./host";
import type { ReviewRun, ReviewStore } from "./store";

/**
 * Puts this reaction in place of the last one, or takes that away. Whoever holds the review by now
 * says how it stands, so nothing changes once that is another run.
 */
export async function showProgress(
  run: ReviewRun,
  progress: Progress | null,
  { store, access }: { store: ReviewStore; access: Pick<ReviewAccess, "host"> },
  signal: AbortSignal,
): Promise<void> {
  const before = run.progress;
  if (!before && !progress) return;
  if (!(await store.showed(run, before))) return;
  const reactions = await access.host(run.provider, run.project).reactions(run.number, signal);
  if (before && before !== progress && reactions.own.includes(before))
    await reactions.remove(before);
  // The account can be a person's. What they gave by hand is not this service's to take away.
  const there = !!progress && reactions.own.includes(progress);
  const given = there && before !== progress ? null : progress;
  // Saved first, so that one that is cut off here is still known to be this service's.
  if (!(await store.showed(run, given))) return;
  run.progress = given;
  if (progress && !there) await reactions.add(progress);
}
