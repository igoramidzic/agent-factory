import { randomUUID } from "node:crypto";
import { parseState, runConversation, type Env, type ModelRegistry, type Task } from "@af/core";
import type { PgStore } from "@af/db";
import type { ConversationRepositories } from "./repositories";

const LEASE_MS = 30_000;

type Settings = Pick<
  Env,
  | "AF_CONVERSATION_MAX"
  | "AF_AUTHOR_MODEL"
  | "AF_MODEL_EFFORT"
  | "AF_CONTEXT_BUDGET"
  | "AF_WORKER_MAX_ATTEMPTS"
>;

/** PostgreSQL owns the queue. Notifications only shorten the wait between scans. */
export async function startConversations(
  store: PgStore,
  models: ModelRegistry,
  env: Settings,
  warn: () => void,
  repositories?: ConversationRepositories,
) {
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  const limit = env.AF_CONVERSATION_MAX;
  let scanning: Promise<void> | undefined;
  let requested = false;

  async function execute(task: Task, worker: string) {
    const startedAt = Date.now();
    const cancel = new AbortController();
    const signal = AbortSignal.any([stop.signal, cancel.signal, AbortSignal.timeout(300_000)]);
    const watching = store
      .waitForCancel(task.id, worker, signal)
      .then((requested) => {
        if (requested) cancel.abort();
      })
      .catch(() => {
        if (!signal.aborted) warn();
      });
    const heartbeat = setInterval(() => {
      void store
        .heartbeat(task.id, worker, LEASE_MS)
        .then(({ owned, cancelRequested }) => {
          if (!owned || cancelRequested) cancel.abort();
        })
        .catch(() => cancel.abort());
    }, LEASE_MS / 3);
    try {
      // A failed read must leave the turn for bounded lease recovery. Completing it
      // with a stale cursor would requeue the same unread messages indefinitely.
      const { lastMessageSeq } = parseState(task.state);
      const [history, updates, team] = await Promise.all([
        store.loadTranscript(task.id, "author"),
        store.listMessages(task.id, lastMessageSeq),
        !task.options.model && task.tlaId ? store.getTla(task.tlaId) : null,
      ]);
      const through = updates.at(-1)?.seq ?? lastMessageSeq;
      let answer;
      try {
        const prompt = [...(history ? [] : [task.prompt]), ...updates.map((m) => m.text)].join(
          "\n\n",
        );
        async function record(update: Parameters<PgStore["writeConversation"]>[2]) {
          if (!(await store.writeConversation(task.id, worker, update))) {
            cancel.abort();
            signal.throwIfAborted();
          }
        }
        answer = await runConversation({
          startedAt,
          queueMs: task.queueMs,
          repository: repositories?.(task, signal),
          onRevision: (revision) => record({ kind: "revision", revision }),
          onActivity: (activity) => record({ kind: "activity", activity }),
          model: models.languageModel(
            task.options.model ?? team?.settings.authorModel ?? env.AF_AUTHOR_MODEL,
          ),
          effort: task.options.effort ?? env.AF_MODEL_EFFORT,
          contextBudget: env.AF_CONTEXT_BUDGET,
          history,
          prompt,
          signal,
          onText: (text) => record({ kind: "delta", text }),
        });
      } catch {
        // Provider errors can contain private prompts and credentials.
        if (!signal.aborted) warn();
      }
      await store.writeConversation(
        task.id,
        worker,
        stop.signal.aborted
          ? { kind: "shutdown" }
          : answer && !signal.aborted
            ? { kind: "complete", through, ...answer }
            : { kind: "failed", through },
      );
    } finally {
      clearInterval(heartbeat);
      cancel.abort();
      await watching;
    }
  }

  async function drain() {
    while (!stop.signal.aborted && active.size < limit) {
      requested = false;
      const worker = "conversation:" + randomUUID();
      const task = await store.claimConversation(worker, LEASE_MS, limit);
      if (!task) break;
      const job = execute(task, worker)
        .catch(warn)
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
      .catch(warn)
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
      .then(wake)
      .catch(warn)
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
    await Promise.all(active);
  };
}
