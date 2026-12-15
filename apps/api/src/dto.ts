import {
  pipelineStateSchema,
  type EventDto,
  type InputRequest,
  type InputRequestDto,
  type PipelineStore,
  type Task,
  type TaskDto,
  type TaskEvent,
} from "@af/core";

/** Resolves TLA and repo names for tasks, remembering each lookup for one request. */
export class NameLookup {
  private readonly repos = new Map<
    string,
    Promise<{ name: string; slug: string; tla: string } | null>
  >();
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
      found = this.store
        .getRepo(id)
        .then((repo) => (repo ? { name: repo.name, slug: repo.slug, tla: repo.tlaKey } : null));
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
export async function toTaskDto(task: Task, names: NameLookup, viewerId: string): Promise<TaskDto> {
  const repo = task.repoId ? await names.repo(task.repoId) : null;
  const tla = repo?.tla ?? (task.tlaId ? await names.tla(task.tlaId) : null);
  return {
    id: task.id,
    requester: await names.person(task.requesterId),
    mine: task.requesterId === viewerId,
    title: task.title,
    prompt: task.prompt,
    status: task.status,
    phase: task.phase,
    tla,
    repo: repo?.name ?? null,
    repoSlug: repo?.slug ?? null,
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
