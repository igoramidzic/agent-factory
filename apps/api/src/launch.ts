/** Starts chats: from a person's first message, from a suggestion, or from a ticket's comment. */

import {
  attachmentProblem,
  createConversationSchema,
  createTaskRequestSchema,
  findTicket,
  generateTaskTitle,
  gitlabProjectPathSchema,
  initialState,
  parseState,
  resolveRepo,
  taskTitle,
  traced,
  type ChatTurn,
  type CreateConversationRequest,
  type CreateTaskRequest,
  type Principal,
  type Project,
  type Repo,
  type RequestWork,
  type StartSuggestion,
  type Task,
} from "@af/core";
import type { StoredSuggestion } from "@af/db";
import type { FastifyBaseLogger } from "fastify";
import type { Catalog } from "./catalog";
import { HttpError } from "./errors";
import { parse } from "./http";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

type Submission = Omit<CreateConversationRequest, "requestId"> &
  Pick<CreateTaskRequest, "requestId">;

/** The chat that takes a suggestion on. */
interface SuggestedChat {
  suggestion: StoredSuggestion;
  project: Project;
  repo: Repo;
  /** The project's other repositories. */
  others: Repo[];
  work: RequestWork;
  prompt: string;
  input: StartSuggestion;
}

export function requireModel({ taskModels }: Pick<Service, "taskModels">, model?: string) {
  if (model && !taskModels?.available.includes(model))
    throw new HttpError(400, "invalid_request", "Choose an available model.");
}

/** Refuses a turn that cannot run here, before anything of it is saved. */
export function checkTurn(
  { chat, enabled, imageModels }: Pick<Service, "chat" | "enabled" | "imageModels">,
  { intent, attachment }: ChatTurn,
  model: string | undefined,
  repo: Repo | null,
) {
  if (!repo && intent !== "ask")
    throw new HttpError(400, "invalid_request", "Select a repository for this action.");
  if (repo && !enabled(repo))
    throw new HttpError(403, "forbidden", "Repository access is unavailable.");
  if (intent === "edit" && !chat)
    throw new HttpError(409, "conflict", "This action is unavailable for the current repository.");
  if (attachment && attachment.kind !== "uploads") {
    const problem = attachmentProblem(attachment, imageModels.includes(model ?? ""));
    if (problem) throw new HttpError(422, "invalid_attachment", problem);
  }
}

export type Launcher = ReturnType<typeof createLauncher>;

