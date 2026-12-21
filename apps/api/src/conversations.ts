import { jiraSession, type JiraPlugin as JiraConnections } from "./plugins";
import type { ConversationAnalyst } from "./analyst";
import type { Reviews } from "./reviews";
import { randomUUID } from "node:crypto";
import {
  AgentError,
  mentionsJira,
  type JiraProposals,
  type JiraPlugin,
  StoreError,
  repositoryRevisionSchema,
  setupExplanation,
  parseState,
  managedWorkspaces,
  runConversation,
  selectRepository,
  type Env,
  gitlabProjectPathSchema,
  type ModelRegistry,
  type DiscoverRepositories,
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
  Partial<
    Pick<
      Env,
      | "AF_DEV_PROCESS_COMMAND_REPOS"
      | "AF_GITLAB_DRAFTS_ONLY"
      | "AF_CONVERSATION_EXECUTION"
      | "AF_CONVERSATION_EDITS"
      | "AF_CONVERSATION_PUBLICATION"
    >
  >;

/** PostgreSQL owns the queue. Notifications only shorten the wait between scans. */
export async function startConversations(
  store: PgStore,
  models: ModelRegistry,
  env: Settings,
  warn: (failure?: {
    taskId: string;
    reason: AgentError["reason"] | NonNullable<AgentError["diagnostic"]> | "unknown";
  }) => void,
  repositories?: ConversationRepositories,
  reviews?: Reviews,
  discovery?: DiscoverRepositories,
  analyst?: ConversationAnalyst,
  jiraConnection?: Pick<JiraConnections, "access">,
) {
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  const limit = env.AF_CONVERSATION_MAX;
  const hasWorkspace = !!(env.AF_CONVERSATION_EXECUTION || env.AF_GITLAB_DRAFTS_ONLY);
  const workspaces = managedWorkspaces({
    gitlabDraftsOnly: env.AF_GITLAB_DRAFTS_ONLY,
    devProcessRepos: env.AF_DEV_PROCESS_COMMAND_REPOS,
    publication: env.AF_CONVERSATION_PUBLICATION,
    repositories,
    workingDraft: (task) => store.workingDraft(task),
    execution: !!env.AF_CONVERSATION_EXECUTION,
    editing: !!env.AF_CONVERSATION_EDITS,
  });
  let scanning: Promise<void> | undefined;
  let requested = false;

  async function execute(
    task: Task & { privateReview?: ReviewRow | undefined; analystConnected?: boolean },
    worker: string,
  ) {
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
      let state = parseState(task.state);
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
          ...(history || (turn > 1 && (hasWorkspace || context.receipts.length > 0))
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
        // Check only current user messages. History, quoted file contents and generated
        // follow-up suggestions must never silently keep a personal plugin active.
        const useJira =
          !task.options.setupEnvironment &&
          !state.publicationRevision &&
          state.reviewFix?.turn !== turn &&
          ((turn === 1 && mentionsJira(task.prompt)) || updates.some((m) => mentionsJira(m.text)));
        if (
          !useJira &&
          state.autoSelect &&
          !task.repoId &&
          discovery &&
          repositories &&
          hasWorkspace &&
          env.AF_CONVERSATION_EDITS &&
          (turn === 1 ? updates.length === 0 : updates.length === 1 && !updates[0]?.steer)
        ) {
          // Only a current, direct message may choose a target. A failed lookup
          // keeps the existing read-only discovery and confirmation flow.
          const target = await selectRepository(
            models.languageModel(task.options.model ?? env.AF_AUTHOR_MODEL),
            turn === 1 ? task.prompt : updates[0]!.text,
            discovery(task.requesterId, signal),
            signal,
          ).catch(() => undefined);
          if (
            target &&
            ((!env.AF_GITLAB_DRAFTS_ONLY && !env.AF_DEV_PROCESS_COMMAND_REPOS) ||
              target.scmProvider === "gitlab")
          ) {
            const access = repositories(
              { ...task, tlaId: target.tlaId, repoId: target.id },
              signal,
            );
            const snapshot = await access.open().catch(() => undefined);
            signal.throwIfAborted();
            if (snapshot) {
              const selected = await store.selectConversationRepository(
                task.id,
                worker,
                through,
                target,
                snapshot.revision,
              );
              if (selected) {
                task = { ...task, ...selected };
                state = parseState(selected.state);
              }
            }
          }
        }
        const enabled = !!task.repoId && hasWorkspace;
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
        const workspace = await workspaces.open({ ...task, state }, context, signal);
        const { repo } = workspace;
        const { repository, contextRepositories, drafts, execution } = workspace.tools;
        const { current: draft, editable } = drafts;
        const fix = state.reviewFix?.turn === turn ? state.reviewFix : undefined;
        const start = context.checkpoint?.startedAt ?? startedAt;
        // Preparation is a fixed first turn, never a model request. Leave any
        // concurrently queued steering for the next turn, including after a crash.
        if (turn === 1 && task.options.prepareEnvironment) {
          if (
            env.AF_DEV_PROCESS_COMMAND_REPOS ||
            !task.environment ||
            !execution.enabled ||
            !repository ||
            !repo ||
            draft
          )
            throw Error("Preparation unavailable");
          const { revision } = await repository.open();
          if (revision.sha !== state.baseSha) throw Error("Environment changed");
          await repository.authorize();
          signal.throwIfAborted();
          const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
          const receipt = context.receipts.find(
            (r) => r.turn === turn && r.toolCallId === "prepare-environment",
          );
          if (!receipt) {
            const tool = {
              auto: "",
              node: "",
              python: " && python3 --version",
              dotnet: " && dotnet --version",
              universal: "",
            }[task.environment.profile];
            await record({ kind: "revision", revision, pin: true, slug: repo.slug });
            await record({
              kind: "execute",
              headSha: revision.sha,
              slug: repo.slug,
              request: {
                toolCallId: "prepare-environment",
                revision,
                operation: {
                  cwd: ".",
                  timeoutSeconds: 30,
                  command: "git --version && node --version" + tool,
                },
              },
              checkpoint: {
                startedAt: start,
                usage,
                through: lastMessageSeq,
                citations: [],
                timing: { firstReadMs: null, firstTokenMs: null, firstAnswerMs: null },
              },
            });
          } else {
            const { result } = receipt;
            const text =
              result.failure === "setup"
                ? "Setup failed. " + setupExplanation(result.setupFailure)
                : result.failure || result.exitCode !== 0
                  ? "Preparation failed. Check the command output and the configured toolchain before retrying."
                  : (result.warm ? "Reused a prepared workspace" : "Prepared a fresh workspace") +
                    " at " +
                    revision.sha.slice(0, 8) +
                    ". Tool checks passed. You can continue in this chat.";
            await record({
              kind: "complete",
              through: lastMessageSeq,
              usage,
              revision,
              text,
              messages: [
                { role: "user", content: task.prompt },
                { role: "assistant", content: text },
              ],
            });
          }
          return;
        }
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
        const target = task.options.environmentThreads?.find((thread) => thread.taskId === task.id);
        if (
          task.options.setupEnvironment &&
          (!repo || !repository || state.intent !== "ask" || draft)
        )
          throw Error("Setup requires read-only source access");
        if (state.publicationRevision && !env.AF_CONVERSATION_PUBLICATION)
          throw Error("Publication unavailable");
        const canConnect = analyst && !task.options.setupEnvironment && !fix;
        const research =
          canConnect && task.analystConnected ? analyst(task.id, task.requesterId) : undefined;
        const access = useJira ? await jiraSession(jiraConnection, task.requesterId) : null;
        const previous = context.checkpoint?.jiraProposals;
        if (previous && previous.connectionId !== access?.connectionId)
          throw Error("Jira connection changed.");
        const proposals: JiraProposals | undefined =
          (access && {
            connectionId: access.connectionId,
            site: access.site,
            writes: previous?.writes ?? [],
          }) ||
          undefined;
        const jira: JiraPlugin | "disconnected" | undefined =
          access && proposals
            ? {
                client: access.client,
                demo: access.site === "demo",
                async propose(write) {
                  if (!proposals.writes.some((p) => JSON.stringify(p) === JSON.stringify(write)))
                    proposals.writes.push(write);
                },
              }
            : useJira
              ? "disconnected"
              : undefined;
        const response = await runConversation({
          ...(jira && { jira }),
          publicationRevision: state.publicationRevision,
          analyst: research?.ask ?? (canConnect ? "disconnected" : undefined),
          ...(research &&
            repo && {
              analystRepository:
                repo.scmProvider === "gitlab" &&
                gitlabProjectPathSchema.safeParse(repo.slug).success
                  ? repo.slug
                  : repo.tlaKey + "/" + repo.name,
            }),
          ...(discovery &&
            (!task.repoId || (repo && repository)) && {
              discovery: discovery(task.requesterId, signal),
              primaryRepositoryName: repo ? repo.tlaKey + "/" + repo.name : undefined,
              canSelectTarget:
                !task.repoId &&
                hasWorkspace &&
                !!env.AF_CONVERSATION_EDITS &&
                updates.length <= (turn === 1 ? 0 : 1),
            }),
          environmentInstructions: task.environment?.instructions,
          ...(task.options.setupEnvironment &&
            repo && {
              setupEnvironment: repo.tlaKey + "/" + repo.name,
            }),
          ...(target && { workingTarget: target.tla + "/" + target.repo }),
          reviewEvidence: await evidence(),
          async takeSteering() {
            const messages = await store.listMessages(task.id, through);
            // A running turn cannot gain tools. Leave a new mention unread so
            // writeConversation picks it up in a fresh turn with the right grant.
            if (
              !useJira &&
              !task.options.setupEnvironment &&
              messages.some((m) => mentionsJira(m.text))
            )
              return;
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
          ...workspace.tools,
          startedAt: start,
          queueMs: task.queueMs,
          onRevision: (revision) =>
            record({
              kind: "revision",
              revision,
              pin: enabled || !!task.options.setupEnvironment || !!contextRepositories?.length,
              slug: repo?.slug,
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
        await research?.checkAccess();
        if (
          access &&
          (await jiraConnection?.access(task.requesterId))?.connectionId !== access.connectionId
        )
          throw Error("Jira connection changed.");
        if (response.pending) {
          const { revision } = response.pending;
          if (!repo) throw new Error("Repository unavailable");
          const headSha = await workspace.executionHead(response.pending);
          if (!headSha || (response.pending.edit && headSha !== revision.sha)) {
            await record({
              kind: "draft",
              phase: "conflict",
              headSha,
              revision: draft?.id ?? null,
            });
            const text =
              "The remote branch changed or is unavailable. This chat remains pinned to " +
              revision.sha.slice(0, 8) +
              (headSha ? " and the branch is now at " + headSha.slice(0, 8) : "") +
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
          await record({
            kind: "execute",
            request: response.pending,
            headSha,
            slug: repo.slug,
            checkpoint: {
              ...(proposals && { jiraProposals: proposals }),
              ...(env.AF_DEV_PROCESS_COMMAND_REPOS &&
                !response.pending.edit && { devProcessCommand: true as const }),
              proposal: response.pending.proposal,
              steps: response.steps,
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
        if (workspace.attempt && draft) {
          if (
            !editable ||
            !repository ||
            !response.revision ||
            context.receipts.some((r) => r.turn === turn && r.edit && r.result.failure)
          )
            throw new Error("Incomplete edit");
          const headSha = await workspace.draftHead(response.revision);
          if (headSha !== response.revision.sha) {
            await record({
              kind: "draft",
              phase: "conflict",
              headSha,
              revision: draft.id,
            });
            throw new Error("Branch changed");
          }
          await record({
            kind: "draft",
            phase: "saving",
            headSha,
            revision: draft.id,
          });
          answer = { ...response, saveDraft: draft.id };
        } else answer = response;
        if (proposals?.writes.length) answer = { ...answer, jiraProposals: proposals };
      } catch (error) {
        // Only fixed codes are safe to log. Provider errors may contain prompts and credentials.
        if (!signal.aborted)
          warn({
            taskId: task.id,
            reason: error instanceof AgentError ? (error.diagnostic ?? error.reason) : "unknown",
          });
      }
      try {
        await store.writeConversation(
          task.id,
          worker,
          stop.signal.aborted
            ? { kind: "shutdown" }
            : answer && !signal.aborted
              ? { kind: "complete", through, ...answer }
              : { kind: "failed", through },
        );
      } catch (error) {
        // A refused preview rolls back completion. End this turn on its original
        // lease instead of leaving it running until a worker retry.
        if (!state.publicationRevision || !(error instanceof StoreError)) throw error;
        await store.writeConversation(task.id, worker, { kind: "failed", through });
      }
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
    await Promise.all(active);
  };
}
