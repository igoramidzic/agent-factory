export type {
  SideChatHistory,
  SideQuestion,
  SideTurn,
  ReviewList,
  ReviewKey,
  ReviewPin,
  ReviewDetail,
  ReviewDiff,
  DiscussionPage,
  DiscussionAction,
  DiscussionReceipt,
  DiscussionSelection,
  ReviewQuestion,
  ReviewFix,
  ReviewAnswer,
  ReviewCitation,
  ReviewChat,
  ReviewCi,
  ReviewJob,
  ReviewTrace,
  ReviewJobRef,
} from "@af/core/api-contract";
import { createParser } from "eventsource-parser";
import { z } from "zod";
import {
  type ChatFile,
  type ChatUpload,
  chatUploadSchema,
  messageFilesSchema,
  documentsSchema,
  chatShareSchema,
  sharedChatSchema,
  documentContentSchema,
  memoriesSchema,
  projectSuggestionsSchema,
  type ProjectSuggestions,
  type StartSuggestion,
  memoryAnswerSchema,
  type MemoriesDto,
  type MemoryAnswer,
  type MemoryChangesInput,
  type MemoryQuestion,
  skillDraftSchema,
  skillSchema,
  skillSummarySchema,
  type SaveSkillInput,
  type Skill,
  type SkillDraft,
  type SkillDraftDecisionInput,
  type SkillSummary,
  type DocumentContent,
  type DocumentDto,
  type ChatShare,
  type ShareChatRequest,
  type SharedChat,
  sideChatHistorySchema,
  sideTurnSchema,
  type SideChatHistory,
  type SideQuestion,
  type SideTurn,
  reviewListSchema,
  chatRequestsSchema,
  repositoryRequestsSchema,
  repositoryRequestDetailSchema,
  type RepositoryRequestDetail,
  type ChatRequests,
  type RepositoryRequests,
  type RequestScope,
  type RequestState,
  reviewKeySchema,
  reviewDetailSchema,
  reviewDiffSchema,
  discussionPageSchema,
  discussionReceiptSchema,
  type DiscussionAction,
  type DiscussionReceipt,
  reviewReceiptSchema,
  reviewFixReceiptSchema,
  reviewTraceSchema,
  type ReviewTrace,
  type ReviewJobRef,
  type ReviewKey,
  type ReviewDetailQuery,
  type ReviewList,
  type ReviewDetail,
  type ReviewPin,
  type ReviewQuestion,
  type ReviewFix,
  type ReviewDiff,
  type DiscussionPage,
  pluginsResponseSchema,
  connectPluginResponseSchema,
  pluginActionSchema,
  type PluginId,
  type PluginsResponse,
  type ConnectPluginResponse,
  type PluginAction,
  type PluginDecision,
  jiraBoardSchema,
  jiraResultSchema,
  type JiraBoard,
  type JiraChange,
  API_PREFIX,
  ROUTES,
  catalogResponseSchema,
  repositoryFilesSchema,
  type RepositoryFiles,
  type RepositoryFilesQuery,
  workspaceEnvironmentSchema,
  type WorkspaceEnvironment,
  type SaveEnvironmentRequest,
  projectSchema,
  type Project,
  type SaveProjectRequest,
  chatProjectSchema,
  type ChatProject,
  type saveChatProjectSchema,
  type setChatRepositoriesSchema,
  errorResponseSchema,
  eventSchema,
  taskUpdateSchema,
  type TaskUpdate,
  eventsResponseSchema,
  listTasksResponseSchema,
  meResponseSchema,
  githubStatusSchema,
  githubRepoResponseSchema,
  type GitHubStatusResponse,
  gitlabStatusSchema,
  runnerDetailResponseSchema,
  runnerHistoryResponseSchema,
  runnersResponseSchema,
  sandboxesResponseSchema,
  taskChangesSchema,
  citedFileSchema,
  type CitedFile,
  taskDetailSchema,
  type CatalogQuery,
  type ChatRepository,
  type CatalogResponse,
  type CreateConversationRequest,
  type CreateTaskRequest,
  type EventDto,
  type EventsResponse,
  type ListTasksResponse,
  type MeResponse,
  type ReplyRequest,
  type GitLabStatusResponse,
  type RunnerDetailResponse,
  type RunnerHistoryResponse,
  type RunnersResponse,
  type SandboxesResponse,
  type SendMessageRequest,
  type QueuedMessageAction,
  type DictationFiles,
  type TaskChanges,
  type PublicationAction,
  type DraftAction,
  type TaskDetailDto,
} from "@af/core/api-contract";
import { ApiError, isAbortError } from "./errors";
import { openDictation, type Dictation, type DictationHandlers } from "./transcription";