export function createLauncher(
  service: Service,
  catalog: Catalog,
  views: TaskViews,
  log: FastifyBaseLogger,
  /** Aborted when the service stops. */
  closing: AbortSignal,
) {
  const { store, taskModels, imageModels, personalGitLab } = service;
  const naming = new Set<Promise<void>>();

  /** A new chat is called by its first words until the model has thought of a better title. */
  async function improveTitle(task: Task, ticket: string | null) {
    const files = parseState(task.state).attachment?.files;
    // Without words, the text that was attached says what the chat is about.
    const about = task.prompt || files?.find((file) => file.kind === "text")?.text;
    if (!about) return;
    const model = await service.titleModel?.(task.tlaId, task.options.model).catch(() => {
      log.warn({ taskId: task.id }, "Title model unavailable. Keeping the prompt title.");
    });
    if (!model) return;
    const title = await traced(
      {
        name: "Name a chat",
        type: "task",
        input: () => about,
        facts: { chat: task.id, user: task.requesterId },
      },
      async (span) => {
        const title = await generateTaskTitle(model, about, ticket, closing);
        span.add({ output: () => title, facts: { usable: !!title } });
        return title;
      },
    ).catch(() => "");
    if (!title) log.warn({ taskId: task.id }, "Could not generate task title");
    else if (title !== task.title) await store.finishOpeningTitle(task.id, task.title, title);
  }

  async function chooseRepository(userId: string, body: Submission, forChat: boolean) {
    const { repo: name, tla, environment, setupEnvironment } = body;
    if (!name) return null;
    if (/^gitlab:/i.test(name)) {
      if (tla)
        throw new HttpError(
          400,
          "invalid_request",
          "Use gitlab:group/project without a separate tla.",
        );
      if (!personalGitLab)
        throw new HttpError(
          403,
          "gitlab_unavailable",
          "Personal GitLab discovery is unavailable. Choose a saved repository.",
        );
      const path = parse(gitlabProjectPathSchema, name.slice("gitlab:".length));
      return personalGitLab.select(userId, path, forChat ? "chat" : undefined);
    }
    const available = await catalog.repositoriesOf(userId);
    if ((environment || setupEnvironment) && tla)
      return catalog.select(available, { tla, repo: name });
    const repo = resolveRepo(available, name, tla);
    if (!repo)
      throw new HttpError(
        400,
        "invalid_request",
        "Choose a repository from your catalog. Use TLA/repo if the name is ambiguous.",
      );
    return repo;
  }

  async function submit(principal: Principal, body: Submission, forChat = false) {
    requireModel(service, body.model);
    const repo = await chooseRepository(principal.userId, body, forChat);
    const turn =
      body.setupEnvironment || (!repo && !body.turn) ? { intent: "ask" as const } : body.turn;
    if (turn) checkTurn(service, turn, body.model ?? taskModels?.default, repo);
    return queue(principal, { ...body, turn }, repo ?? undefined);
  }

  async function queue(
    principal: Principal,
    body: Submission,
    repo: Repo | undefined,
    {
      jira,
      suggested,
    }: {
      jira?: { comment: string };
      suggested?: { id: string; title: string; request: RequestWork };
    } = {},
  ) {
    if (repo && !service.enabled(repo))
      throw new HttpError(403, "provider_disabled", "Repository provider is disabled.");
    const { userId } = principal;
    const { setupEnvironment, contextRepos = [] } = body;
    const others =
      repo && contextRepos.length
        ? catalog.besides(repo, contextRepos, await catalog.repositoriesOf(userId))
        : [];
    // A chat is shown at once, and its first turn reads the code host. Only a launch that
    // works from the saved commits alone has to have them here.
    const prepared = body.environment || setupEnvironment;
    const later = !prepared && !!service.privateRepositories;
    const [sources, revision] = later
      ? []
      : await Promise.all([
          catalog.pinAll(userId, others),
          repo && prepared ? catalog.pin(userId, repo, body.baseBranch) : undefined,
        ]);
    const ticket = findTicket([body.prompt], service.ticketPattern);
    const { attachment, ...turn } = body.turn ?? {};
    const task = await store.createTask({
      ...(taskModels && { defaultModel: taskModels.default }),
      ...(jira && { jiraCommentId: jira.comment }),
      // The turn finds the commit of one repository by itself.
      ...(later && repo && (others.length || suggested) && { opening: { sources: others } }),
      ...(suggested && { suggestionId: suggested.id }),
      requesterId: userId,
      ...(attachment?.kind === "uploads" && {
        uploads: {
          ids: attachment.ids,
          images: imageModels.includes(body.model ?? taskModels?.default ?? ""),
        },
      }),
      projectId: body.projectId,
      analystSessionId: principal.analystSessionId,
      environment: body.environment,
      requestId: body.requestId,
      maxActiveTasks: principal.isAdmin ? undefined : service.maxActiveTasks,
      repo,
      prompt: body.prompt,
      title: suggested
        ? suggested.title
        : setupEnvironment && repo
          ? ("Set up " + repo.name).slice(0, 120)
          : taskTitle(body.prompt, ticket) || ticket || body.prompt.slice(0, 120),
      state: {
        ...initialState(),
        ...turn,
        ...(suggested && { request: suggested.request }),
        ...(attachment && attachment.kind !== "uploads" && { attachment }),
        ...(revision &&
          repo && {
            baseBranch: revision.ref,
            baseSha: revision.sha,
            pinnedConversation: true,
            pinnedSlug: repo.slug,
            pinnedProvider: revision.provider,
          }),
      },
      options: {
        workflow: "conversation",
        ...(setupEnvironment && { setupEnvironment }),
        ...(sources?.length && { contextRepos: sources }),
        ...(body.model && { model: body.model }),
        ...(body.effort && { effort: body.effort }),
        ...(body.baseBranch !== undefined && { baseBranch: body.baseBranch }),
      },
    });
    // The title of a suggestion or a setup already says what the chat is for.
    if (service.titleModel && !task.replayed && !suggested && !setupEnvironment) {
      const pending = improveTitle(task, ticket)
        .catch(() => log.warn({ taskId: task.id }, "Could not save task title"))
        .finally(() => naming.delete(pending));
      naming.add(pending);
    }
    return { task: await views.detail(task), created: !task.replayed };
  }

  return {
    /** With everything the web app can choose for a chat. */
    startChat: (principal: Principal, input: unknown) =>
      submit(principal, parse(createConversationSchema, input), true),
    /** What the command line sends: a prompt and a repository. */
    startTask: (principal: Principal, input: unknown) =>
      submit(principal, parse(createTaskRequestSchema, input)),
    /** Works on the branch of an open request, so that what it changes is added to that request. */
    startSuggested(principal: Principal, chat: SuggestedChat) {
      const { suggestion, project, repo, others, work, input } = chat;
      const { model, effort, requestId } = input;
      requireModel(service, model);
      const select = (entry: Repo) => ({ tla: entry.tlaKey, repo: entry.name });
      return queue(
        principal,
        {
          requestId,
          prompt: chat.prompt,
          ...select(repo),
          contextRepos: others.map(select),
          projectId: project.id,
          turn: { intent: work.action === "fix" ? "edit" : "ask" },
          ...(model && { model }),
          ...(effort && { effort }),
        },
        repo,
        { suggested: { id: suggestion.id, title: suggestion.title, request: work } },
      );
    },
    async startFromTicket(principal: Principal, repo: Repo, prompt: string, comment: string) {
      await queue(principal, { prompt, requestId: comment }, repo, { jira: { comment } });
    },
    /** The titles still being thought of. */
    settled: () => Promise.all(naming),
  };
}
