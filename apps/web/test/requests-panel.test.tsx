// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { RepositoryRequests, TaskDetailDto } from "@af/core/api-contract";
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

it("lists the repository's merge requests by state the way GitLab does", async () => {
  const mine = "https://code.test/pay/ledger/-/merge_requests/14";
  const taskRequests = vi.fn<AgentFactoryClient["taskRequests"]>(async (_, state, cursor) =>
    state === "merged"
      ? page([])
      : cursor
        ? page([item(12, { state: "closed" })])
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
            { next: "more" },
          ),
  );
  const user = await open(
    taskDetail({
      requestsProvider: "gitlab",
      result: {
        kind: "pull_request",
        url: mine,
        number: 14,
        branch: "work/14",
        draft: true,
        reviewerRequested: null,
      },
    }),
    { taskRequests },
  );
  await user.click(await screen.findByRole("button", { name: "Merge requests" }));
  expect(screen.getByRole("tab", { name: "Merge requests" })).toBeTruthy();
  const list = await screen.findByRole("tabpanel", { name: "Open merge requests" });
  expect(taskRequests).toHaveBeenCalledWith("task-id", "open", undefined);
  // The next page follows by itself, and each row is counted once.
  await waitFor(() => expect(taskRequests).toHaveBeenCalledWith("task-id", "open", "more"));
  const rows = await within(list).findAllByRole("listitem");
  expect(rows).toHaveLength(3);
  const first = within(rows[0]!);
  const title = first.getByRole("link", { name: "Draft: Round totals" });
  expect(title.getAttribute("href")).toBe(mine);
  expect(title.getAttribute("target")).toBe("_blank");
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
  expect(within(rows[1]!).getByRole("link", { name: /^Draft:\s*Ship it$/ })).toBeTruthy();
  expect(within(rows[1]!).queryByText("This chat")).toBeNull();
  // The open list has no need to say what each row's state is.
  expect(within(rows[1]!).queryByText("Merged")).toBeNull();

  expect(screen.getByRole("tab", { name: "Open 2" }).getAttribute("aria-selected")).toBe("true");
  expect(
    screen.getByRole("link", { name: "Open merge requests in GitLab" }).getAttribute("href"),
  ).toBe("https://code.test/pay/ledger/-/merge_requests");
  await user.click(screen.getByRole("tab", { name: "Merged 12" }));
  expect(await screen.findByText("There are no merged merge requests.")).toBeTruthy();
  expect(taskRequests).toHaveBeenLastCalledWith("task-id", "merged", undefined);
  expect(screen.getByRole("tab", { name: "Merged 12" }).getAttribute("aria-selected")).toBe("true");

  const calls = taskRequests.mock.calls.length;
  await user.click(screen.getByRole("button", { name: "Refresh merge requests" }));
  await waitFor(() => expect(taskRequests.mock.calls.length).toBeGreaterThan(calls));
});

it("says pull requests for GitHub, names closed ones and recovers from a failed read", async () => {
  const taskRequests = vi
    .fn<AgentFactoryClient["taskRequests"]>()
    .mockRejectedValueOnce(
      new ApiError(502, "requests_unavailable", "GitHub did not list the pull requests."),
    )
    .mockResolvedValueOnce(
      page([], { provider: "github", url: "https://github.com/me/demo/pulls" }),
    )
    .mockResolvedValue(
      page([item(3, { state: "closed", author: null, url: "https://github.com/me/demo/pull/3" })], {
        provider: "github",
        url: "https://github.com/me/demo/pulls",
        counts: { open: 0, merged: 0, closed: 1, all: 1 },
      }),
    );
  const user = await open(taskDetail({ requestsProvider: "github" }), { taskRequests });
  await user.click(await screen.findByRole("button", { name: "Pull requests" }));
  expect((await screen.findByRole("alert")).textContent).toContain("GitHub did not list");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("There are no open pull requests.")).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: /^All/ }));
  const row = await screen.findByRole("listitem");
  expect(row.textContent).toContain("#3 · created 3h ago");
  expect(row.textContent).not.toContain(" by ");
  expect(within(row).getByText("Closed")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open pull requests in GitHub" })).toBeTruthy();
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
