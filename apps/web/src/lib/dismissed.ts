import { useMemo, useSyncExternalStore } from "react";
import { API_BASE_URL, useSession } from "@/lib/session";

const KEPT = 500;
const keyOf = (userId: string) => `agent-factory.dismissed:${API_BASE_URL}:${userId}`;

/** What the browser would not store. It lasts as long as the page. */
const unsaved = new Map<string, string>();

function stored(userId: string): string | null {
  const key = keyOf(userId);
  try {
    return unsaved.get(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
}

function read(saved: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(saved ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string");
  } catch {
    // Something else is stored there: start over, with nothing dismissed.
  }
  return [];
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Dismissed in another tab.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Remembers that the person said no to a suggestion. Its id names what it belongs to. */
export function dismiss(userId: string, id: string) {
  const key = keyOf(userId);
  const next = JSON.stringify(
    [id, ...read(stored(userId)).filter((one) => one !== id)].slice(0, KEPT),
  );
  try {
    localStorage.setItem(key, next);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, next);
  }
  for (const listener of listeners) listener();
}

/** The suggestions that the person said no to, kept in this browser so a reload does not ask again. */
export function useDismissed(userId: string): ReadonlySet<string> {
  const saved = useSyncExternalStore(
    subscribe,
    () => stored(userId),
    () => null,
  );
  return useMemo(() => new Set(read(saved)), [saved]);
}

/** Whether the person said no to one of an answer's suggestions, and how they do. */
export function useDismissal(
  taskId: string,
  kind: "message" | "proposal" | "publication" | "connection",
  /** The answer it came with, by its event: the next one can suggest the same again. */
  answer: number | string | undefined,
): [dismissed: boolean, dismiss: () => void] {
  const { user } = useSession();
  const dismissed = useDismissed(user.id);
  if (answer === undefined) return [true, () => {}];
  const id = `${taskId}:${answer}:${kind}`;
  return [dismissed.has(id), () => dismiss(user.id, id)];
}
