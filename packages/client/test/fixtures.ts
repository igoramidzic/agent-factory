import type { EventDto, TaskDetailDto } from "@af/core";

/** Shared with the tests of the command line and the MCP server, as `@af/client/testing`. */
export function ev(
  seq: number,
  type: EventDto["type"],
  payload: Record<string, unknown> = {},
): EventDto {
  return { seq, taskId: "t", type, payload, createdAt: "2026-01-01T12:00:00.000Z" };
}

export function makeTask(overrides: Partial<TaskDetailDto> = {}): TaskDetailDto {
  return {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    title: "Add retry to ledger client",
    workflow: "conversation",
    prompt: "add retry",
    status: "running",
    phase: "implement",
    tla: "PAY",
    repo: "ledger-api",
    repoSlug: "acme/ledger-api",
    result: null,
    error: null,
    turns: 1,
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}
