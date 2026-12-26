/**
 * The one public API. Every client (CLI, MCP server, chat bots later) talks to
 * these routes and nothing else; the contract lives in @af/core/api-contract.
 */

import {
  type ChatCapabilities,
  type RequestWork,
  reviewListQuery,
  repositoryRequestsQuery,
  requestNumberSchema,
  type RepositoryRequestDetail,
  type ChatRequests,
  type RepositoryRequests,
  reviewLinkSchema,
  reviewDetailQuery,
  reviewPinSchema,
  discussionQuery,
  discussionActionSchema,
  reviewQuestionSchema,
  reviewFixSchema,
  reviewTraceQuery,
  jiraChangeSchema,
  type JiraDemoStore,
  type Repo,
  type CreateTaskRequest,
  type ChatTurn,
  chatFileSchema,
  attachmentProblem,
  chatImageModels,
  API_PREFIX,
  ROUTES,
  TOKEN_PROTOCOL,
  TRANSCRIPTION_PROTOCOL,
  catalogQuerySchema,
  repositoryFilesQuerySchema,
  taskChangesQuerySchema,
  taskRepositoryQuerySchema,
  listRepositoryFiles,
  managedWorkspaces,
  type RepositoryFiles,
  type RepositoryFilesQuery,
  gitlabProjectPathSchema,
  tokenUsageQuery,
  createMcpTokenSchema,
  CHAT_LABEL,
  TASK_LABEL,
  TASK_STATUSES,
  createTaskRequestSchema,
  createConversationSchema,
  managedWorkspaceRoute,
  supportsWorkspaceRoute,
  saveChatProjectSchema,
  saveEnvironmentSchema,
  saveProjectSchema,
  deleteProjectQuerySchema,
  setChatRepositoriesSchema,
  type Project,
  type WorkspaceEnvironment,
  type CreateConversationRequest,
  type DiscoverRepositories,
  type ChatSource,
  readErrors,
  RepositoryError,
  conversationEventSchema,
  readCitedFile,
  citedFileQuerySchema,
  type CitedFile,
  TERMINAL_STATUSES,
  publicationActionSchema,
  draftActionSchema,
  type DraftAction,
  type ShownPublication,
  findTicket,
  generateTaskTitle,
  initialState,
  parseChanges,
  parseState,
  taskTitle,
  resolveRepo,
  eventsQuerySchema,
  listTasksQuerySchema,
  runnerHistoryQuerySchema,
  gitlabLoginRequestSchema,
  gitlabOAuthLoginRequestSchema,
  oidcLoginRequestSchema,
  githubRepoRequestSchema,
  gitlabRepoRequestSchema,
  replyRequestSchema,
  workspaceWindowSchema,
  archiveTaskRequestSchema,
  renameTaskRequestSchema,
  sideChatQuerySchema,
  documentQuerySchema,
  shareChatSchema,
  shareTokenSchema,
  type ChatShare,
  type SharedChat,
  sideQuestionSchema,
  sendMessageRequestSchema,
  queuedMessageActionSchema,
  validateEscalationAnswer,
  type AuthProvider,
  type CatalogQuery,
  type CatalogResponse,
  type DirectoryStore,
  type ErrorResponse,
  type EscalationDetails,
  type EventsResponse,
  type GitLabLoginResponse,
  type GitLabOAuthConfig,
  type OidcConfig,
  type OidcLoginResponse,
  type GitLabStatusResponse,
  type InputAnswer,
  type InputRequest,
  type ListTasksResponse,
  type LanguageModel,
  type MeResponse,
  type Principal,
  pluginCatalog,
  pluginIds,
  type PluginId,
  type PluginsResponse,
  type MachineUsage,
  type RunnerDetailResponse,
  type RunnerDto,
  type RunnerSample,
  RUNNER_SAMPLES_MAX,
  type RunnerRecord,
  type RunnerRegistry,
  type RunnerHistoryResponse,
  type RunnersResponse,
  type SandboxDto,
  type SandboxProvider,
  type SandboxesResponse,
  type Task,
  type TaskChanges,
  type TaskDetailDto,
  type TaskUpdate,
  type TaskNames,
  type TaskStatus,
  type TaskStore,
} from "@af/core";
import { ApiError } from "@af/client";
import { handleMcpRequest } from "@af/mcp-server";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { PgStore } from "@af/db";
import { currentRevision, type ConversationRepositories } from "./repositories";
import type { GitLabConnect } from "./gitlab";
import type { GitLabSignIn } from "./gitlab-signin";
import type { Reviews } from "./reviews";
import type { TaskRequests } from "./requests";
import type { createSideChats } from "./side-chats";
import type { createAnalyst } from "./analyst";
import type { OidcSignIn } from "./oidc-signin";
import { generateMcpToken, hashToken } from "./auth";
import { HttpError, publicError } from "./errors";
import {
  repositoryUrl,
  taskActivity,
  NameLookup,
  toMcpTokenDto,
  toEventDto,
  toInputDto,
  toTaskDto,
} from "./dto";
import { EventHub } from "./events";
import type { createGitHubConnect } from "./github";
import { registerJiraDemo } from "./jira";
import type { JiraPlugin } from "./plugins";
import { registerMemories } from "./memories";
import { registerSkills } from "./skills";
import { registerPluginActions } from "./plugin-actions";
import type { RequestHosts } from "./request-hosts";
import { registerSuggestions, type SuggestedChat } from "./suggestions";
import { MAX_AUDIO_FRAME, registerTranscription, type Transcription } from "./transcription";
import type { WebApp } from "./web";

/** Asked before the agent starts on a push, which would only be refused at its end. */
function requireCurrentBranch({ draft }: TaskChanges) {
  if (!draft || draft.headSha === draft.base.sha) return;
  const { ref } = draft.base;
  throw new HttpError(
    409,
    "conflict",
    draft.headSha
      ? `${ref} has changed on the code host since this chat started from it. Start a new chat to work on the latest.`
      : `${ref} is no longer on the code host, so this can’t be pushed.`,
  );
}

/** What was changed, without any of the code: that is shown once the code host still allows it. */
function summarizeChanges({ files, draft, ...changes }: TaskChanges): TaskChanges {
  const named = (diffs: TaskChanges["files"]) => diffs.map((file) => ({ ...file, diff: null }));
  const receipt = (action: ShownPublication | undefined) =>
    action?.evidence ? { ...action, evidence: { ...action.evidence, diff: null } } : action;
  return {
    ...changes,
    files: named(files),
    draft: draft && {
      ...draft,
      headSha: draft.base.sha,
      publication: receipt(draft.publication),
      published: receipt(draft.published),
      allChanges: draft.allChanges && named(draft.allChanges),
      latest: named(draft.latest),
      partial: draft.partial && { ...draft.partial, files: named(draft.partial.files) },
      checks: [],
    },
  };
}

export interface AppOptions {
  jiraDemo?: JiraDemoStore;
  plugins?: { jira: JiraPlugin | undefined };
  jiraPersonalGitLab?: (user: string) => Promise<boolean>;
  store: TaskStore &
    DirectoryStore &
    RunnerRegistry &
    Pick<
      PgStore,
      | "workingDraft"
      | "draftRepository"
      | "pluginActions"
      | "claimPluginAction"
      | "finishPluginAction"
      | "listAgents"
      | "listAgentsOf"
      | "documents"
      | "shares"
      | "memories"
      | "changeMemories"
      | "suggestions"
      | "skills"
      | "saveSkill"
      | "skillDrafts"
      | "decideSkillDraft"
    >;
  auth: AuthProvider;
  sideChats?: ReturnType<typeof createSideChats>;
  /** Carries out what someone tells their memory on the settings page. Absent: that route answers 404. */
  memoryModel?: () => LanguageModel;
  /** What chats can do here. Absent: they only read. */
  chat?: ChatCapabilities;
  submitPublication?: PgStore["submitPublication"];
  privateRepositories?: ConversationRepositories;
  discovery?: DiscoverRepositories;
  citedDraft?: PgStore["citedDraft"];
  storeDraft?: PgStore["taskDraft"];
  taskModels?: CatalogResponse["taskModels"];
  ticketPattern?: string;
  titleModel?: (tlaId: string | null, chatModel?: string) => Promise<LanguageModel>;
  /** Tasks one person may have queued, running or waiting at once. Admins are exempt. */
  maxActiveTasks?: number;
  /** Sub-agents one chat may have working at once. Absent: chats start none. */
  subagents?: number;
  /**
   * The sandboxes on this machine, for the routes that list and kill them. Absent
   * (the sandboxes are not containers here): those routes answer 404.
   */
  sandboxes?: { provider: Pick<SandboxProvider, "list" | "remove">; runtime: string };
  gitlabEnabled?: boolean;
  github?: ReturnType<typeof createGitHubConnect>;
  /** The configured project directory. Absent: the GitLab routes answer 404. */
  gitlab?: GitLabConnect;
  reviews?: Reviews;
  /** Lists a repository's pull or merge requests. Absent: the route answers 404. */
  requests?: TaskRequests;
  /** Reads and answers people's own open requests. Absent: proposed replies cannot be sent. */
  requestHosts?: RequestHosts;
  /** Something watches those requests. Absent: projects suggest nothing. */
  suggestions?: { wake: () => void };
  /** Instance used for project links, independent of the viewer's connection. */
  gitlabUrl?: string;
  /** Signing in with a GitLab access token of one's own. */
  gitlabSignIn?: GitLabSignIn;
  /** Sign-in with a company identity provider: see AF_OIDC_ISSUER. */
  oidcSignIn?: OidcSignIn;
  analyst?: ReturnType<typeof createAnalyst>;
  /** Live speech to text. Absent: the chat box has no microphone. */
  transcription?: Transcription;
  /** The built web app, served on this port for everything that is not the API. */
  web?: WebApp;
  /**
   * Tasks run on machines of their own: how many at once, how long one may take to
   * start, and what this machine is using. Absent: the route that lists them answers 404.
   */
  dispatch?: {
    max: number;
    startGraceMs: number;
    usage: () => MachineUsage;
    /** Where a runner's own output can be read, by its id. */
    logsUrl?: (id: string) => string | null;
  };
  logLevel?: string;
  /** How often an idle stream sends a keep-alive comment and re-checks for events. */
  pingIntervalMs?: number;
}

const STREAM_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "private, no-store, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
};
const STREAM_BATCH = 500;
const taskCursor = z.tuple([z.iso.datetime({ precision: 6 }), z.uuid()]);
const idParams = z.object({ id: z.uuid() });
const sandboxParams = z.object({ id: z.string().min(1).max(200) });
/** A runner reports every 5 s; this long without one, something happened to it. */
const RUNNER_LOST_MS = 45_000;
/** A step begun this long before a runner's start or after its end still belongs to it. */
const STEP_SLACK_MS = 10_000;

/**
 * At most `max` samples, each standing for a run of them with the highest figures
 * among those, at the time of the last: a peak survives thinning.
 */
export function thinSamples(samples: RunnerSample[], max: number): RunnerSample[] {
  if (samples.length <= max) return samples;
  const out: RunnerSample[] = [];
  const size = samples.length / max;
  for (let i = 0; i < max; i++) {
    const group = samples.slice(Math.floor(i * size), Math.floor((i + 1) * size));
    if (group.length === 0) continue;
    const top = (pick: (s: RunnerSample) => number | null) => {
      const values = group.map(pick).filter((v): v is number => v !== null);
      return values.length ? Math.max(...values) : null;
    };
    out.push({
      at: group[group.length - 1]!.at,
      taskId: group[group.length - 1]!.taskId,
      cpuPercent: top((s) => s.cpuPercent),
      memUsedMb: top((s) => s.memUsedMb),
    });
  }
  return out;
}

