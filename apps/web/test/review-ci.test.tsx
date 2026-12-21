// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { ReviewCi, ReviewDetail, ReviewQuestion, ReviewTrace } from "@af/core/api-contract";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";
import ReviewsPage from "../src/pages/reviews";
import { renderPage } from "./render";

const pin = {
  project: 81,
  iid: 7,
  version: 32,
  state: "opened",
  source: "topic",
  target: "main",
  head: "a".repeat(40),
  base: "b".repeat(40),
  start: "c".repeat(40),
};
const job = {
  id: 102,
  stage: "test",
  name: "prices",
  duration: 2.3,
  status: "failed",
  url: "https://git.example.test/group/repo/-/jobs/102",
  optional: false,
  erased: false,
};
const ref = { kind: "job" as const, pipeline: 42, job: job.id };
const ci: ReviewCi = {
  kind: "branch",
  pipeline: 42,
  status: "failed",
  sha: pin.head,
  traces: true,
  jobs: [job],
  partial: false,
  url: "https://git.example.test/group/repo/-/pipelines/42",
};
const date = "2026-12-19T11:00:00Z";
const chat = { taskId: crypto.randomUUID(), published: true, fixes: true, busy: false, turns: [] };
const detail: ReviewDetail = {
  ...pin,
  pin,
  ci,
  slug: "group/repo",
  title: "Round once",
  author: "alex",
  updated: date,
  created: date,
  draft: false,
  url: "https://git.example.test/group/repo/-/merge_requests/7",
  conflicts: false,
  reviewers: null,
  approvals: null,
  fork: false,
  pipeline: "failed",
  mergeStatus: "checking",
  discussions: { threads: [], partial: false, next: null },
  chat,
};
const trace: ReviewTrace = {
  ref,
  sha: pin.head,
  lines: [
    { number: 3, text: "$ pnpm test" },
    { number: 17, text: "AssertionError: <img src=x> 100 != 99" },
  ],
};
const setup = (client: Partial<AgentFactoryClient>) => {
  renderPage(<ReviewsPage />, {
    route: "/reviews/81/7?job=102",
    path: "/reviews/:project/:iid",
    session: { reviewsAvailable: true },
    client: {
      reviewDetail: async () => detail,
      reviewDiff: async () => ({ partial: false, files: [] }),
      ...client,
    },
  });
  return userEvent.setup();
};
const section = () => within(screen.getByRole("region", { name: "GitLab CI" }));
const button = (name: string) => section().getByRole("button", { name });

