import { randomUUID } from "node:crypto";
import { startWorkLoop, type Env, type ModelRegistry, type WorkLoop } from "@af/core";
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
  const limit = env.AF_CONVERSATION_MAX;
  let loop: WorkLoop | undefined = undefined;
  const wake = () => loop?.wake();
  const unsubscribe = await store.onTaskQueued(wake);
  let recovering: Promise<void> | undefined;
  function recover() {
    return (recovering ??= store
      .recoverConversations(env.AF_WORKER_MAX_ATTEMPTS)
      // Also here, for when every slot is taken and nothing is claimed.
      .then(() => store.deliverAgentReports())
      .then(wake)
      .catch(() => warn())
      .finally(() => {
        recovering = undefined;
      }));
  }
  await recover();
  loop = startWorkLoop({
    async claim() {
      // A finished sub-agent's report reaches its parent here, which may queue the parent.
      await store.deliverAgentReports();
      const worker = "conversation:" + randomUUID();
      const task = await store.claimConversation(worker, LEASE_MS, limit);
      return task && { task, worker };
    },
    // A message still being saved holds its chat, and nothing else announces its turn.
    dueIn: async () => ((await store.conversationWaiting(limit)) ? RETRY_MS : null),
    work: ({ task, worker }) => run(task, worker),
    atOnce: limit,
    failed: () => warn(),
  });
  const timer = setInterval(() => void recover(), 5000);
  return async () => {
    stop.abort();
    clearInterval(timer);
    await Promise.all([loop?.stop(), unsubscribe(), recovering]);
  };
}
