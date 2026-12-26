import type { TaskDto } from "@af/core/api-contract";

export function isActive(task: Pick<TaskDto, "status">): boolean {
  return task.status === "queued" || task.status === "running";
}

function priority(task: TaskDto): number {
  return task.status === "running" ? 0 : task.status === "queued" ? 1 : 2;
}

/** A task can cross a page boundary or move between active and finished during a refresh. */
export function taskList(tasks: TaskDto[], search: string): TaskDto[] {
  const unique = new Map<string, TaskDto>();
  for (const task of tasks) {
    const previous = unique.get(task.id);
    if (!previous || previous.updatedAt < task.updatedAt) unique.set(task.id, task);
  }
  const needle = search.trim().toLowerCase();
  return [...unique.values()]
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
