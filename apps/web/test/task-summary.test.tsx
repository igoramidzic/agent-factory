import type { TaskDto } from "@af/core/api-contract";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Pipeline } from "../src/components/pipeline";
import { TaskSummary } from "../src/components/task-summary";

function render(overrides: Partial<TaskDto>, loading = false, cancelling = false) {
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
      timing={{ stage: "implement", durations: { setup: 6000, implement: 16000 } }}
      activity={{ agent: "author", toolCalls: 3 }}
      loading={loading}
      cancelling={cancelling}
      onCancel={vi.fn()}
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
});

it.each(["completed", "failed", "cancelled"] as const)(
  "keeps %s task history visible without a delete action",
  (status) => {
    const html = render({ status });
    expect(html).toContain("Task details");
    expect(html).not.toContain("Delete");
    expect(html).not.toContain("Cancel task");
    expect(html).not.toContain("Coding agent");
  },
);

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
  expect(html).toContain("Pipeline");
  expect(html).not.toContain('aria-current="step"');
  expect(html).toContain("16s");
  expect(html).toContain("(skipped)");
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

it("keeps the result action with the timed stages on a shared task", () => {
  const html = render({
    mine: false,
    status: "completed",
    result: {
      kind: "pull_request",
      url: "https://gitlab.example/team/docs/-/merge_requests/9",
      branch: "docs",
      number: 9,
      draft: true,
      reviewerRequested: null,
    },
  });
  expect(html).toMatch(
    /aria-label="Task progress".*View draft merge request !9.*aria-label="Pipeline"/,
  );
  expect(html).not.toContain("Delete");
});

it("marks just the current stage, including paused and stopped states", () => {
  expect(render({}).match(/aria-current="step"/g)).toHaveLength(1);
  expect(render({ status: "awaiting_input" })).toContain("(waiting)");
  const stopping = render({}, false, true);
  expect(stopping).toContain("Cancelling…");
  expect(stopping).not.toContain("Cancel task");
  expect(stopping).not.toContain("Working");
});

it("shows a single setup segment on both progress bars", () => {
  const compact = renderToStaticMarkup(
    <Pipeline task={{ status: "queued", phase: "resolve" }} step="container" />,
  );
  for (const html of [compact, render({})]) {
    expect(html.match(/<li\b/g)).toHaveLength(4);
    expect(html).toContain("Set up");
  }
  expect(render({})).toContain('title="6s"');
});

it("distinguishes cancelled stages from errors on both progress bars", () => {
  const compact = (status: "failed" | "cancelled") =>
    renderToStaticMarkup(<Pipeline task={{ status, phase: "implement" }} />);
  for (const html of [compact("cancelled"), render({ status: "cancelled" })]) {
    expect(html).toContain("(cancelled)");
    expect(html).not.toContain("negative");
    expect(html).not.toContain('aria-current="step"');
  }
  for (const html of [compact("failed"), render({ status: "failed" })]) {
    expect(html).toContain("(failed)");
    expect(html).toContain("bg-negative");
  }
});

it("waits for history before mounting the timed pipeline on reload", () => {
  for (const status of ["running", "completed"] as const) {
    const loading = render({ status }, true);
    expect(loading).not.toContain('aria-label="Pipeline"');
    expect(loading).not.toContain("22s");
    const ready = render({ status });
    expect(ready).toContain('aria-label="Pipeline"');
    expect(ready).toContain("22s");
  }
});
