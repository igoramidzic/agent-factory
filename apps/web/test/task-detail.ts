import type { TaskDetailDto } from "@af/core/api-contract";

export function taskDetail(overrides: Partial<TaskDetailDto> = {}): TaskDetailDto {
  return {
    id: "task-id",
    title: "Update docs",
    prompt: "Update docs",
    requester: null,
    mine: true,
    status: "cancelled",
    phase: "implement",
    tla: null,
    repo: null,
    repoSlug: null,
    result: null,
    error: null,
    reviewRounds: 0,
    turns: 1,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
    startedAt: "2026-12-01",
    finishedAt: "2026-12-01",
    pendingInput: null,
    ...overrides,
  };
}

export const disagreement = {
  findingId: "R1-F1",
  title: "Should shipping be free?",
  decisionPrompt: {
    question: "Should shipping be free?",
    accept: "No, because the promotion excludes $50 orders.",
    fix: "Yes, because checkout includes $50 orders.",
  },
  location: "shipping.js:1",
  reviewerPosition: "The ad and checkout disagree on the minimum.\n\nLatest: Include $50 orders.",
  authorPosition: "The promotion excludes $50 orders.",
};
export const pendingInput = {
  id: "input",
  kind: "escalation",
  status: "pending",
  createdAt: "2026-12-01",
  question: "Decide everything",
  options: [
    { id: "fix_all", label: "Fix all" },
    { id: "accept_all", label: "Accept all" },
    { id: "abandon", label: "Abandon" },
  ],
  details: { disagreements: [disagreement] },
} satisfies NonNullable<TaskDetailDto["pendingInput"]>;
