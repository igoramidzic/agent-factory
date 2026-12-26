import { randomUUID } from "node:crypto";
import type { Env, ModelRegistry } from "@af/core";
import type { PgStore } from "@af/db";
import { LEASE_MS } from "./chat-lease";
import { chatTurns, type ChatServices, type TurnFailure, type TurnSettings } from "./chat-turn";

/** How soon to look again for a turn whose chat was being written when it was claimed. */
const RETRY_MS = 50;

/**
 * Runs the turns that chats have waiting, a few at once, until the returned function is called.
 * PostgreSQL owns the queue. Notifications only shorten the wait between scans.
 */
export async function startConversations(
  store: PgStore,
  models: ModelRegistry,
  env: TurnSettings & Pick<Env, "AF_CONVERSATION_MAX" | "AF_WORKER_MAX_ATTEMPTS">,
  warn: (failure?: TurnFailure) => void,
  services: ChatServices = {},
) {
  const stop = new AbortController();
  const run = chatTurns({ store, models, env, warn, stop: stop.signal, ...services });
  const active = new Set<Promise<void>>();
  const limit = env.AF_CONVERSATION_MAX;
  let scanning: Promise<void> | undefined;
  let requested = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  async function drain() {
    // A finished sub-agent's report reaches its parent here, which may queue the parent.
    await store.deliverAgentReports();
    while (!stop.signal.aborted && active.size < limit) {
      requested = false;
      const worker = "conversation:" + randomUUID();
      const task = await store.claimConversation(worker, LEASE_MS, limit);
      if (!task) {
        // A message still being saved holds its chat, and nothing else announces its turn.
        if (await store.conversationWaiting(limit)) {
          clearTimeout(retry);
          retry = setTimeout(wake, RETRY_MS);
        }
        break;
      }
      const job = run(task, worker)
        .catch(() => warn())
        .finally(() => {
          active.delete(job);
          wake();
        });
      active.add(job);
    }
  }

  function wake() {
    if (stop.signal.aborted || active.size >= limit) return;
    if (scanning) {
      requested = true;
      return;
    }
    scanning = drain()
      .catch(() => warn())
      .finally(() => {
        scanning = undefined;
        if (requested) wake();
      });
  }
  const unsubscribe = await store.onTaskQueued(wake);
  let recovering: Promise<void> | undefined;
  function scan() {
    if (recovering) return;
    recovering = store
      .recoverConversations(env.AF_WORKER_MAX_ATTEMPTS)
      // Also here, for when every slot is taken and nothing drains.
      .then(() => store.deliverAgentReports())
      .then(wake)
      .catch(() => warn())
      .finally(() => {
        recovering = undefined;
      });
  }
  const timer = setInterval(scan, 5000);
  scan();
  return async () => {
    stop.abort();
    clearInterval(timer);
    await unsubscribe();
    await recovering;
    await scanning;
    clearTimeout(retry);
    await Promise.all(active);
  };
}
