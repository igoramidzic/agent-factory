// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type {
  RepositoryRequestDetail,
  RepositoryRequests,
  TaskDetailDto,
} from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

type Item = RepositoryRequests["items"][number];
const item = (number: number, overrides: Partial<Item> = {}): Item => ({
  number,
  title: `Request ${number}`,
  url: `https://code.test/pay/ledger/-/merge_requests/${number}`,
  state: "open",
  draft: false,
  author: "ada",
  sourceBranch: "work/" + number,
  targetBranch: "main",
  createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
  updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  labels: [],
  comments: 0,
  approved: false,
  checks: null,
  ...overrides,
});
const page = (items: Item[], overrides: Partial<RepositoryRequests> = {}): RepositoryRequests => ({
  provider: "gitlab",
  url: "https://code.test/pay/ledger/-/merge_requests",
  counts: { open: 2, merged: 12, closed: 1, all: 15 },
  items,
  next: null,
  ...overrides,
});

/** The end of the list comes into view as soon as it is watched. */
function seeEverything() {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly seen: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.seen([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
}

async function open(task: TaskDetailDto, client: Partial<AgentFactoryClient>) {
  vi.stubGlobal("scrollTo", vi.fn());
  seeEverything();
  const user = userEvent.setup();
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      ...client,
    },
  });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  return user;
}