export interface ClientOptions {
  baseUrl: string;
  /** Not needed when the API runs with local auth (the default on this branch). */
  token?: string | undefined;
  /** Injectable for tests and proxies. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Reconnect backoff for `streamEvents`. */
  stream?: Partial<StreamTuning>;
}

export interface StreamTuning {
  initialDelayMs: number;
  maxDelayMs: number;
  /** The server pings every 15 s; silence for longer than this means a dead connection. */
  idleTimeoutMs: number;
}

export interface ListTasksOptions {
  /** Legacy scopes: `everyone` returns only your tasks and `others` returns none. */
  scope?: "mine" | "everyone" | "others" | undefined;
  /** Supplement the unfiltered first page with older active tasks. */
  includeActive?: boolean;
  /** Only archived tasks, which are otherwise left out. */
  archived?: boolean;
  includeActivity?: boolean;
  status?: string | readonly string[] | undefined;
  limit?: number | undefined;
  before?: string | undefined;
  cursor?: string | undefined;
}

export interface RunnerHistoryOptions {
  limit?: number | undefined;
  /** The last page's `nextCursor`. */
  cursor?: string | undefined;
  /** Only the runners that worked on this task. */
  task?: string | undefined;
}

export interface ListEventsOptions {
  after?: number | undefined;
  limit?: number | undefined;
}

