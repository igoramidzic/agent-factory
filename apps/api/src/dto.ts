import { githubProject } from "@af/scm-git";
import {
  pipelineStateSchema,
  type EventDto,
  type McpToken,
  type McpTokenDto,
  type Repo,
  type Task,
  type TaskDto,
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

export async function taskNames(
  store: Pick<TaskStore, "getRepo" | "getTla">,
  task: Task,
): Promise<TaskNames> {
  const repo = task.repoId ? await store.getRepo(task.repoId) : null;
  const tla = repo?.tlaKey ?? (task.tlaId ? (await store.getTla(task.tlaId))?.key : undefined);
  return { repo, tla: tla ?? null };
}

/** Tabs and command lines from before 2026-12-26 refuse a task without these. */
const FOR_OLDER_CLIENTS = { reviewRounds: 0, pendingInput: null };

/** A state this build cannot read must never prevent reading the task. */
function turns(state: unknown): number {
  const parsed = pipelineStateSchema.safeParse(state);
  return parsed.success ? parsed.data.turn : 1;
}

/** Only for the person whose task it is: nobody else can open one. */
export function toTaskDto(task: Task, { repo, tla }: TaskNames, gitlabUrl?: string): TaskDto {
  return {
    id: task.id,
    title: task.title,
    workflow: task.options.workflow,
    // Clients refuse one without repositories. `projectId` says where such a chat belongs.
    ...(task.environment?.repositories.length && { environment: task.environment }),
    ...(task.projectId && { projectId: task.projectId }),
    ...(task.agent && { agent: task.agent }),
    ...(task.archivedAt && { archivedAt: task.archivedAt.toISOString() }),
    reviewOnly: task.options.reviewOnly,
    model: task.options.model,
    effort: task.options.effort,
    startSource: task.options.startSource,
    prompt: task.prompt,
    status: task.status,
    phase: task.phase,
    tla,
    repo: repo?.name ?? null,
    repoSlug: repo?.slug ?? null,
    repoUrl: repo ? repositoryUrl(repo, gitlabUrl) : null,
    result: task.result,
    error: task.error,
    turns: turns(task.state),
    ...FOR_OLDER_CLIENTS,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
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

const ROW_FIELDS = ["tool", "name", "summary", "command", "path"];

/** What each chat's agent last did, with only the fields a list row uses. */
export async function taskActivity(store: TaskStore, ids: string[]) {
  const result = new Map<string, EventDto[]>();
  for (const event of await store.listTaskActivity(ids)) {
    const fields = ROW_FIELDS.filter((field) => field in event.payload);
    const payload = Object.fromEntries(fields.map((field) => [field, event.payload[field]]));
    result.set(event.taskId, [{ ...toEventDto(event), payload }]);
  }
  return result;
}
