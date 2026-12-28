/** How a task is shown to the person it belongs to: opened, and as a row of their list. */

import {
  listTasksQuerySchema,
  parseState,
  searchChatsQuerySchema,
  TASK_STATUSES,
  type ListTasksResponse,
  type PipelineState,
  type Repo,
  type SearchChatsResponse,
  type Task,
  type TaskDetailDto,
  type TaskNames,
  type TaskStatus,
} from "@af/core";
import { z } from "zod";
import { taskActivity, taskNames, toTaskDto } from "./dto";
import { HttpError } from "./errors";
import { excerpt } from "./excerpt";
import { parse } from "./http";
import type { Service } from "./service";

const taskCursor = z.tuple([z.iso.datetime({ precision: 6 }), z.uuid()]);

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

export type TaskViews = ReturnType<typeof createTaskViews>;

export function createTaskViews(service: Service) {
  const { store, chat, imageModels, enabled, editable } = service;

  /** The host whose open requests can be listed beside the task. */
  function requestsProvider(repo: Pick<Repo, "scmProvider"> | null) {
    return repo && enabled(repo) ? service.requests?.provider(repo) : undefined;
  }

  /** A sub-agent's parent, or a chat's sub-agents. */
  async function family(task: Task): Promise<Pick<TaskDetailDto, "parent" | "agents">> {
    if (task.options.workflow !== "conversation") return {};
    if (task.agent) {
      const parent = await store.getTask(task.agent.parentId);
      return parent ? { parent: { id: parent.id, title: parent.title } } : {};
    }
    const agents = await store.listAgents(task.id);
    if (!agents.length) return {};
    return {
      agents: agents.flatMap(({ id, agent, options, title, status, archivedAt }) =>
        agent
          ? [
              {
                taskId: id,
                name: agent.name,
                ordinal: agent.ordinal,
                ...(options.model && { model: options.model }),
                ...(options.effort && { effort: options.effort }),
                title,
                status,
                ...(archivedAt && { archived: true as const }),
              },
            ]
          : [],
      ),
    };
  }

  /** The repositories a chat holds, and what it can do with them and for the person. */
  function abilities(
    { repoId, environment, options, agent }: Task,
    state: PipelineState,
    { repo, tla }: TaskNames,
    changed: string[],
  ): NonNullable<TaskDetailDto["chat"]> {
    const setup = !!options.setupEnvironment;
    const execute = !setup && !!repo && !!chat?.shell;
    const showPins = setup || !!environment?.repositories.length;
    const branch = (id: string | null, name: string | undefined) => ({
      name: name || null,
      ...((setup || agent || state.request || (id && changed.includes(id))) && {
        fixed: true as const,
      }),
    });
    const ref = state.baseBranch ?? options.baseBranch;
    return {
      intent: state.intent,
      ...(state.planning && { planning: true as const }),
      ...(service.findsRepositories && !repoId && { autoSelectAvailable: true as const }),
      models: service.taskModels,
      ref,
      ...(repo && {
        branches: [
          branch(repoId, ref ?? repo.defaultBranch),
          ...(options.contextRepos ?? []).map(({ id, revision }) => branch(id, revision.ref)),
          ...(state.opening?.sources ?? []).map((source) => branch(source.id, source.baseBranch)),
        ],
      }),
      scopeVersion: options.scopeVersion ?? 0,
      repositories:
        repo && tla
          ? [
              {
                tla,
                repo: repo.name,
                slug: repo.slug,
                ...(showPins && state.baseSha && { sha: state.baseSha }),
              },
              ...(options.contextRepos ?? []).map(({ tla, repo, slug, revision }) => ({
                tla,
                repo,
                slug,
                ...(showPins && { sha: revision.sha }),
              })),
              ...(state.opening?.sources ?? []).map(({ tla, repo, slug }) => ({ tla, repo, slug })),
            ]
          : [],
      execute,
      ...(execute && chat?.unisolated && { unisolatedCommands: true as const }),
      edit: !setup && editable(repo),
      images: !setup && imageModels.includes(options.model ?? ""),
      ...(!setup && { imageModels }),
    };
  }

  /** Only for the person whose task it is: every caller reads it as theirs. */
  async function detail(task: Task, names?: TaskNames): Promise<TaskDetailDto> {
    const { workflow, reviewOnly, setupEnvironment } = task.options;
    const conversation = workflow === "conversation";
    const info = names ?? (await taskNames(store, task));
    const provider = requestsProvider(info.repo);
    const state = conversation && !reviewOnly ? parseState(task.state) : undefined;
    const changed = state && info.repo ? await store.changedRepositories(task.id) : [];
    return {
      ...toTaskDto(task, info, service.gitlabUrl),
      ...(!conversation && { historyOnly: true as const }),
      // A side chat hands its requests to the chat beside it, which a sub-agent never takes.
      ...(service.sideChats && !reviewOnly && !task.agent && { sideChatAvailable: true as const }),
      ...(provider && { requestsProvider: provider }),
      ...(setupEnvironment && { setupEnvironment: true }),
      ...(state?.request && {
        suggestion: { reason: state.request.reason, sources: state.request.sources ?? [] },
      }),
      ...(await family(task)),
      ...(state && { chat: abilities(task, state, info, changed) }),
      ...(task.status === "running" && task.cancelRequested && { cancelling: true }),
    };
  }

  /** One page of a person's tasks, newest first. */
  async function list(userId: string, input: unknown): Promise<ListTasksResponse> {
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
    const tasks = await store.listTasksForUser(userId, {
      limit: query.limit + 1,
      ...(after && { after }),
      ...(statuses && { statuses }),
      ...(query.archived && { archived: true }),
      ...(query.search && { search: query.search }),
      ...(before && { before }),
    });
    const hasMore = tasks.length > query.limit;
    if (hasMore) tasks.pop();
    const last = tasks.at(-1);
    const nextCursor = hasMore && last ? `${last.createdAtExact}|${last.id}` : null;
    const older =
      query.includeActive && !statuses && !query.search && !before && !after && last && hasMore
        ? await store.listTasksForUser(userId, {
            after: { createdAt: last.createdAtExact, id: last.id },
            limit: query.limit,
            statuses: ["queued", "running"],
          })
        : undefined;
    // Sub-agents come with the chats that started them, whatever the page size.
    const agents =
      query.archived || query.search
        ? []
        : await store.listAgentsOf(
            userId,
            [...tasks, ...(older ?? [])].map((task) => task.id),
          );
    const active = [...tasks, ...(older ?? []), ...agents].filter(
      ({ status }) => status === "running" || status === "queued",
    );
    const activity = await taskActivity(
      store,
      query.includeActivity ? active.map((task) => task.id) : [],
    );
    const row = (task: (typeof tasks)[number]) => {
      const events = activity.get(task.id);
      return {
        ...toTaskDto(task, task.names, service.gitlabUrl),
        ...(events && { activity: events }),
      };
    };
    return {
      tasks: tasks.map(row),
      nextCursor,
      ...(older && { olderActive: older.map(row) }),
      ...(agents.length && { agents: agents.map(row) }),
    };
  }

  /** A person's chats with this text, best matches first. */
  async function search(userId: string, input: unknown): Promise<SearchChatsResponse> {
    const { search, limit } = parse(searchChatsQuerySchema, input);
    const found = await store.searchChats(userId, search, limit);
    return {
      results: found.map(({ task, message }) => ({
        chat: toTaskDto(task, task.names, service.gitlabUrl),
        ...(message && { match: { seq: message.seq, ...excerpt(message.text, search) } }),
      })),
    };
  }

  return { requestsProvider, detail, list, search };
}
