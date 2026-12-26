// @vitest-environment jsdom
import type { TaskDto } from "@af/core/api-contract";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TaskFacts, TaskSummary } from "../src/components/task-summary";
import { taskDetail } from "./task-detail";

const render = (
  overrides: Partial<TaskDto>,
  props: Partial<ComponentProps<typeof TaskSummary>> = {},
) =>
  renderToStaticMarkup(
    <TaskSummary
      task={taskDetail({ status: "running", finishedAt: null, ...overrides })}
      loading={false}
      cancelling={false}
      {...props}
    />,
  );

/** What "Chat details" lists once it is opened. */
const facts = (overrides: Partial<TaskDto>) =>
  renderToStaticMarkup(<TaskFacts task={taskDetail({ status: "running", ...overrides })} />);

it.each(["queued", "running", "completed", "failed", "cancelled"] as const)(
  "leaves how a %s chat is doing to the conversation",
  (status) => {
    const html = render({ status });
    expect(html).toContain(">Update docs</span>");
    expect(html).not.toMatch(/role="status"|Pending|Working|Done|Failed|Cancelled/);
  },
);

it("lists the published request with the branch in the details, not in the bar", () => {
  const published = {
    kind: "pull_request",
    url: "https://github.com/team/docs/pull/25",
    number: 25,
    branch: "docs-update",
    draft: false,
    reviewerRequested: null,
  } as const;
  const html = render({ status: "completed", result: published });
  expect(html).not.toMatch(/Pull request|pull\/25|docs-update/);
  expect(facts({ status: "completed", result: published })).toMatch(
    /Branch.*docs-update.*aria-label="Copy branch".*Pull request.*href="https:\/\/github.com\/team\/docs\/pull\/25".*Pull request #25/,
  );
  // How it ended is in the conversation, not in the bar.
  expect(html).not.toMatch(/Done/);
});

it("offers to open a merge request only when the branch has a link", () => {
  const branch = { kind: "branch" as const, branch: "docs", commit: "abc123" };
  const linked = { ...branch, url: "https://gitlab.example/team/docs/-/merge_requests/new" };
  expect(facts({ status: "completed", result: linked })).toContain("Open merge request");
  expect(render({ status: "completed", result: linked })).not.toContain("merge request");
  expect(facts({ status: "completed", result: { ...branch, url: null } })).not.toContain("href=");
});

it("lists a draft merge request an older task opened", () => {
  const result = {
    kind: "pull_request",
    url: "https://gitlab.example/team/docs/-/merge_requests/9",
    branch: "docs",
    number: 9,
    draft: true,
    reviewerRequested: null,
  } as const;
  const listed = facts({ status: "completed", result });
  expect(listed).toContain("Draft merge request !9");
  expect(listed).not.toContain(">Draft<");
});

it("says nothing in the bar about a chat that changed nothing", () => {
  const result = { kind: "no_changes", reason: "Answered" } as const;
  expect(render({ status: "completed", result })).not.toContain("No changes");
  expect(
    render({ status: "completed", result: { kind: "patch", reason: "No remote" } }),
  ).not.toContain("Patch only");
});

it("says in the bar what holds a running chat up: compacting, or being stopped", () => {
  const context = {
    role: "author",
    limit: 200_000,
    used: 190_000,
    estimated: false,
    compacting: true,
    instructions: 0,
    messages: 190_000,
    agent: 0,
    tools: 0,
  } as const;
  const compacting = render({}, { context });
  expect(compacting).toMatch(/role="status"[^>]*>.*Automatically compacting\./);
  // It may be long over: only the history tells.
  expect(render({}, { context, loading: true })).not.toContain("compacting");
  expect(render({ status: "completed" }, { context })).not.toContain("compacting");
  const stopping = render({}, { context, cancelling: true });
  expect(stopping).toMatch(/role="status"[^>]*>.*Cancelling…/);
  expect(stopping).not.toContain("compacting");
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
    /<header.*<h1[^>]*title="Export ledger entries".*aria-label="Chat options".*aria-label="Chat details"/,
  );
  expect(html).not.toMatch(/Repository:|team\/ledger/);
  // The rest is a click away, so the line stays short.
  expect(html).not.toMatch(/Model|High|<dl|<section/);
});

it("lists a chat's repository in its details, but not its model", () => {
  const listed = facts({ repoSlug: "team/ledger", model: "sonnet", effort: "high" });
  expect(listed).toMatch(/Repository.*team\/ledger/);
  expect(listed).not.toMatch(/Model|High|Branch/);
});

it("shows the page's own actions in the bar, and what the page adds about a chat in its details", () => {
  const html = render(
    {},
    {
      actions: <button type="button">Changes</button>,
      children: <span>Started from Jira</span>,
    },
  );
  expect(html).toContain(">Changes</button>");
  expect(html).toContain('aria-label="Chat details"');
  expect(html).not.toContain("Started from Jira");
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
});

it("divides where a chat works from what it made, only when there are both", () => {
  const result = {
    kind: "pull_request",
    url: "https://github.com/team/docs/pull/25",
    number: 25,
    branch: "docs-update",
    draft: false,
    reviewerRequested: null,
  } as const;
  const both = facts({ repoSlug: "team/ledger", status: "completed", result });
  expect(both).toMatch(
    /team\/ledger.*data-slot="task-work" class="[^"]*border-t[^"]*".*docs-update/,
  );
  // Nothing made yet: nothing to divide.
  expect(facts({ repoSlug: "team/ledger" })).not.toContain('data-slot="task-work"');
  // Only the work: no line above it.
  const alone = facts({ repoSlug: null, tla: null, repo: null, status: "completed", result });
  expect(alone).toContain("docs-update");
  expect(alone).toMatch(/data-slot="task-work" class="flex flex-col"/);
});
