import { useMemo } from "react";
import { API_BASE_URL } from "@/lib/session";
import { store, stored, storedChanged, useStored } from "@/lib/storage";

/** An answer nobody has looked at yet, or a request that waits to be confirmed. */
export type SideNews = "new-result" | "needs-you";

interface Entry {
  taskId: string;
  chatId: string;
  news: SideNews;
}

const KEPT = 200;
const key = (userId: string) => `agent-factory.side-news:${API_BASE_URL}:${userId}`;

/** Kept in this browser, so an answer that comes after leaving the task is still news. */
function read(saved: string | null): Entry[] {
  try {
    const entries: unknown = JSON.parse(saved ?? "[]");
    if (Array.isArray(entries))
      return entries.filter(
        (entry: Partial<Entry> | null): entry is Entry =>
          typeof entry?.taskId === "string" &&
          typeof entry.chatId === "string" &&
          (entry.news === "new-result" || entry.news === "needs-you"),
      );
  } catch {
    // Something else is stored there: start over, with nothing counted as news.
  }
  return [];
}

/** Sets what is new in a side chat. Without `news`, it has been looked at. */
export function setSideNews(userId: string, taskId: string, chatId: string, news?: SideNews) {
  const rest = read(stored(key(userId))).filter((entry) => entry.chatId !== chatId);
  const next = news ? [{ taskId, chatId, news }, ...rest].slice(0, KEPT) : rest;
  // Without storage nothing is marked, which is the quiet way to fail.
  store(key(userId), JSON.stringify(next));
  storedChanged();
}

/** What is new in each of a task's side chats, by the side chat's id. */
export function useSideNews(userId: string, taskId: string): ReadonlyMap<string, SideNews> {
  const saved = useStored(() => stored(key(userId)));
  return useMemo(
    () =>
      new Map(
        read(saved)
          .filter((entry) => entry.taskId === taskId)
          .map((entry) => [entry.chatId, entry.news]),
      ),
    [saved, taskId],
  );
}