export interface StreamOptions {
  after?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface AgentFactoryClient {
  plugins(): Promise<PluginsResponse>;
  connectPlugin(id: PluginId): Promise<ConnectPluginResponse>;
  disconnectPlugin(id: PluginId): Promise<{ ok: true }>;
  pluginActions(taskId: string): Promise<PluginAction[]>;
  decidePluginAction(taskId: string, body: PluginDecision): Promise<PluginAction>;
  jiraBoard(): Promise<JiraBoard>;
  changeJira(change: JiraChange): Promise<{ id: number }>;
  me(): Promise<MeResponse>;
  reviews(role: "authored" | "requested", page?: number): Promise<ReviewList>;
  openReview(url: string): Promise<ReviewKey>;
  reviewDetail(key: ReviewDetailQuery): Promise<ReviewDetail>;
  reviewDiff(pin: ReviewPin): Promise<ReviewDiff>;
  discussionAction(body: DiscussionAction): Promise<DiscussionReceipt>;
  reviewDiscussions(pin: ReviewPin, page: number): Promise<DiscussionPage>;
  reviewTrace(pin: ReviewPin, ref: ReviewJobRef): Promise<ReviewTrace>;
  fixReview(body: ReviewFix): Promise<{ taskId: string }>;
  askReview(body: ReviewQuestion): Promise<{ taskId: string; turn: number }>;
  catalog(query?: CatalogQuery): Promise<CatalogResponse>;
  repositoryFiles(query: RepositoryFilesQuery): Promise<RepositoryFiles>;
  /** What chats remember about you, oldest first. */
  memories(): Promise<MemoriesDto>;
  /** Adds, edits, merges and forgets. All of it applies, or none. */
  changeMemories(changes: MemoryChangesInput): Promise<MemoriesDto>;
  /** While off, chats neither use nor change memories. They are kept. */
  setMemoryEnabled(enabled: boolean): Promise<MemoriesDto>;
  /** Forgets everything. */
  clearMemories(): Promise<MemoriesDto>;
  /** Changes memories from a request in your own words, or answers a question about them. */
  askMemory(question: MemoryQuestion): Promise<MemoryAnswer>;
  /** Your skills, by name. A message that starts with "/" and one's name uses it. */
  skills(): Promise<SkillSummary[]>;
  /** One of them, with its instructions. */
  skill(id: string): Promise<Skill>;
  /** Adds one, or edits the one with this `id` as you read it at `version`. */
  saveSkill(skill: SaveSkillInput): Promise<Skill>;
  /** Answers with what was deleted. */
  deleteSkill(id: string): Promise<Skill>;
  /** Skills the agent wrote in this chat, oldest first. */
  skillDrafts(taskId: string): Promise<SkillDraft[]>;
  /** Saves the latest one among your skills, as sent, or dismisses it. */
  decideSkillDraft(taskId: string, body: SkillDraftDecisionInput): Promise<SkillDraft>;
  /** Your projects, by name. */
  projects(): Promise<Project[]>;
  /** Creates one, or replaces it as a whole when given its ID and version. */
  saveProject(request: SaveProjectRequest): Promise<Project>;
  /** Its chats stay, without a project. */
  deleteProject(id: string, version: number): Promise<void>;
  /** What the person's own open requests in the project's repositories need from them. */
  projectSuggestions(id: string): Promise<ProjectSuggestions>;
  dismissSuggestion(projectId: string, id: string): Promise<void>;
  /** Starts a chat that takes the suggestion on, or returns the one that did. */
  startSuggestion(projectId: string, id: string, request: StartSuggestion): Promise<TaskDetailDto>;
  /** Projects that have repositories, for clients from before projects. */
  environments(): Promise<WorkspaceEnvironment[]>;
  saveEnvironment(request: SaveEnvironmentRequest): Promise<WorkspaceEnvironment>;
  deleteEnvironment(id: string, version: number): Promise<void>;
  chatProjects(): Promise<{ projects: ChatProject[] }>;
  saveChatProject(request: z.infer<typeof saveChatProjectSchema>): Promise<ChatProject>;
  deleteChatProject(id: string): Promise<void>;
  setChatRepositories(
    id: string,
    request: z.infer<typeof setChatRepositoriesSchema>,
  ): Promise<TaskDetailDto>;
  createConversation(request: CreateConversationRequest): Promise<TaskDetailDto>;
  createTask(request: CreateTaskRequest): Promise<TaskDetailDto>;
  listTasks(options?: ListTasksOptions): Promise<ListTasksResponse>;
  getTask(id: string): Promise<TaskDetailDto>;
  listEvents(id: string, options?: ListEventsOptions): Promise<EventsResponse>;
  messageFiles(id: string, seq: number): Promise<ChatFile[]>;
  /** What the chat's agent wrote for its requester, oldest first. */
  documents(id: string): Promise<DocumentDto[]>;
  /** One document's text, at its latest version unless another is named. */
  document(id: string, documentId: string, version?: number): Promise<DocumentContent>;
  /** Whether your chat is shared, and what others see or would see. */
  chatShare(id: string): Promise<ChatShare>;
  /** Shares your chat through the preview you were shown, or updates what is shared. */
  shareChat(id: string, request: ShareChatRequest): Promise<ChatShare>;
  /** Turns sharing off. The link never works again. */
  stopSharingChat(id: string): Promise<ChatShare>;
  /** A chat someone shared, by the token in its link. */
  sharedChat(token: string): Promise<SharedChat>;
  uploadChatFile(file: ChatFile, signal?: AbortSignal): Promise<ChatUpload>;
  discardChatUpload(id: string): Promise<void>;
  taskSource(id: string, seq: number, index: number): Promise<CitedFile>;
  /** The files the task has changed so far, with their diffs. */
  /** Of the repository the chat works in, or of another one it holds. */
  taskChanges(id: string, repository?: ChatRepository): Promise<TaskChanges>;
  /** The same as last saved, at once: no diffs, and nothing is asked of the code host. */
  taskChangesSummary(id: string, repository?: ChatRepository): Promise<TaskChanges>;
  /** The pull and merge requests the caller's chats opened or pushed to, newest push first. */
  chatRequests(): Promise<ChatRequests>;
  /** The pull or merge requests of the task's repository, most recently updated first. */
  taskRequests(
    id: string,
    state?: RequestState,
    cursor?: string,
    scope?: RequestScope,
  ): Promise<RepositoryRequests>;
  /** One pull or merge request of the task's repository. */
  taskRequest(id: string, number: number): Promise<RepositoryRequestDetail>;
  sideChats(id: string, chatId?: string): Promise<SideChatHistory>;
  askSideChat(id: string, question: SideQuestion): Promise<SideTurn>;
  /** The chat then works in the repository it publishes. */
  publication(
    id: string,
    body: PublicationAction,
    repository?: ChatRepository,
  ): Promise<TaskChanges>;
  draftAction(id: string, body: DraftAction, repository?: ChatRepository): Promise<TaskChanges>;
  reply(id: string, request: ReplyRequest): Promise<TaskDetailDto>;
  /**
   * A message to a task. On a stopped task it starts a new turn on the same branch
   * and PR; on a queued or running one it steers the turn in progress
   * unless queue is true, which batches messages for the next turn.
   */
  sendMessage(id: string, request: SendMessageRequest): Promise<TaskDetailDto>;
  actOnQueuedMessage(id: string, input: QueuedMessageAction): Promise<TaskDetailDto>;
  extendWorkspace(id: string, expiresAt: string): Promise<TaskDetailDto>;
  releaseWorkspace(id: string, expiresAt: string): Promise<TaskDetailDto>;
  cancel(id: string): Promise<TaskDetailDto>;
  /** Puts a stopped task away, out of the lists, or brings it back. 409 while it works. */
  setArchived(id: string, archived: boolean): Promise<TaskDetailDto>;
  renameTask(id: string, title: string): Promise<TaskDetailDto>;
  /** Removes a stopped (or not yet started) task and its history. 409 while it runs. */
  deleteTask(id: string): Promise<void>;
  /** Repositories visible to the local worker's GitHub CLI account. */
  githubStatus(): Promise<GitHubStatusResponse>;
  addGitHubRepo(slug: string): Promise<{ tla: string; repo: string }>;
  gitlabStatus(opts?: { search?: string }): Promise<GitLabStatusResponse>;
  /** Adds a GitLab project to the repositories tasks can use, or takes it out. */
  setGitLabRepo(slug: string, added: boolean): Promise<void>;
  /** The machines tasks run on, where each task has its own. */
  listRunners(): Promise<RunnersResponse>;
  /** Every runner there has been, newest first, a page at a time; or those of one task. */
  runnerHistory(options?: RunnerHistoryOptions): Promise<RunnerHistoryResponse>;
  /** One of them, ended ones too, with its CPU and memory over time. */
  getRunner(id: string): Promise<RunnerDetailResponse>;
  /** The factory's sandbox containers on the machine it runs on. */
  listSandboxes(): Promise<SandboxesResponse>;
  /** Kills a sandbox container; a task still running in it is cancelled. */
  removeSandbox(id: string): Promise<void>;
  /**
   * Speech to text as someone talks, where the catalog has `transcription`. A file that they
   * name in one of the repositories in `files` becomes a mention of it.
   */
  dictate(handlers: DictationHandlers, files?: DictationFiles): Dictation;
  /** Yields events until the caller aborts; reconnects from the last seen `seq` on drops. */
  streamEvents(id: string, options?: StreamOptions): AsyncIterable<EventDto>;
  /** Subscribe first, then read a snapshot on each sync, including after reconnects. */
  streamTaskUpdates(signal?: AbortSignal): AsyncIterable<TaskUpdate>;
}

const DEFAULT_TUNING: StreamTuning = {
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  idleTimeoutMs: 45_000,
};

export function createClient(options: ClientOptions): AgentFactoryClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const tuning = { ...DEFAULT_TUNING, ...options.stream };