function runnerState(runner: RunnerRecord, startGraceMs: number): RunnerDto["state"] {
  if (runner.endedAt) return "ended";
  const now = Date.now();
  if (runner.seenAt) return now - runner.seenAt.getTime() > RUNNER_LOST_MS ? "lost" : "running";
  return now - runner.startedAt.getTime() > startGraceMs ? "missing" : "starting";
}

const ACTIVE: readonly string[] = ["queued", "running", "awaiting_input"];

// An earlier release stored tasks for a separate worker. The chat service
// cannot resume those checkpoints or deliver messages to that queue.
function requireConversation(task: Task) {
  if (task.options.workflow !== "conversation")
    throw new HttpError(
      409,
      "conflict",
      "This task is available for history only. Start a new chat to continue.",
    );
}

/** A sub-agent is written to by the chat that started it, never by the person directly. */
function requireOwnChat(task: Task) {
  if (task.agent)
    throw new HttpError(
      409,
      "conflict",
      "A sub-agent takes messages only from the chat that started it. Write to that chat instead.",
    );
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ` : "") + issue.message)
    .join("; ");
  throw new HttpError(400, "invalid_request", message);
}

function parseStatuses(raw: string | undefined): TaskStatus[] | undefined {
  if (!raw) return undefined;
  const known: readonly string[] = TASK_STATUSES;
  const statuses = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const unknown = statuses.filter((status) => !known.includes(status));
  if (unknown.length > 0) {
    throw new HttpError(
      400,
      "invalid_request",
      `Unknown status "${unknown.join(", ")}". Known: ${TASK_STATUSES.join(", ")}.`,
    );
  }
  return statuses as TaskStatus[];
}

function validateAnswer(pending: InputRequest, answer: InputAnswer): string | null {
  if (pending.kind === "escalation") {
    return validateEscalationAnswer(pending.details as EscalationDetails, answer);
  }
  if (pending.kind === "clarification") {
    if (answer.decisions) return "Review decisions do not apply to this question.";
    if (answer.choice !== undefined && !pending.options.some((o) => o.id === answer.choice)) {
      return "Choose one of the listed options or write your answer.";
    }
    return null;
  }
  // Repo or pull request confirmation: an option, or free text naming one. Text
  // that names nothing usable is not rejected here: the task answers with a fresh list.
  const freeText =
    pending.kind === "pr_confirmation"
      ? "text giving the requested branch name or pull request number"
      : "text naming the TLA and repo";
  if (answer.choice !== undefined && !pending.options.some((o) => o.id === answer.choice)) {
    const ids = pending.options.map((o) => o.id).join(", ");
    return `Unknown option "${answer.choice}".${ids ? ` Options: ${ids}.` : ""} Or reply with ${freeText}.`;
  }
  if (answer.choice === undefined && answer.text === undefined) {
    return `Reply with an option or with ${freeText}.`;
  }
  return null;
}

const signinDisabled = () =>
  new HttpError(
    404,
    "signin_disabled",
    "This Agent Factory has no sign-in configured. Ask its operator for an API token.",
  );

/** At most `limit` takes per key in each window. In memory: one API process, coarse on purpose. */
class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  take(key: string): boolean {
    const now = Date.now();
    if (this.hits.size > 10_000) {
      for (const [entry, hit] of this.hits) if (hit.resetAt <= now) this.hits.delete(entry);
    }
    const hit = this.hits.get(key);
    if (!hit || hit.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    hit.count += 1;
    return hit.count <= this.limit;
  }
}

/** A browser cannot set headers on a WebSocket, so its token comes as an offered protocol. */
function socketAuthorization(request: FastifyRequest): string | undefined {
  const token = request.headers["sec-websocket-protocol"]
    ?.split(",")
    .map((protocol) => protocol.trim())
    .find((protocol) => protocol.startsWith(TOKEN_PROTOCOL));
  return token && `Bearer ${token.slice(TOKEN_PROTOCOL.length)}`;
}

/** Google Cloud reads `severity`. The other fields are Pino's own. */
const SEVERITY: Record<string, string> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};
export const logSettings = (level: string) => ({
  level,
  formatters: {
    level: (label: string, value: number) => ({ level: value, severity: SEVERITY[label] }),
  },
});

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { store, auth } = options;
  const { chat } = options;
  const editable = (repo: { readOnly?: boolean } | null | undefined) =>
    !!(chat && repo && !repo.readOnly);
  const autoSelectAvailable = !!(options.discovery && options.privateRepositories && chat);
  const imageModels = await chatImageModels(options.taskModels?.available ?? []);
  function checkTurn(turn: ChatTurn | undefined, model: string | undefined, repo: Repo | null) {
    if (!turn) return;
    if (!repo && (turn.intent !== "ask" || turn.attachment?.kind === "source"))
      throw new HttpError(400, "invalid_request", "Select a repository for this action.");
    if (repo && !enabledRepo(repo))
      throw new HttpError(403, "forbidden", "Repository access is unavailable.");
    if (turn.intent === "edit" && (!chat || (turn.approvedPlanId && !editable(repo))))
      throw new HttpError(
        409,
        "conflict",
        "This action is unavailable for the current repository.",
      );
    if (turn.attachment && turn.attachment.kind !== "uploads") {
      const problem = attachmentProblem(turn.attachment, imageModels.includes(model ?? ""));
      if (problem) throw new HttpError(422, "invalid_attachment", problem);
    }
  }
  if (options.gitlabEnabled === false && (options.gitlab || options.gitlabSignIn)) {
    throw new Error("GitLab services cannot be registered while GitLab is disabled.");
  }
  const reviews = options.gitlabEnabled ? options.reviews : undefined;
  const github = auth.id === "local" ? options.github : undefined;
  const enabledRepo = (repo: Pick<Repo, "scmProvider">) =>
    repo.scmProvider === "github"
      ? !!github
      : repo.scmProvider !== "gitlab" || options.gitlabEnabled !== false;
  const pingIntervalMs = options.pingIntervalMs ?? 15_000;
  const app = Fastify({
    logger: options.logLevel ? logSettings(options.logLevel) : false,
    forceCloseConnections: true,
    // Behind the platform's proxy, so `request.ip` is the caller and not the proxy.
    trustProxy: true,
  });
  function configuredPlugin(id: PluginId) {
    const plugin = options.plugins?.[id];
    if (!plugin)
      throw new HttpError(503, "plugin_disabled", pluginCatalog[id].name + " is not configured.");
    return plugin;
  }
  const loginStarts = new RateLimiter(20, 10 * 60_000);

  const openStreams = new Set<() => void>();
  const closing = new AbortController();
  const naming = new Set<Promise<void>>();
  app.addHook("onClose", async () => {
    closing.abort();
    for (const close of openStreams) close();
    await hub.stop();
    await Promise.all(naming);
  });

  async function nameTask(task: Task, ticket: string | null) {
    const chatModel = task.options.workflow === "conversation" ? task.options.model : undefined;
    const model = await options.titleModel?.(task.tlaId, chatModel).catch(() => {
      app.log.warn({ taskId: task.id }, "Title model unavailable. Keeping the prompt title.");
    });
    if (!model) return;
    const title = await generateTaskTitle(model, task.prompt, ticket, closing.signal).catch(
      () => "",
    );
    if (!title) app.log.warn({ taskId: task.id }, "Could not generate task title");
    else if (title !== task.title) await store.finishOpeningTitle(task.id, task.title, title);
  }

  const principals = new WeakMap<FastifyRequest, Principal>();
  const principalOf = (request: FastifyRequest): Principal => {
    const principal = principals.get(request);
    if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
    return principal;
  };

  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, code: string, message: string) =>
      reply.status(status).send({ error: { code, message } } satisfies ErrorResponse);
    const known = publicError(error);
    if (known) return send(known.status, known.code, known.message);
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return send(status, "invalid_request", (error as Error).message);
    }
    request.log.error(error);
    return send(500, "internal", "Internal error.");
  });
  app.setNotFoundHandler(async (request, reply) => {
    const { web } = options;
    const path = request.url.split("?")[0] ?? "/";
    const isApi = path === "/v1" || path.startsWith("/v1/");
    if (web && !isApi && (request.method === "GET" || request.method === "HEAD")) {
      const file = await web.find(path);
      if (file) {
        return reply
          .header("content-type", file.type)
          .header("cache-control", file.cacheControl)
          .send(file.body);
      }
    }
    return reply
      .status(404)
      .send({ error: { code: "not_found", message: "Not found." } } satisfies ErrorResponse);
  });

  app.get("/health", () => ({ ok: true }));

  /** Unowned task IDs are indistinguishable from missing ones, including for admins. */
  const ownTask = async (request: FastifyRequest): Promise<Task> => {
    const params = idParams.safeParse(request.params);
    const task = params.success
      ? await store.getTaskForUser(params.data.id, principalOf(request).userId)
      : null;
    if (!task) throw new HttpError(404, "not_found", "No such task.");
    return task;
  };

  const sideChats = options.sideChats;
  /** Only the requester is told: listing reads with their access to the repository. */
  const requestsProvider = (
    task: Task,
    viewerId: string,
    repo: Pick<Repo, "scmProvider"> | null,
  ) => {
    if (!options.requests || !repo || task.requesterId !== viewerId || !enabledRepo(repo))
      return undefined;
    const provider = options.requests.provider(repo);
    return provider && { requestsProvider: provider };
  };
  /** A sub-agent's parent, or a chat's sub-agents. Only for the person whose chats they are. */
  const family = async (
    task: Task,
    viewerId: string,
  ): Promise<Pick<TaskDetailDto, "parent" | "agents">> => {
    if (task.requesterId !== viewerId || task.options.workflow !== "conversation") return {};
    if (task.agent) {
      const parent = await store.getTask(task.agent.parentId);
      return parent ? { parent: { id: parent.id, title: parent.title } } : {};
    }
    const agents = await store.listAgents(task.id);
    if (!agents.length) return {};
    return {
      agents: agents.flatMap((agent) =>
        agent.agent
          ? [
              {
                taskId: agent.id,
                name: agent.agent.name,
                ordinal: agent.agent.ordinal,
                ...(agent.options.model && { model: agent.options.model }),
                ...(agent.options.effort && { effort: agent.options.effort }),
                title: agent.title,
                status: agent.status,
                ...(agent.archivedAt && { archived: true as const }),
              },
            ]
          : [],
      ),
    };
  };
  const projectDetail = async (
    task: Task,
    viewerId: string,
    names?: TaskNames,
  ): Promise<TaskDetailDto> => {
    const pending = task.status === "awaiting_input" ? await store.getPendingInput(task.id) : null;
    const info = names ?? (await new NameLookup(store).forTask(task));
    const state =
      task.options.workflow === "conversation" && !task.options.reviewOnly
        ? parseState(task.state)
        : undefined;
    const execute = !task.options.setupEnvironment && !!info.repo && !!chat?.shell;
    const showPins =
      task.requesterId === viewerId &&
      (task.options.setupEnvironment || !!task.environment?.repositories.length);
    return {
      ...(task.options.workflow !== "conversation" && { historyOnly: true as const }),
      ...(sideChats &&
        !task.options.reviewOnly &&
        // A side chat hands its requests to the chat beside it, which a sub-agent never takes.
        !task.agent &&
        task.requesterId === viewerId && { sideChatAvailable: true as const }),
      ...requestsProvider(task, viewerId, info.repo),
      ...(task.requesterId === viewerId &&
        task.options.setupEnvironment && { setupEnvironment: true }),
      ...(task.requesterId === viewerId &&
        state?.request && {
          suggestion: { reason: state.request.reason, sources: state.request.sources ?? [] },
        }),
      ...(task.requesterId === viewerId &&
        task.options.environmentThreads && {
          environmentThreads: await store.environmentThreads(
            viewerId,
            task.options.environmentThreads,
          ),
        }),
      ...(await family(task, viewerId)),
      ...(state && {
        chat: {
          intent: state.intent,
          ...(autoSelectAvailable && !task.repoId && { autoSelectAvailable: true as const }),
          models: options.taskModels,
          ref: state.baseBranch ?? task.options.baseBranch,
          planId: state.implementationPlan?.id,
          scopeVersion: task.options.scopeVersion ?? 0,
          repositories:
            info.repo && info.tla
              ? [
                  {
                    tla: info.tla,
                    repo: info.repo.name,
                    slug: info.repo.slug,
                    ...(showPins && state.baseSha && { sha: state.baseSha }),
                  },
                  ...(task.options.contextRepos ?? []).map(({ tla, repo, slug, revision }) => ({
                    tla,
                    repo,
                    slug,
                    ...(showPins && { sha: revision.sha }),
                  })),
                  ...(state.opening?.sources ?? []).map(({ tla, repo, slug }) => ({
                    ...{ tla, repo, slug },
                  })),
                ]
              : [],
          execute,
          ...(execute && chat?.unisolated && { unisolatedCommands: true as const }),
          edit: !task.options.setupEnvironment && editable(info.repo),
          images: !task.options.setupEnvironment && imageModels.includes(task.options.model ?? ""),
          ...(!task.options.setupEnvironment && { imageModels }),
        },
      }),
      ...toTaskDto(task, info, viewerId, options.gitlabUrl, pending),
      ...(task.warmExpiresAt && {
        warmExpiresAt: task.warmExpiresAt,
        canExtendWorkspace: (task.warmExtensions ?? 0) < 3,
      }),
      ...(task.status === "running" && task.cancelRequested && { cancelling: true }),
      pendingInput: pending ? toInputDto(pending) : null,
    };
  };

  const detail = (task: Task, request: FastifyRequest) =>
    projectDetail(task, principalOf(request).userId);
  const hub = new EventHub(
    store,
    (task) => projectDetail(task, task.requesterId, task.names),
    (error) => app.log.error(error, "task updates failed"),
  );
  await hub.start();

  // A factory-wide service token is not proof of a remote caller's personal GitLab access.
  const taskGitLab = auth.id === "local" || options.gitlab?.perUser ? options.gitlab : undefined;

  async function catalog(userId: string, query: CatalogQuery = {}): Promise<CatalogResponse> {
    const tlas = (await store.listCatalogForUser(userId))
      .map((tla) => ({ ...tla, repos: tla.repos.filter(enabledRepo) }))
      .filter((tla) => tla.repos.length);
    let additional: Omit<CatalogResponse, "tlas"> = {};
    if (query.discover === "gitlab" && options.gitlab) {
      additional = taskGitLab
        ? await taskGitLab.discover(userId, tlas, query)
        : {
            warning:
              "Only saved repositories are shown. A shared GitLab account cannot establish your personal project access.",
          };
    }
    const search = query.search?.toLowerCase();
    return {
      conversationsAvailable: true,
      chatModes: true,
      chatWorkspace: true,
      ...(autoSelectAvailable && { autoSelectAvailable: true as const }),
      workspaceRoutes: [managedWorkspaceRoute],
      projects: true,
      ...(options.requestHosts && options.suggestions && { projectSuggestions: true as const }),
      ...(options.privateRepositories && { workspaceEnvironments: true }),
      chatGitLabDiscovery: !!taskGitLab,
      imageModels,
      ...(chat && {
        ...(chat.shell && { executionAvailable: true }),
        ...(chat.unisolated && { unisolatedCommands: true as const }),
        editingAvailable: true,
        ...(chat.publishes.length && options.submitPublication && { publicationAvailable: true }),
      }),
      ...(taskGitLab?.perUser && { readOnlyChats: true as const }),
      ...(github && { githubAvailable: true }),
      ...additional,
      ...(options.taskModels && { taskModels: options.taskModels }),
      ...(options.subagents && { subagents: options.subagents }),
      ...(options.transcription && {
        transcription: { sampleRate: options.transcription.transcriber.sampleRate },
      }),
      tlas: (query.cursor ? [] : tlas)
        .map((tla) => ({
          key: tla.key,
          name: tla.name,
          description: tla.description,
          repos: tla.repos
            .filter(
              (repo) =>
                !search ||
                [tla.key, repo.name, repo.slug, repo.description, ...repo.aliases].some((s) =>
                  s.toLowerCase().includes(search),
                ),
            )
            .map((repo) => ({
              name: repo.name,
              slug: repo.slug,
              description: repo.description,
              aliases: repo.aliases,
              ...(chat && !editable(repo) && { readOnly: true }),
              scmProvider: repo.scmProvider,
              repoUrl: repositoryUrl(repo, options.gitlabUrl),
            })),
        }))
        .filter((tla) => !search || tla.repos.length),
    };
  }

  type Submission = Omit<CreateTaskRequest, "repo"> &
    Pick<
      CreateConversationRequest,
      | "repo"
      | "turn"
      | "contextRepos"
      | "projectId"
      | "workspaceRoute"
      | "environment"
      | "setupEnvironment"
      | "prepareEnvironment"
      | "editRepos"
    >;
  type Selection = NonNullable<Submission["contextRepos"]>[number];

  function selectedRepository(catalog: Repo[], ref: Selection) {
    const repo = catalog.find((r) => r.tlaKey === ref.tla && r.name === ref.repo);
    if (!repo)
      throw new HttpError(403, "forbidden", "Choose an accessible repository from your catalog.");
    return repo;
  }

  async function pin(user: string, repo: Repo, baseBranch?: string) {
    if (!options.privateRepositories)
      throw new HttpError(409, "conflict", "Repository access is unavailable.");
    const limit = AbortSignal.timeout(15000);
    let silent;
    try {
      return await currentRevision(options.privateRepositories, user, repo, limit, baseBranch);
    } catch (error) {
      // Provider errors can include private URLs and tokens: log only what kind it was.
      const reason =
        error instanceof RepositoryError
          ? error.code
          : error instanceof Error
            ? error.name
            : "unknown";
      silent = limit.aborted || reason === "unreachable";
      app.log.warn({ repoId: repo.id, reason }, "could not open a repository");
    }
    throw new HttpError(
      409,
      "conflict",
      silent
        ? readErrors.unreachable
        : "Could not open the selected repository. Check access and retry.",
    );
  }

  /** The repositories a project names, each one checked to open for this person. */
  async function projectRepositories(user: string, refs: Selection[]) {
    if (!refs.length) return [];
    const catalog = (await store.listReposForUser(user)).filter(enabledRepo);
    const repos = refs.map((ref) => selectedRepository(catalog, ref));
    await Promise.all(repos.map((repo) => pin(user, repo)));
    return repos;
  }

  function besides(primary: Repo, refs: Selection[], catalog: Repo[]) {
    const repos = refs.map((ref) => selectedRepository(catalog, ref));
    const seen = new Set([primary.id]);
    for (const repo of repos) {
      if (seen.has(repo.id))
        throw new HttpError(400, "invalid_request", "Choose each repository only once.");
      seen.add(repo.id);
    }
    return repos;
  }

  async function sources(
    user: string,
    primary: Repo,
    refs: Selection[],
    catalog: Repo[],
    existing: ChatSource[] = [],
  ): Promise<ChatSource[]> {
    return Promise.all(
      besides(primary, refs, catalog).map(async (repo) => {
        const { id, tlaId, tlaKey: tla, name, slug } = repo;
        const previous = existing.find(
          (r) =>
            r.id === id &&
            r.tlaId === tlaId &&
            r.slug === slug &&
            r.revision.provider === repo.scmProvider,
        );
        const revision = previous?.revision ?? (await pin(user, repo));
        return { id, tlaId, tla, repo: name, slug, revision };
      }),
    );
  }

  async function submit(principal: Principal, input: unknown, conversation = false) {
    // Keep the compatibility endpoint explicit about unsupported chat fields.
    if (
      !conversation &&
      input &&
      typeof input === "object" &&
      ("turn" in input ||
        "contextRepos" in input ||
        "projectId" in input ||
        "workspaceRoute" in input ||
        "environment" in input ||
        "editRepos" in input ||
        "setupEnvironment" in input ||
        "prepareEnvironment" in input)
    )
      throw new HttpError(400, "invalid_request", "Send chat turns to the conversations endpoint.");
    const body: Submission = conversation
      ? parse(createConversationSchema, input)
      : parse(createTaskRequestSchema, input);
    if (body.editRepos && !chat)
      throw new HttpError(
        409,
        "conflict",
        "Editing multiple repositories requires private editing.",
      );
    if (body.setupEnvironment) body.turn = { intent: "ask" };
    if (body.prepareEnvironment && !chat?.shell) {
      throw new HttpError(409, "conflict", "Environment preparation needs chat commands.");
    }
    if (body.model && !options.taskModels?.available.includes(body.model)) {
      throw new HttpError(400, "invalid_request", "Choose an available task model.");
    }
    if (!body.repo) {
      if (!conversation) throw new HttpError(400, "invalid_request", "Choose a repository.");
      body.turn ??= { intent: "ask" };
      checkTurn(body.turn, body.model ?? options.taskModels?.default, null);
      return queueTask(principal, body, undefined);
    }
    let repo;
    if (/^gitlab:/i.test(body.repo)) {
      if (body.tla)
        throw new HttpError(
          400,
          "invalid_request",
          "Use gitlab:group/project without a separate tla.",
        );
      if (!taskGitLab)
        throw new HttpError(
          403,
          "gitlab_unavailable",
          "Personal GitLab discovery is unavailable. Choose a saved repository.",
        );
      repo = await taskGitLab.select(
        principal.userId,
        parse(gitlabProjectPathSchema, body.repo.slice("gitlab:".length)),
        conversation ? "chat" : undefined,
      );
    } else {
      const catalog = (await store.listReposForUser(principal.userId)).filter(enabledRepo);
      repo =
        body.environment || body.setupEnvironment
          ? selectedRepository(catalog, { tla: body.tla!, repo: body.repo })
          : resolveRepo(catalog, body.repo, body.tla);
    }
    if (!repo) {
      throw new HttpError(
        400,
        "invalid_request",
        "Choose a repository from your catalog. Use TLA/repo if the name is ambiguous.",
      );
    }
    checkTurn(body.turn, body.model ?? options.taskModels?.default, repo);
    return queueTask(principal, body, repo);
  }

  async function queueTask(
    principal: Principal,
    body: Submission,
    repo: Repo | undefined,
    {
      jira,
      suggested,
    }: {
      jira?: { comment: string; key: string };
      suggested?: { id: string; title: string; request: RequestWork };
    } = {},
  ) {
    if (repo && !enabledRepo(repo))
      throw new HttpError(403, "provider_disabled", "Repository provider is disabled.");
    const catalog = body.contextRepos?.length
      ? (await store.listReposForUser(principal.userId)).filter(enabledRepo)
      : undefined;
    const targets = body.editRepos?.map((ref) => selectedRepository(catalog ?? [], ref));
    if (targets && (!editable(repo) || targets.some((r) => !editable(r))))
      throw new HttpError(
        403,
        "forbidden",
        "Select only writable repositories as working targets.",
      );
    // A chat is shown at once, and its first turn reads the code host. Only a launch that sets
    // up several chats, or works from the saved commits alone, has to have them here.
    const prepared =
      body.environment || body.setupEnvironment || body.prepareEnvironment || body.editRepos;
    const later = !prepared && !!options.privateRepositories;
    const [contextRepos, primary] = later
      ? []
      : await Promise.all([
          repo && catalog && body.contextRepos
            ? sources(principal.userId, repo, body.contextRepos, catalog)
            : undefined,
          repo &&
          (body.environment ||
            body.setupEnvironment ||
            (body.projectId && options.privateRepositories))
            ? pin(principal.userId, repo, body.baseBranch)
            : undefined,
        ]);
    const opening =
      later && repo
        ? { sources: besides(repo, body.contextRepos ?? [], catalog ?? []) }
        : undefined;
    const ticket = findTicket([body.prompt], options.ticketPattern);
    const { attachment, ...turn } = body.turn ?? {};
    const task = await store.createTask({
      ...(options.taskModels && { defaultModel: options.taskModels.default }),
      ...(jira && { jiraCommentId: jira.comment }),
      // The turn finds the commit of one repository by itself.
      ...((opening?.sources.length || suggested) && { opening }),
      ...(suggested && { suggestionId: suggested.id }),
      requesterId: principal.userId,
      ...(attachment?.kind === "uploads" && {
        uploads: {
          ids: attachment.ids,
          images: imageModels.includes(body.model ?? options.taskModels?.default ?? ""),
        },
      }),
      projectId: body.projectId,
      workspaceRoute: body.workspaceRoute ?? managedWorkspaceRoute,
      analystSessionId: principal.analystSessionId,
      environment: body.environment,
      ...(targets && { editRepoIds: targets.map((target) => target.id) }),
      requestId: body.requestId,
      maxActiveTasks: principal.isAdmin ? undefined : options.maxActiveTasks,
      repo,
      prompt: body.prompt,
      title: suggested
        ? suggested.title
        : body.setupEnvironment && repo
          ? ("Set up " + repo.name).slice(0, 120)
          : taskTitle(body.prompt, ticket) || ticket || body.prompt.slice(0, 120),
      state: {
        ...initialState(),
        ticket,
        hasOpeningTitle: true,
        ...turn,
        ...(suggested && { request: suggested.request }),
        ...(attachment && attachment.kind !== "uploads" && { attachment }),
        ...(primary &&
          repo && {
            baseBranch: primary.ref,
            baseSha: primary.sha,
            pinnedConversation: true,
            pinnedSlug: repo.slug,
            pinnedProvider: primary.provider,
          }),
      },
      options: {
        workflow: "conversation",
        ...(body.prepareEnvironment && { prepareEnvironment: true }),
        ...(body.setupEnvironment && { setupEnvironment: true }),
        ...(contextRepos && { contextRepos }),
        ...(jira && { jiraIssue: jira.key }),
        ...(body.model && { model: body.model }),
        ...(body.effort && { effort: body.effort }),
        ...(body.via && { startSource: body.via }),
        ...(body.baseBranch !== undefined && { baseBranch: body.baseBranch }),
      },
    });
    // Setup, preparation and linked edits have explicit environment or repository labels.
    const fixedTitle =
      suggested || body.setupEnvironment || body.prepareEnvironment || body.editRepos;
    if (options.titleModel && !task.replayed && !fixedTitle) {
      const pending = nameTask(task, ticket)
        .catch(() => app.log.warn({ taskId: task.id }, "Could not save task title"))
        .finally(() => naming.delete(pending));
      naming.add(pending);
    }
    return { task: await projectDetail(task, principal.userId), created: !task.replayed };
  }

  /** Starts a chat on the branch of an open request, so that its work is added to that request. */
  async function startSuggested(principal: Principal, chat: SuggestedChat) {
    const { suggestion, project, repo, others, work, input } = chat;
    const { model, effort, requestId } = input;
    if (model && !options.taskModels?.available.includes(model))
      throw new HttpError(400, "invalid_request", "Choose an available task model.");
    const select = (entry: Repo) => ({ tla: entry.tlaKey, repo: entry.name });
    return queueTask(
      principal,
      {
        requestId,
        prompt: chat.prompt,
        ...select(repo),
        ...(others.length && { contextRepos: others.map(select) }),
        projectId: project.id,
        turn: { intent: work.action === "fix" ? "edit" : "ask" },
        ...(model && { model }),
        ...(effort && { effort }),
      },
      repo,
      { suggested: { id: suggestion.id, title: suggestion.title, request: work } },
    );
  }

  const demo = options.jiraDemo;
  const deliver =
    demo &&
    registerJiraDemo(app, demo, {
      store,
      local: auth.id === "local",
      personalGitLab: options.jiraPersonalGitLab,
      selectGitLab: taskGitLab?.select.bind(taskGitLab),
      submit: async (principal, repo, prompt, comment, key) => {
        await queueTask(principal, { repo: repo.name, prompt, requestId: comment }, repo, {
          jira: { comment, key },
        });
      },
    });

  async function listTasks(principal: Principal, input: unknown): Promise<ListTasksResponse> {
    const query = parse(listTasksQuerySchema, input);
    const statuses = parseStatuses(query.status);
    let before: Date | undefined;
    if (query.before !== undefined) {
      before = new Date(query.before);
      if (Number.isNaN(before.getTime())) {
        throw new HttpError(400, "invalid_request", "before: expected an ISO 8601 timestamp.");
      }
    }
    let after;
    if (query.cursor !== undefined) {
      if (before) throw new HttpError(400, "invalid_request", "Use cursor or before, not both.");
      const [createdAt, id] = parse(taskCursor, query.cursor.split("|"));
      after = { createdAt, id };
    }
    if (query.scope === "others") return { tasks: [] };
    const tasks = await store.listTasksForUser(principal.userId, {
      limit: query.limit + 1,
      ...(after && { after }),
      ...(statuses && { statuses }),
      ...(query.archived && { archived: true }),
      ...(before && { before }),
    });
    const hasMore = tasks.length > query.limit;
    if (hasMore) tasks.pop();
    const last = tasks.at(-1);
    const nextCursor = hasMore && last ? `${last.createdAtExact}|${last.id}` : null;
    const older =
      query.includeActive && !statuses && !before && !after && last && hasMore
        ? await store.listTasksForUser(principal.userId, {
            after: { createdAt: last.createdAtExact, id: last.id },
            limit: query.limit,
            statuses: ["queued", "running", "awaiting_input"],
          })
        : undefined;
    // Sub-agents come with the chats that started them, whatever the page size.
    const agents = query.archived
      ? []
      : await store.listAgentsOf(
          principal.userId,
          [...tasks, ...(older ?? [])].map((task) => task.id),
        );
    const all = [...tasks, ...(older ?? []), ...agents];
    const activity = await taskActivity(
      store,
      query.includeActivity
        ? all
            .filter((task) => task.status === "running" || task.status === "queued")
            .map((task) => task.id)
        : [],
    );
    const project = (task: (typeof tasks)[number]) => {
      const row = toTaskDto(task, task.names, principal.userId, options.gitlabUrl);
      if (activity.has(task.id)) row.activity = activity.get(task.id);
      return row;
    };
    return {
      tasks: tasks.map(project),
      nextCursor,
      ...(older && { olderActive: older.map(project) }),
      ...(agents.length && { agents: agents.map(project) }),
    };
  }

  async function repositoryFiles(
    user: string,
    query: RepositoryFilesQuery,
    signal: AbortSignal,
  ): Promise<RepositoryFiles> {
    const repositories = options.privateRepositories;
    const unavailable = new HttpError(403, "forbidden", "Repository files are unavailable.");
    if (!repositories) throw unavailable;
    if ("taskId" in query) {
      const task = await store.getTaskForUser(query.taskId, user);
      if (!task || task.options.reviewOnly) throw new HttpError(404, "not_found", "No such task.");
      if ((task.options.scopeVersion ?? 0) !== query.version)
        throw new HttpError(409, "conflict", "The selected repositories have changed.");
      try {
        const workspace = managedWorkspaces({
          repositories,
          workingDraft: (task) => store.workingDraft(task),
          shell: false,
          publishes: () => false,
        });
        const { tools, repo } = await workspace.open(task, { receipts: [] }, signal);
        if (!repo || !enabledRepo(repo)) throw unavailable;
        const other = tools.contextRepositories?.[query.source - 1];
        const access = query.source === 0 ? tools.repository : other?.repository;
        if (!access) throw unavailable;
        return await listRepositoryFiles(
          access,
          signal,
          query.source === 0 ? tools.drafts.current : other?.draft,
        );
      } catch {
        throw unavailable;
      }
    }
    const repo = selectedRepository(
      (await store.listReposForUser(user)).filter(enabledRepo),
      query,
    );
    try {
      const access = repositories(
        {
          requesterId: user,
          tlaId: repo.tlaId,
          repoId: repo.id,
          options: { workflow: "conversation" },
          state: { ...initialState(), pinnedSlug: repo.slug, pinnedProvider: repo.scmProvider },
        },
        signal,
      );
      return await listRepositoryFiles(access, signal);
    } catch {
      throw unavailable;
    }
  }

  if (options.transcription) {
    await app.register(websocket, {
      options: {
        maxPayload: MAX_AUDIO_FRAME,
        // The token is offered as a protocol too, and is never sent back.
        handleProtocols: (offered) => offered.has(TRANSCRIPTION_PROTOCOL) && TRANSCRIPTION_PROTOCOL,
      },
    });
  }

  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        if (request.routeOptions.url?.startsWith(API_PREFIX + ROUTES.tasks)) {
          reply.header("cache-control", "private, no-store");
        }
        const mcp = request.routeOptions.url === API_PREFIX + ROUTES.mcp;
        // Only native clients. No browser origin is trusted to invoke tools.
        if (mcp && request.headers.origin !== undefined) {
          throw new HttpError(403, "forbidden", "Browser origins are not allowed for MCP.");
        }
        const principal = await auth.authenticate(
          {
            authorization:
              request.routeOptions.url === API_PREFIX + ROUTES.transcription
                ? (socketAuthorization(request) ?? request.headers.authorization)
                : request.headers.authorization,
            host: request.headers.host,
            origin: request.headers.origin,
          },
          mcp,
        );
        if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
        principals.set(request, principal);
      });

      api.get(ROUTES.tokenUsage, async (request, reply) => {
        const { timeZone } = parse(tokenUsageQuery, request.query);
        reply.header("cache-control", "private, no-store");
        return store.tokenUsage(principalOf(request).userId, timeZone);
      });

      if (auth.id === "token") {
        const tokenStarts = new RateLimiter(10, 10 * 60_000);
        api.get(ROUTES.mcpTokens, async (request, reply) => {
          reply.header("cache-control", "private, no-store");
          return (await store.listMcpTokens(principalOf(request).userId)).map(toMcpTokenDto);
        });
        api.post(ROUTES.mcpTokens, async (request, reply) => {
          const { userId } = principalOf(request);
          const { name } = parse(createMcpTokenSchema, request.body);
          if (!tokenStarts.take(userId)) {
            throw new HttpError(429, "rate_limited", "Too many token requests. Try again later.");
          }
          const token = generateMcpToken();
          const issued = await store.createMcpToken(userId, name, hashToken(token));
          reply.header("cache-control", "private, no-store").status(201);
          return { ...toMcpTokenDto(issued), token };
        });
        api.delete(`${ROUTES.mcpTokens}/:id`, async (request) => {
          const { id } = parse(idParams, request.params);
          if (!(await store.revokeMcpToken(principalOf(request).userId, id))) {
            throw new HttpError(404, "not_found", "No such MCP token.");
          }
          return { ok: true };
        });
      }

      api.route({
        method: ["GET", "DELETE"],
        url: ROUTES.mcp,
        handler: async (_request, reply) => reply.header("allow", "POST").status(405).send(),
      });

      api.post(ROUTES.mcp, async (request, reply) => {
        const principal = principalOf(request);
        reply.header("cache-control", "private, no-store");
        if (Array.isArray(request.body)) {
          throw new HttpError(400, "invalid_request", "Send one MCP message per request.");
        }
        // The transport needs protocol headers and the already parsed body, never
        // credentials or a user-controlled host. There is no loopback HTTP call.
        const headers = new Headers();
        for (const key of ["accept", "content-type", "mcp-protocol-version"]) {
          const value = request.headers[key];
          if (typeof value === "string") headers.set(key, value);
        }
        const message = new Request("http://localhost/v1/mcp", { method: "POST", headers });
        async function call<T>(operation: () => Promise<T>): Promise<T> {
          try {
            return await operation();
          } catch (error) {
            const known = publicError(error);
            if (known) throw new ApiError(known.status, known.code, known.message);
            request.log.error(error);
            throw new ApiError(500, "internal", "Internal error.");
          }
        }
        return handleMcpRequest(message, request.body, {
          catalog: (query) => call(() => catalog(principal.userId, query)),
          ...(github && {
            githubStatus: () => call(() => github.status()),
            addGitHubRepo: (slug: string) => call(() => github.add(principal.userId, slug)),
          }),
          createTask: (input) => call(async () => (await submit(principal, input)).task),
          listTasks: (input) => call(() => listTasks(principal, { ...input, scope: "mine" })),
          getTask: (id) =>
            call(async () => {
              const task = z.uuid().safeParse(id).success
                ? await store.getTaskForUser(id, principal.userId)
                : null;
              if (!task) throw new HttpError(404, "not_found", "No such task.");
              return projectDetail(task, principal.userId);
            }),
        });
      });

      registerPluginActions(api, ownTask, store, options.plugins?.jira, options.requestHosts);
      const { requestHosts, suggestions } = options;
      if (requestHosts && suggestions)
        await api.register(async (scope) =>
          registerSuggestions(scope, {
            store,
            hosts: requestHosts,
            pushes: (provider) =>
              !!options.submitPublication &&
              !!chat?.autoPublish &&
              chat.publishes.includes(provider),
            userOf: (request) => principalOf(request).userId,
            parse,
            wake: suggestions.wake,
            async existing(request, taskId) {
              const { userId } = principalOf(request);
              const task = await store.getTaskForUser(taskId, userId);
              if (!task) throw new HttpError(404, "not_found", "No such task.");
              return projectDetail(task, userId);
            },
            start: (request, chat) => startSuggested(principalOf(request), chat),
          }),
        );
      const memoryQuestions = new RateLimiter(20, 60_000);
      await api.register(async (scope) =>
        registerMemories(scope, {
          store,
          userOf: (request) => principalOf(request).userId,
          parse,
          model: options.memoryModel,
          allow: (user) => memoryQuestions.take(user),
        }),
      );
      await api.register(async (scope) =>
        registerSkills(scope, {
          store,
          userOf: (request) => principalOf(request).userId,
          ownTask,
          parse,
        }),
      );
      api.get(ROUTES.plugins, async (request, reply): Promise<PluginsResponse> => {
        reply.header("cache-control", "private, no-store");
        const user = principalOf(request).userId;
        const plugins = await Promise.all(
          pluginIds.map(
            async (id) =>
              (await options.plugins?.[id]?.status(user)) ?? {
                id,
                configured: false,
                connected: false,
              },
          ),
        );
        return { plugins };
      });
      for (const id of pluginIds) {
        api.post(ROUTES.connectPlugin(id), async (request, reply) => {
          const plugin = configuredPlugin(id);
          const user = principalOf(request).userId;
          if (!loginStarts.take(user))
            throw new HttpError(
              429,
              "rate_limited",
              "Too many connection attempts. Try again later.",
            );
          const result = await plugin.connect(user);
          reply.header("cache-control", "private, no-store");
          if ("demo" in result) return result;
          reply.header("set-cookie", result.cookie);
          return { url: result.url };
        });
        api.delete(ROUTES.plugin(id), async (request) => {
          await configuredPlugin(id).disconnect(principalOf(request).userId);
          return { ok: true };
        });
      }

      if (demo && deliver) {
        api.get(ROUTES.jira, async (request, reply) => {
          reply.header("cache-control", "private, no-store");
          return demo.board(principalOf(request).userId);
        });
        api.post(ROUTES.jira, async (request) => {
          const change = parse(jiraChangeSchema, request.body);
          const result = await demo.change(principalOf(request).userId, change);
          if (
            result.commentId &&
            change.action === "comment" &&
            /^@Codi-Integration\b/i.test(change.body)
          )
            await deliver(result.commentId);
          return { id: result.id };
        });
      }

      api.get("/me", async (request, reply): Promise<MeResponse> => {
        reply.header("cache-control", "private, no-store");
        const principal = principalOf(request);
        const user = await store.getUser(principal.userId);
        if (!user) throw new HttpError(401, "unauthorized", "Unknown account.");
        return {
          user: {
            id: principal.userId,
            email: principal.email,
            displayName: principal.displayName,
            isAdmin: principal.isAdmin,
          },
          ...(options.gitlabEnabled === false && { gitlabAvailable: false }),
          ...(demo && { jiraDemo: true }),
          seesAllTasks: false,
          ...(options.analyst &&
            principal.gitlabSession && {
              analyst: {
                connected: !!principal.analystSessionId,
                rootRedirectUri: options.analyst.rootRedirectUri,
              },
            }),
          ...(reviews && (await reviews.available(principal.userId)) && { reviewsAvailable: true }),
        };
      });

      const analyst = options.analyst;
      if (analyst) {
        function gitlabPrincipal(request: FastifyRequest) {
          const principal = principalOf(request);
          if (!principal.gitlabSession)
            throw new HttpError(
              403,
              "analyst_access",
              "Sign in with GitLab to connect Codebase Analyst.",
            );
          return principal;
        }
        api.get(ROUTES.analyst, async (request, reply) => {
          gitlabPrincipal(request);
          reply.header("cache-control", "private, no-store");
          return analyst.config();
        });
        api.post(ROUTES.analyst, async (request) => {
          const principal = gitlabPrincipal(request);
          if (!loginStarts.take(principal.userId))
            throw new HttpError(
              429,
              "rate_limited",
              "Too many connection attempts. Try again later.",
            );
          const token = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
          if (!token) throw new HttpError(403, "analyst_access", "Invalid session.");
          return analyst.connect(
            principal,
            hashToken(token),
            parse(oidcLoginRequestSchema, request.body),
          );
        });
      }

      api.get("/catalog", (request, reply) => {
        reply.header("cache-control", "private, no-store");
        return catalog(principalOf(request).userId, parse(catalogQuerySchema, request.query));
      });

      if (options.transcription) {
        registerTranscription(
          api,
          options.transcription,
          (request) => principalOf(request).userId,
          (user, query, signal) =>
            repositoryFiles(user, query, AbortSignal.any([signal, AbortSignal.timeout(15000)])),
        );
      }

      api.get(ROUTES.repositoryFiles, (request, reply): Promise<RepositoryFiles> => {
        reply.header("cache-control", "private, no-store");
        return repositoryFiles(
          principalOf(request).userId,
          parse(repositoryFilesQuerySchema, request.query),
          AbortSignal.timeout(15000),
        );
      });

      if (reviews) {
        api.register(async (routes) => {
          routes.addHook("onRequest", async (_, reply) => {
            reply.header("cache-control", "private, no-store");
          });
          routes.get(ROUTES.reviews, (request) => {
            const { role, page } = parse(reviewListQuery, request.query);
            return reviews.list(principalOf(request).userId, role, page);
          });
          routes.post(ROUTES.reviewLink, (request) =>
            reviews.open(principalOf(request).userId, parse(reviewLinkSchema, request.body).url),
          );
          routes.post(ROUTES.reviewDetail, (request) =>
            reviews.detail(principalOf(request).userId, parse(reviewDetailQuery, request.body)),
          );
          routes.post(ROUTES.reviewDiff, (request) =>
            reviews.diff(principalOf(request).userId, parse(reviewPinSchema, request.body)),
          );
          routes.post(ROUTES.discussionAction, (request) =>
            reviews.discussionAction(
              principalOf(request).userId,
              parse(discussionActionSchema, request.body),
            ),
          );
          routes.post(ROUTES.reviewDiscussions, (request) => {
            const { pin, page } = parse(discussionQuery, request.body);
            return reviews.discussions(principalOf(request).userId, pin, page);
          });
          routes.post(ROUTES.reviewTrace, (request) => {
            const { pin, ref } = parse(reviewTraceQuery, request.body);
            return reviews.trace(principalOf(request).userId, pin, ref);
          });
          routes.post(ROUTES.reviewFix, (request) => {
            if (!chat) throw new HttpError(409, "editing_disabled", "Editing is unavailable.");
            return reviews.fix(principalOf(request).userId, parse(reviewFixSchema, request.body));
          });
          routes.post(ROUTES.reviewAsk, (request) => {
            const principal = principalOf(request);
            return reviews.ask(
              principal.userId,
              parse(reviewQuestionSchema, request.body),
              principal.isAdmin ? undefined : options.maxActiveTasks,
            );
          });
        });
      }

      api.get(ROUTES.projects, async (request, reply) => {
        reply.header("cache-control", "private, no-store");
        return store.projects(principalOf(request).userId);
      });
      api.post(ROUTES.projects, async (request) => {
        const user = principalOf(request).userId;
        const body = parse(saveProjectSchema, request.body);
        return store.saveProject(user, body, await projectRepositories(user, body.repositories));
      });
      // Clients from before projects delete them as environments.
      for (const path of ["/projects/:id", "/environments/:id"])
        api.delete(path, async (request) => {
          const { id } = parse(idParams, request.params);
          const { version } = parse(deleteProjectQuerySchema, request.query);
          await store.deleteProject(principalOf(request).userId, id, version);
          return { ok: true };
        });
      // Those clients refuse a project without repositories, and any field they do not know.
      const environment = (project: Project): WorkspaceEnvironment => {
        const { id, name, version, profile, repositories, instructions } = project;
        return { id, name, version, profile, repositories, ...(instructions && { instructions }) };
      };
      api.get("/environments", async (request, reply) => {
        reply.header("cache-control", "private, no-store");
        const projects = await store.projects(principalOf(request).userId);
        return projects.filter((project) => project.repositories.length).map(environment);
      });
      api.post("/environments", async (request) => {
        const user = principalOf(request).userId;
        const body = parse(saveEnvironmentSchema, request.body);
        const repos = await projectRepositories(user, body.repositories);
        return environment(await store.saveProject(user, body, repos));
      });
      api.get("/chat-projects", async (request) => ({
        projects: await store.chatProjects(principalOf(request).userId),
      }));
      api.post("/chat-projects", async (request) =>
        store.saveChatProject(
          principalOf(request).userId,
          parse(saveChatProjectSchema, request.body),
        ),
      );
      api.delete("/chat-projects/:id", async (request) => {
        await store.deleteChatProject(
          principalOf(request).userId,
          parse(idParams, request.params).id,
        );
        return { ok: true };
      });
      api.put("/conversations/:id/repositories", async (request) => {
        const task = await ownTask(request);
        if (task.options.workflow !== "conversation" || task.options.reviewOnly)
          throw new HttpError(404, "not_found", "No such chat.");
        if (task.options.setupEnvironment)
          throw new HttpError(409, "conflict", "Start a new setup chat to change repositories.");
        const { version, repositories, expected } = parse(setChatRepositoriesSchema, request.body);
        if (
          !TERMINAL_STATUSES.includes(task.status) ||
          (task.options.scopeVersion ?? 0) !== version
        )
          throw new HttpError(
            409,
            "conflict",
            "Wait for the chat to finish and review the latest repositories.",
          );
        const user = task.requesterId;
        const catalog = (await store.listReposForUser(user)).filter(enabledRepo);
        const primary = selectedRepository(catalog, repositories[0]!);
        if (task.repoId && task.repoId !== primary.id)
          throw new HttpError(409, "conflict", "The working repository cannot change.");
        const context = await sources(
          user,
          primary,
          repositories.slice(1),
          catalog,
          task.options.contextRepos,
        );
        const revision = task.repoId ? undefined : await pin(user, primary);
        if (
          expected &&
          (!revision ||
            primary.readOnly ||
            primary.slug !== expected.slug ||
            primary.scmProvider !== expected.provider ||
            (expected.sha && expected.sha !== revision.sha))
        )
          throw new HttpError(
            409,
            "conflict",
            "The repository or revision changed. Check the latest code before continuing.",
          );
        return detail(
          await store.setChatRepositories(
            user,
            task.id,
            version,
            primary,
            context,
            revision,
            expected?.turn,
          ),
          request,
        );
      });
      api.post("/chat-uploads", { bodyLimit: 2 * 1024 * 1024 }, async (request, reply) => {
        const { userId } = principalOf(request);
        const file = parse(chatFileSchema, request.body);
        // Validate the pixels and content now. Model compatibility and combined
        // limits depend on the final selection and are checked when claiming.
        const problem = attachmentProblem({ kind: "files", files: [file] }, true);
        if (problem) throw new HttpError(422, "invalid_attachment", problem);
        const upload = await store.uploadChatFile(userId, file);
        const discard = () => {
          if (!reply.raw.writableFinished)
            void store
              .discardChatUpload(userId, upload.id)
              .catch(() => app.log.warn("Could not discard cancelled upload"));
        };
        if (reply.raw.destroyed) discard();
        else reply.raw.once("close", discard);
        return reply.header("Cache-Control", "private, no-store").status(201).send(upload);
      });
      api.delete("/chat-uploads/:id", async (request) => {
        const { id } = parse(z.object({ id: z.uuid() }), request.params);
        await store.discardChatUpload(principalOf(request).userId, id);
        return { ok: true };
      });

      // Older clients can still include normalized chat files inline.
      const chatBody = { bodyLimit: 5 * 1024 * 1024 };
      api.post("/conversations", chatBody, async (request, reply) => {
        const { task, created } = await submit(principalOf(request), request.body, true);
        return reply.status(created ? 201 : 200).send(task);
      });

      api.post("/tasks", async (request, reply) => {
        const { task, created } = await submit(principalOf(request), request.body);
        return reply.status(created ? 201 : 200).send(task);
      });

      api.get("/tasks", (request) => listTasks(principalOf(request), request.query));

      api.get("/chat-requests", async (request, reply): Promise<ChatRequests> => {
        const { userId } = principalOf(request);
        reply.header("Cache-Control", "private, no-store");
        return options.requests?.ofChats(userId, AbortSignal.timeout(15000)) ?? { requests: [] };
      });

      api.get("/tasks/stream", async (request, reply) => {
        const { userId } = principalOf(request);
        reply.hijack();
        const response = reply.raw;
        response.writeHead(200, STREAM_HEADERS);
        const send = (update: TaskUpdate) => {
          if (!response.write(`data: ${JSON.stringify(update)}\n\n`)) {
            // Bound buffering for slow consumers. Reconnection starts with a snapshot.
            if (response.writableLength > 1024 * 1024) response.destroy();
          }
        };
        const off = hub.watch({ userId, send, close: () => close() });
        const ping = setInterval(() => {
          response.write(": ping\n\n");
        }, pingIntervalMs);
        const close = () => {
          clearInterval(ping);
          off();
          openStreams.delete(close);
          response.end();
        };
        openStreams.add(close);
        response.once("close", close);
        if (response.destroyed) close();
        else send({ kind: "sync" });
      });

      api.get("/tasks/:id", async (request) => detail(await ownTask(request), request));

      if (sideChats) {
        const sideTask = async (request: FastifyRequest) => {
          const task = await ownTask(request);
          if (task.options.reviewOnly) throw new HttpError(404, "not_found", "No such task.");
          return task;
        };
        api.get("/tasks/:id/side-chats", async (request) => {
          const task = await sideTask(request);
          const history = await sideChats.history(
            task,
            parse(sideChatQuerySchema, request.query).chatId,
          );
          return { ...history, models: options.taskModels };
        });
        api.post("/tasks/:id/side-chats", async (request) => {
          const task = await sideTask(request);
          const input = parse(sideQuestionSchema, request.body);
          if (input.model && !options.taskModels?.available.includes(input.model))
            throw new HttpError(400, "invalid_request", "Choose an available chat model.");
          return sideChats.ask(task, input);
        });
      }

      api.get("/tasks/:id/events", async (request): Promise<EventsResponse> => {
        const task = await ownTask(request);
        const query = parse(eventsQuerySchema, request.query);
        const events = await store.listEvents(task.id, query.after, query.limit);
        return { events: events.map(toEventDto) };
      });

      /** Of the repository the chat works in, or of another one it holds. */
      async function draft(
        chatTask: Task,
        action?: DraftAction,
        { tla, repo }: z.infer<typeof taskRepositoryQuerySchema> = {},
        summary = false,
      ) {
        const known = repo && chatTask.repoId ? await store.getRepo(chatTask.repoId) : null;
        const elsewhere = repo && !(known?.tlaKey === tla && known?.name === repo);
        const source = elsewhere
          ? chatTask.options.contextRepos?.find((r) => r.tla === tla && r.repo === repo)
          : undefined;
        if (elsewhere && !source)
          throw new HttpError(404, "not_found", "This chat does not hold that repository.");
        const task = source
          ? {
              ...chatTask,
              repoId: source.id,
              tlaId: source.tlaId,
              state: {
                ...parseState(chatTask.state),
                baseBranch: source.revision.ref,
                baseSha: source.revision.sha,
                pinnedConversation: true,
                pinnedSlug: source.slug,
                pinnedProvider: source.revision.provider,
              },
            }
          : chatTask;
        if (
          task.options.workflow !== "conversation" ||
          !supportsWorkspaceRoute([managedWorkspaceRoute], task.workspaceRoute) ||
          !options.privateRepositories ||
          !options.storeDraft ||
          (action && (!chat || task.options.setupEnvironment))
        )
          throw new HttpError(409, "conflict", "Drafts are unavailable.");
        const access = options.privateRepositories(task, AbortSignal.timeout(15000));
        const { baseSha, baseBranch } = parseState(task.state);
        let head: string | null = null;
        try {
          if (!summary && baseSha && baseBranch) {
            head = (await access.resolve(baseBranch).catch(() => null))?.sha ?? null;
            // A missing branch must not hide a still-authorized pinned commit.
            if (!head) await access.open();
          }
          await access.authorize();
        } catch {
          throw new HttpError(403, "forbidden", "Repository access unavailable.");
        }
        const changes = await options.storeDraft(
          task.id,
          task.requesterId,
          head,
          action,
          source?.id,
        );
        if (changes.draft && !chat) changes.draft.editable = false;
        if (
          changes.draft?.editable &&
          options.submitPublication &&
          chat?.publishes.includes(changes.draft.base.provider)
        )
          changes.draft.publishable = true;
        return summary ? summarizeChanges(changes) : changes;
      }
      api.post("/tasks/:id/publication", async (request) => {
        const task = await ownTask(request);
        const input = parse(publicationActionSchema, request.body);
        if (
          !options.submitPublication ||
          task.options.workflow !== "conversation" ||
          task.options.setupEnvironment
        )
          throw new HttpError(409, "conflict", "Publication unavailable.");
        if (input.action !== "stop") {
          const changes = await draft(
            task,
            undefined,
            parse(taskRepositoryQuerySchema, request.query),
          );
          if (input.action !== "reconcile" && !changes.draft?.publishable)
            throw new HttpError(409, "conflict", "Publication unavailable.");
          if (input.action === "prepare") requireCurrentBranch(changes);
        }
        await options.submitPublication(task.id, task.requesterId, input);
        return draft((await store.getTask(task.id))!);
      });
      api.post("/tasks/:id/draft", async (request) =>
        draft(
          await ownTask(request),
          parse(draftActionSchema, request.body),
          parse(taskRepositoryQuerySchema, request.query),
        ),
      );
      api.get("/tasks/:id/source", async (request, reply): Promise<CitedFile> => {
        const task = await ownTask(request);
        const { seq, index } = parse(citedFileQuerySchema, request.query);
        const missing = new HttpError(404, "not_found", "This source is unavailable.");
        if (
          task.options.workflow !== "conversation" ||
          !supportsWorkspaceRoute([managedWorkspaceRoute], task.workspaceRoute) ||
          !options.privateRepositories
        )
          throw missing;
        // Resolve only a saved citation. The caller cannot supply a file path or revision.
        const [event] = await store.listEvents(task.id, seq - 1, 1);
        if (!event || event.seq !== seq) throw missing;
        const answer = conversationEventSchema.safeParse(toEventDto(event)).data;
        if (answer?.type !== "task.completed") throw missing;
        const citation = answer.payload.citations?.[index];
        if (!citation) throw missing;
        const signal = AbortSignal.timeout(15000);
        reply.header("Cache-Control", "private, no-store");
        // A discovery citation belongs to its answer, even after the owner
        // has chosen a different project to work in.
        if (citation.discovery) {
          if (!options.discovery || citation.draftRevision) throw missing;
          try {
            const access = options
              .discovery(task.requesterId, signal)
              .access(citation.discovery, citation.sha);
            return await readCitedFile(access, citation, signal);
          } catch {
            throw missing;
          }
        }
        if (!task.repoId) throw missing;
        // The chat may work elsewhere since. A commit exists in one of its repositories.
        const working = await store.getRepo(task.repoId);
        const places = [
          { name: working && working.tlaKey + "/" + working.name, context: undefined },
          ...(task.options.contextRepos ?? []).map((context) => ({
            name: context.tla + "/" + context.repo,
            context,
          })),
        ].filter(({ name }) => !citation.repository || name === citation.repository);
        for (const { context } of places) {
          try {
            const access = options.privateRepositories(
              {
                requesterId: task.requesterId,
                repoId: context?.id ?? task.repoId,
                tlaId: context?.tlaId ?? task.tlaId,
                options: { workflow: "conversation" },
                state: {
                  ...parseState(task.state),
                  baseSha: citation.sha,
                  ...(context && {
                    baseBranch: context.revision.ref,
                    pinnedSlug: context.slug,
                    pinnedProvider: context.revision.provider,
                  }),
                },
              },
              signal,
            );
            const draft = citation.draftRevision
              ? await options.citedDraft?.(task.id, citation.draftRevision)
              : undefined;
            return await readCitedFile(access, citation, signal, draft);
          } catch {
            // Try the next one.
          }
        }
        throw missing;
      });

      api.get("/tasks/:id/requests", async (request, reply): Promise<RepositoryRequests> => {
        const task = await ownTask(request);
        const repo = task.repoId ? await store.getRepo(task.repoId) : null;
        if (!requestsProvider(task, task.requesterId, repo))
          throw new HttpError(404, "not_found", "This repository lists no requests here.");
        reply.header("Cache-Control", "private, no-store");
        return options.requests!.list(
          task,
          parse(repositoryRequestsQuery, request.query),
          AbortSignal.timeout(15000),
        );
      });

      api.get(
        "/tasks/:id/requests/:number",
        async (request, reply): Promise<RepositoryRequestDetail> => {
          const task = await ownTask(request);
          const repo = task.repoId ? await store.getRepo(task.repoId) : null;
          if (!requestsProvider(task, task.requesterId, repo))
            throw new HttpError(404, "not_found", "This repository lists no requests here.");
          const { number } = parse(
            z.object({ number: requestNumberSchema }),
            request.params as Record<string, unknown>,
          );
          reply.header("Cache-Control", "private, no-store");
          return options.requests!.read(task, number, AbortSignal.timeout(15000));
        },
      );

      api.get("/tasks/:id/changes", async (request): Promise<TaskChanges> => {
        const task = await ownTask(request);
        if (task.options.workflow === "conversation" && options.storeDraft) {
          const { summary, ...repository } = parse(taskChangesQuerySchema, request.query);
          return draft(task, undefined, repository, !!summary);
        }
        const checkpoint = await store.loadCheckpoint(task.id);
        const { baseBranch, baseSha, pullRequest, branch } = parseState(task.state);
        return {
          baseBranch,
          baseSha: checkpoint?.baseSha ?? baseSha,
          branch:
            task.result && "branch" in task.result
              ? task.result.branch
              : (pullRequest?.branch ?? branch),
          files: parseChanges(checkpoint?.patch ?? ""),
        };
      });

      api.get("/tasks/:id/events/stream", async (request, reply) => {
        const task = await ownTask(request);
        const query = parse(eventsQuerySchema.pick({ after: true }), request.query);
        // A reconnecting EventSource says where it got to; that beats the query string.
        const lastEventId = Number(request.headers["last-event-id"]);
        let cursor =
          request.headers["last-event-id"] !== undefined &&
          Number.isSafeInteger(lastEventId) &&
          lastEventId >= 0
            ? lastEventId
            : query.after;

        reply.hijack();
        const response = reply.raw;
        response.writeHead(200, STREAM_HEADERS);
        response.write(": connected\n\n");

        // Mutated from callbacks while the loop below is suspended.
        const stream = { closed: false, dirty: false, wake: null as (() => void) | null };
        const poke = () => {
          stream.dirty = true;
          stream.wake?.();
        };
        const close = () => {
          stream.closed = true;
          poke();
        };
        const unsubscribe = hub.subscribe(task.id, poke);
        // EventHub wakes every cursor after a database listener reconnect.
        const ping = setInterval(() => {
          response.write(": ping\n\n");
        }, pingIntervalMs);
        openStreams.add(close);
        request.raw.on("close", close);
        // A client that left while the task was looked up closed before anyone listened.
        if (request.raw.destroyed) close();

        try {
          while (!stream.closed) {
            stream.dirty = false;
            for (;;) {
              const events = await store.listEvents(task.id, cursor, STREAM_BATCH);
              for (const event of events) {
                response.write(
                  `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(toEventDto(event))}\n\n`,
                );
                cursor = event.seq;
              }
              if (stream.closed || events.length < STREAM_BATCH) break;
            }
            if (!stream.closed && !stream.dirty) {
              await new Promise<void>((resolve) => {
                stream.wake = resolve;
              });
              stream.wake = null;
            }
          }
        } catch (error) {
          request.log.error(error, "event stream failed");
        } finally {
          clearInterval(ping);
          unsubscribe();
          openStreams.delete(close);
          response.end();
        }
      });

      api.post("/tasks/:id/reply", async (request) => {
        const task = await ownTask(request);
        requireConversation(task);
        const body = parse(replyRequestSchema, request.body);
        const pending = await store.getPendingInput(task.id);
        if (!pending) throw new HttpError(409, "conflict", "This task is not waiting for input.");
        if (body.inputId !== undefined && body.inputId !== pending.id) {
          throw new HttpError(409, "conflict", "That question is no longer the pending one.");
        }
        const answer: InputAnswer = {
          ...(body.choice !== undefined && { choice: body.choice }),
          ...(body.text !== undefined && { text: body.text }),
          ...(body.decisions !== undefined && {
            decisions: body.decisions.map((d) => ({
              findingId: d.findingId,
              decision: d.decision,
              ...(d.note !== undefined && { note: d.note }),
            })),
          }),
        };
        const problem = validateAnswer(pending, answer);
        if (problem) throw new HttpError(422, "invalid_answer", problem);
        await store.answerInput(task.id, pending.id, answer);
        return detail((await store.getTask(task.id)) ?? task, request);
      });

      api.get("/tasks/:id/messages/:seq/files", async (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        const task = await ownTask(request);
        const { seq } = parse(
          z.object({ seq: z.coerce.number().int().positive() }),
          request.params,
        );
        const files = await store.messageFiles(task.id, seq);
        if (!files) throw new HttpError(404, "not_found", "Attachment previews are unavailable.");
        return files;
      });

      api.get("/tasks/:id/documents", async (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        return store.documents.list((await ownTask(request)).id);
      });
      api.get("/tasks/:id/documents/:documentId", async (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        const task = await ownTask(request);
        const { documentId } = parse(z.object({ documentId: z.uuid() }), request.params);
        const { version } = parse(documentQuerySchema, request.query);
        const document = await store.documents.read(task.id, { id: documentId }, version);
        if (!document) throw new HttpError(404, "not_found", "No such document.");
        return document;
      });

      const shareable = async (request: FastifyRequest): Promise<Task> => {
        const task = await ownTask(request);
        const { workflow, reviewOnly, setupEnvironment } = task.options;
        if (workflow !== "conversation" || reviewOnly || setupEnvironment || task.agent)
          throw new HttpError(409, "conflict", "This chat cannot be shared.");
        return task;
      };
      api.get("/tasks/:id/share", async (request): Promise<ChatShare> => {
        return store.shares.state((await shareable(request)).id);
      });
      api.put("/tasks/:id/share", async (request): Promise<ChatShare> => {
        const { id } = await shareable(request);
        await store.shares.share(id, parse(shareChatSchema, request.body).through);
        return store.shares.state(id);
      });
      api.delete("/tasks/:id/share", async (request): Promise<ChatShare> => {
        const { id } = await shareable(request);
        await store.shares.stop(id);
        return store.shares.state(id);
      });
      // The only way to read any part of another person's chat. Everyone here is signed in.
      api.get("/shared-chats/:token", async (request, reply): Promise<SharedChat> => {
        reply.header("Cache-Control", "private, no-store");
        const token = shareTokenSchema.safeParse((request.params as { token?: unknown }).token);
        const chat = token.success
          ? await store.shares.read(token.data, principalOf(request).userId)
          : null;
        if (!chat) throw new HttpError(404, "not_found", "This chat is not shared.");
        return chat;
      });

      // A message to the task. Once it has stopped, the message starts its next turn,
      // with everything it already knows. While it works, the message steers the
      // turn in progress unless explicitly queued for the next turn.
      api.post("/tasks/:id/messages", chatBody, async (request) => {
        const task = await ownTask(request);
        requireConversation(task);
        requireOwnChat(task);
        const body = parse(sendMessageRequestSchema, request.body);
        if (body.sideChatId && !sideChats)
          throw new HttpError(409, "conflict", "Side chats are disabled.");
        if (
          task.options.setupEnvironment &&
          body.turn &&
          (body.turn.intent !== "ask" || body.turn.approvedPlanId || body.turn.attachment)
        )
          throw new HttpError(409, "conflict", "Project setup accepts read-only questions.");
        if (task.status === "awaiting_input") {
          throw new HttpError(
            409,
            "conflict",
            "This task is waiting for an answer to its question. Reply to that first.",
          );
        }
        if (task.status === "running" && task.cancelRequested) {
          throw new HttpError(409, "conflict", "This task is being cancelled.");
        }
        // The store checks again under a lock, against the task as it is then.
        if (body.turn) {
          if (!body.requestId)
            throw new HttpError(400, "invalid_request", "Choose a chat and include a request ID.");
          if (body.turn.model && !options.taskModels?.available.includes(body.turn.model))
            throw new HttpError(400, "invalid_request", "Choose an available chat model.");
          // A draft is published from its own repository, wherever the chat works now.
          const repoId =
            (body.turn.publicationRevision &&
              (await store.draftRepository(task.id, body.turn.publicationRevision))) ||
            task.repoId;
          const repo = repoId
            ? (await store.listReposForUser(task.requesterId)).find((r) => r.id === repoId)
            : null;
          if (repo === undefined)
            throw new HttpError(403, "forbidden", "Repository access is unavailable.");
          checkTurn(body.turn, body.turn.model ?? task.options.model, repo);
          if (
            body.turn.publicationRevision &&
            (!repo ||
              repo.readOnly ||
              !options.submitPublication ||
              !chat?.publishes.includes(repo.scmProvider) ||
              !options.storeDraft ||
              !options.privateRepositories ||
              task.options.setupEnvironment ||
              !supportsWorkspaceRoute([managedWorkspaceRoute], task.workspaceRoute))
          )
            throw new HttpError(409, "conflict", "Publication unavailable.");
          if (body.turn.publicationRevision && repo)
            requireCurrentBranch(
              await draft(
                task,
                undefined,
                repoId === task.repoId ? {} : { tla: repo.tlaKey, repo: repo.name },
              ),
            );
        }
        const posted = await store.postMessage(
          task.id,
          body.text,
          body.requestId,
          body.turn,
          body.scopeVersion,
          body.queue,
          body.sideChatId ? { sideChatId: body.sideChatId } : undefined,
          principalOf(request).analystSessionId,
          imageModels,
        );
        // A chat that is worked on again belongs back in the lists.
        return detail(task.archivedAt ? await store.setArchived(task.id, false) : posted, request);
      });

      api.post("/tasks/:id/messages/queue", async (request) => {
        const task = await ownTask(request);
        const input = parse(queuedMessageActionSchema, request.body);
        if (input.action !== "remove") {
          requireConversation(task);
          requireOwnChat(task);
        }
        return detail(
          await store.actOnQueuedMessage(task.id, input, principalOf(request).analystSessionId),
          request,
        );
      });

      api.post("/tasks/:id/workspace/extend", async (request) => {
        const task = await ownTask(request);
        const { expiresAt } = parse(workspaceWindowSchema, request.body);
        return detail(await store.extendWorkspace(task.id, expiresAt), request);
      });

      api.post("/tasks/:id/workspace/release", async (request) => {
        const task = await ownTask(request);
        const { expiresAt } = parse(workspaceWindowSchema, request.body);
        return detail(await store.releaseWorkspace(task.id, expiresAt), request);
      });

      api.post("/tasks/:id/cancel", async (request) => {
        const task = await ownTask(request);
        return detail(await store.requestCancel(task.id), request);
      });

      api.post("/tasks/:id/archive", async (request) => {
        const task = await ownTask(request);
        const { archived } = parse(archiveTaskRequestSchema, request.body);
        return detail(await store.setArchived(task.id, archived), request);
      });

      api.post("/tasks/:id/title", async (request) => {
        const task = await ownTask(request);
        const { title } = parse(renameTaskRequestSchema, request.body);
        return detail(await store.renameTask(task.id, title), request);
      });

      api.delete("/tasks/:id", async (request) => {
        const task = await ownTask(request);
        await store.deleteTask(task.id);
        return { ok: true as const };
      });

      // Everyone sees every runner, because they share the limit; the task on it, only
      // those who may look at that task.
      const runnerDto = async (
        runner: RunnerRecord,
        userId: string,
        names: NameLookup,
        startGraceMs: number,
      ): Promise<RunnerDto> => {
        const task = runner.taskId ? await store.getTaskForUser(runner.taskId, userId) : null;
        const work =
          task?.status === "running"
            ? await store.currentWork(task.id)
            : { step: null, tool: null };
        const state = runnerState(runner, startGraceMs);
        return {
          id: runner.id,
          state,
          ...(state === "running" &&
            task?.warmRunnerId === runner.id &&
            task.warmExpiresAt && { warmExpiresAt: task.warmExpiresAt }),
          task: task
            ? {
                id: task.id,
                title: task.title,
                status: task.status,
                phase: task.phase,
                ...work,
                requester: await names.person(task.requesterId),
                mine: task.requesterId === userId,
              }
            : null,
          othersTask: runner.taskId !== null && !task,
          startedAt: runner.startedAt.toISOString(),
          seenAt: runner.seenAt?.toISOString() ?? null,
          endedAt: runner.endedAt?.toISOString() ?? null,
          cpus: runner.cpus,
          cpuPercent: runner.cpuPercent,
          memUsedMb: runner.memUsedMb,
          memLimitMb: runner.memLimitMb,
          memPeakMb: runner.memPeakMb,
          cpuPeakPercent: runner.cpuPeakPercent,
        };
      };

      api.get("/runners", async (request): Promise<RunnersResponse> => {
        const { dispatch } = options;
        if (!dispatch) throw new HttpError(404, "not_found", "Not found.");
        const { userId } = principalOf(request);
        const [records, { queued }] = await Promise.all([
          store.listRunners(),
          store.queueSnapshot(1000),
        ]);
        const names = new NameLookup(store);
        const runners = await Promise.all(
          records.map((runner) => runnerDto(runner, userId, names, dispatch.startGraceMs)),
        );
        return { max: dispatch.max, queued: queued.length, service: dispatch.usage(), runners };
      });

      api.get("/runners/history", async (request): Promise<RunnerHistoryResponse> => {
        const { dispatch } = options;
        if (!dispatch) throw new HttpError(404, "not_found", "Not found.");
        const { userId } = principalOf(request);
        const query = parse(runnerHistoryQuerySchema, request.query);
        const names = new NameLookup(store);
        const toDtos = (records: RunnerRecord[]) =>
          Promise.all(
            records.map((runner) => runnerDto(runner, userId, names, dispatch.startGraceMs)),
          );

        if (query.task !== undefined) {
          // Whose containers a task had says something about it: only to those who may see it.
          if (!(await store.getTaskForUser(query.task, userId))) {
            throw new HttpError(404, "not_found", "No such task.");
          }
          return {
            runners: await toDtos(await store.runnersForTask(query.task)),
            nextCursor: null,
          };
        }

        let after: { startedAt: Date; id: string } | undefined;
        if (query.cursor !== undefined) {
          const bar = query.cursor.indexOf("|");
          const startedAt = new Date(query.cursor.slice(0, bar));
          if (bar < 0 || Number.isNaN(startedAt.getTime())) {
            throw new HttpError(400, "invalid_request", "cursor: not one this API handed out.");
          }
          after = { startedAt, id: query.cursor.slice(bar + 1) };
        }
        const records = await store.runnerHistory({ limit: query.limit, ...(after && { after }) });
        const last = records.at(-1);
        return {
          runners: await toDtos(records),
          nextCursor:
            last && records.length === query.limit
              ? `${last.startedAt.toISOString()}|${last.id}`
              : null,
        };
      });

      api.get("/runners/:id", async (request): Promise<RunnerDetailResponse> => {
        const { dispatch } = options;
        if (!dispatch) throw new HttpError(404, "not_found", "Not found.");
        const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
        const record = await store.getRunner(id);
        if (!record) throw new HttpError(404, "not_found", "No such container, or it is gone.");
        const { userId } = principalOf(request);
        const [runner, raw] = await Promise.all([
          runnerDto(record, userId, new NameLookup(store), dispatch.startGraceMs),
          store.runnerSamples(id),
        ]);

        // The tasks it worked on, each asked about once.
        const spans = new Map<string, { from: Date; to: Date }>();
        for (const sample of raw) {
          if (!sample.taskId) continue;
          const span = spans.get(sample.taskId);
          if (span) span.to = sample.at;
          else spans.set(sample.taskId, { from: sample.at, to: sample.at });
        }
        if (record.taskId && !spans.has(record.taskId)) {
          const at = record.seenAt ?? record.startedAt;
          spans.set(record.taskId, { from: record.startedAt, to: at });
        }
        const tasks: RunnerDetailResponse["tasks"] = [];
        for (const [taskId, span] of spans) {
          const task = await store.getTaskForUser(taskId, userId);
          if (!task) continue;
          tasks.push({
            id: task.id,
            title: task.title,
            status: task.status,
            from: span.from.toISOString(),
            to: span.to.toISOString(),
          });
        }
        const seen = new Set(tasks.map((task) => task.id));
        const up = runner.state === "running" || runner.state === "starting";
        const ended = record.endedAt ?? (up ? null : record.seenAt);
        const steps = await store.stepsBetween(
          [...seen],
          new Date(record.startedAt.getTime() - STEP_SLACK_MS),
          ended && new Date(ended.getTime() + STEP_SLACK_MS),
        );

        return {
          runner,
          samples: thinSamples(raw, RUNNER_SAMPLES_MAX).map((sample) => ({
            at: sample.at.toISOString(),
            cpuPercent: sample.cpuPercent,
            memUsedMb: sample.memUsedMb,
            taskId: sample.taskId && seen.has(sample.taskId) ? sample.taskId : null,
          })),
          tasks,
          logsUrl: dispatch.logsUrl?.(id) ?? null,
          steps: steps.map((step) => ({
            taskId: step.taskId,
            step: step.step,
            at: step.at.toISOString(),
          })),
        };
      });

      // The containers behind the tasks. A person sees the sandboxes of the tasks
      // they may look at; an admin (the local user always is one) sees every one, including
      // those no task claims any more.
      const visibleSandboxes = async (request: FastifyRequest) => {
        const sandboxes = options.sandboxes;
        if (!sandboxes?.provider.list) throw new HttpError(404, "not_found", "Not found.");
        const principal = principalOf(request);
        const listed = await sandboxes.provider.list().catch((error: unknown) => {
          throw new HttpError(
            503,
            "sandbox_runtime_unavailable",
            `Could not ask ${sandboxes.runtime} for its containers: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
        const visible: { info: (typeof listed)[number]; task: Task | null }[] = [];
        for (const info of listed) {
          const taskId = info.labels[TASK_LABEL];
          const task =
            taskId && idParams.safeParse({ id: taskId }).success
              ? await store.getTaskForUser(taskId, principal.userId)
              : null;
          if (task || (principal.isAdmin && !info.labels[CHAT_LABEL])) visible.push({ info, task });
        }
        return { runtime: sandboxes.runtime, visible };
      };

      api.get("/sandboxes", async (request): Promise<SandboxesResponse> => {
        const { runtime, visible } = await visibleSandboxes(request);
        return {
          runtime,
          sandboxes: visible.map(({ info, task }): SandboxDto => ({
            id: info.id,
            image: info.image,
            status: info.status,
            createdAt: info.createdAt?.toISOString() ?? null,
            task: task
              ? {
                  id: task.id,
                  title: task.title,
                  status: task.status,
                  mine: task.requesterId === principalOf(request).userId,
                }
              : null,
            cpuPercent: info.cpuPercent,
            memUsedMb: info.memUsedMb,
            memLimitMb: info.memLimitMb,
          })),
        };
      });

      api.delete("/sandboxes/:id", async (request) => {
        const { id } = parse(sandboxParams, request.params);
        const { visible } = await visibleSandboxes(request);
        const found = visible.find((entry) => entry.info.id === id);
        if (!found) throw new HttpError(404, "not_found", "No such sandbox.");
        // Killing it would stop the task, which is its requester's to do.
        if (found.task && found.task.requesterId !== principalOf(request).userId) {
          throw new HttpError(403, "not_yours", "This container works on someone else's task.");
        }
        // Cancel first: the worker then reads the dying container as a cancellation,
        // not as a failure to retry.
        if (found.task && ACTIVE.includes(found.task.status) && !found.task.cancelRequested) {
          await store.requestCancel(found.task.id);
        }
        await options.sandboxes?.provider.remove?.(id);
        return { ok: true as const };
      });

      api.get("/github", async (request, reply) => {
        if (!github) throw new HttpError(404, "not_found", "Not found.");
        principalOf(request);
        reply.header("cache-control", "private, no-store");
        return github.status();
      });
      api.put("/github/repos", async (request) => {
        if (!github) throw new HttpError(404, "not_found", "Not found.");
        const { slug } = parse(githubRepoRequestSchema, request.body);
        return github.add(principalOf(request).userId, slug);
      });

      api.get("/gitlab", async (request): Promise<GitLabStatusResponse> => {
        if (!options.gitlab) throw new HttpError(404, "not_found", "Not found.");
        const query = parse(z.object({ search: z.string().max(200).optional() }), request.query);
        return options.gitlab.status(principalOf(request).userId, query.search);
      });

      api.put("/gitlab/repos", async (request) => {
        if (!options.gitlab) throw new HttpError(404, "not_found", "Not found.");
        const body = parse(gitlabRepoRequestSchema, request.body);
        await options.gitlab.setRepo(principalOf(request).userId, body.slug, body.added);
        return { ok: true as const };
      });

      api.post("/auth/logout", async (request) => {
        principalOf(request);
        const token = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
        if (token) await store.revokeApiToken(hashToken(token));
        return { ok: true as const };
      });
    },
    { prefix: API_PREFIX },
  );

  // Browser callbacks and sign-in cannot carry an API bearer token.
  await app.register(
    async (open) => {
      // Suppress routine request logging so the OAuth code stays out of logs.
      for (const id of pluginIds)
        open.get(
          ROUTES.pluginCallback(id),
          { logLevel: "warn", exposeHeadRoute: false },
          async (request, reply) => {
            const plugin = configuredPlugin(id);
            if (!("callback" in plugin))
              throw new HttpError(404, "not_found", "OAuth is disabled.");
            const { url, cookie } = await plugin.callback(request.query, request.headers.cookie);
            return reply
              .header("cache-control", "no-store")
              .header("referrer-policy", "no-referrer")
              .header("set-cookie", cookie)
              .redirect(url);
          },
        );

      open.post("/auth/gitlab", async (request): Promise<GitLabLoginResponse> => {
        if (!options.gitlabSignIn) throw signinDisabled();
        if (!loginStarts.take(request.ip)) {
          throw new HttpError(429, "rate_limited", "Too many sign-in attempts. Try again later.");
        }
        const body = parse(gitlabLoginRequestSchema, request.body);
        return options.gitlabSignIn.signIn(body.token.trim());
      });

      open.get("/auth/oidc", async (): Promise<OidcConfig> => {
        if (!options.oidcSignIn) throw signinDisabled();
        return options.oidcSignIn.config();
      });

      open.post("/auth/oidc", async (request): Promise<OidcLoginResponse> => {
        if (!options.oidcSignIn) throw signinDisabled();
        if (!loginStarts.take(request.ip)) {
          throw new HttpError(429, "rate_limited", "Too many sign-in attempts. Try again later.");
        }
        const body = parse(oidcLoginRequestSchema, request.body);
        return options.oidcSignIn.signInWithCode(body);
      });

      open.get("/auth/gitlab/oauth", async (): Promise<GitLabOAuthConfig> => {
        const config = options.gitlabSignIn?.oauthConfig();
        if (!config) throw signinDisabled();
        return config;
      });

      open.post("/auth/gitlab/oauth", async (request): Promise<GitLabLoginResponse> => {
        if (!options.gitlabSignIn?.oauthConfig()) throw signinDisabled();
        if (!loginStarts.take(request.ip)) {
          throw new HttpError(429, "rate_limited", "Too many sign-in attempts. Try again later.");
        }
        const body = parse(gitlabOAuthLoginRequestSchema, request.body);
        return options.gitlabSignIn.signInWithCode(body);
      });
    },
    { prefix: API_PREFIX },
  );

  return app;
}
