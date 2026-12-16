import {
  pipelineStateSchema,
  type EventDto,
  type InputRequest,
  type InputRequestDto,
  type PipelineStore,
  type Repo,
  type Task,
  type TaskDto,
  type TaskEvent,
} from "@af/core";
import { projectPath } from "@af/scm-gitlab";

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

/** Resolves TLA and repo names for tasks, remembering each lookup for one request. */
export class NameLookup {
  private readonly repos = new Map<string, Promise<Repo | null>>();
  private readonly tlas = new Map<string, Promise<string | null>>();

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

  repo(id: string) {
    let found = this.repos.get(id);
    if (!found) {
      found = this.store.getRepo(id);
      this.repos.set(id, found);
    }
    return found;
  }

  tla(id: string) {
    let found = this.tlas.get(id);
    if (!found) {
      found = this.store.getTla(id).then((tla) => tla?.key ?? null);
      this.tlas.set(id, found);
    }
    return found;
  }
}

/** What the list and detail views show of the pipeline's state. */
function progress(state: unknown): { reviewRounds: number; turns: number } {
  const parsed = pipelineStateSchema.safeParse(state);
  return parsed.success
    ? { reviewRounds: parsed.data.rounds.length, turns: parsed.data.turn }
    : { reviewRounds: 0, turns: 1 };
}

/** `viewerId`: who is looking, which decides whether it is theirs. */
export async function toTaskDto(
  task: Task,
  names: NameLookup,
  viewerId: string,
  gitlabUrl?: string,
): Promise<TaskDto> {
  const repo = task.repoId ? await names.repo(task.repoId) : null;
  const tla = repo?.tlaKey ?? (task.tlaId ? await names.tla(task.tlaId) : null);
  return {
    id: task.id,
    requester: await names.person(task.requesterId),
    mine: task.requesterId === viewerId,
    title: task.title,
    startSource: task.options.startSource,
    followUpSource: task.options.followUpSource,
    prompt: task.prompt,
    status: task.status,
    phase: task.phase,
    tla,
    repo: repo?.name ?? null,
    repoSlug: repo?.slug ?? null,
    repoUrl: repo ? repositoryUrl(repo, gitlabUrl) : null,
    result: task.result,
    error: task.error,
    ...progress(task.state),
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
