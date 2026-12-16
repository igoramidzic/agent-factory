import type { TaskDto } from "@af/core/api-contract";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TaskSummary } from "../src/components/task-summary";

function render(overrides: Partial<TaskDto>) {
  const task: TaskDto = {
    id: "task-id",
    title: "Update docs",
    prompt: "Update docs",
    requester: null,
    mine: true,
    status: "running",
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
    finishedAt: null,
    ...overrides,
  };
  return renderToStaticMarkup(
    <TaskSummary
      task={task}
      now={Date.parse(task.updatedAt)}
      step="implement"
      activity={{ agent: "author", toolCalls: 3 }}
      loading={false}
      cancelling={false}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
}

it("shows the running agent and offers cancellation until the task stops", () => {
  expect(render({})).toContain("Coding agent");
  for (const status of ["queued", "running", "awaiting_input"] as const) {
    const html = render({ status });
    expect(html).toContain("Cancel task");
    expect(html).not.toContain("Delete");
  }
  const stopped = render({ status: "failed" });
  expect(stopped).toContain("Delete");
  expect(stopped).not.toContain("Cancel task");
  expect(stopped).not.toContain("Coding agent");
});

it("keeps shared tasks read-only", () => {
  expect(render({ mine: false })).not.toContain("Cancel task");
  expect(render({ mine: false, status: "completed" })).not.toContain("Delete");
});

it("links the published result and keeps the branch copyable", () => {
  const html = render({
    status: "completed",
    result: {
      kind: "pull_request",
      url: "https://github.com/team/docs/pull/25",
      number: 25,
      branch: "docs-update",
      draft: false,
      reviewerRequested: null,
    },
  });
  expect(html).toContain("View pull request #25");
  expect(html).toContain("Copy branch");
  expect(html).toContain("Task details");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain('data-slot="collapsible-trigger"');
  expect(html).toContain("select-none");
  expect(html).not.toContain("Pipeline");
});

it("offers to open a merge request only when the branch has a link", () => {
  const branch = { kind: "branch" as const, branch: "docs", commit: "abc123" };
  expect(
    render({
      status: "completed",
      result: { ...branch, url: "https://gitlab.example/team/docs/-/merge_requests/new" },
    }),
  ).toContain("Open merge request");
  expect(render({ status: "completed", result: { ...branch, url: null } })).not.toContain("href=");
});
