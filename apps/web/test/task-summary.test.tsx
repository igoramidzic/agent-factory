// @vitest-environment jsdom
import type { TaskDto } from "@af/core/api-contract";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TaskFacts, TaskSummary } from "../src/components/task-summary";
import { taskDetail } from "./task-detail";

function render(overrides: Partial<TaskDto>, loading = false, cancelling = false) {
  const task = taskDetail({ status: "running", finishedAt: null, ...overrides });
  return renderToStaticMarkup(
    <TaskSummary
      task={task}
      step="implement"
      timing={{ stage: "implement", durations: { setup: 6000, implement: 16000 } }}
      loading={loading}
      cancelling={cancelling}
      onCancel={vi.fn()}
    />,
  );
}

/** What "Chat details" lists once it is opened. */
const facts = (overrides: Partial<TaskDto>) =>
  renderToStaticMarkup(<TaskFacts task={taskDetail({ status: "running", ...overrides })} />);

it("shows the current step without a speaker label and keeps header cancellation only for pending questions", () => {
  expect(render({})).toContain("Writing the change");
  expect(render({})).not.toMatch(/Coding agent|Review agent/);
  for (const status of ["queued", "running", "awaiting_input"] as const) {
    const html = render({ status });
    expect(html.includes("Cancel task")).toBe(status === "awaiting_input");
    expect(html).not.toContain("Delete");
  }
});

it.each(["completed", "failed", "cancelled"] as const)(
  "keeps %s task history visible without a delete action",
  (status) => {
    const html = render({ status });
    // What happened is in the conversation: the header only says how it ended.
    expect(html).not.toMatch(/Pipeline|Writing the change|22s/);
    expect(html).not.toContain("Delete");
    expect(html).not.toContain("Cancel task");
    expect(html).not.toContain("Coding agent");
  },
);

it("keeps shared tasks read-only", () => {
  expect(render({ mine: false, status: "awaiting_input" })).not.toContain("Cancel task");
  expect(render({ mine: false, status: "completed" })).not.toContain("Delete");
});

it("links the published result and keeps the branch copyable", () => {
  const published = {
    kind: "pull_request",
    url: "https://github.com/team/docs/pull/25",
    number: 25,
    branch: "docs-update",
    draft: false,
    reviewerRequested: null,
  } as const;
  const html = render({ status: "completed", result: published });
  expect(html).toContain("View pull request #25");
  // The branch waits with the chat's other details.
  expect(html).not.toContain("docs-update");
  expect(facts({ status: "completed", result: published })).toMatch(
    /Branch.*docs-update.*aria-label="Copy branch"/,
  );
  // How it ended is in the conversation, not in the bar.
  expect(html).not.toMatch(/Done|data-slot="status-badge"/);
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

it("keeps the result action on a shared task", () => {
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
  expect(html).toContain("View draft merge request !9");
  expect(html).not.toContain("Delete");
});

it("says what a working task is doing and for how long, until it pauses or stops", () => {
  const working = render({});
  expect(working).toMatch(/<\/h1>.*Writing the change.*22s/);
  expect(working).not.toMatch(/Working|data-slot="status-badge"/);
  expect(render({ status: "queued" })).toMatch(/Waiting for a free box/);
  // A question stops the clock: the question itself says what it waits for.
  const waiting = render({ status: "awaiting_input" });
  expect(waiting).not.toMatch(/Writing the change|22s/);
  const stopping = render({}, false, true);
  expect(stopping).toContain("Cancelling…");
  expect(stopping).not.toMatch(/Cancel task|Working|Writing the change/);
});

it("waits for history before saying what a task is doing on reload", () => {
  const loading = render({}, true);
  expect(loading).not.toMatch(/Writing the change|22s/);
  expect(render({})).toContain("22s");
});

it("starts the chat header with the title and omits the repository", () => {
  const chat = {
    title: "Export ledger entries",
    repoSlug: "team/ledger",
    model: "sonnet",
    effort: "high",
  } as const;
  const html = render(chat);
  expect(html).toMatch(
    /<header.*<h1[^>]*title="Export ledger entries".*aria-label="Chat options".*Writing the change.*aria-label="Chat details"/,
  );
  expect(html).not.toMatch(/Repository:|team\/ledger/);
  expect(html).not.toMatch(/<section|aria-label="Task progress"|aria-label="Pipeline"|Time worked/);
  // The rest is a click away, so the line stays short.
  expect(html).not.toMatch(/Model|High|<dl/);
});

it("lists a chat's repository and requester in its details, but not its model", () => {
  const mine = facts({ repoSlug: "team/ledger", model: "sonnet", effort: "high" });
  expect(mine).toMatch(/Repository.*team\/ledger/);
  expect(mine).not.toMatch(/Model|High|Asked by|Branch/);
  // Someone else's chat says whose it is.
  expect(facts({ mine: false, requester: { displayName: "Sam" } })).toMatch(/Asked by.*Sam/);
  expect(facts({ mine: false, requester: undefined })).toMatch(/Asked by.*someone else/);
});

it("keeps chat status labels out of the toolbar while showing elapsed time", () => {
  const working = render({ workflow: "conversation" });
  expect(working).not.toContain("Answering");
  expect(working).toContain("22s");
  expect(render({ workflow: "conversation", status: "queued" })).not.toContain("Waiting to answer");
  const done = render({ workflow: "conversation", status: "completed" });
  expect(done).not.toContain("Private chat");
  expect(done).not.toContain("Answering");
});

it("puts the page's own actions before the result, and says when work is being stopped", () => {
  const task = taskDetail({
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
  const html = renderToStaticMarkup(
    <TaskSummary
      task={task}
      step={undefined}
      timing={{ stage: "publish", durations: {} }}
      loading={false}
      cancelling={false}
      actions={<button type="button">Changes</button>}
    >
      <span>Started from Jira</span>
    </TaskSummary>,
  );
  expect(html).toMatch(/>Changes<\/button>.*View pull request #25/);
  // What the page adds about the task is listed with its details, not in the line.
  expect(html).not.toContain("Started from Jira");
  expect(render({}, false, true)).toMatch(/role="status"[^>]*>.*Cancelling…/);
});

it("offers no chat details when there is nothing to list", () => {
  const empty: Partial<TaskDto> = {
    repoSlug: null,
    tla: null,
    repo: null,
    model: "sonnet",
    result: null,
  };
  expect(render(empty)).not.toContain('aria-label="Chat details"');
  expect(render({ ...empty, mine: false })).toContain('aria-label="Chat details"');
});
