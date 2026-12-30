import type { EventDto, TaskDetailDto } from "@af/core/api-contract";

/** A chat that was stopped, unless told otherwise. */
export function taskDetail(overrides: Partial<TaskDetailDto> = {}): TaskDetailDto {
  return {
    id: "task-id",
    title: "Update docs",
    prompt: "Update docs",
    workflow: "conversation",
    status: "cancelled",
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    turns: 1,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    startedAt: "2026-12-01",
    finishedAt: "2026-12-01",
    ...overrides,
  };
}

/** A task from before chats, as the server still sends it: finished, and only there to read. */
export const oldTask = (overrides: Partial<TaskDetailDto> = {}): TaskDetailDto =>
  taskDetail({ workflow: undefined, historyOnly: true, status: "completed", ...overrides });

/** Makes the events of one chat: `const event = eventsOf(task)`, then `event(1, "draft", {})`. */
export const eventsOf =
  ({ id, createdAt }: Pick<TaskDetailDto, "id" | "createdAt">) =>
  (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
    taskId: id,
    seq,
    type,
    createdAt,
    payload,
  });
