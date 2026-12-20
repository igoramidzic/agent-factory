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
  await user.type(screen.getByRole("textbox", { name: "Ask privately" }), "What changed?");
  await user.tab();
  await user.keyboard("{Enter}");
  await screen.findByText("Lost receipt");
  await user.click(button("Ask privately"));
  await screen.findByText("Prices changed");
  expect(ask.mock.calls[0]).toEqual(ask.mock.calls[1]);
  expect(ask.mock.calls[0]?.[0]).toMatchObject({ question: "What changed?", pin });
  expect(screen.getByRole("link", { name: /Return to coding chat/ }).getAttribute("href")).toBe(
    "/tasks/owned",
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
