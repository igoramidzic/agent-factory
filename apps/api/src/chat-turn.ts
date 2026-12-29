import { setTimeout } from "node:timers/promises";
import {
  AgentError,
  agentMessageText,
  chatCapabilities,
  failureCode,
  gitlabProjectPathSchema,
  managedWorkspaces,
  mentionsJira,
  parseState,
  plansOnly,
  repositoryRevisionSchema,
  runConversation,
  selectRepository,
  skillCommand,
  StoreError,
  traced,
  turnMemories,
  wordsOrFiles,
  type DiscoverRepositories,
  type DiscoveryRepository,
  type Env,
  type ExecutionCheckpoint,
  type LanguageModel,
  type ModelRegistry,
  type Repo,
  type RepositoryRevision,
  type Task,
  type UserMessage,
  type WebFetch,
} from "@af/core";
import { z } from "zod";
import type { PgStore } from "@af/db";
import type { ConversationAnalyst } from "./analyst";
import { holdChat, type ChatLease } from "./chat-lease";
import { openChat, type Opening } from "./chat-opening";
import { settle, type Answer, type Chat, type Outcome, type Work } from "./chat-outcome";
import { chatRequest } from "./chat-request";
import { startTurn, turnSpan } from "./chat-trace";
import type { ConversationCodebaseIndex } from "./codebase-index";
import {
  changeMemories,
  chatChecklist,
  chatDocuments,
  chatJira,
  chatSkills,
  chatSkillWriter,
  chatSubagents,
} from "./chat-tools";
import type { GitLabConnect } from "./gitlab";
import type { ChatGitLab } from "./gitlab-requests";
import type { JiraPlugin } from "./plugins";
import { chatProposals } from "./proposals";
import type { ConversationRepositories } from "./repositories";
import type { RequestHosts } from "./request-hosts";
import type { Reviews } from "./reviews";

/** Longest stretch of model work between two commands. */
const TURN_MS = 600_000;
/** How long GitLab has to say whether a repository can be changed by now. */
const RECHECK_MS = 5000;

export interface TurnFailure {
  taskId: string;
  reason: string;
  /** The provider's own finish reason for the step that ended the turn. */
  finishReason?: string;
}

const seconds = (ms: number | null | undefined) => (typeof ms === "number" ? ms / 1000 : undefined);

function failureOf(error: unknown): Omit<TurnFailure, "taskId"> {
  return {
    reason: failureCode(error),
    ...(error instanceof AgentError && error.finishReason && { finishReason: error.finishReason }),
  };
}

export type TurnSettings = Pick<Env, "AF_AUTHOR_MODEL" | "AF_MODEL_EFFORT" | "AF_CONTEXT_BUDGET"> &
  // Absent: chats here start no sub-agents. Reports of existing ones are still delivered.
  Partial<Pick<Env, "AF_CHAT_SUBAGENTS" | "AF_AVAILABLE_MODELS">> &
  Parameters<typeof chatCapabilities>[0];

/** What a deployment connects to its chats. They do without the ones it leaves out. */
export interface ChatServices {
  repositories?: ConversationRepositories | undefined;
  discovery?: DiscoverRepositories | undefined;
  codebaseIndex?: ConversationCodebaseIndex | undefined;
  hosts?: Pick<RequestHosts, "open"> | undefined;
  /** Where repositories are saved with the push access of the person who added them. */
  projects?: Pick<GitLabConnect, "recheck"> | undefined;
  reviews?: Reviews | undefined;
  analyst?: ConversationAnalyst | undefined;
  /** GitLab with an account of each person's own. */
  gitlab?: ChatGitLab | undefined;
  jira?: Pick<JiraPlugin, "access" | "status"> | undefined;
  web?: WebFetch | undefined;
}

const NEEDS_GITLAB =
  "I can’t open this chat’s repositories because your GitLab account isn’t connected. Connect it and I’ll go on with your request.";

/** Another agent's text is labelled for the model, and never read as the requester's. */
const said = (m: UserMessage) =>
  m.from
    ? agentMessageText({ text: m.text, from: m.from, report: m.report, note: m.note })
    : wordsOrFiles(m.text);

