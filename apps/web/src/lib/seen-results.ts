import type { TaskDto } from "@af/core/api-contract";
import { useMemo, useSyncExternalStore } from "react";
import { API_BASE_URL } from "@/lib/session";

/**
 * Which finished tasks the person has looked at, kept in this browser: the server has
 * no such flag. A follow-up finishes the task again, so what is seen is one finish.
 */
export interface SeenResults {
  /** The first visit here. Whatever finished before it is not news. */
  since: string;
  /** Task id to the finish that was seen, or `UNREAD`. */
  seen: Record<string, string>;
}

type Finished = Pick<TaskDto, "id" | "finishedAt">;

/** In place of a finish: the person marked the task unread. Sorts after every date, so it is kept. */
const UNREAD = "unread";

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

const listeners = new Set<() => void>();
let version = 0;
const readVersion = () => version;

function changed() {
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab has read or marked something.
  window.addEventListener("storage", changed);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", changed);
  };
}

/** What has been looked at, kept up to date as chats are read and marked. */
export function useSeenResults(userId: string): SeenResults {
  const current = useSyncExternalStore(subscribe, readVersion, readVersion);
  return useMemo(() => readSeenResults(userId), [userId, current]);
}

/** Remembers these finishes as looked at. Returns what is now remembered. */
export function markSeen(userId: string, tasks: readonly Finished[]): SeenResults {
  return remember(
    userId,
    tasks.flatMap(({ id, finishedAt }) => (finishedAt ? [[id, finishedAt]] : [])),
  );
}

/**
 * Marks a result as looked at once its page is in front of the person. A chat left open in
 * another tab or window would otherwise clear the mark everywhere, since tabs share it.
 */
export function markSeenInFront(userId: string, task: Finished): () => void {
  const stop = () => {
    window.removeEventListener("focus", look);
    document.removeEventListener("visibilitychange", look);
  };
  const look = () => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    stop();
    markSeen(userId, [task]);
  };
  window.addEventListener("focus", look);
  document.addEventListener("visibilitychange", look);
  look();
  return stop;
}

/** Makes a finished task news again until it is next opened, however old it is. */
export function markUnread(userId: string, id: string): SeenResults {
  return remember(userId, [[id, UNREAD]]);
}

function remember(userId: string, entries: readonly [id: string, seen: string][]): SeenResults {
  const { since, seen } = readSeenResults(userId);
  const next = { ...seen, ...Object.fromEntries(entries) };
  // The oldest finishes are behind `since` in effect: nobody scrolls back to find them new.
  const kept = Object.entries(next)
    .sort(([, a], [, b]) => b.localeCompare(a))
    .slice(0, KEPT);
  const results = { since, seen: Object.fromEntries(kept) };
  write(userId, results);
  changed();
  return results;
}

export const isMarkedUnread = (id: string, { seen }: SeenResults) => seen[id] === UNREAD;

/** A result the person has not opened: done or failed, since they first came here. */
export function isNewResult(
  task: Pick<TaskDto, "id" | "status" | "finishedAt" | "mine">,
  { since, seen }: SeenResults,
): boolean {
  if (!task.mine || !task.finishedAt) return false;
  // Cancelling is the person's own doing, so it is never news to them.
  if (task.status !== "completed" && task.status !== "failed") return false;
  if (seen[task.id] === UNREAD) return true;
  return task.finishedAt > since && seen[task.id] !== task.finishedAt;
}
