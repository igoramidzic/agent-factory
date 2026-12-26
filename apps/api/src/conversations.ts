import { jiraSession, type JiraPlugin as JiraConnections } from "./plugins";
import type { ConversationAnalyst } from "./analyst";
import type { Reviews } from "./reviews";
import { randomUUID } from "node:crypto";
import {
  AgentError,
  RepositoryError,
  mentionsJira,
  skillCommand,
  builtInSkill,
  type JiraProposals,
  type ChatRequest,
  type RequestReplies,
  type RequestWork,
  type JiraPlugin,
  StoreError,
  repositoryRevisionSchema,
  requestName,
  readErrors,
  setupExplanation,
  parseState,
  managedWorkspaces,
  chatCapabilities,
  turnMemories,
  runConversation,
  selectRepository,
  agentMessageText,
  changesSince,
  subagentStatus,
  type SubagentInfo,
  type Env,
  type ExecutionCheckpoint,
  type RefusedPush,
  gitlabProjectPathSchema,
  type ModelRegistry,
  type DiscoverRepositories,
  type DiscoveryRepository,
  type ModelUsage,
  type Repo,
  type Task,
  type WebFetch,
} from "@af/core";
import type { PgStore, ReviewRow } from "@af/db";
import { openChat, type Opening } from "./chat-opening";
import type { ConversationRepositories } from "./repositories";
import { chatProposals } from "./proposals";
import type { RequestHosts } from "./request-hosts";

const LEASE_MS = 30_000;
/** How soon to look again for a turn whose chat was being written when it was claimed. */
const RETRY_MS = 50;
/** How long a turn waits for the comments and checks it is about. It can go on without them. */
const REQUEST_MS = 15_000;
/** Longest stretch of model work between two commands. */
const TURN_MS = 600_000;

/** Fixed codes only. Provider errors may contain prompts and credentials. */
function failureOf(error: unknown): { reason: string; finishReason?: string } {
  if (error instanceof AgentError)
    return {
      reason: error.diagnostic ?? error.reason,
      ...(error.finishReason && { finishReason: error.finishReason }),
    };
  if (error instanceof StoreError) return { reason: "store_" + error.code };
  if (error instanceof RepositoryError) return { reason: "repository_" + error.code };
  return { reason: "unknown" };
}

type Settings = Pick<
  Env,
  | "AF_CONVERSATION_MAX"
  | "AF_AUTHOR_MODEL"
  | "AF_MODEL_EFFORT"
  | "AF_CONTEXT_BUDGET"
  | "AF_WORKER_MAX_ATTEMPTS"
> &
  // Absent: chats here start no sub-agents. Reports of existing ones are still delivered.
  Partial<Pick<Env, "AF_CHAT_SUBAGENTS" | "AF_AVAILABLE_MODELS">> &
  Parameters<typeof chatCapabilities>[0];

const agentInfo = (agent: Task): SubagentInfo[] =>
  agent.agent
    ? [
        {
          taskId: agent.id,
          name: agent.agent.name,
          ordinal: agent.agent.ordinal,
          ...(agent.options.model && { model: agent.options.model }),
          ...(agent.options.effort && { effort: agent.options.effort }),
          status: subagentStatus(agent.status),
        },
      ]
    : [];