it("opens on the chat's own merge requests with the repository's one click away", async () => {
  const taskRequests = vi.fn<AgentFactoryClient["taskRequests"]>(async (_, state, cursor, scope) =>
    scope === "chat"
      ? page(state === "all" ? [item(14, { state: "merged" })] : [], {
          counts: { open: 0, merged: 1, closed: 0, all: 1 },
          chatBranch: "work/14",
        })
      : state === "merged"
        ? page([])
        : cursor
          ? page([item(12, { state: "closed" })], { chatBranch: "work/14" })
          : page(
              [
                item(14, {
                  title: "Draft: Round totals",
                  draft: true,
                  approved: true,
                  comments: 3,
                  checks: "failed",
                  labels: [{ name: "bug", color: "#d73a4a" }, { name: "backend" }],
                }),
                item(13, { title: "Ship it", draft: true, state: "merged", checks: "passed" }),
              ],
              { next: "more", chatBranch: "work/14" },
            ),
  );
  const user = await open(taskDetail({ requestsProvider: "gitlab" }), { taskRequests });
  await user.click(await screen.findByRole("button", { name: "Merge requests" }));
  expect(screen.getByRole("tab", { name: "Merge requests" })).toBeTruthy();
  const own = await screen.findByRole("tabpanel", { name: "All merge requests of this chat" });
  expect(taskRequests).toHaveBeenCalledWith("task-id", "all", undefined, "chat");
  expect(screen.getByRole("button", { name: "This chat" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  const mine = await within(own).findByRole("listitem");
  expect(within(mine).getByText("Merged")).toBeTruthy();
  // Every row here is the chat's, so none is marked as such.
  expect(within(mine).queryByText("This chat")).toBeNull();
  expect(screen.getByRole("tab", { name: "All 1" }).getAttribute("aria-selected")).toBe("true");

  await user.click(screen.getByRole("button", { name: "Repository" }));
  const list = await screen.findByRole("tabpanel", { name: "Open merge requests" });
  // The panel takes its new name at once. The list is asked for after the old one fades out.
  await waitFor(() =>
    expect(taskRequests).toHaveBeenCalledWith("task-id", "open", undefined, "repository"),
  );
  // The next page follows by itself, and each row is counted once.
  await waitFor(() =>
    expect(taskRequests).toHaveBeenCalledWith("task-id", "open", "more", "repository"),
  );
  const rows = await within(list).findAllByRole("listitem");
  expect(rows).toHaveLength(3);
  const first = within(rows[0]!);
  expect(first.getByRole("button", { name: "Draft: Round totals" })).toBeTruthy();
  expect(rows[0]!.textContent).toContain("!14 · created 3h ago by ada");
  expect(rows[0]!.textContent).toContain("updated 5m ago");
  expect(first.getByText("This chat")).toBeTruthy();
  expect(first.getByText("Approved")).toBeTruthy();
  expect(first.getByRole("img", { name: "Pipeline failed" })).toBeTruthy();
  expect(first.getByTitle("3 comments")).toBeTruthy();
  expect(first.getByTitle("work/14 into main").textContent).toContain("main");
  expect(first.getByText("bug")).toBeTruthy();
  expect(first.getByText("backend")).toBeTruthy();
  // A draft the host did not mark in the title is still called one, once.
  expect(within(rows[1]!).getByRole("button", { name: /^Draft:\s*Ship it$/ })).toBeTruthy();
  expect(within(rows[1]!).queryByText("This chat")).toBeNull();
  // The open list has no need to say what each row's state is.
  expect(within(rows[1]!).queryByText("Merged")).toBeNull();

  expect(screen.getByRole("tab", { name: "Open 2" }).getAttribute("aria-selected")).toBe("true");
  expect(
    screen.getByRole("link", { name: "Open merge requests in GitLab" }).getAttribute("href"),
  ).toBe("https://code.test/pay/ledger/-/merge_requests");
  await user.click(screen.getByRole("tab", { name: "Merged 12" }));
  // No skeleton: the tab moves at once, and the open list fades out where it is.
  expect(screen.getByRole("tab", { name: "Merged 12" }).getAttribute("aria-selected")).toBe("true");
  expect(list.querySelector('[data-state="leaving"]')).not.toBeNull();
  expect(within(list).getAllByRole("listitem")).toHaveLength(rows.length);
  expect(list.querySelector('[data-slot="skeleton"]')).toBeNull();
  // The next list fades in once it arrives.
  expect(await screen.findByText("There are no merged merge requests.")).toBeTruthy();
  expect(
    screen
      .getByRole("tabpanel", { name: "Merged merge requests" })
      .querySelector('[data-state="shown"]'),
  ).not.toBeNull();
  expect(taskRequests).toHaveBeenLastCalledWith("task-id", "merged", undefined, "repository");
  // Each list keeps the state it was last read by.
  await user.click(screen.getByRole("button", { name: "This chat" }));
  expect(await screen.findByRole("tab", { name: "All 1" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "All 1" }).getAttribute("aria-selected")).toBe("true");

  const calls = taskRequests.mock.calls.length;
  await user.click(screen.getByRole("button", { name: "Refresh merge requests" }));
  await waitFor(() => expect(taskRequests.mock.calls.length).toBeGreaterThan(calls));
});

it("says pull requests for GitHub, names closed ones and recovers from a failed read", async () => {
  const empty = page([], {
    provider: "github",
    url: "https://github.com/me/demo/pulls",
    counts: { open: 0, merged: 0, closed: 0, all: 0 },
    chatBranch: null,
  });
  const taskRequests = vi
    .fn<AgentFactoryClient["taskRequests"]>()
    .mockRejectedValueOnce(
      new ApiError(502, "requests_unavailable", "GitHub did not list the pull requests."),
    )
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
    .mockResolvedValue(
      page([item(3, { state: "closed", author: null, url: "https://github.com/me/demo/pull/3" })], {
        provider: "github",
        url: "https://github.com/me/demo/pulls",
        counts: { open: 0, merged: 0, closed: 1, all: 1 },
        chatBranch: null,
      }),
    );
  const user = await open(taskDetail({ requestsProvider: "github" }), { taskRequests });
  await user.click(await screen.findByRole("button", { name: "Pull requests" }));
  expect((await screen.findByRole("alert")).textContent).toContain("GitHub did not list");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  // A chat that has published nothing points at the repository's list.
  expect(await screen.findByText("This chat has not opened any pull requests yet.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Show the repository’s" }));
  expect(await screen.findByText("There are no open pull requests.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show the repository’s" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: /^All/ }));
  const row = await screen.findByRole("listitem");
  expect(row.textContent).toContain("#3 · created 3h ago");
  expect(row.textContent).not.toContain(" by ");
  expect(within(row).getByText("Closed")).toBeTruthy();
  // Without a published branch no row is the chat's.
  expect(within(row).queryByText("This chat")).toBeNull();
  expect(screen.getByRole("link", { name: "Open pull requests in GitHub" })).toBeTruthy();
});

const detail = (overrides: Partial<RepositoryRequestDetail> = {}): RepositoryRequestDetail => ({
  ...item(14, {
    title: "Round totals",
    checks: "failed",
    labels: [{ name: "bug", color: "#d73a4a" }],
  }),
  provider: "gitlab",
  description: "## Summary\n\nRounds **totals**.<!-- hidden -->",
  additions: 23,
  deletions: 4,
  files: 3,
  approvedBy: ["bo", "cy"],
  runs: [
    { name: "test", status: "failed", url: "https://code.test/pay/ledger/-/jobs/9" },
    { name: "lint", status: "passed" },
  ],
  commits: [
    { sha: "a1b2c3d4e5f6", title: "Round totals", author: "ada", at: item(1).createdAt },
    { sha: "0f9e8d7c6b5a", title: "Fix lint", author: null, at: item(1).updatedAt },
  ],
  notes: [
    { author: "bo", body: "Looks **right**", at: item(1).updatedAt },
    { author: null, body: "Gone", at: item(1).updatedAt },
  ],
  ...overrides,
});

it("opens a merge request in the panel with its description, pipeline and activity", async () => {
  const taskRequests = vi.fn<AgentFactoryClient["taskRequests"]>(async () =>
    page([item(14, { title: "Round totals" })]),
  );
  const taskRequest = vi
    .fn<AgentFactoryClient["taskRequest"]>()
    .mockRejectedValueOnce(
      new ApiError(502, "requests_unavailable", "GitLab did not show the merge request."),
    )
    .mockResolvedValue(detail());
  const user = await open(taskDetail({ requestsProvider: "gitlab" }), {
    taskRequests,
    taskRequest,
  });
  await user.click(await screen.findByRole("button", { name: "Merge requests" }));
  await user.click(await screen.findByRole("button", { name: "Round totals" }));
  const view = await screen.findByRole("article", { name: "!14 Round totals" });
  expect(taskRequest).toHaveBeenCalledWith("task-id", 14);
  // The row it was opened from already says what and whose it is.
  expect(within(view).getByRole("heading", { name: "Round totals" })).toBeTruthy();
  expect(view.textContent).toContain("!14 · ada requested to merge work/14 into main 3h ago");
  expect(within(view).getByText("Open")).toBeTruthy();
  expect(within(view).getByRole("link", { name: "Open !14 in GitLab" }).getAttribute("href")).toBe(
    "https://code.test/pay/ledger/-/merge_requests/14",
  );
  expect((await within(view).findByRole("alert")).textContent).toContain("GitLab did not show");
  await user.click(within(view).getByRole("button", { name: "Retry" }));

  expect(await within(view).findByRole("heading", { name: "Summary" })).toBeTruthy();
  expect(view.textContent).toContain("Rounds totals.");
  expect(view.textContent).not.toContain("hidden");
  expect(view.textContent).toContain("+23 −4 · 3 files changed · updated 5m ago");
  expect(within(view).getByText("bug")).toBeTruthy();
  expect(within(view).getByText("Pipeline failed")).toBeTruthy();
  const jobs = within(within(view).getByRole("list", { name: "Pipeline jobs" }));
  expect(jobs.getByRole("link", { name: "test" }).getAttribute("href")).toBe(
    "https://code.test/pay/ledger/-/jobs/9",
  );
  expect(jobs.queryByRole("link", { name: "lint" })).toBeNull();
  expect(jobs.getByText("lint")).toBeTruthy();
  expect(within(view).getByText("Approved by bo, cy")).toBeTruthy();
  expect(within(view).getByRole("heading", { name: "Latest commits" })).toBeTruthy();
  expect(within(view).getByText("a1b2c3d")).toBeTruthy();
  expect(within(view).getByText("Fix lint")).toBeTruthy();
  expect(view.textContent).toContain("bo commented 5m ago");
  expect(view.textContent).toContain("Someone commented 5m ago");
  expect(view.textContent).toContain("Looks right");

  await user.click(within(view).getByRole("button", { name: "Merge requests" }));
  expect(await screen.findByRole("tabpanel", { name: /merge requests of this chat/ })).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
});

it("shows a bare pull request without inventing checks, approvals or comments", async () => {
  const merged = item(3, {
    state: "merged",
    author: null,
    approved: true,
    url: "https://github.com/me/demo/pull/3",
  });
  const draft = item(4, { draft: true, url: "https://github.com/me/demo/pull/4" });
  const taskRequests = vi.fn<AgentFactoryClient["taskRequests"]>(async () =>
    page([merged, draft], { provider: "github", url: "https://github.com/me/demo/pulls" }),
  );
  const taskRequest = vi.fn<AgentFactoryClient["taskRequest"]>(async (_, number) =>
    detail({
      ...(number === 3 ? merged : draft),
      provider: "github",
      description: "",
      additions: null,
      deletions: null,
      files: number === 3 ? null : 1,
      approvedBy: [],
      runs: [],
      commits: number === 3 ? [] : [detail().commits[0]!],
      notes: [],
    }),
  );
  const user = await open(taskDetail({ requestsProvider: "github" }), {
    taskRequests,
    taskRequest,
  });
  await user.click(await screen.findByRole("button", { name: "Pull requests" }));
  await user.click(await screen.findByRole("button", { name: "Request 3" }));
  const view = await screen.findByRole("article", { name: "#3 Request 3" });
  expect(await within(view).findByText("No description.")).toBeTruthy();
  expect(view.textContent).toContain("#3 · Someone wants to merge work/3 into main");
  expect(within(view).getByText("Merged")).toBeTruthy();
  expect(view.textContent).not.toContain("changed");
  expect(within(view).getByText("Nothing has run for the latest commit.")).toBeTruthy();
  expect(within(view).queryByRole("list", { name: "Checks jobs" })).toBeNull();
  // The host said it is approved without saying by whom.
  expect(within(view).getByText("Approved")).toBeTruthy();
  expect(within(view).getByText("No comments yet.")).toBeTruthy();
  expect(within(view).queryByRole("heading", { name: /commit/ })).toBeNull();
  expect(within(view).getByRole("link", { name: "Open #3 in GitHub" })).toBeTruthy();

  await user.click(within(view).getByRole("button", { name: "Pull requests" }));
  await user.click(await screen.findByRole("button", { name: /Request 4$/ }));
  const second = await screen.findByRole("article", { name: "#4 Request 4" });
  expect(within(second).getByText("Draft")).toBeTruthy();
  expect(await within(second).findByText("No approvals yet.")).toBeTruthy();
  expect(second.textContent).toContain("+0 −0 · 1 file changed");
  expect(within(second).getByRole("heading", { name: "1 commit" })).toBeTruthy();
});

it("offers no requests tab where the repository's host cannot list them", async () => {
  const taskRequests = vi.fn<AgentFactoryClient["taskRequests"]>();
  sessionStorage.setItem(
    "agent-factory.panel-tabs:task-id",
    JSON.stringify({ tabs: [{ id: "requests", tool: "requests" }], active: "requests" }),
  );
  await open(taskDetail(), { taskRequests });
  expect(await screen.findByRole("button", { name: "Changes" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /requests/i })).toBeNull();
  expect(taskRequests).not.toHaveBeenCalled();
});

it.each(["github", "gitlab"] as const)(
  "opens the published %s request directly from chat",
  async (provider) => {
    const github = provider === "github";
    const task = taskDetail({
      requestsProvider: provider,
      workflow: "conversation",
      status: "completed",
    });
    const link = { number: 14, url: github ? "https://github.com/me/demo/pull/14" : item(14).url };
    const taskRequest = vi
      .fn<AgentFactoryClient["taskRequest"]>()
      .mockResolvedValue(detail({ ...link, provider }));
    const taskRequests = vi
      .fn<AgentFactoryClient["taskRequests"]>()
      .mockResolvedValue(page([], { provider }));
    const user = await open(task, {
      taskRequest,
      taskRequests,
      listEvents: async () => ({
        events: [
          {
            type: "publication",
            seq: 1,
            taskId: task.id,
            createdAt: task.createdAt,
            payload: {
              id: crypto.randomUUID(),
              revision: crypto.randomUUID(),
              actor: "me",
              branch: "topic",
              target: "main",
              repository: "app",
              pushed: true,
              phase: "published",
              operation: github ? "pull-request" : "merge-request",
              link,
            },
          },
        ],
      }),
      taskChanges: async () => ({ branch: "topic", baseBranch: "main", baseSha: null, files: [] }),
    });
    const label = github ? "PR #14" : "MR !14";
    await user.click(screen.getByRole("button", { name: label + " Open in panel" }));
    const view = await screen.findByRole("article", {
      name: (github ? "#" : "!") + "14 Round totals",
    });
    expect(taskRequest).toHaveBeenCalledWith(task.id, 14);
    expect(taskRequests).not.toHaveBeenCalled();
    expect(
      within(view)
        .getByRole("link", { name: /Open .* in Git/ })
        .getAttribute("href"),
    ).toBe(link.url);
    await user.click(
      within(view).getByRole("button", { name: github ? "Pull requests" : "Merge requests" }),
    );
    await waitFor(() => expect(taskRequests).toHaveBeenCalled());
  },
);
