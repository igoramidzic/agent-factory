import type { TaskDto } from "@af/core/api-contract";

export const ACTIVE_STATUSES = ["queued", "running", "awaiting_input"] as const;

export function isActive(task: Pick<TaskDto, "status">): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(task.status);
}

/** Legacy completions accept a follow-up, so only their displayed status changes. */
export function displayStatus(task: TaskDto) {
  return task.unansweredQuestions ? "awaiting_input" : task.status;
}

function priority(task: TaskDto): number {
  switch (task.status) {
    case "awaiting_input":
      return task.mine ? 0 : 3;
    case "running":
      return 1;
    case "queued":
      return 2;
    default:
      return 4;
  }
}

/** A task can cross a page boundary or move between active and finished during a refresh. */
export function taskList(tasks: TaskDto[], search: string) {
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
          task.repo,
          task.tla,
          task.repoSlug,
          task.id,
          task.requester?.displayName,
        ].some((field) => field?.toLowerCase().includes(needle)),
    )
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt),
    );
}
