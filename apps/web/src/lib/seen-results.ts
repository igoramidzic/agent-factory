import type { TaskDto } from "@af/core/api-contract";
import { API_BASE_URL } from "@/lib/session";

/**
 * Which finished tasks the person has looked at, kept in this browser: the server has
 * no such flag. A follow-up finishes the task again, so what is seen is one finish.
 */
export interface SeenResults {
  /** The first visit here. Whatever finished before it is not news. */
  since: string;
  /** Task id to the finish that was seen. */
  seen: Record<string, string>;
}

type Finished = Pick<TaskDto, "id" | "finishedAt">;

const KEPT = 500;
const key = (userId: string) => `agent-factory.seen-results:${API_BASE_URL}:${userId}`;

export function readSeenResults(userId: string, now = new Date()): SeenResults {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key(userId)) ?? "null");
    if (
      saved &&
      typeof saved === "object" &&
      "since" in saved &&
      typeof saved.since === "string" &&
      "seen" in saved &&
      saved.seen &&
      typeof saved.seen === "object"
    )
      return { since: saved.since, seen: saved.seen as Record<string, string> };
  } catch {
    // Storage is off or holds something else: start over, with nothing counted as news.
  }
  const fresh = { since: now.toISOString(), seen: {} };
  write(userId, fresh);
  return fresh;
}

function write(userId: string, results: SeenResults) {
  try {
    localStorage.setItem(key(userId), JSON.stringify(results));
  } catch {
    // Without storage every visit starts with nothing new, which is the quiet way to fail.
  }
}

/** Remembers these finishes as looked at. Returns what is now remembered. */
export function markSeen(userId: string, tasks: readonly Finished[]): SeenResults {
  const { since, seen } = readSeenResults(userId);
  const next = { ...seen };
  for (const { id, finishedAt } of tasks) if (finishedAt) next[id] = finishedAt;
  // The oldest finishes are behind `since` in effect: nobody scrolls back to find them new.
  const kept = Object.entries(next)
    .sort(([, a], [, b]) => b.localeCompare(a))
    .slice(0, KEPT);
  const results = { since, seen: Object.fromEntries(kept) };
  write(userId, results);
  return results;
}

/** A result the person has not opened: done or failed, since they first came here. */
export function isNewResult(
  task: Pick<TaskDto, "id" | "status" | "finishedAt" | "mine">,
  { since, seen }: SeenResults,
): boolean {
  if (!task.mine || !task.finishedAt) return false;
  // Cancelling is the person's own doing, so it is never news to them.
  if (task.status !== "completed" && task.status !== "failed") return false;
  return task.finishedAt > since && seen[task.id] !== task.finishedAt;
}
