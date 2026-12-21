import type { TaskDetailDto } from "@af/core/api-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { disagreement, pendingInput, taskDetail } from "./task-detail";

vi.mock("../src/lib/session", () => ({
  API_BASE_URL: "",
  useSession: () => ({ client: {}, user: { id: "owner" } }),
}));

function render(overrides: Partial<TaskDetailDto>) {
  const query = new QueryClient();
  query.setQueryData(["tasks", "detail", "task-id"], taskDetail(overrides));
  return renderToStaticMarkup(
    <QueryClientProvider client={query}>
      <MemoryRouter initialEntries={["/c/task-id"]}>
        <Routes>
          <Route path="/c/:id" element={<TaskPage />} />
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

it("hides another user’s cached task on a direct link", () => {
  const html = render({ mine: false, title: "Private task", prompt: "Private prompt" });
  expect(html).not.toMatch(/Private task|Private prompt/);
  expect(html).toContain("doesn&#x27;t exist");
  expect(html).not.toContain("You can follow");
  expect(html).not.toContain("can steer it");
  expect(html).not.toContain("Resume task");
  expect(html).not.toContain("<textarea");
});

it.each(["running", "queued"] as const)("offers Stop instead of Send for a %s task", (status) => {
  const html = render({ status });
  expect(html).toContain('aria-label="Stop task"');
  expect(html).not.toContain('aria-label="Send"');
  expect(html).not.toContain("Cancel task");
});

it.each(["completed", "failed"] as const)("still requires a message for a %s task", (status) => {
  const html = render({ status });
  expect(html).not.toContain("Resume task");
  expect(html).toMatch(/<button[^>]*type="submit"[^>]* disabled=/);
});

it("puts a single decision in the docked chat composer without bulk or pagination controls", () => {
  const html = render({ status: "awaiting_input", pendingInput });
  // The question says what it waits for: the bar carries no status.
  expect(html).not.toMatch(/Needs input|data-slot="status-badge"/);
  expect(html).toMatch(
    /data-slot="task-history".*data-slot="task-composer".*<form.*Should shipping be free\?.*<textarea.*Your answer/,
  );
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

it.each(["cancelled", "completed", "awaiting_input", "running", "queued"] as const)(
  "shows a read-only record of a retired %s task",
  (status) => {
    const html = render({
      status,
      historyOnly: true,
      pendingInput: status === "awaiting_input" ? pendingInput : null,
    });
    expect(html).toContain("This task is read-only.");
    expect(html).not.toMatch(/Thinking|Waiting for a free box|Starting a box/);
    expect(html).toContain("Start a new chat");
    expect(html).not.toMatch(/<textarea|Resume task|Send instructions/);
    if (status === "awaiting_input") {
      expect(html).toContain("Decide everything");
      expect(html).toContain("Cancel task");
    }
    if (status === "running" || status === "queued") expect(html).toContain("Stop task");
  },
);
