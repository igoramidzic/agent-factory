import type { EventDto, InputRequestDto, TaskDetailDto } from "@af/core";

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
    requester: { displayName: "Ada" },
    mine: true,
    prompt: "add retry",
    status: "running",
    phase: "implement",
    tla: "PAY",
    repo: "ledger-api",
    repoSlug: "acme/ledger-api",
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-01-01T12:00:00.000Z",
    updatedAt: "2026-01-01T12:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    pendingInput: null,
    ...overrides,
  };
}

export const repoQuestion: InputRequestDto = {
  id: "in-1",
  kind: "repo_confirmation",
  question: "Which repo did you mean?",
  options: [
    { id: "PAY/ledger-api", label: "PAY/ledger-api" },
    { id: "PAY/billing", label: "PAY/billing", description: "Invoices" },
  ],
  details: null,
  status: "pending",
  createdAt: "2026-01-01T12:00:00.000Z",
};

export const escalation: InputRequestDto = {
  id: "in-2",
  kind: "escalation",
  question: "Decide.",
  options: [
    { id: "fix_all", label: "Fix all" },
    { id: "accept_all", label: "Accept all" },
    { id: "abandon", label: "Abandon" },
  ],
  details: {
    reason: "round_limit",
    round: 3,
    disagreements: [
      { findingId: "R1-F1", severity: "blocker", title: "a" },
      { findingId: "R2-F1", severity: "major", title: "b" },
      { findingId: "V-abc", severity: "blocker", title: "c" },
    ],
  },
  status: "pending",
  createdAt: "2026-01-01T12:00:00.000Z",
};