function wordsOf(task: Task, history: unknown, updates: UserMessage[]) {
  const brief = !history && task.agent;
  const first = brief
    ? agentMessageText({ text: task.prompt, from: { kind: "parent", taskId: brief.parentId } })
    : wordsOrFiles(task.prompt);
  return {
    // Without a history, the first request was never answered, whatever the turn.
    prompt: [...(history ? [] : [first]), ...updates.map(said)].join("\n\n"),
    /** Only these can ask for an edit, a publication or a repository. */
    own: [
      ...(history || task.agent ? [] : [task.prompt]),
      ...updates.filter((m) => !m.from).map((m) => m.text),
    ],
    delegated: !!brief || updates.some((m) => m.from),
  };
}

/** The chat with the model and thinking that these messages of its requester chose last. */
function chosenIn<T extends Task>(task: T, messages: UserMessage[]): T {
  const model = messages.findLast((m) => m.model)?.model;
  const effort = messages.findLast((m) => m.effort)?.effort;
  if (!model && !effort) return task;
  return {
    ...task,
    options: { ...task.options, ...(model && { model }), ...(effort && { effort }) },
  };
}

/** The transcript once the turn has ended with words of the service's own. */
const answeredWith = (history: unknown, prompt: string, text: string) => [
  ...(Array.isArray(history) ? (history as unknown[]) : []),
  { role: "user", content: prompt },
  { role: "assistant", content: text },
];

/** An older read-only chat's next turn has already cleared its pin. The transcript still cites it. */
function lastRevision(history: unknown): RepositoryRevision | undefined {
  const last: unknown = Array.isArray(history) ? history.at(-1) : undefined;
  return z.object({ revision: repositoryRevisionSchema }).safeParse(last).data?.revision;
}

