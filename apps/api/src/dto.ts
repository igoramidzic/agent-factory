import { githubProject } from "@af/scm-git";
import {
  recoveredClarification,
  managedWorkspaceRoute,
  clarificationPrompts,
  pipelineStateSchema,
  type EventDto,
  type InputRequest,
  type InputRequestDto,
  type McpToken,
  type McpTokenDto,
  type PipelineStore,
  type Repo,
  type Task,
  type TaskDto,
  type TaskDetailDto,
  type TaskEvent,
  type TaskStore,
  type TaskNames,
} from "@af/core";
import { projectPath } from "@af/scm-gitlab";

export function toMcpTokenDto(token: McpToken): McpTokenDto {
  return {
    id: token.id,
    name: token.name,
    expiresAt: token.expiresAt.toISOString(),
    lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
  };
}

/** A missing or malformed remote must never prevent reading task history. */
export function repositoryUrl(
  repo: Pick<Repo, "slug" | "scmProvider">,
  gitlabUrl?: string,
): string | null {
  try {
    let url: URL;
    if (repo.scmProvider === "gitlab" && gitlabUrl) {
      url = new URL(gitlabUrl);
      const parts = projectPath(repo.slug, gitlabUrl).split("/");
      if (parts.some((part) => part === "." || part === "..")) return null;
      url.pathname = [url.pathname.replace(/\/+$/, ""), ...parts.map(encodeURIComponent)].join("/");
    } else if (repo.scmProvider === "github") {
      url = new URL("https://github.com/" + githubProject(repo.slug));
    } else if (repo.scmProvider === "git" && /^https?:\/\//i.test(repo.slug)) {
      url = new URL(repo.slug);
      url.pathname = url.pathname.replace(/\.git\/?$/, "");
    } else {
      return null;
    }
    if (!["https:", "http:"].includes(url.protocol)) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

/** Resolve names for details and reuse requester lookups within a runner list. */
export class NameLookup {
  private readonly people = new Map<string, Promise<{ displayName: string } | null>>();

  constructor(private readonly store: Pick<PipelineStore, "getRepo" | "getTla" | "getUser">) {}

  person(id: string) {
    let found = this.people.get(id);
    if (!found) {
      found = this.store
        .getUser(id)
        .then((user) => (user ? { displayName: user.displayName } : null));
      this.people.set(id, found);
    }
    return found;
  }

  async forTask(task: Task): Promise<TaskNames> {
    const repo = task.repoId ? await this.store.getRepo(task.repoId) : null;
    const tla =
      repo?.tlaKey ?? (task.tlaId ? ((await this.store.getTla(task.tlaId))?.key ?? null) : null);
    return { repo, tla, requester: await this.person(task.requesterId) };
  }
}

/** What the list and detail views show of the pipeline's state. */
function progress(task: Task, pending: InputRequest | null | undefined) {
  const parsed = pipelineStateSchema.safeParse(task.state);
  if (!parsed.success) return { reviewRounds: 0, turns: 1 };
  const { rounds, turn, author } = parsed.data;
  const unansweredQuestions = recoveredClarification(task, parsed.data);
  // The checkpoint retains individual choices even for requests saved as Markdown.
  const questions =
    author && (pending?.kind === "clarification" || (pending === null && unansweredQuestions))
      ? clarificationPrompts(author.questions)
      : [];
  return {
    reviewRounds: rounds.length,
    ...(questions.length && { clarificationQuestions: questions }),
    turns: turn,
    ...(unansweredQuestions && { unansweredQuestions }),
  };
}

/** `viewerId`: who is looking, which decides whether it is theirs. */
export function toTaskDto(
  task: Task,
  { repo, tla, requester }: TaskNames,
  viewerId: string,
  gitlabUrl?: string,
  /** Details include the pending request or null. List rows omit it. */
  pending?: InputRequest | null,
): TaskDto & Pick<TaskDetailDto, "clarificationQuestions"> {
  const { startSource, followUpSource, startTrigger, review } = task.options;
  const reviewKind = review && (review.check?.kind ?? "comment");
  return {
    id: task.id,
    requester,
    mine: task.requesterId === viewerId,
    title: task.title,
    workflow: task.options.workflow,
    ...(task.requesterId === viewerId &&
      task.options.workflow === "conversation" && {
        workspaceRoute: task.workspaceRoute ?? managedWorkspaceRoute,
      }),
    // Clients refuse one without repositories. `projectId` says where such a chat belongs.
    ...(task.requesterId === viewerId &&
      task.environment?.repositories.length && { environment: task.environment }),
    ...(task.requesterId === viewerId && task.projectId && { projectId: task.projectId }),
    ...(task.requesterId === viewerId && task.agent && { agent: task.agent }),
    ...(task.archivedAt && { archivedAt: task.archivedAt.toISOString() }),
    reviewOnly: task.options.reviewOnly,
    model: task.options.model,
    effort: task.options.effort,
    startSource,
    followUpSource,
    startTrigger:
      startSource === "automatic"
        ? (startTrigger ?? (review?.turn === 1 ? reviewKind : undefined))
        : undefined,
    followUpTrigger: followUpSource === "automatic" ? reviewKind : undefined,
    prompt: task.prompt,
    status: task.status,
    phase: task.phase,
    tla,
    repo: repo?.name ?? null,
    repoSlug: repo?.slug ?? null,
    repoUrl: repo ? repositoryUrl(repo, gitlabUrl) : null,
    result: task.result,
    error: task.error,
    ...progress(task, pending),
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
  };
}

export function toInputDto(input: InputRequest): InputRequestDto {
  return {
    id: input.id,
    kind: input.kind,
    question: input.question,
    options: input.options,
    details: input.details,
    status: input.status,
    createdAt: input.createdAt.toISOString(),
  };
}

export function toEventDto(event: TaskEvent): EventDto {
  return {
    seq: event.seq,
    taskId: event.taskId,
    type: event.type,
    payload: event.payload,
    createdAt: event.createdAt.toISOString(),
  };
}

/** Only fields used by a list row. Stop events delimit previous turns. */
export async function taskActivity(store: TaskStore, ids: string[]) {
  const result = new Map<string, EventDto[]>();
  for (const event of await store.listTaskActivity(ids)) {
    const fields =
      event.type === "step.started"
        ? ["step", "name", "round", "maxRounds"]
        : event.type === "agent.tool"
          ? ["tool", "name", "summary", "command", "path"]
          : event.type === "task.log"
            ? ["kind", "memUsedMb", "memTotalMb", "oomKills"]
            : null;
    if (!fields) {
      result.delete(event.taskId);
      continue;
    }
    const events = result.get(event.taskId) ?? [];
    events.push({
      ...toEventDto(event),
      payload: Object.fromEntries(
        fields.filter((k) => k in event.payload).map((k) => [k, event.payload[k]]),
      ),
    });
    result.set(event.taskId, events);
  }
  return result;
}
