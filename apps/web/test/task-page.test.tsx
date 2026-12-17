import type { TaskDetailDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => ({ client: {}, user: { id: "owner" } }),
}));

function render(overrides: Partial<TaskDetailDto>) {
  const query = new QueryClient();
  query.setQueryData(["tasks", "detail", "task-id"], {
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
  } satisfies TaskDetailDto);
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={["/tasks/task-id"]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("keeps the warm workspace and its timer out of the task conversation", () => {
  const warm = render({
    warmExpiresAt: new Date(Date.now() + 125000).toISOString(),
    canExtendWorkspace: true,
  });
  expect(warm).not.toMatch(
    /Workspace warm|role="timer"|Release workspace|Time until workspace release/,
  );
  expect(warm).toContain("Resume task");
});

it("blocks sending only while the worker is cancelling, then allows a restart without typing", () => {
  const stopping = render({ status: "running", cancelling: true, finishedAt: null });
  expect(stopping).toMatch(/<textarea[^>]* disabled=/);
  expect(stopping).toMatch(/<textarea[^>]* disabled:bg-transparent /);
  expect(stopping).toMatch(/<textarea[^>]* dark:disabled:bg-transparent/);
  expect(stopping).not.toContain("Resume task");

  const stopped = render({ cancelling: true });
  expect(stopped).not.toMatch(/<textarea[^>]* disabled=/);
  expect(stopped).toContain("Resume task");
  expect(stopped).not.toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
});

it("keeps cancelled tasks read-only for other viewers", () => {
  const html = render({ mine: false });
  expect(html).not.toContain("You can follow");
  expect(html).not.toContain("can steer it");
  expect(html).not.toContain("Resume task");
  expect(html).not.toContain("<textarea");
});

it.each(["running", "queued", "completed", "failed"] as const)(
  "still requires a message for a %s task",
  (status) => {
    const html = render({ status });
    expect(html).not.toContain("Resume task");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
  },
);

const disagreement = {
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
const pendingInput = {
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

it("puts a single decision in the sticky chat composer without bulk or pagination controls", () => {
  const html = render({ status: "awaiting_input", pendingInput });
  expect(html).toMatch(/sticky bottom-0.*<form.*Should shipping be free\?.*<textarea.*Your answer/);
  expect(html).toMatch(
    /Should shipping be free\?.*The ad and checkout disagree on the minimum.*Choose an answer/,
  );
  expect(html).not.toMatch(/Needs your answer|shipping\.js:1|Latest:/);
  expect(html).toContain('aria-keyshortcuts="1"');
  expect(html).toContain('aria-keyshortcuts="2"');
  expect(html).toMatch(
    /Choose an answer.*Yes, because checkout includes.*No, because the promotion excludes.*placeholder="Do something else…".*Send instructions/,
  );
  expect(html.match(/<textarea/g)).toHaveLength(1);
  expect(html).not.toMatch(
    /<summary|<details|Keep the current behavior|Address the issue before continuing|Include \$50 orders/,
  );
  expect(html).not.toMatch(
    /Review agent|Coding agent|Fix all|Accept all|Abandon|Send decisions|Next question|Previous question/,
  );
});

it("only exposes the active question and prevents skipping the first decision", () => {
  const html = render({
    status: "awaiting_input",
    pendingInput: {
      ...pendingInput,
      details: {
        disagreements: [
          disagreement,
          {
            ...disagreement,
            decisionPrompt: undefined,
            findingId: "R1-F2",
            title: "Apply coupons?",
          },
        ],
      },
    },
  });
  expect(html).toMatch(
    /1 of 2.*translateX.*Should shipping be free\?.*The ad and checkout disagree/,
  );
  const slides =
    html
      .match(/<section[^>]*>.*?<\/section>/g)
      ?.filter((slide) => slide.includes("Choose an answer")) ?? [];
  expect(slides).toHaveLength(2);
  for (const slide of slides) {
    expect(slide).toMatch(/<h2.*Choose an answer.*<textarea.*Send instructions/);
    expect(slide).not.toContain("Previous question");
  }
  expect(html).toMatch(/aria-label="Next question"[^>]*disabled/);
  expect(html).toMatch(/inert=""[^>]*>.*Apply coupons/);
  expect(html.match(/aria-keyshortcuts=/g)).toHaveLength(2);
});

it("orders Yes first when it accepts the existing implementation", () => {
  const decisionPrompt = {
    question: "Should coupons preserve free shipping?",
    accept: "Yes, because a coupon should never add a shipping fee.",
    fix: "No, because the minimum applies to the final price.",
  };
  const html = render({
    status: "awaiting_input",
    pendingInput: {
      ...pendingInput,
      details: { disagreements: [{ ...disagreement, decisionPrompt }] },
    },
  });
  expect(html).toMatch(
    /aria-keyshortcuts="1".*Yes, because a coupon.*aria-keyshortcuts="2".*No, because the minimum/,
  );
});

it.each([
  undefined,
  {
    question: "Should we require a change for “Should a $50 order ship free?”?",
    fix: "Yes. Charge shipping at $50.",
    accept: "No. Ship free at $50.",
  },
])("shows the original question for legacy escalations (%j)", (decisionPrompt) => {
  const html = render({
    status: "awaiting_input",
    pendingInput: {
      ...pendingInput,
      details: {
        disagreements: [
          {
            ...disagreement,
            decisionPrompt,
            title: "Should a $50 order ship free?",
            reviewerPosition: "Charge shipping at $50.",
            authorPosition: "Disputes it: Ship free at $50.",
          },
        ],
      },
    },
  });
  expect(html).toContain(">Should a $50 order ship free?</h2>");
  expect(html).toContain("Charge shipping at $50.");
  expect(html).toContain("Ship free at $50.");
  expect(html).not.toMatch(/require a change|Yes\. Charge|No\. Ship/);
});