/** Runs the turns of claimed chats. */
export function chatTurns({
  store,
  models,
  env,
  warn,
  stop,
  ...services
}: {
  store: PgStore;
  models: ModelRegistry;
  env: TurnSettings;
  warn: (failure?: TurnFailure) => void;
  /** The service is stopping. Its turns go back to the queue. */
  stop: AbortSignal;
} & ChatServices) {
  const { repositories, discovery, codebaseIndex, hosts, reviews, analyst } = services;
  const { gitlab, jira, web, projects } = services;
  const chat = chatCapabilities(env);
  const workspaces = managedWorkspaces({
    repositories,
    workingDraft: (task) => store.workingDraft(task),
    shell: chat.shell,
    publishes: (provider) => chat.publishes.includes(provider),
  });
  const memories = turnMemories();
  const openProposals = chatProposals({ store, jira, hosts });
  const maxAgents = env.AF_CHAT_SUBAGENTS ?? 0;

  type Team = Awaited<ReturnType<PgStore["getTla"]>>;
  const teamOf = async ({ options, tlaId }: Task): Promise<Team> =>
    !options.model && tlaId ? store.getTla(tlaId) : null;
  const modelName = ({ options }: Task, team: Team) =>
    options.model ?? team?.settings.authorModel ?? env.AF_AUTHOR_MODEL;
  const modelOf = (task: Task, team: Team) => ({
    model: models.languageModel(modelName(task, team)),
    effort: task.options.effort ?? env.AF_MODEL_EFFORT,
    contextBudget: env.AF_CONTEXT_BUDGET,
  });

  /** A private review has no transcript, draft or tools: none of a coding chat's are loaded. */
  async function review(task: Chat, { worker, signal: held }: ChatLease) {
    const signal = AbortSignal.any([held, AbortSignal.timeout(TURN_MS)]);
    let result;
    try {
      const { privateReview } = task;
      if (!reviews || !privateReview) throw new Error("Review unavailable");
      const team = await teamOf(task);
      result = await traced(
        turnSpan(task, {
          input: () => privateReview.question,
          facts: { model: modelName(task, team) },
        }),
        async (span) => {
          const answered = await reviews.answer(task.requesterId, privateReview, {
            ...modelOf(task, team),
            signal,
          });
          span.add({ output: () => answered.answer.text, facts: { stale: answered.answer.stale } });
          return answered;
        },
      );
    } catch {
      if (!signal.aborted) warn();
    }
    await store.writeConversation(
      task.id,
      worker,
      stop.aborted ? { kind: "shutdown" } : { kind: "review", ...(!signal.aborted && result) },
    );
  }

  /**
   * What a turn starts from. A failed read leaves the turn for bounded lease recovery:
   * completing it with a stale cursor would queue the same unread messages again and again.
   */
  async function read(task: Chat, moved: ExecutionCheckpoint | undefined) {
    const state = parseState(task.state);
    const { lastMessageSeq, turn, proposedPlan } = state;
    const [history, unread, team, stored, project, memory, plan] = await Promise.all([
      store.loadTranscript(task.id),
      store.listMessages(task.id, lastMessageSeq),
      teamOf(task),
      store.executionContext(task.id, turn),
      // They can hold rules for the work, so unlike memories a turn never goes on without.
      task.projectId ? store.project(task.requesterId, task.projectId) : null,
      // Loaded beside the rest, so knowing them costs a turn no time. A turn can do without.
      store.memories.read(task.requesterId).catch(() => undefined),
      proposedPlan && store.plan(task.id, proposedPlan.seq),
    ]);
    const context = moved ? { ...stored, checkpoint: moved } : stored;
    const { checkpoint } = context;
    const updates = unread.filter((m) => !checkpoint || m.seq <= checkpoint.through);
    const through = updates.at(-1)?.seq ?? lastMessageSeq;
    const words = wordsOf(task, history, updates);
    // They can hold rules too.
    const skills = await chatSkills(store, task, turn, through);
    const { skill } = skills;
    const invoked = !!skill && words.own.some((text) => skillCommand(text) === skill.name);
    if (invoked) await skills.noteUse();
    return {
      state,
      history,
      updates,
      through,
      team,
      context,
      memory,
      words,
      skills,
      invoked,
      ...(plan && {
        plan: {
          ...plan,
          ...(proposedPlan?.approved && {
            approved: proposedPlan.approved === turn ? ("now" as const) : ("before" as const),
          }),
        },
      }),
      // Chats from before there were projects hold the notes they were launched with. They
      // keep them once their project is gone.
      projectInstructions: project ? project.instructions : task.environment?.instructions,
    };
  }

  /** Returns the rest of the turn when its work goes on in another repository. */
  async function attempt(from: Work, lease: ChatLease): Promise<Work | undefined> {
    const deadline = AbortSignal.timeout(TURN_MS);
    const signal = AbortSignal.any([lease.signal, deadline]);
    const start = await read(from.task, from.checkpoint);
    const { history, updates, context, memory, invoked } = start;
    const { checkpoint } = context;
    const { prompt, own, delegated } = start.words;
    const { skill, offered, writing } = start.skills;
    const { turn } = start.state;
    // It may have been claimed just before the last of them arrived.
    let task = chosenIn(from.task, updates);
    let { state, through } = start;
    const span = startTurn(task, {
      startedAt: checkpoint?.startedAt ?? from.startedAt,
      input: () => prompt,
      facts: {
        model: modelName(task, start.team),
        effort: task.options.effort ?? env.AF_MODEL_EFFORT,
        skill: invoked,
      },
    });

    /** Starts the turn's work in a repository. Undefined: it cannot be opened there. */
    async function attach(target: Repo | undefined) {
      if (!target || !repositories) return;
      const access = repositories({ ...task, tlaId: target.tlaId, repoId: target.id }, signal);
      const snapshot = await access.open().catch(() => undefined);
      signal.throwIfAborted();
      if (!snapshot) return;
      const selected = await store.selectConversationRepository(
        task.id,
        lease.worker,
        through,
        target,
        snapshot.revision,
      );
      return selected && { ...task, ...selected };
    }

    /** The first turn of a chat. Returns what it read, or how the turn ended when that is all. */
    async function open(): Promise<Pick<Opening, "seen"> | Outcome> {
      const opened = await openChat({ store, repositories, hosts }, task, state, lease, signal);
      ({ task } = opened);
      state = parseState(task.state);
      const { settled: text, seen } = opened;
      // A message sent since asks for something else, which an open request still allows.
      if (!text || (opened.chat && updates.length)) return { seen };
      const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
      const messages = answeredWith(history, prompt, text);
      await lease.record({ kind: "complete", through, text, usage, messages });
      return { kind: "recorded", text };
    }

    /**
     * Only a current, direct message may choose a target. A failed lookup leaves the choice to
     * read-only discovery in the main conversation.
     */
    async function chooseRepository(model: LanguageModel) {
      const [first] = updates;
      const direct = turn === 1 ? !first : updates.length === 1 && !first!.steer;
      if (!direct || delegated || !state.autoSelect || task.repoId || !discovery) return;
      const target = await selectRepository(
        model,
        first?.text ?? task.prompt,
        discovery(task.requesterId, signal),
        signal,
      ).catch(() => undefined);
      task = (await attach(target)) ?? task;
      state = parseState(task.state);
    }

    async function converse(): Promise<Outcome> {
      let requesterText: string | null | undefined;
      if (delegated && own.length) requesterText = own.join("\n\n");
      // A chat woken only by its sub-agents still answers its requester's last message.
      else if (delegated)
        requesterText = task.agent ? null : await store.lastRequesterMessage(task.id);

      const opened = state.opening ? await open() : {};
      if ("kind" in opened) return opened;
      const model = modelOf(task, start.team);

      // The button asks for a push like a message does. Only a first push that nobody asked
      // to open a request for is prepared as a preview, in a turn of its own.
      const granted = !!state.publicationRevision && !(await store.needsPreview(task.id));
      if (granted) state = { ...state, publicationRevision: undefined };
      const setup = !!task.options.setupEnvironment;
      const fix = state.reviewFix?.turn === turn ? state.reviewFix : undefined;
      // Setup, a review fix and publication are about something else than the chat's own work.
      const ordinary = !setup && !state.publicationRevision && !fix;
      // Only the requester's own chat reaches Jira, writes for them, starts sub-agents and
      // carries out what it proposed. A sub-agent reports in words, and stays in the repository
      // it was started in.
      const main = ordinary && !task.agent;
      // A push that a button asked for goes on after it as it began, plan mode or not.
      const planning = main && !granted && !context.push && plansOnly(state);
      const { plan } = start;
      /** The message is about Jira first of all, so no repository is looked for by its words. */
      const namesJira =
        main &&
        (own.some(mentionsJira) ||
          // They wrote the skill too.
          (invoked && !!skill && mentionsJira(skill.instructions)));
      if (!namesJira) await chooseRepository(model.model);

      const enabled = !!task.repoId;
      const pin = enabled && !state.baseSha ? lastRevision(history) : undefined;
      if (pin) {
        state.baseSha = pin.sha;
        state.baseBranch = pin.ref;
      }
      // The rest of the turn, and its sub-agents, go by what was found when it began.
      if (projects && task.repoId && !checkpoint && !task.agent) {
        const held = [task.repoId, ...(task.options.contextRepos ?? []).map(({ id }) => id)];
        const asked = projects.recheck(task.requesterId, held).catch(() => []);
        await Promise.race([asked, setTimeout(RECHECK_MS, undefined, { ref: false })]);
        signal.throwIfAborted();
      }
      const workspace = await workspaces.open({ ...task, state }, context, signal);
      const { repo } = workspace;
      const { repository, contextRepositories, drafts, execution } = workspace.tools;
      const { current: draft, editable } = drafts;
      const repositoryName = repo ? repo.tlaKey + "/" + repo.name : undefined;
      span.add({
        facts: { repository: repositoryName, plan_mode: planning, request: !!state.request },
      });
      async function evidence() {
        if (!fix) return;
        const { taskId, pin } = fix.input;
        if (
          !reviews ||
          !editable ||
          !repository ||
          taskId !== task.id ||
          pin.head !== state.baseSha ||
          pin.source !== state.baseBranch
        )
          throw new Error("Review no longer available");
        return reviews.fixEvidence(task.requesterId, fix);
      }
      if (setup && (!repo || !repository || state.intent !== "ask" || draft))
        throw new Error("Setup requires read-only source access");
      if (state.publicationRevision && !drafts.publishable)
        throw new Error("Publication unavailable");

      const canConnect = analyst && !setup && !fix;
      const research =
        canConnect && task.analystConnected ? analyst(task.id, task.requesterId) : undefined;
      const board =
        main && (jira || namesJira)
          ? await chatJira(jira, task.requesterId, checkpoint?.jiraProposals)
          : undefined;
      const merges = main ? await gitlab?.open(task.requesterId, repo) : undefined;
      const { request: work } = state;
      const about =
        ordinary && work
          ? await chatRequest(
              hosts,
              {
                user: task.requesterId,
                work,
                seen: opened.seen,
                drafted: checkpoint?.requestReplies,
                pushed: async () =>
                  !(task.repoId === work.repoId && draft?.files.length) &&
                  store.pushedTo(task.id, work.repoId),
              },
              signal,
            )
          : undefined;
      const parts = { store, task, state, lease };
      const subagents =
        main && maxAgents > 0
          ? await chatSubagents(parts, {
              max: maxAgents,
              models: env.AF_AVAILABLE_MODELS ?? [],
              planning,
            })
          : undefined;
      const talks = ordinary && (task.agent || subagents?.agents.length);
      // Not the one the target was looked for in: each allows only a few searches.
      const directory = discovery?.(task.requesterId, signal);
      const canSelectTarget = !task.repoId && !delegated && updates.length <= (turn === 1 ? 0 : 1);

      /** Where the turn goes on, in one of the chat's repositories or in one it chose. */
      let movedTo: Chat | undefined;
      let selected: Chat | undefined;
      async function moveTo(name: string) {
        const source = task.options.contextRepos?.find(
          (entry) => entry.tla + "/" + entry.repo === name,
        );
        if (!source) return "unavailable";
        let saveDraft;
        if (workspace.attempt && draft) {
          // As at the end of a turn, edits are saved only while the repository allows them.
          await workspace.draftHead({ ...(await repository!.open()).revision });
          saveDraft = draft.id;
        }
        const moved = await store.moveConversation(task.id, lease.worker, source.id, saveDraft);
        signal.throwIfAborted();
        if (moved === "limit") return moved;
        if (!moved) return "unavailable";
        movedTo = { ...task, ...moved };
        return "moved";
      }
      /** The requester asked for a change, so a writable match needs no confirmation. */
      async function selectTarget(entry: DiscoveryRepository) {
        // A ticket may have led here, and only the requester's own words choose a target.
        if (board?.proposals?.()) return false;
        // On any failure the reply still offers the repository.
        selected = await Promise.resolve(directory?.select?.(entry))
          .then(attach)
          .catch(() => undefined);
        signal.throwIfAborted();
        return !!selected;
      }
      async function takeSteering() {
        const messages = await store.listMessages(task.id, through);
        const last = messages.at(-1);
        if (!last) return;
        const typed = messages.filter((m) => !m.from).map((m) => m.text);
        // A running turn cannot gain tools. Leave a new mention unread so that a fresh turn picks
        // it up, by when Jira may be connected.
        if (!setup && !board?.proposals && !namesJira && typed.some(mentionsJira)) return;
        // Nor can it take up another skill.
        const named = typed.flatMap((text) => skillCommand(text) ?? []);
        if (!setup && (await store.skills.has(task.requesterId, named))) return;
        through = last.seq;
        const text = messages.map(said).join("\n\n");
        const chosen = chosenIn(task, messages);
        if (chosen === task) return { text };
        // Also for the rest of the turn when it goes on in another repository.
        task = chosen;
        const { model, effort } = modelOf(task, start.team);
        return { text, model, effort };
      }

      const response = await runConversation({
        ...model,
        history,
        prompt,
        requesterText,
        signal,
        startedAt: checkpoint?.startedAt ?? from.startedAt,
        queueMs: task.queueMs,
        intent: state.intent,
        planning,
        ...(main && plan && { plan }),
        // They approved this very plan, so nothing has to be read into their words.
        ...(main && plan?.approved === "now" && { editGranted: true }),
        attachment: state.attachment,
        projectInstructions: start.projectInstructions,
        ...workspace.tools,
        execution: {
          ...execution,
          ...(from.push && { push: from.push }),
          memory: memories.of(task.id, turn),
        },
        repositoryName,
        ...(contextRepositories?.length && main && { moveTo }),
        ...(directory &&
          (!task.repoId || (repo && repository)) && {
            discovery: directory,
            codebaseIndex: ordinary ? await codebaseIndex?.(directory) : undefined,
            canSelectTarget,
            ...(canSelectTarget && state.autoSelect && !namesJira && { selectTarget }),
          }),
        ...(setup && { setupEnvironment: repositoryName }),
        publicationRevision: state.publicationRevision,
        pushes: granted ? "granted" : chat.autoPublish ? "asked" : undefined,
        // Read when the work is ready to publish, so it includes messages sent meanwhile.
        standingMessages: () => store.standingMessages(task.id, through),
        reviewEvidence: await evidence(),
        request: about?.request,
        // A sub-agent has neither the tools nor someone who could connect the account.
        gitlab: merges?.plugin,
        jira: board?.plugin,
        // Nobody can connect it from a sub-agent's chat.
        analyst: research?.ask ?? (canConnect && !task.agent ? "disconnected" : undefined),
        analystRepository:
          repo?.scmProvider === "gitlab" && gitlabProjectPathSchema.safeParse(repo.slug).success
            ? repo.slug
            : repositoryName,
        web,
        proposals: main
          ? await openProposals(
              {
                taskId: task.id,
                userId: task.requesterId,
                worker: lease.worker,
                turn,
                through: () => through,
              },
              lease.lost,
            )
          : undefined,
        documents: main ? await chatDocuments(parts) : undefined,
        // A sub-agent knows the requester, but only their own chat hears from them.
        memories: memory?.enabled
          ? { list: memory.memories, ...(main && { change: changeMemories(parts) }) }
          : memory && "off",
        subagents,
        sentMessages: talks ? await store.sentMessages(task.id) : [],
        ...(task.agent &&
          ordinary && {
            parentAgent: {
              send: (text, question) => store.messageParent(task.id, lease.worker, text, question),
            },
            // The requester asked for changes when this sub-agent was started.
            editGranted: delegated && !!task.options.delegation?.edits,
          }),
        ...(skill && !fix && { skill: { ...skill, invoked } }),
        ...(ordinary && {
          checklist: chatChecklist(parts),
          offeredSkills: offered,
          ...(writing && { skillWriter: chatSkillWriter(parts, writing) }),
        }),
        takeSteering,
        onContext: (context) => lease.record({ kind: "context", context }),
        onRevision: (revision) =>
          lease.record({
            kind: "revision",
            revision,
            pin: enabled || setup || !!contextRepositories?.length,
            slug: repo?.slug,
          }),
        onActivity: (activity) => lease.record({ kind: "activity", activity }),
        onText: (text) => lease.record({ kind: "delta", text }),
        onNote: (text) => lease.record({ kind: "note", text }),
      });
      if (from.usage) {
        const { usage } = response;
        usage.inputTokens += from.usage.inputTokens;
        usage.outputTokens += from.usage.outputTokens;
        usage.cachedInputTokens += from.usage.cachedInputTokens;
      }
      // Recheck private selections after inference, before handing off a
      // command or promoting a draft. Interrupted edits retain normal recovery.
      await evidence();
      await research?.checkAccess();
      await board?.checkAccess?.();
      await merges?.checkAccess?.();

      return settle(response, {
        store,
        lease,
        task: { ...task, state },
        workspace,
        from,
        through,
        movedTo,
        selected,
        jiraProposals: board?.proposals?.(),
        requestReplies: about?.replies,
      });
    }

    /**
     * The chat cannot start without an account that only the requester can connect. That is no
     * failure: they are asked for it, and what they wrote goes on after it. No model takes part,
     * because it would know nothing of the repositories.
     */
    async function askForGitLab(error: unknown): Promise<Answer | undefined> {
      // Work that had begun is kept as a failed turn keeps it.
      if (failureCode(error) !== "repository_disconnected" || checkpoint) return;
      // Nobody can connect it from a sub-agent's chat, or while an environment is set up.
      if (task.agent || task.options.setupEnvironment) return;
      const { attachment, publicationRevision, reviewFix } = state;
      if (publicationRevision || reviewFix?.turn === turn) return;
      if ((await gitlab?.open(task.requesterId))?.plugin !== "disconnected") return;
      return {
        text: NEEDS_GITLAB,
        connect: "gitlab",
        ...(!delegated && !attachment && prompt.length <= 20_000 && { continueRequest: prompt }),
        messages: answeredWith(history, prompt, NEEDS_GITLAB),
        usage: from.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      };
    }

    let outcome: Outcome | undefined;
    let failure: ReturnType<typeof failureOf> | undefined;
    try {
      outcome = await span.within(converse);
    } catch (error) {
      const timedOut = deadline.aborted && !lease.signal.aborted;
      const answer = signal.aborted ? undefined : await askForGitLab(error).catch(() => undefined);
      if (answer) outcome = { kind: "answer", answer };
      else if (timedOut || !signal.aborted) {
        failure = timedOut ? { reason: "timeout" } : failureOf(error);
        warn({ taskId: task.id, ...failure });
      }
    } finally {
      const answer = outcome?.kind === "answer" ? outcome.answer : undefined;
      const text = outcome?.kind === "recorded" ? outcome.text : answer?.text;
      const { timing, citations, saveDraft, publicationOffer, plan } = answer ?? {};
      const ended = () => {
        if (failure) return "failed";
        if (stop.aborted) return "interrupted";
        if (signal.aborted) return "stopped";
        // Otherwise for a command or a push, or to start again in another repository.
        return text === undefined ? "waiting" : "answered";
      };
      span.add({
        ...(text !== undefined && { output: () => text }),
        facts: {
          outcome: ended(),
          changed_files: !!saveDraft,
          offered_publication: !!publicationOffer,
          proposed_plan: !!plan,
        },
        metrics: {
          queue_seconds: seconds(timing?.queueMs),
          first_answer_seconds: seconds(timing?.firstAnswerMs),
          citations: citations?.length,
        },
        ...(failure && { error: failure.reason }),
      });
      span.end();
    }
    if (outcome?.kind === "recorded") return;
    if (outcome?.kind === "again" && !signal.aborted) return outcome.work;
    // The turn is over, or starts again from its receipts.
    memories.forget(task.id);
    try {
      await store.writeConversation(
        task.id,
        lease.worker,
        stop.aborted
          ? { kind: "shutdown" }
          : outcome?.kind === "answer" && !signal.aborted
            ? { kind: "complete", through, ...outcome.answer }
            : { kind: "failed", through, ...(failure && { reason: failure.reason }) },
      );
    } catch (error) {
      // A refused preview rolls back completion. End this turn on its original
      // lease instead of leaving it running until a worker retry.
      if (!state.publicationRevision || !(error instanceof StoreError)) throw error;
      await store.writeConversation(task.id, lease.worker, { kind: "failed", through });
    }
    return;
  }

  return async function run(task: Chat, worker: string): Promise<void> {
    const lease = holdChat(store, task.id, worker, stop, () => warn());
    try {
      if (task.privateReview || task.options.reviewOnly) return await review(task, lease);
      let work: Work | undefined = { task, startedAt: Date.now() };
      while (work) work = await attempt(work, lease);
    } finally {
      await lease.release();
    }
  };
}
