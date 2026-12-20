import type { Reviews } from "./reviews";
import { randomUUID } from "node:crypto";
import {
  repositoryRevisionSchema,
  parseState,
  initialState,
  runConversation,
  type Env,
  type ModelRegistry,
  type Task,
} from "@af/core";
import type { PgStore, ReviewRow } from "@af/db";
import type { ConversationRepositories } from "./repositories";

const LEASE_MS = 30_000;

type Settings = Pick<
  Env,
  | "AF_CONVERSATION_MAX"
  | "AF_AUTHOR_MODEL"
  | "AF_MODEL_EFFORT"
  | "AF_CONTEXT_BUDGET"
  | "AF_WORKER_MAX_ATTEMPTS"
> &
  Partial<Pick<Env, "AF_CONVERSATION_EXECUTION" | "AF_CONVERSATION_EDITS">>;

/** PostgreSQL owns the queue. Notifications only shorten the wait between scans. */
export async function startConversations(
  store: PgStore,
  models: ModelRegistry,
  env: Settings,
  warn: () => void,
  repositories?: ConversationRepositories,
  reviews?: Reviews,
) {
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  const limit = env.AF_CONVERSATION_MAX;
  let scanning: Promise<void> | undefined;
  let requested = false;

  async function execute(task: Task & { privateReview?: ReviewRow | undefined }, worker: string) {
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
      // Dispatch before loading any coding transcript, draft overlay or execution tools.
      if (task.privateReview || task.options.reviewOnly) {
        let result;
        try {
          if (!reviews || !task.privateReview) throw new Error("Review unavailable");
          const team = !task.options.model && task.tlaId ? await store.getTla(task.tlaId) : null;
          result = await reviews.answer(task.requesterId, task.privateReview, {
            model: models.languageModel(
              task.options.model ?? team?.settings.authorModel ?? env.AF_AUTHOR_MODEL,
            ),
            effort: task.options.effort ?? env.AF_MODEL_EFFORT,
            contextBudget: env.AF_CONTEXT_BUDGET,
            signal,
          });
        } catch {
          if (!signal.aborted) warn();
        }
        await store.writeConversation(
          task.id,
          worker,
          stop.signal.aborted
            ? { kind: "shutdown" }
            : { kind: "review", ...(!signal.aborted && result) },
        );
        return;
      }
      // A failed read must leave the turn for bounded lease recovery. Completing it
      // with a stale cursor would requeue the same unread messages indefinitely.
      const state = parseState(task.state);
      const { lastMessageSeq, turn } = state;
      const [history, allUpdates, team, context] = await Promise.all([
        store.loadTranscript(task.id, "author"),
        store.listMessages(task.id, lastMessageSeq),
        !task.options.model && task.tlaId ? store.getTla(task.tlaId) : null,
        store.executionContext(task.id, turn),
      ]);
      const updates = allUpdates.filter(
        (m) => !context.checkpoint || m.seq <= context.checkpoint.through,
      );
      let through = updates.at(-1)?.seq ?? lastMessageSeq;
      let answer;
      try {
        const prompt = [
          ...(history ||
          (turn > 1 && (env.AF_CONVERSATION_EXECUTION || context.receipts.length > 0))
            ? []
            : [task.prompt]),
          ...updates.map((m) => m.text),
        ].join("\n\n");
        async function record(update: Parameters<PgStore["writeConversation"]>[2]) {
          if (!(await store.writeConversation(task.id, worker, update))) {
            cancel.abort();
            signal.throwIfAborted();
          }
        }
        const enabled = !!task.repoId && !!env.AF_CONVERSATION_EXECUTION;
        // A model, attachment or steering message cannot elevate Ask or Plan.
        const execute = enabled && (!state.intent || state.intent === "edit");
        // When enabling execution on an existing read-only chat, its next
        // turn has already cleared the old task pin. Recover the last cited
        // revision from the transcript before resolving any branch.
        const last: unknown = Array.isArray(history) ? history.at(-1) : undefined;
        if (enabled && !state.baseSha && last && typeof last === "object" && "revision" in last) {
          const prior = repositoryRevisionSchema.safeParse(last.revision).data;
          if (prior) {
            state.baseSha = prior.sha;
            state.baseBranch = prior.ref;
          }
        }
        const working = await store.workingDraft({ ...task, state });
        const repository = task.repoId ? repositories?.({ ...task, state }, signal) : undefined;
        const fix = state.reviewFix?.turn === turn ? state.reviewFix : undefined;
        // Reviews confirms evidence on the working repository alone.
        const contextRepositories = fix
          ? undefined
          : task.options.contextRepos?.map((source) => {
              if (!repositories || !repository) throw new Error("Repository unavailable");
              return {
                name: source.tla + "/" + source.repo,
                repository: repositories(
                  {
                    requesterId: task.requesterId,
                    repoId: source.id,
                    tlaId: source.tlaId,
                    options: { workflow: "conversation" },
                    state: {
                      ...initialState(),
                      baseBranch: source.revision.ref,
                      baseSha: source.revision.sha,
                      pinnedSlug: source.slug,
                      pinnedProvider: source.revision.provider,
                    },
                  },
                  signal,
                ),
              };
            });
        const edits = execute && env.AF_CONVERSATION_EDITS === true;
        const editable =
          edits && Boolean(working.repo && !working.repo.readOnly) && !working.recovery;
        const start = context.checkpoint?.startedAt ?? startedAt;
        async function evidence() {
          if (!fix) return;
          if (
            !reviews ||
            !editable ||
            !repository ||
            fix.input.taskId !== task.id ||
            fix.input.pin.head !== state.baseSha ||
            fix.input.pin.source !== state.baseBranch
          )
            throw Error("Review no longer available");
          return reviews.fixEvidence(task.requesterId, fix);
        }
        const response = await runConversation({
          reviewEvidence: await evidence(),
          async takeSteering() {
            const messages = await store.listMessages(task.id, through);
            const last = messages.at(-1);
            if (!last) return;
            through = last.seq;
            return messages.map((m) => m.text).join("\n\n");
          },
          intent: state.intent,
          implementationPlan: state.implementationPlan,
          approvedPlanId: state.approvedPlanId,
          attachment: state.attachment,
          onContext: (context) => record({ kind: "context", context }),
          execution: { ...context, turn, enabled: execute && (!working.draft || edits) },
          drafts: {
            current: working.draft,
            diff: working.diff,
            editable,
            recovery: working.recovery,
          },
          startedAt: start,
          queueMs: task.queueMs,
          repository,
          contextRepositories,
          onRevision: (revision) =>
            record({
              kind: "revision",
              revision,
              pin: enabled || !!contextRepositories?.length,
              slug: working.repo?.slug,
            }),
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
        // Recheck private selections after inference, before handing off a
        // command or promoting a draft. Interrupted edits retain normal recovery.
        if (fix) await evidence();
        if (response.pending && repository && task.repoId) {
          const { revision } = response.pending;
          const repo = await store.getAccessibleRepo(task.requesterId, task.repoId);
          if (!repo) throw new Error("Repository unavailable");
          const head = await repository.resolve(revision.ref).catch(() => null);
          if (!head || (response.pending.edit && (!editable || head.sha !== revision.sha))) {
            await record({
              kind: "draft",
              phase: "conflict",
              headSha: head?.sha ?? null,
              revision: working.draft?.id ?? null,
            });
            const text =
              "The remote branch changed or is unavailable. This chat remains pinned to " +
              revision.sha.slice(0, 8) +
              (head ? " and the branch is now at " + head.sha.slice(0, 8) : "") +
              ". Existing saved work is unchanged. Inspect Changes here or start a new chat on the current branch.";
            await record({
              kind: "complete",
              through,
              text,
              revision,
              messages: [...response.messages, { role: "assistant", content: text }],
              timing: response.timing,
              usage: response.usage,
            });
            return;
          }
          await repository.authorize();
          signal.throwIfAborted();
          await record({
            kind: "execute",
            request: response.pending,
            headSha: head.sha,
            slug: repo.slug,
            checkpoint: {
              proposal: response.pending.proposal,
              editAllowed: response.editAllowed ?? context.checkpoint?.editAllowed,
              through,
              startedAt: start,
              usage: response.usage,
              timing: response.timing,
              citations: response.citations,
            },
          });
          return;
        }
        if (working.attempt && working.draft) {
          if (
            !editable ||
            !repository ||
            !response.revision ||
            context.receipts.some((r) => r.turn === turn && r.edit && r.result.failure)
          )
            throw new Error("Incomplete edit");
          const head = await repository.resolve(response.revision.ref).catch(() => null);
          if (head?.sha !== response.revision.sha) {
            await record({
              kind: "draft",
              phase: "conflict",
              headSha: head?.sha ?? null,
              revision: working.draft.id,
            });
            throw new Error("Branch changed");
          }
          await repository.authorize();
          await record({
            kind: "draft",
            phase: "saving",
            headSha: head.sha,
            revision: working.draft.id,
          });
          answer = { ...response, saveDraft: working.draft.id };
        } else answer = response;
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
