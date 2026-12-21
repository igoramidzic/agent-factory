// @vitest-environment jsdom
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/activity";
import { practiceTask } from "../src/lib/practice-task";
import { renderPage } from "./render";

it("folds progress at completion and keeps the final reply and merge request visible", async () => {
  const user = userEvent.setup();
  const items = buildTimeline(practiceTask(0, 152).events);
  const { unmount } = renderPage(<Timeline items={items} />);
  const toggle = screen.getByRole("button", { name: "Worked for 2m 32s", expanded: false });
  expect(screen.queryByText(/Every page shares/)).toBeNull();
  expect(screen.getByText(/Pressing Escape clears/)).toBeDefined();
  expect(screen.getByText(/Merge request opened/)).toBeDefined();
  await user.tab();
  expect(document.activeElement).toBe(toggle);
  await user.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Workspace setup" })).toBeDefined();
  expect(screen.queryByText(/Coding agent|Review agent/)).toBeNull();
  expect(screen.getByText(/Every page shares/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: /Searched code/ }));
  expect(screen.getByText(/rg -l SearchField/)).toBeDefined();
  await user.click(toggle);
  expect(screen.queryByText(/Every page shares/)).toBeNull();
  expect(screen.getByText(/Pressing Escape clears/)).toBeDefined();
  unmount();
  renderPage(<Timeline items={items} logs />);
  expect(screen.queryByText(/Worked for/)).toBeNull();
  expect(screen.getByText(/Every page shares/)).toBeDefined();
});

it("shows the final answer directly below the elapsed time", () => {
  renderPage(
    <Timeline
      items={[
        {
          kind: "message",
          role: "author",
          text: "Checking the code.",
          seq: 1,
          at: "2026-12-18T09:00:00Z",
        },
        {
          kind: "outcome",
          outcome: "completed",
          text: "Fixed.",
          seq: 2,
          at: "2026-12-18T09:10:51Z",
        },
      ]}
    />,
  );
  expect(screen.getByRole("button", { name: "Worked for 10m 51s" })).toBeDefined();
  expect(screen.queryByText("Checking the code.")).toBeNull();
  expect(screen.queryByText("completed")).toBeNull();
  expect(screen.getByText("Fixed.")).toBeDefined();
});

it("shows live and replayed Codebase Analyst activity without the tool payload", async () => {
  const user = userEvent.setup();
  const base = { taskId: "t", createdAt: "2026-12-20T12:00:00Z" };
  const tool = {
    role: "author",
    messageId: "answer-1",
    toolCallId: "a",
    tool: "ask_codebase_analyst",
  };
  const start = {
    ...base,
    seq: 1,
    type: "agent.tool" as const,
    payload: { ...tool, phase: "started", summary: "private question" },
  };
  const live = renderPage(<Timeline live items={buildTimeline([start])} />);
  expect(screen.getByRole("status").textContent).toBe("Asking Codebase Analyst");
  expect(screen.queryByRole("button")).toBeNull();
  live.unmount();
  const items = buildTimeline([
    start,
    {
      ...base,
      seq: 2,
      type: "agent.tool",
      payload: { ...tool, phase: "finished", isError: true, outputTail: "private output" },
    },
    {
      ...base,
      seq: 3,
      type: "task.completed",
      payload: {
        messageId: tool.messageId,
        turn: 1,
        summary: "I couldn't check other services.",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    },
  ]);
  renderPage(<Timeline items={items} />);
  await user.click(screen.getByRole("button", { name: /^Worked for/ }));
  expect(screen.getByText("Couldn’t ask Codebase Analyst")).toBeDefined();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText(/private question|private output|ask_codebase_analyst/)).toBeNull();
});

it.each([
  [60, "1m 00s"],
  [352, "5m 52s"],
  [3600, "1h 00m 00s"],
  [3723, "1h 02m 03s"],
] as const)("formats %i seconds of chat work", (seconds, label) => {
  const base = { taskId: "t", createdAt: new Date(0).toISOString() };
  const items = buildTimeline([
    {
      ...base,
      seq: 1,
      type: "agent.tool",
      payload: { role: "author", messageId: "m", tool: "read_file", summary: "Read" },
    },
    {
      ...base,
      seq: 2,
      createdAt: new Date(seconds * 1000).toISOString(),
      type: "task.completed",
      payload: {
        turn: 1,
        messageId: "m",
        summary: "Done",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
      },
    },
  ]);
  renderPage(<Timeline items={items} />);
  screen.getByRole("button", { name: "Worked for " + label });
});