/** PostgreSQL owns the queue. Notifications only shorten the wait between scans. */
export async function startConversations(
  store: PgStore,
  models: ModelRegistry,
  env: Settings,
  warn: (failure?: {
    taskId: string;
    reason: string;
    /** The provider's own finish reason for the step that ended the turn. */
    finishReason?: string;
  }) => void,
  repositories?: ConversationRepositories,
  reviews?: Reviews,
  discovery?: DiscoverRepositories,
  analyst?: ConversationAnalyst,
  jiraConnection?: Pick<JiraConnections, "access">,
  web?: WebFetch,
  hosts?: Pick<RequestHosts, "open">,
) {
  const stop = new AbortController();
  const active = new Set<Promise<void>>();
  const limit = env.AF_CONVERSATION_MAX;
  const chat = chatCapabilities(env);
  const workspaces = managedWorkspaces({
    repositories,
    workingDraft: (task) => store.workingDraft(task),
    shell: chat.shell,
    publishes: (provider) => chat.publishes.includes(provider),
  });
  const memories = turnMemories();
  const openProposals = chatProposals({ store, jira: jiraConnection, hosts });
  const agentLimit = env.AF_CHAT_SUBAGENTS ?? 0;
  let scanning: Promise<void> | undefined;
  let requested = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  /**
   * The request a chat was started for, read again so the agent sees it as it is now. Access
   * can be gone and the host can be down: the chat goes on, and the agent says what is missing.
   * `seen` is what this turn has read of it already.
   */
  async function openRequest(
    user: string,
    work: RequestWork,
    drafted: RequestReplies | undefined,
    pushed: () => Promise<boolean>,
    signal: AbortSignal,
    seen: Opening["seen"],
  ): Promise<{ request: ChatRequest; replies?: RequestReplies }> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
    const host = seen?.host ?? (await hosts?.open(user, work.repoId).catch(() => null));
    const activity =
      seen?.activity ?? (await host?.read(work.number, limit).catch(() => null)) ?? null;
    signal.throwIfAborted();
    if (!host || !activity)
      return { request: { work, activity: null }, ...(drafted && { replies: drafted }) };
    const logs = work.signals.some((entry) => entry.startsWith("checks:"))
      ? await host.logs(activity, limit).catch(() => [])
      : [];
    signal.throwIfAborted();
    const replies: RequestReplies = drafted ?? {
      provider: host.provider,
      site: host.site,
      writes: [],
    };
    return {
      replies,
      request: {
        work,
        activity,
        logs,
        pushed: await pushed(),
        async propose({ thread, to, body }) {
          const same = (entry: RequestReplies["writes"][number]) =>
            entry.thread === thread && entry.to.url === to.url;
          replies.writes = [
            ...replies.writes.filter((entry) => !same(entry)),
            { action: "reply", repoId: work.repoId, number: work.number, thread, to, body },
          ];
        },
      },
    };
  }

  async function execute(
    task: Task & { privateReview?: ReviewRow | undefined; analystConnected?: boolean },
    worker: string,
    earlier?: {
      startedAt: number;
      usage?: ModelUsage;
      /** Where the turn stood when its work moved to another repository, or could not be pushed. */
      checkpoint?: ExecutionCheckpoint;
      push?: RefusedPush;
    },
  ): Promise<void> {
    const startedAt = earlier?.startedAt ?? Date.now();
    const cancel = new AbortController();
    const deadline = AbortSignal.timeout(TURN_MS);
    const signal = AbortSignal.any([stop.signal, cancel.signal, deadline]);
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
      const [history, allUpdates, team, stored, project, memory] = await Promise.all([
        store.loadTranscript(task.id, "author"),
        store.listMessages(task.id, lastMessageSeq),
        !task.options.model && task.tlaId ? store.getTla(task.tlaId) : null,
        store.executionContext(task.id, turn),
        // They can hold rules for the work, so unlike memories a turn never goes on without.
        task.projectId ? store.project(task.requesterId, task.projectId) : null,
        // Loaded beside the rest, so knowing them costs a turn no time. A turn can do without.
        store.memories.read(task.requesterId).catch(() => undefined),
      ]);
      const context = earlier?.checkpoint ? { ...stored, checkpoint: earlier.checkpoint } : stored;
      // Chats from before there were projects hold the notes they were launched with. They
      // keep them once their project is gone.
      const projectInstructions = project ? project.instructions : task.environment?.instructions;
      const updates = allUpdates.filter(
        (m) => !context.checkpoint || m.seq <= context.checkpoint.through,
      );
      let through = updates.at(-1)?.seq ?? lastMessageSeq;
      // Like project instructions they can hold rules, so a failed read fails the turn.
      const named = await store.skills.inChat(task.id, through);
      const skill = typeof named === "string" ? builtInSkill(named) : named;
      const writing =
        named === "create-skill"
          ? {
              skills: await store.skills.list(task.requesterId),
              draft: await store.skillDrafts.latest(task.id),
            }
          : undefined;
      // A sub-agent may also use the one its chat works by, which its brief can name.
      const given = task.agent
        ? await store.skills.inChat(task.agent.parentId, Number.MAX_SAFE_INTEGER)
        : null;
      const offered = (await store.skills.list(task.requesterId)).filter(
        ({ id, automatic, name }) =>
          name !== skill?.name &&
          (automatic || (given && typeof given !== "string" && given.id === id)),
      );
      // A turn that starts again after a command goes on with the skills it had.
      const used = await store.skills.usedIn(task.id, turn);
      // Another agent's text is labelled for the model and never read as the requester's:
      // only their own words can ask for an edit, a publication, Jira or a repository.
      const said = (m: (typeof updates)[number]) =>
        m.from
          ? agentMessageText({ text: m.text, from: m.from, report: m.report, note: m.note })
          : m.text;
      const brief = !history && task.agent;
      const delegated = !!brief || updates.some((m) => m.from);
      const own = [
        ...(history || task.agent ? [] : [task.prompt]),
        ...updates.filter((m) => !m.from).map((m) => m.text),
      ];
      const invoked = !!skill && own.some((text) => skillCommand(text) === skill.name);
      if (invoked && named && typeof named !== "string")
        await store.skills.use(task.id, turn, named.id, { automatic: false });
      let answer;
      let failure: ReturnType<typeof failureOf> | undefined;
      const handoff: {
        task?: typeof task;
        usage?: ModelUsage;
        checkpoint?: ExecutionCheckpoint;
        push?: RefusedPush;
      } = {};
      try {
        const prompt = [
          // Without a history, the first request was never answered, whatever the turn.
          ...(history
            ? []
            : [
                brief
                  ? agentMessageText({
                      text: task.prompt,
                      from: { kind: "parent", taskId: brief.parentId },
                    })
                  : task.prompt,
              ]),
          ...updates.map(said),
        ].join("\n\n");
        // A chat woken only by its sub-agents still answers its requester's last message.
        const requesterText = !delegated
          ? undefined
          : own.length
            ? own.join("\n\n")
            : task.agent
              ? null
              : await store.lastRequesterMessage(task.id);
        async function record(update: Parameters<PgStore["writeConversation"]>[2]) {
          if (!(await store.writeConversation(task.id, worker, update))) {
            cancel.abort();
            signal.throwIfAborted();
          }
        }
        /** Reads the code host for a chat that is new. It is on screen already, and says so. */
        async function open(): Promise<Opening> {
          const about = state.request && {
            ...{ tool: "open_request" as const, toolCallId: "open-request" },
            summary: requestName(state.request),
          };
          const started = Date.now();
          const finish = async (error?: string) => {
            if (about)
              await record({
                kind: "activity",
                activity: {
                  ...about,
                  ...{ phase: "finished", durationMs: Date.now() - started, isError: !!error },
                  ...(error && { error }),
                },
              });
          };
          if (about) await record({ kind: "activity", activity: { ...about, phase: "started" } });
          try {
            const opened = await openChat({ store, repositories, hosts }, task, state, signal);
            if (opened.chat) {
              const saved = await store.openConversation(task.id, worker, opened.chat);
              signal.throwIfAborted();
              if (!saved) throw new RepositoryError("unavailable");
              task = { ...task, ...saved };
              state = parseState(saved.state);
            }
            await finish();
            return opened;
          } catch (error) {
            signal.throwIfAborted();
            // Any other error can hold private addresses and tokens.
            const known = error instanceof RepositoryError ? error.message : undefined;
            await finish(known ?? readErrors.unavailable);
            // Access that changed since the chat was started.
            throw error instanceof StoreError ? new RepositoryError("unavailable") : error;
          }
        }
        async function attach(target: Repo | undefined) {
          if (!target || !repositories) return;
          const access = repositories({ ...task, tlaId: target.tlaId, repoId: target.id }, signal);
          const snapshot = await access.open().catch(() => undefined);
          signal.throwIfAborted();
          if (!snapshot) return;
          const selected = await store.selectConversationRepository(
            task.id,
            worker,
            through,
            target,
            snapshot.revision,
          );
          return selected && { ...task, ...selected };
        }
        let seen: Opening["seen"];
        if (state.opening) {
          const opened = await open();
          seen = opened.seen;
          // A message sent since asks for something else, which an open request still allows.
          if (opened.settled && (!opened.chat || !updates.length)) {
            await record({
              kind: "complete",
              through,
              text: opened.settled,
              usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
              messages: [
                ...(Array.isArray(history) ? (history as unknown[]) : []),
                { role: "user", content: prompt },
                { role: "assistant", content: opened.settled },
              ],
            });
            return;
          }
        }
        // Check only current user messages. History, quoted file contents and generated
        // follow-up suggestions must never silently keep a personal plugin active.
        const useJira =
          !task.options.setupEnvironment &&
          !state.publicationRevision &&
          state.reviewFix?.turn !== turn &&
          ((turn === 1 && !task.agent && mentionsJira(task.prompt)) ||
            updates.some((m) => !m.from && mentionsJira(m.text)) ||
            // They wrote the skill too, so naming it asks for the plugin it works with.
            (invoked && mentionsJira(skill.instructions)));
        if (
          !useJira &&
          !delegated &&
          state.autoSelect &&
          !task.repoId &&
          discovery &&
          repositories &&
          (turn === 1 ? updates.length === 0 : updates.length === 1 && !updates[0]?.steer)
        ) {
          // Only a current, direct message may choose a target. A failed lookup
          // leaves the choice to read-only discovery in the main conversation.
          const target = await selectRepository(
            models.languageModel(task.options.model ?? env.AF_AUTHOR_MODEL),
            turn === 1 ? task.prompt : updates[0]!.text,
            discovery(task.requesterId, signal),
            signal,
          ).catch(() => undefined);
          const selected = await attach(target);
          if (selected) {
            task = selected;
            state = parseState(selected.state);
          }
        }
        // The button asks for a push like a message does. Only a first push that nobody asked
        // to open a request for is prepared as a preview, in a turn of its own.
        const granted = !!state.publicationRevision && !(await store.needsPreview(task.id));
        if (granted) state = { ...state, publicationRevision: undefined };
        const enabled = !!task.repoId;
        // An older read-only chat's next turn has already cleared the task pin.
        // Recover the last cited revision from the transcript before resolving any branch.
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
          if (!task.environment || !execution.enabled || !repository || !repo || draft)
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
              rust: " && cargo --version",
              go: " && go version",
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
        if (state.publicationRevision && !drafts.publishable)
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
        // Setup, a review fix and publication are about something else.
        const about =
          state.request && !task.options.setupEnvironment && !state.publicationRevision && !fix
            ? await openRequest(
                task.requesterId,
                state.request,
                context.checkpoint?.requestReplies,
                async () =>
                  !(task.repoId === state.request?.repoId && draft?.files.length) &&
                  store.pushedTo(task.id, state.request!.repoId),
                signal,
                seen,
              )
            : undefined;
        const replies = about?.replies;
        const directory = discovery?.(task.requesterId, signal);
        const canSelectTarget =
          !task.repoId && !delegated && updates.length <= (turn === 1 ? 0 : 1);
        // Sub-agents belong to an ordinary turn of a chat that is not one itself.
        const ordinary = !task.options.setupEnvironment && !state.publicationRevision && !fix;
        const children =
          ordinary && !task.agent && agentLimit > 0
            ? (await store.listAgents(task.id)).flatMap(agentInfo)
            : undefined;
        const sentMessages =
          ordinary && (task.agent || children?.length) ? await store.sentMessages(task.id) : [];
        // A sub-agent, or a chat for one repository of a request, stays where it was started.
        const working =
          ordinary && !task.agent && !target && repo && contextRepositories?.length
            ? {
                name: repo.tlaKey + "/" + repo.name,
                async moveTo(name: string) {
                  const source = task.options.contextRepos?.find(
                    (entry) => entry.tla + "/" + entry.repo === name,
                  );
                  if (!source) return "unavailable" as const;
                  let saveDraft;
                  if (workspace.attempt && draft) {
                    // As at the end of a turn, edits are saved only on an unmoved branch.
                    const revision = { ...(await repository!.open()).revision };
                    if ((await workspace.draftHead(revision)) !== revision.sha)
                      return "unavailable" as const;
                    saveDraft = draft.id;
                  }
                  const moved = await store.moveConversation(task.id, worker, source.id, saveDraft);
                  signal.throwIfAborted();
                  if (moved === "limit") return moved;
                  if (!moved) return "unavailable" as const;
                  handoff.task = { ...task, ...moved };
                  return "moved" as const;
                },
              }
            : undefined;
        // Only the requester's own chat proposes something, and only it can go through with it.
        const proposed =
          ordinary && !task.agent && state.intent !== "plan"
            ? await openProposals(
                {
                  ...{ taskId: task.id, userId: task.requesterId, worker, turn },
                  through: () => through,
                },
                () => {
                  cancel.abort();
                  signal.throwIfAborted();
                  throw new Error("The chat is no longer this worker's");
                },
              )
            : undefined;
        const response = await runConversation({
          ...(working && { working }),
          ...(proposed && { proposals: proposed }),
          // A sub-agent reports in words. What the requester keeps is written by their own chat.
          ...(ordinary &&
            !task.agent && {
              documents: {
                list: await store.documents.list(task.id),
                async save(input) {
                  const result = await store.saveDocument(task.id, worker, input);
                  if (!("refused" in result) || result.refused !== "lease") return result;
                  cancel.abort();
                  signal.throwIfAborted();
                  return { refused: "changed" };
                },
                read: (name, version) => store.documents.read(task.id, { name }, version),
              },
            }),
          ...(ordinary && {
            checklist: {
              ...(state.checklist?.turn === turn
                ? { current: state.checklist }
                : state.checklist?.turn === turn - 1 && { left: state.checklist }),
              save: (checklist) => record({ kind: "checklist", checklist }),
            },
          }),
          ...(memory && {
            memories: memory.enabled
              ? {
                  list: memory.memories,
                  // A sub-agent knows the requester, but only their own chat hears from them.
                  ...(ordinary &&
                    !task.agent && {
                      async change(changes) {
                        const result = await store.learnMemories(task.id, worker, changes);
                        if (!("refused" in result)) return result;
                        if (result.refused !== "lease") return { refused: result.refused };
                        cancel.abort();
                        signal.throwIfAborted();
                        return { refused: "unknown" };
                      },
                    }),
                }
              : ("off" as const),
          }),
          ...(sentMessages.length && { sentMessages }),
          ...(children && {
            subagents: {
              agents: children,
              max: agentLimit,
              models: env.AF_AVAILABLE_MODELS ?? [],
              async start(request) {
                const started = await store.spawnAgent(task.id, worker, {
                  ...request,
                  maxActive: agentLimit,
                });
                if ("agent" in started) return { started: agentInfo(started.agent)[0]! };
                if (started.refused === "exists")
                  return { refused: "exists", existing: agentInfo(started.existing)[0]! };
                if (started.refused === "lease") {
                  cancel.abort();
                  signal.throwIfAborted();
                }
                return {
                  refused:
                    started.refused === "active" || started.refused === "total"
                      ? started.refused
                      : "unavailable",
                };
              },
              async message(name, text) {
                const sent = await store.messageAgent(task.id, worker, name, text);
                if ("agent" in sent)
                  return { sent: agentInfo(sent.agent)[0]!, started: sent.started };
                if (sent.refused === "lease") {
                  cancel.abort();
                  signal.throwIfAborted();
                  return { refused: "unknown" };
                }
                return { refused: sent.refused };
              },
              async changes(name) {
                const agent = (await store.listAgents(task.id)).find(
                  (entry) => entry.agent?.name.toLowerCase() === name.toLowerCase(),
                );
                if (!agent) return { refused: "unknown" };
                if (["waiting", "working"].includes(subagentStatus(agent.status)))
                  return { refused: "working" };
                const saved = parseState(agent.state);
                if (agent.repoId !== task.repoId || saved.baseSha !== state.baseSha)
                  return { refused: "revision" };
                const { draft, start, attempt } = await store.workingDraft(agent);
                // Its last turn broke off in the middle of an edit.
                if (attempt) return { refused: "unfinished" };
                return {
                  files: changesSince(start?.files, draft?.files ?? []),
                  granted: !!agent.options.delegation?.edits,
                };
              },
            },
          }),
          ...(task.agent &&
            ordinary && {
              parentAgent: {
                send: (text, question) => store.messageParent(task.id, worker, text, question),
              },
              // The requester asked for changes when this sub-agent was started.
              editGranted: delegated && !!task.options.delegation?.edits,
            }),
          ...(requesterText !== undefined && { requesterText }),
          // Read when the work is ready to publish, so it includes messages sent meanwhile.
          standingMessages: () => store.standingMessages(task.id, through),
          ...(jira && { jira }),
          ...(about && { request: about.request }),
          ...(web && { web }),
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
          ...(directory &&
            (!task.repoId || (repo && repository)) && {
              discovery: directory,
              primaryRepositoryName: repo ? repo.tlaKey + "/" + repo.name : undefined,
              canSelectTarget,
              // The requester asked for a change, so a writable match needs no confirmation.
              // On any failure the reply still offers the repository.
              ...(canSelectTarget &&
                state.autoSelect &&
                !useJira && {
                  async selectTarget(entry: DiscoveryRepository) {
                    const selected = await Promise.resolve(directory.select?.(entry))
                      .then(attach)
                      .catch(() => undefined);
                    signal.throwIfAborted();
                    handoff.task = selected;
                    return !!selected;
                  },
                }),
            }),
          projectInstructions,
          ...(skill &&
            !fix && {
              skill: { ...skill, invoked },
            }),
          ...(ordinary && {
            offeredSkills: {
              skills: offered,
              used: used.filter(({ name }) => name !== skill?.name),
              use: (id) => store.skills.use(task.id, turn, id, { automatic: true }),
            },
          }),
          ...(writing &&
            ordinary && {
              skillWriter: {
                ...writing,
                read: (id) =>
                  store.skills.read(task.requesterId, id).catch((error: unknown) => {
                    if (error instanceof StoreError) return null;
                    throw error;
                  }),
                async propose(skill, changes) {
                  const result = await store.proposeSkill(task.id, worker, turn, skill, changes);
                  if ("draft" in result) return result;
                  if (result.refused !== "lease") return { refused: result.refused };
                  cancel.abort();
                  signal.throwIfAborted();
                  return { refused: "decided" };
                },
              },
            }),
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
              messages.some((m) => !m.from && mentionsJira(m.text))
            )
              return;
            // Nor can it take up another skill.
            const named = messages.flatMap((m) => (m.from ? [] : (skillCommand(m.text) ?? [])));
            if (!task.options.setupEnvironment && (await store.skills.has(task.requesterId, named)))
              return;
            const last = messages.at(-1);
            if (!last) return;
            through = last.seq;
            return messages.map(said).join("\n\n");
          },
          intent: state.intent,
          implementationPlan: state.implementationPlan,
          approvedPlanId: state.approvedPlanId,
          attachment: state.attachment,
          onContext: (context) => record({ kind: "context", context }),
          ...workspace.tools,
          execution: {
            ...execution,
            ...(earlier?.push && { push: earlier.push }),
            memory: memories.of(task.id, turn),
          },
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
          onNote: (text) => record({ kind: "note", text }),
          pushes: granted ? "granted" : chat.autoPublish ? "asked" : undefined,
        });
        if (earlier?.usage) {
          const { usage } = response;
          usage.inputTokens += earlier.usage.inputTokens;
          usage.outputTokens += earlier.usage.outputTokens;
          usage.cachedInputTokens += earlier.usage.cachedInputTokens;
        }
        handoff.usage = response.usage;
        // Recheck private selections after inference, before handing off a
        // command or promoting a draft. Interrupted edits retain normal recovery.
        if (fix) await evidence();
        await research?.checkAccess();
        if (
          access &&
          (await jiraConnection?.access(task.requesterId))?.connectionId !== access.connectionId
        )
          throw Error("Jira connection changed.");
        if (response.moved) {
          const checkpoint: ExecutionCheckpoint = {
            ...(proposals && { jiraProposals: proposals }),
            ...(replies && { requestReplies: replies }),
            ...response.moved,
            through,
            startedAt: start,
            usage: response.usage,
            timing: response.timing,
            citations: response.citations,
          };
          if (response.publishing) {
            const { offer, toolCallId } = response.publishing;
            const edited = workspace.attempt && draft && response.revision;
            const started =
              edited && (await workspace.draftHead(edited)) !== edited.sha
                ? { refused: "The branch changed on the remote since this chat started from it." }
                : await store.publishWork(task.id, worker, {
                    ...{ offer, toolCallId, checkpoint },
                    saveDraft: edited ? draft.id : undefined,
                  });
            // The turn waits for its push without a worker, and goes on from here after it.
            if (started === "started") return;
            if (started === "lease") {
              cancel.abort();
              signal.throwIfAborted();
            }
            // Some messages need a turn of their own, so this one never gets to read them.
            const unread = started === "newer" && earlier?.push?.refused === "newer";
            handoff.push = {
              toolCallId,
              refused: unread
                ? { reason: "The requester wrote something more, which you answer next." }
                : typeof started === "string"
                  ? "newer"
                  : { reason: started.refused },
            };
            handoff.task ??= { ...task, state };
          }
          handoff.checkpoint = checkpoint;
        } else if (response.pending) {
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
              ...(replies && { requestReplies: replies }),
              proposal: response.pending.proposal,
              steps: response.steps,
              editAllowed: response.editAllowed ?? context.checkpoint?.editAllowed,
              steered: response.steered,
              through,
              startedAt: start,
              usage: response.usage,
              timing: response.timing,
              citations: response.citations,
            },
          });
          return;
        } else if (workspace.attempt && draft) {
          if (
            !editable ||
            !repository ||
            !response.revision ||
            context.receipts.some((r) => r.turn === turn && r.edit && r.result.failure)
          )
            throw new AgentError("no_result", "Incomplete edit", "incomplete_edit");
          const headSha = await workspace.draftHead(response.revision);
          if (headSha !== response.revision.sha) {
            await record({
              kind: "draft",
              phase: "conflict",
              headSha,
              revision: draft.id,
            });
            throw new AgentError("no_result", "Branch changed", "branch_changed");
          }
          await record({
            kind: "draft",
            phase: "saving",
            headSha,
            revision: draft.id,
          });
          answer = { ...response, saveDraft: draft.id };
        } else answer = response;
        if (answer && proposals?.writes.length) answer = { ...answer, jiraProposals: proposals };
        if (answer && replies?.writes.length) answer = { ...answer, requestReplies: replies };
      } catch (error) {
        const timedOut = deadline.aborted && !stop.signal.aborted && !cancel.signal.aborted;
        if (timedOut || !signal.aborted) {
          failure = timedOut ? { reason: "timeout" } : failureOf(error);
          warn({ taskId: task.id, ...failure });
        }
      }
      // The turn works in another repository now. Restart it there on the same lease, with no new message.
      if (handoff.task && handoff.checkpoint && !signal.aborted)
        return await execute(handoff.task, worker, {
          ...{ startedAt, checkpoint: handoff.checkpoint },
          ...(handoff.push && { push: handoff.push }),
        });
      if (handoff.task && !task.repoId && !signal.aborted)
        return await execute(handoff.task, worker, {
          startedAt,
          usage: handoff.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
        });
      // The turn is over, or starts again from its receipts.
      memories.forget(task.id);
      try {
        await store.writeConversation(
          task.id,
          worker,
          stop.signal.aborted
            ? { kind: "shutdown" }
            : answer && !signal.aborted
              ? { kind: "complete", through, ...answer }
              : { kind: "failed", through, ...(failure && { reason: failure.reason }) },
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
