import { useMemo } from "react";
import { API_BASE_URL, useSession } from "@/lib/session";
import { store, stored, storedChanged, useStored } from "@/lib/storage";

const KEPT = 500;
const keyOf = (userId: string) => `agent-factory.dismissed:${API_BASE_URL}:${userId}`;

/** What the browser would not store. It lasts as long as the page. */
const unsaved = new Map<string, string>();

const current = (key: string) => unsaved.get(key) ?? stored(key);

function read(saved: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(saved ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string");
  } catch {
    // Something else is stored there: start over, with nothing dismissed.
  }
  return [];
}

/** Remembers that the person said no to a suggestion. Its id names what it belongs to. */
export function dismiss(userId: string, id: string) {
  const key = keyOf(userId);
  const next = JSON.stringify(
    [id, ...read(current(key)).filter((one) => one !== id)].slice(0, KEPT),
  );
  if (store(key, next)) unsaved.delete(key);
  else unsaved.set(key, next);
  storedChanged();
}

/** The suggestions that the person said no to, kept in this browser so a reload does not ask again. */
export function useDismissed(userId: string): ReadonlySet<string> {
  const saved = useStored(() => current(keyOf(userId)));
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
