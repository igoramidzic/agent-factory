import type { TaskDto } from "@af/core/api-contract";

export function isActive(task: Pick<TaskDto, "status">): boolean {
  return task.status === "queued" || task.status === "running";
}

function priority(task: TaskDto): number {
  return task.status === "running" ? 0 : task.status === "queued" ? 1 : 2;
}

/** Each task once, as it was last told: it can arrive twice, across pages or with an update. */
export function latestTasks(tasks: readonly TaskDto[]): Map<string, TaskDto> {
  const unique = new Map<string, TaskDto>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (!previous || previous.updatedAt < task.updatedAt) unique.set(task.id, task);
  }
  return unique;
}

/** The tasks that match the search: those at work first, then the latest. */
export function taskList(tasks: readonly TaskDto[], search: string): TaskDto[] {
  const needle = search.trim().toLowerCase();
  return [...latestTasks(tasks).values()]
    .filter(
      (task) =>
        !needle ||
        [
          task.title,
          task.prompt,
          task.repo && `${task.tla}/${task.repo}`,
          task.repoSlug,
          task.id,
        ].some((field) => field?.toLowerCase().includes(needle)),
    )
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
    );
}