  const url = (route: string, query?: Record<string, string | number | undefined>): string => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) search.set(key, String(value));
    }
    const qs = search.toString();
    return `${baseUrl}${API_PREFIX}${route}${qs ? `?${qs}` : ""}`;
  };

  const headers = (extra?: Record<string, string>): Record<string, string> => ({
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    ...extra,
  });

  const send = async (target: string, init: RequestInit): Promise<Response> => {
    let response: Response;
    try {
      response = await doFetch(target, init);
    } catch (error) {
      if (isAbortError(error)) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
      throw new ApiError(
        0,
        "network_error",
        `Cannot reach the Agent Factory API at ${baseUrl}: ${cause?.message ?? reason}`,
      );
    }
    if (!response.ok) throw await toApiError(response);
    return response;
  };

  async function request<S extends z.ZodType>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    route: string,
    schema: S,
    extra: {
      query?: Record<string, string | number | undefined>;
      body?: unknown;
      signal?: AbortSignal | undefined;
    } = {},
  ): Promise<z.output<S>> {
    const hasBody = extra.body !== undefined;
    const response = await send(url(route, extra.query), {
      method,
      headers: headers({
        accept: "application/json",
        ...(hasBody ? { "content-type": "application/json" } : {}),
      }),
      ...(hasBody ? { body: JSON.stringify(extra.body) } : {}),
      ...(extra.signal && { signal: extra.signal }),
    });
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new ApiError(response.status, "invalid_response", "The server sent a non-JSON body.");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError(
        response.status,
        "invalid_response",
        `Unexpected response from ${route}: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ")}`,
      );
    }
    return parsed.data;
  }

  async function* stream<T>(
    target: () => string,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): AsyncGenerator<T> {
    let failures = 0;

    while (!signal?.aborted) {
      // One controller per connection so an idle timeout can kill just this attempt.
      const attempt = new AbortController();
      let idle: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        // A subscriber may be paused at yield and never call next() again.
        clearTimeout(idle);
        attempt.abort();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const armIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => attempt.abort(), tuning.idleTimeoutMs);
      };

      try {
        armIdle();
        const response = await send(target(), {
          method: "GET",
          headers: headers({ accept: "text/event-stream" }),
          signal: attempt.signal,
        });
        if (!response.body) throw new Error("empty stream body");

        const pending: T[] = [];
        const parser = createParser({
          onEvent: (message) => {
            let data: unknown;
            try {
              data = JSON.parse(message.data);
            } catch {
              return;
            }
            // Unknown event types from a newer server are skipped, not fatal.
            const parsed = schema.safeParse(data);
            if (parsed.success) pending.push(parsed.data);
          },
        });

        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          armIdle();
          parser.feed(value);
          for (const event of pending.splice(0)) {
            if (signal?.aborted) return;
            failures = 0;
            yield event;
          }
        }
        // Server closed cleanly (restart, deploy): fall through to reconnect.
      } catch (error) {
        if (signal?.aborted) return;
        // Auth and not-found will not fix themselves; surface them.
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          if (error.status !== 408 && error.status !== 429) throw error;
        }
      } finally {
        clearTimeout(idle);
        signal?.removeEventListener("abort", onAbort);
        attempt.abort();
      }

      failures += 1;
      const delay = Math.min(tuning.maxDelayMs, tuning.initialDelayMs * 2 ** (failures - 1));
      await sleep(delay, signal);
    }
  }

  return {
    plugins: () => request("GET", ROUTES.plugins, pluginsResponseSchema),
    connectPlugin: (id) => request("POST", ROUTES.connectPlugin(id), connectPluginResponseSchema),
    disconnectPlugin: (id) =>
      request("DELETE", ROUTES.plugin(id), z.object({ ok: z.literal(true) })),
    pluginActions: (id) => request("GET", ROUTES.pluginActions(id), z.array(pluginActionSchema)),
    decidePluginAction: (id, body) =>
      request("POST", ROUTES.pluginActions(id), pluginActionSchema, { body }),
    jiraBoard: () => request("GET", ROUTES.jira, jiraBoardSchema),
    changeJira: (body) => request("POST", ROUTES.jira, jiraResultSchema, { body }),
    reviews: (role, page = 1) =>
      request("GET", ROUTES.reviews, reviewListSchema, { query: { role, page } }),
    openReview: (url) => request("POST", ROUTES.reviewLink, reviewKeySchema, { body: { url } }),
    reviewDetail: ({ project, iid, thread }) =>
      request("POST", ROUTES.reviewDetail, reviewDetailSchema, { body: { project, iid, thread } }),
    reviewDiff: (body) => request("POST", ROUTES.reviewDiff, reviewDiffSchema, { body }),
    discussionAction: (body) =>
      request("POST", ROUTES.discussionAction, discussionReceiptSchema, { body }),
    reviewDiscussions: (pin, page) =>
      request("POST", ROUTES.reviewDiscussions, discussionPageSchema, { body: { pin, page } }),
    reviewTrace: (pin, ref) =>
      request("POST", ROUTES.reviewTrace, reviewTraceSchema, { body: { pin, ref } }),
    fixReview: (body) => request("POST", ROUTES.reviewFix, reviewFixReceiptSchema, { body }),
    askReview: (body) => request("POST", ROUTES.reviewAsk, reviewReceiptSchema, { body }),
    me: () => request("GET", ROUTES.me, meResponseSchema),
    catalog: (query) => request("GET", ROUTES.catalog, catalogResponseSchema, { query }),
    repositoryFiles: (query) =>
      request("GET", ROUTES.repositoryFiles, repositoryFilesSchema, { query }),
    projects: () => request("GET", ROUTES.projects, z.array(projectSchema)),
    saveProject: (body) => request("POST", ROUTES.projects, projectSchema, { body }),
    deleteProject: async (id, version) => {
      await request("DELETE", ROUTES.project(id), z.object({ ok: z.literal(true) }), {
        query: { version },
      });
    },
    projectSuggestions: (id) =>
      request("GET", ROUTES.projectSuggestions(id), projectSuggestionsSchema),
    dismissSuggestion: async (projectId, id) => {
      await request(
        "DELETE",
        ROUTES.projectSuggestion(projectId, id),
        z.object({ ok: z.literal(true) }),
      );
    },
    startSuggestion: (projectId, id, body) =>
      request("POST", ROUTES.startSuggestion(projectId, id), taskDetailSchema, { body }),
    environments: () => request("GET", ROUTES.environments, z.array(workspaceEnvironmentSchema)),
    saveEnvironment: (body) =>
      request("POST", ROUTES.environments, workspaceEnvironmentSchema, { body }),
    deleteEnvironment: async (id, version) => {
      await request("DELETE", ROUTES.environment(id), z.object({ ok: z.literal(true) }), {
        query: { version },
      });
    },
    memories: () => request("GET", ROUTES.memories, memoriesSchema),
    changeMemories: (body) => request("POST", ROUTES.memories, memoriesSchema, { body }),
    setMemoryEnabled: (enabled) =>
      request("PUT", ROUTES.memorySettings, memoriesSchema, { body: { enabled } }),
    clearMemories: () => request("DELETE", ROUTES.memories, memoriesSchema),
    askMemory: (body) => request("POST", ROUTES.askMemory, memoryAnswerSchema, { body }),
    skills: async () =>
      (await request("GET", ROUTES.skills, z.object({ skills: z.array(skillSummarySchema) })))
        .skills,
    skill: (id) => request("GET", ROUTES.skill(id), skillSchema),
    saveSkill: (body) => request("POST", ROUTES.skills, skillSchema, { body }),
    skillDrafts: (id) => request("GET", ROUTES.skillDrafts(id), z.array(skillDraftSchema)),
    decideSkillDraft: (id, body) =>
      request("POST", ROUTES.skillDrafts(id), skillDraftSchema, { body }),
    deleteSkill: (id) => request("DELETE", ROUTES.skill(id), skillSchema),
    chatProjects: () =>
      request("GET", ROUTES.chatProjects, z.object({ projects: z.array(chatProjectSchema) })),
    saveChatProject: (body) => request("POST", ROUTES.chatProjects, chatProjectSchema, { body }),
    deleteChatProject: async (id) => {
      await request("DELETE", ROUTES.chatProject(id), z.object({ ok: z.literal(true) }));
    },
    setChatRepositories: (id, body) =>
      request("PUT", ROUTES.chatRepositories(id), taskDetailSchema, { body }),
    createConversation: (body) => request("POST", ROUTES.conversations, taskDetailSchema, { body }),
    createTask: (body) => request("POST", ROUTES.tasks, taskDetailSchema, { body }),
    listTasks: (opts = {}) =>
      request("GET", ROUTES.tasks, listTasksResponseSchema, {
        query: {
          status: typeof opts.status === "string" ? opts.status : opts.status?.join(","),
          limit: opts.limit,
          before: opts.before,
          cursor: opts.cursor,
          scope: opts.scope,
          includeActive: opts.includeActive ? "true" : undefined,
          archived: opts.archived ? "true" : undefined,
          includeActivity: opts.includeActivity ? "true" : undefined,
        },
      }),
    getTask: (taskId) => request("GET", ROUTES.task(taskId), taskDetailSchema),
    messageFiles: (id, seq) => request("GET", ROUTES.messageFiles(id, seq), messageFilesSchema),
    documents: (id) => request("GET", ROUTES.documents(id), documentsSchema),
    document: (id, documentId, version) =>
      request("GET", ROUTES.document(id, documentId), documentContentSchema, {
        query: { version },
      }),
    chatShare: (id) => request("GET", ROUTES.share(id), chatShareSchema),
    shareChat: (id, body) => request("PUT", ROUTES.share(id), chatShareSchema, { body }),
    stopSharingChat: (id) => request("DELETE", ROUTES.share(id), chatShareSchema),
    sharedChat: (token) => request("GET", ROUTES.sharedChat(token), sharedChatSchema),
    uploadChatFile: (file, signal) =>
      request("POST", ROUTES.chatUploads, chatUploadSchema, { body: file, signal }),
    discardChatUpload: async (id) => {
      await request("DELETE", ROUTES.chatUpload(id), z.object({ ok: z.literal(true) }));
    },
    listEvents: (taskId, opts = {}) =>
      request("GET", ROUTES.events(taskId), eventsResponseSchema, {
        query: { after: opts.after, limit: opts.limit },
      }),
    publication: (id, body, query) =>
      request("POST", ROUTES.publication(id), taskChangesSchema, { body, query }),
    draftAction: (id, body, query) =>
      request("POST", ROUTES.draft(id), taskChangesSchema, { body, query }),
    taskSource: (id, seq, index) =>
      request("GET", ROUTES.source(id), citedFileSchema, { query: { seq, index } }),
    taskChanges: (taskId, query) =>
      request("GET", ROUTES.changes(taskId), taskChangesSchema, { query }),
    taskChangesSummary: (taskId, repository) =>
      request("GET", ROUTES.changes(taskId), taskChangesSchema, {
        query: { ...repository, summary: "true" },
      }),
    chatRequests: () => request("GET", ROUTES.chatRequests, chatRequestsSchema),
    taskRequests: (taskId, state, cursor, scope) =>
      request("GET", ROUTES.requests(taskId), repositoryRequestsSchema, {
        query: { state, cursor, scope },
      }),
    taskRequest: (taskId, number) =>
      request("GET", ROUTES.request(taskId, number), repositoryRequestDetailSchema),
    reply: (taskId, body) => request("POST", ROUTES.reply(taskId), taskDetailSchema, { body }),
    sideChats: (id, chatId) =>
      request("GET", ROUTES.sideChats(id), sideChatHistorySchema, { query: { chatId } }),
    askSideChat: (id, body) => request("POST", ROUTES.sideChats(id), sideTurnSchema, { body }),
    sendMessage: (taskId, body) =>
      request("POST", ROUTES.messages(taskId), taskDetailSchema, { body }),
    actOnQueuedMessage: (taskId, body) =>
      request("POST", ROUTES.queuedMessage(taskId), taskDetailSchema, { body }),
    extendWorkspace: (taskId, expiresAt) =>
      request("POST", ROUTES.extendWorkspace(taskId), taskDetailSchema, { body: { expiresAt } }),
    releaseWorkspace: (taskId, expiresAt) =>
      request("POST", ROUTES.releaseWorkspace(taskId), taskDetailSchema, { body: { expiresAt } }),
    cancel: (taskId) => request("POST", ROUTES.cancel(taskId), taskDetailSchema, { body: {} }),
    setArchived: (taskId, archived) =>
      request("POST", ROUTES.archive(taskId), taskDetailSchema, { body: { archived } }),
    renameTask: (taskId, title) =>
      request("POST", ROUTES.title(taskId), taskDetailSchema, { body: { title } }),
    deleteTask: async (taskId) => {
      await request("DELETE", ROUTES.task(taskId), z.object({ ok: z.literal(true) }));
    },
    githubStatus: () => request("GET", ROUTES.github, githubStatusSchema),
    addGitHubRepo: (slug) =>
      request("PUT", ROUTES.githubRepos, githubRepoResponseSchema, { body: { slug } }),
    gitlabStatus: (opts = {}) =>
      request("GET", ROUTES.gitlab, gitlabStatusSchema, { query: { search: opts.search } }),
    setGitLabRepo: async (slug, added) => {
      await request("PUT", ROUTES.gitlabRepos, z.object({ ok: z.literal(true) }), {
        body: { slug, added },
      });
    },
    listRunners: () => request("GET", ROUTES.runners, runnersResponseSchema),
    runnerHistory: (opts = {}) =>
      request("GET", ROUTES.runnerHistory, runnerHistoryResponseSchema, {
        query: { limit: opts.limit, cursor: opts.cursor, task: opts.task },
      }),
    getRunner: (runnerId) => request("GET", ROUTES.runner(runnerId), runnerDetailResponseSchema),
    listSandboxes: () => request("GET", ROUTES.sandboxes, sandboxesResponseSchema),
    removeSandbox: async (sandboxId) => {
      await request("DELETE", ROUTES.sandbox(sandboxId), z.object({ ok: z.literal(true) }));
    },
    dictate: (handlers, files) =>
      openDictation(url(ROUTES.transcription), options.token, handlers, files),
    streamTaskUpdates: (signal) => stream(() => url(ROUTES.taskUpdates), taskUpdateSchema, signal),
    async *streamEvents(id, opts = {}) {
      let last = opts.after ?? 0;
      for await (const event of stream(
        () => url(ROUTES.eventStream(id), { after: last }),
        eventSchema,
        opts.signal,
      )) {
        if (event.seq <= last) continue;
        last = event.seq;
        yield event;
      }
    },
  };
}

export async function toApiError(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = errorResponseSchema.safeParse(JSON.parse(text));
    if (parsed.success) {
      return new ApiError(response.status, parsed.data.error.code, parsed.data.error.message);
    }
  } catch {
    // Not JSON (a proxy's HTML error page, for instance); fall through.
  }
  const snippet = text.trim().slice(0, 200);
  return new ApiError(
    response.status,
    "http_error",
    `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}${snippet ? `: ${snippet}` : ""}`,
  );
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
