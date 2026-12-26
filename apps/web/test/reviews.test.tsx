// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { ReviewDetail, ReviewDiff, ReviewQuestion } from "@af/core/api-contract";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import ReviewsPage from "../src/pages/reviews";
import { renderPage } from "./render";

const key = { project: 12, iid: 9 };
const updated = "2026-12-19T09:30:00Z";
const item = {
  ...key,
  slug: "org/team/api",
  title: "Move rounding",
  author: "sam",
  draft: true,
  updated,
};
const pin = {
  ...key,
  state: "opened",
  source: "topic",
  target: "main",
  head: "a".repeat(40),
  base: "b".repeat(40),
  start: "c".repeat(40),
  version: 22,
};
const anchor = { side: "new", line: 7, path: "src/prices.ts" } as const;
const note = {
  id: 12,
  created: updated,
  author: "sam",
  body: "Round once",
  placement: "current",
  anchor,
} as const;
const detail: ReviewDetail = {
  ...item,
  ...pin,
  pin,
  url: "https://example.test/org/team/api/-/merge_requests/9",
  created: updated,
  reviewers: ["pat"],
  fork: false,
  pipeline: "outdated",
  mergeStatus: "checking",
  conflicts: null,
  approvals: null,
  discussions: {
    threads: [{ id: "one", unresolved: true, notes: [note] }],
    next: 2,
    partial: true,
  },
  chat: null,
};
const diff: ReviewDiff = {
  partial: true,
  files: [
    {
      oldPath: "src/math.ts",
      newPath: "src/prices.ts",
      status: "renamed",
      omitted: null,
      lines: [
        { old: null, new: null, text: "@@ -1 +7 @@" },
        { old: 1, new: null, text: "-total" },
        { old: null, new: 7, text: "+round(total)" },
      ],
    },
    {
      oldPath: "large.bin",
      newPath: "large.bin",
      status: "modified",
      omitted: "binary",
      lines: [],
    },
  ],
};
const path = "/reviews/:project?/:iid?";
const button = (name: string) => screen.getByRole("button", { name });
function page(client: Partial<AgentFactoryClient>, route = "/reviews/12/9") {
  renderPage(<ReviewsPage />, { path, route, session: { reviewsAvailable: true }, client });
  return userEvent.setup();
}

