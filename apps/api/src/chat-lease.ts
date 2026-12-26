import type { PgStore } from "@af/db";

/** How long a claimed chat stays a worker's after its last heartbeat. */
export const LEASE_MS = 30_000;

export type ChatUpdate = Parameters<PgStore["writeConversation"]>[2];

/** A worker's hold on a chat while it runs a turn there. */
export interface ChatLease {
  worker: string;
  /** Aborted when the turn or the service is stopped, or when the chat is no longer the worker's. */
  signal: AbortSignal;
  /** Ends the turn, because the chat is no longer the worker's. */
  lost: () => never;
  /** Saves a step of the turn. */
  record: (update: ChatUpdate) => Promise<void>;
  /** What the store answered. When that is a lost lease, the turn ends instead. */
  kept: <T extends object>(answer: Promise<T>) => Promise<Exclude<T, { refused: "lease" }>>;
}

/** Keeps a claimed chat for its worker until `release`. */
export function holdChat(
  store: Pick<PgStore, "waitForCancel" | "heartbeat" | "writeConversation">,
  taskId: string,
  worker: string,
  stop: AbortSignal,
  warn: () => void,
): ChatLease & { release: () => Promise<void> } {
  const cancel = new AbortController();
  const signal = AbortSignal.any([stop, cancel.signal]);
  const watching = store
    .waitForCancel(taskId, worker, signal)
    .then((requested) => {
      if (requested) cancel.abort();
    })
    .catch(() => {
      if (!signal.aborted) warn();
    });
  const heartbeat = setInterval(() => {
    void store
      .heartbeat(taskId, worker, LEASE_MS)
      .then(({ owned, cancelRequested }) => {
        if (!owned || cancelRequested) cancel.abort();
      })
      .catch(() => cancel.abort());
  }, LEASE_MS / 3);
  const lost: ChatLease["lost"] = () => {
    cancel.abort();
    signal.throwIfAborted();
    throw new Error("The chat is no longer this worker's.");
  };
  return {
    worker,
    signal,
    lost,
    async record(update) {
      if (!(await store.writeConversation(taskId, worker, update))) lost();
    },
    async kept<T extends object>(answer: Promise<T>) {
      const result = await answer;
      if ("refused" in result && result.refused === "lease") lost();
      return result as Exclude<T, { refused: "lease" }>;
    },
    async release() {
      clearInterval(heartbeat);
      cancel.abort();
      await watching;
    },
  };
}