it("only reads explicit job excerpts and reuses the exact chat request after a lost acknowledgement", async () => {
  let current = detail;
  const reviewTrace = vi.fn(async () => trace);
  const askReview = vi.fn(async (body: ReviewQuestion) => {
    if (askReview.mock.calls.length === 1) throw Error("Lost receipt");
    current = {
      ...detail,
      chat: {
        ...chat,
        turns: [
          {
            job: ref,
            pin,
            turn: 1,
            question: body.question,
            pending: false,
            answer: {
              text: "Check rounding [job 102, line 17]",
              stale: false,
              citations: [{ job: 102, line: 17 }],
            },
          },
        ],
      },
    };
    return { taskId: chat.taskId, turn: 1 };
  });
  const user = setup({ reviewDetail: async () => current, reviewTrace, askReview });
  await screen.findByText("Branch pipeline");
  expect(reviewTrace).not.toHaveBeenCalled();
  const selected = section().getByRole("article");
  expect(selected.getAttribute("aria-current")).toBe("true");
  expect(section().getByRole("link", { name: "prices" }).getAttribute("href")).toBe(job.url);
  expect(section().getByText("2s")).toBeTruthy();
  // The linked job takes the focus once it is listed. Move on only after it has.
  await waitFor(() => expect(document.activeElement).toBe(selected));
  button("View excerpt").focus();
  await user.keyboard("{Enter}");
  expect(reviewTrace).toHaveBeenCalledWith(pin, ref);
  expect(await screen.findByText(/AssertionError/)).toBeTruthy();
  expect(selected.querySelector("img")).toBeNull();
  await user.click(button("Explain failure"));
  await screen.findByText("Lost receipt");
  await user.click(button("Explain failure"));
  expect(askReview.mock.calls[1]).toEqual(askReview.mock.calls[0]);
  expect(askReview.mock.calls[0]![0]).toMatchObject({ pin, job: ref });
  expect(JSON.stringify(askReview.mock.calls)).not.toContain("AssertionError");
  await user.click(await screen.findByRole("button", { name: "Job #102 · line 17" }));
  expect(document.activeElement).toBe(selected);
  await user.click(button("Hide excerpt"));
  expect(screen.queryByText(/AssertionError/)).toBeNull();
  await user.click(button("View excerpt"));
  expect(await screen.findByText(/AssertionError/)).toBeTruthy();
  current = {
    ...detail,
    ci: {
      ...ci,
      pipeline: 43,
      kind: "merge-request",
      status: "success",
      jobs: [{ ...job, id: 103, status: "success" }],
    },
  };
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Merge request pipeline");
  expect(screen.queryByText(/AssertionError/)).toBeNull();
  expect(screen.queryByText("View excerpt")).toBeNull();
  expect(screen.getByText(/no longer current/)).toBeTruthy();
});
it("sends only the selected job IDs to the linked coding conversation and handles access failures", async () => {
  const fixReview = vi
    .fn<AgentFactoryClient["fixReview"]>()
    .mockRejectedValueOnce(new ApiError(0, "network", "Lost reply"))
    .mockRejectedValueOnce(new ApiError(422, "trace_unavailable", "Trace no longer available"));
  const reviewTrace = vi.fn(async () => {
    if (reviewTrace.mock.calls.length === 1)
      throw new ApiError(422, "trace_unavailable", "No safe excerpt");
    if (reviewTrace.mock.calls.length === 3) throw new ApiError(409, "review_changed", "Moved");
    return trace;
  });
  const user = setup({ fixReview, reviewTrace });
  await user.click(await screen.findByRole("button", { name: "View excerpt" }));
  await screen.findByText("No safe excerpt");
  expect(screen.queryByText("Explain failure")).toBeNull();
  await user.click(button("View excerpt"));
  await user.click(button("Fix in chat"));
  expect(fixReview).toHaveBeenCalledWith(
    expect.objectContaining({ selection: ref, pin, taskId: chat.taskId }),
  );
  expect(JSON.stringify(fixReview.mock.calls)).not.toContain("AssertionError");
  await screen.findByText("Lost reply");
  await user.click(button("Fix in chat"));
  await screen.findByText("Trace no longer available");
  expect(fixReview.mock.calls[1]).toEqual(fixReview.mock.calls[0]);
  expect(screen.queryByText(/AssertionError|Explain failure/)).toBeNull();
  await user.click(button("View excerpt"));
  await waitFor(() =>
    expect(screen.queryByText(/Trace no longer available|AssertionError/)).toBeNull(),
  );
});
it.each([403, 404, 409])(
  "removes the job and MR while rechecking a rejected fix (%i)",
  async (status) => {
    const reviewDetail = vi
      .fn<AgentFactoryClient["reviewDetail"]>()
      .mockResolvedValueOnce(detail)
      .mockRejectedValue(new ApiError(403, "review_access", "Access withdrawn"));
    const user = setup({
      reviewDetail,
      reviewTrace: async () => trace,
      fixReview: async () => {
        throw new ApiError(status, "review_changed", "Recheck this revision");
      },
    });
    await user.click(await screen.findByRole("button", { name: "View excerpt" }));
    await screen.findByText(/AssertionError/);
    await user.click(button("Fix in chat"));
    await screen.findByText("Access withdrawn");
    expect(screen.queryByText(/Round once|AssertionError|GitLab CI/)).toBeNull();
  },
);
it("keeps status and links visible when excerpts are off, erased or unavailable", async () => {
  let current = {
    ...detail,
    ci: {
      ...ci,
      partial: true,
      traces: false,
      jobs: [
        ...Array.from({ length: 4 }, (_, i) => ({
          ...job,
          id: i + 1,
          status: "running",
          duration: null,
        })),
        { ...job, erased: true, optional: true },
        { ...job, id: 122 },
      ],
    },
  };
  const user = setup({ reviewDetail: async () => current });
  await screen.findByText("Log erased");
  expect(screen.queryByText("View excerpt")).toBeNull();
  expect(screen.getByText(/Partial job list/)).toBeTruthy();
  await user.click(button("Show all 6 jobs"));
  expect(section().getAllByRole("article")).toHaveLength(6);
  current = { ...current, ci: { ...current.ci, jobs: [] } };
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("No jobs reported yet.");
});