it("opens nested links and pages the roles independently with no duplicate rows", async () => {
  const user = page(
    {
      reviews: async (role, p) =>
        role === "authored"
          ? { items: [], next: null }
          : p === 1
            ? { items: [item], next: 2 }
            : { items: [item, { ...item, project: 13, slug: "org/api" }], next: null },
      openReview: async (url) => {
        if (url !== detail.url) throw Error("Invalid URL");
        return key;
      },
      reviewDetail: async () => detail,
      reviewDiff: async () => diff,
    },
    "/reviews",
  );
  await user.click(await screen.findByRole("button", { name: "Load more" }));
  expect(screen.getAllByRole("link")).toHaveLength(2);
  await user.click(button("Authored by me"));
  await screen.findByText(/No open merge/);
  const field = screen.getByLabelText("GitLab merge request URL");
  await user.type(field, "7{Enter}");
  await screen.findByText("Invalid URL");
  await user.clear(field);
  await user.type(field, detail.url + "{Enter}");
  await screen.findByText("GitLab diff · version 22");
  await user.click(button("src/prices.ts"));
  expect(document.activeElement?.id).toBe("file-0");
  await user.click(button("new src/prices.ts line 7"));
  expect(button("new src/prices.ts line 7").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Patch binary")).toBeTruthy();
  await user.click(screen.getByRole("link", { name: "Reviews" }));
  await screen.findByText("Requested reviews");
});

it("reuses a lost request receipt, navigates citations and hides historical anchors after a push", async () => {
  let current = detail;
  const ask = vi.fn(async (body: ReviewQuestion) => {
    if (ask.mock.calls.length === 1) throw Error("Lost receipt");
    current = {
      ...detail,
      chat: {
        taskId: "owned",
        published: true,
        busy: false,
        turns: [
          {
            pin,
            turn: 2,
            question: body.question,
            pending: false,
            answer: { text: "Prices changed", stale: false, citations: [anchor, { note: 12 }] },
          },
        ],
      },
    };
    return { taskId: "owned", turn: 2 };
  });
  const user = page({
    reviewDetail: async () => current,
    reviewDiff: async () => diff,
    reviewDiscussions: async () => ({
      next: null,
      partial: false,
      threads: [
        {
          id: "two",
          unresolved: false,
          notes: [
            { ...note, id: 13, placement: "outdated" },
            { ...note, id: 14, anchor: null, placement: "unplaced" },
          ],
        },
      ],
    }),
    askReview: ask,
  });
  await user.click(await screen.findByRole("button", { name: "More discussions" }));
  await screen.findByText(/Outdated ·/);
  screen.getByText("Unplaced");
  await user.click(button("new src/prices.ts:7"));
  expect(document.activeElement).toBe(button("new src/prices.ts line 7"));
  await user.type(screen.getByRole("textbox", { name: "Ask in chat" }), "What changed?");
  await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByText("Lost receipt");
  await user.click(button("Ask in chat"));
  await screen.findByText("Prices changed");
  expect(ask.mock.calls[0]).toEqual(ask.mock.calls[1]);
  expect(ask.mock.calls[0]?.[0]).toMatchObject({ question: "What changed?", pin });
  expect(screen.getByRole("link", { name: /Return to chat/ }).getAttribute("href")).toBe(
    "/c/owned",
  );
  await user.click(button("Note #12"));
  expect(document.activeElement?.id).toBe("note-12");
  current = {
    ...current,
    pin: { ...pin, version: 23, head: "d".repeat(40) },
    approvals: { approved: true, remaining: 0, by: ["pat"] },
    conflicts: false,
    pipeline: "failed",
  };
  await user.click(button("Refresh"));
  await screen.findByText(/Historical · Version 22/);
  screen.getByText("failed");
  expect(screen.queryByText("Note #12")).toBeNull();
  current = { ...current, pin: null, chat: null, fork: true };
  act(() => void window.dispatchEvent(new Event("focus")));
  await screen.findByText(/Fork reviews/);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("discards a late read on denial and reauthorizes on reconnect", async () => {
  let resolve!: (data: ReviewDetail) => void;
  const slow = new Promise<ReviewDetail>((done) => {
    resolve = done;
  });
  const load = vi
    .fn<() => Promise<ReviewDetail>>()
    .mockResolvedValueOnce(detail)
    .mockReturnValueOnce(slow)
    .mockRejectedValueOnce(new ApiError(403, "review_access", "Access lost"))
    .mockResolvedValue(detail);
  const user = page({ reviewDetail: load, reviewDiff: async () => diff });
  expect(screen.getByRole("status").textContent).toContain("Loading");
  await screen.findByText("Round once");
  await user.click(button("Refresh"));
  await user.click(button("Refresh"));
  await screen.findByText("Access lost");
  await act(async () => {
    resolve(detail);
    await slow;
  });
  expect(screen.queryByText("Round once")).toBeNull();
  act(() => void window.dispatchEvent(new Event("online")));
  await screen.findByText("Round once");
  act(() => void window.dispatchEvent(new Event("pagehide")));
  await waitFor(() => expect(screen.queryByText("Round once")).toBeNull());
});

it("backs off across focus and manual retries", async () => {
  const load = vi.fn().mockRejectedValue(new ApiError(429, "review_rate", "Rate limited"));
  const user = page({ reviewDetail: load });
  await screen.findByText("Rate limited");
  act(() => void window.dispatchEvent(new Event("focus")));
  await user.click(button("Refresh"));
  expect(load).toHaveBeenCalledTimes(1);
});

const writable: ReviewDetail = {
  ...detail,
  discussionActions: { actor: 10, login: "pat", canResolve: true, pending: [] },
  discussions: {
    partial: false,
    next: null,
    threads: [
      {
        id: "abc",
        unresolved: true,
        version: "a".repeat(64),
        notes: [note],
      },
    ],
  },
};

it("keeps public replies separate, confirms each state change and checks lost delivery without resending", async () => {
  let current = writable;
  const send = vi.fn<AgentFactoryClient["discussionAction"]>(async (request) => {
    if (request.action === "reply") throw new ApiError(0, "network", "Disconnected");
    if (request.action === "check")
      return { thread: "abc", requestId: request.requestId, action: "reply", status: "confirmed" };
    current = {
      ...writable,
      discussions: {
        ...writable.discussions,
        threads: [
          {
            ...writable.discussions.threads[0]!,
            unresolved: request.action === "reopen",
            version: "b".repeat(64),
          },
        ],
      },
    };
    return {
      thread: "abc",
      requestId: request.requestId,
      action: request.action,
      status: "confirmed",
    };
  });
  const user = page({
    reviewDetail: async () => current,
    reviewDiff: async () => diff,
    discussionAction: send,
  });
  await screen.findByText("Round once");
  await user.type(screen.getByLabelText("Ask in chat"), "Do not post");
  await user.click(button("Reply"));
  const field = screen.getByLabelText("Public reply as @pat");
  expect((field as HTMLTextAreaElement).value).toBe("");
  await user.type(field, "Draft");
  await user.clear(field);
  await user.type(field, "Checked with discounts.");
  expect(send).not.toHaveBeenCalled();
  await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByText(/Delivery unknown/);
  expect(send.mock.calls[0]?.[0]).toMatchObject({
    action: "reply",
    actor: 10,
    thread: { id: "abc", version: "a".repeat(64) },
    pin,
    body: "Checked with discounts.",
  });
  await user.click(button("Check GitLab again"));
  await screen.findByText("Reply posted.");
  expect(send.mock.calls[1]?.[0]).toEqual({
    action: "check",
    ...key,
    requestId: send.mock.calls[0]?.[0].requestId,
  });
  expect(screen.getByDisplayValue("Do not post")).toBeTruthy();
  await user.click(button("Resolve thread"));
  await user.click(button("Cancel"));
  expect(send).toHaveBeenCalledTimes(2);
  await user.click(button("Resolve thread"));
  await user.click(button("Confirm resolve"));
  await user.click(await screen.findByRole("button", { name: "Reopen thread" }));
  await user.click(button("Confirm reopen"));
  await screen.findByText("Thread reopened.");
  expect(send.mock.calls.map(([input]) => input.action)).toEqual([
    "reply",
    "check",
    "resolve",
    "reopen",
  ]);
});

it("prevents an open draft reply and selected threads from silently following a new revision", async () => {
  let current: ReviewDetail = {
    ...writable,
    chat: { taskId: "mine", published: true, fixes: true, busy: false, turns: [] },
  };
  const send = vi.fn();
  const user = page({
    reviewDetail: async () => current,
    reviewDiff: async () => diff,
    discussionAction: send,
  });
  await user.click(await screen.findByRole("checkbox"));
  await user.click(button("Reply"));
  await user.type(screen.getByLabelText("Public reply as @pat"), "Could we add a test?");
  current = { ...current, pin: { ...pin, version: 77 } };
  await user.click(button("Refresh"));
  await screen.findByText(/Selection changed/);
  expect(screen.queryByRole("button", { name: "Fix in chat" })).toBeNull();
  await user.click(button("Post reply"));
  expect(send).not.toHaveBeenCalled();
  await user.click(button("Cancel"));
  await user.click(button("Clear selection"));
  expect(screen.queryByText("1 selected")).toBeNull();
});

it("sends just two versioned thread references from four open discussions to the linked chat", async () => {
  const fix = vi
    .fn<AgentFactoryClient["fixReview"]>()
    .mockRejectedValueOnce(new Error("Chat unavailable"))
    .mockRejectedValueOnce(new ApiError(403, "review_access", "Refresh your access"));
  const threads = [1, 2, 3, 4].map((id) => ({
    id: "thread-" + id,
    version: String(id).repeat(64),
    unresolved: true,
    notes: [{ ...note, id }],
  }));
  const user = page({
    reviewDetail: vi
      .fn<AgentFactoryClient["reviewDetail"]>()
      .mockResolvedValueOnce({
        ...detail,
        chat: { taskId: "mine", published: true, fixes: true, busy: false, turns: [] },
        discussions: { partial: false, next: null, threads },
      })
      .mockRejectedValue(new ApiError(403, "review_access", "Access withdrawn")),
    reviewDiff: async () => diff,
    fixReview: fix,
  });
  await user.click(await screen.findByLabelText("Select thread #2 for a fix"));
  await user.click(screen.getByLabelText("Select thread #4 for a fix"));
  expect(screen.getByText("2 selected")).toBeTruthy();
  await user.click(button("Fix in chat"));
  await screen.findByText("Chat unavailable");
  const requestId = fix.mock.calls[0]?.[0].requestId;
  expect(requestId).toBeTruthy();
  expect(fix.mock.calls[0]?.[0]).toEqual({
    taskId: "mine",
    requestId,
    pin,
    selection: {
      kind: "discussions",
      threads: [
        { id: "thread-2", version: "2".repeat(64) },
        { id: "thread-4", version: "4".repeat(64) },
      ],
    },
  });
  await user.click(button("Fix in chat"));
  await screen.findByText("Access withdrawn");
  expect(fix.mock.calls[1]).toEqual(fix.mock.calls[0]);
  expect(screen.queryByText("Move rounding")).toBeNull();
  expect(screen.queryAllByText("Round once")).toHaveLength(0);
});

it("refetches and focuses the linked thread when reopening a review", async () => {
  const load = vi.fn(async () => writable);
  page({ reviewDetail: load, reviewDiff: async () => diff }, "/reviews/12/9?thread=abc");
  const link = await screen.findByRole("link", { name: "Link to discussion #12" });
  expect(link.getAttribute("href")).toBe("/reviews/12/9?thread=abc");
  expect(load).toHaveBeenCalledWith({ ...key, thread: "abc" });
  await waitFor(() => expect(document.activeElement?.id).toBe("thread-abc"));
});

it("drops a review from view when another tab finds that access has changed", async () => {
  page({ reviewDetail: async () => detail, reviewDiff: async () => diff });
  await screen.findByText("Round once");
  const other = new BroadcastChannel("reviews::me");
  other.postMessage("invalidate");
  await screen.findByText("GitLab access changed. Refresh to check access.");
  expect(screen.queryByText("Round once")).toBeNull();
  other.close();
});

it("reloads, showing nothing of the review, when the sign-in changes in another tab", async () => {
  page({ reviewDetail: async () => detail, reviewDiff: async () => diff });
  await screen.findByText("Round once");
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" })));
  expect(reload).not.toHaveBeenCalled();
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "agent-factory.token" })));
  expect(reload).toHaveBeenCalledOnce();
  expect(screen.queryByText("Round once")).toBeNull();
});

it("reads the review again when the browser restores the page", async () => {
  const load = vi.fn(async () => detail);
  page({ reviewDetail: load, reviewDiff: async () => diff });
  await screen.findByText("Round once");
  act(() => void window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })));
  expect(load).toHaveBeenCalledOnce();
  act(() => void window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
});
