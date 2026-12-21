// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "./dom";
import { FOLD_MS, Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/activity";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const id = "answer-1";
function script(...steps: [EventDto["type"], EventDto["payload"]][]) {
  return steps.map(([type, payload], index): EventDto => ({
    taskId: "t",
    seq: index + 1,
    createdAt: new Date(index * 1000).toISOString(),
    type,
    payload,
  }));
}
const tool = (toolCallId: string, phase: string): [EventDto["type"], EventDto["payload"]] => [
  "agent.tool",
  { role: "author", messageId: id, toolCallId, tool: "read_file", summary: "a.ts", phase },
];
const says = (text: string): [EventDto["type"], EventDto["payload"]] => [
  "agent.message",
  { role: "author", messageId: id, text },
];
const completed = (summary: string): [EventDto["type"], EventDto["payload"]] => [
  "task.completed",
  {
    turn: 1,
    messageId: id,
    summary,
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
  },
];
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const view = (events: EventDto[], live: boolean) => (
  <Timeline items={buildTimeline(events)} live={live} />
);
const fold = () => screen.queryByRole("button", { name: /^Worked for/, expanded: false });

it("folds the work first, then starts the reply", () => {
  const events = script(
    says("Reading the file."),
    tool("a", "started"),
    tool("a", "finished"),
    says("It is fixed."),
    completed("It is fixed."),
  );
  const { rerender, container } = render(view(events.slice(0, 3), true));
  screen.getByText("Reading the file.");
  screen.getByRole("button", { name: "Read a.ts" });

  rerender(view(events, false));
  expect(fold()).not.toBeNull();
  const leaving = container.querySelector("[inert]")!;
  expect(leaving.textContent).toContain("Reading the file.");
  expect(leaving.textContent).toContain("Read a.ts");
  expect(container.textContent).not.toContain("fixed");

  wait(FOLD_MS - 50);
  expect(container.textContent).not.toContain("fixed");
  wait(50);
  expect(container.querySelector("[inert]")).toBeNull();
  wait(3000);
  screen.getByText("It is fixed.");

  fireEvent.click(fold()!);
  screen.getByText("Reading the file.");
  screen.getByRole("button", { name: "Used 1 tool" });
});

it("folds once when a streamed answer starts, not again when the turn completes", () => {
  const answer = "The search field now clears on Escape. ".repeat(6).trim();
  const events = script(
    tool("a", "started"),
    tool("a", "finished"),
    says(answer.slice(0, 40)),
    says(answer.slice(40)),
    completed(answer),
  );
  const { rerender, container } = render(view(events.slice(0, 2), true));
  // Too little to tell an answer from a remark between tool calls.
  rerender(view(events.slice(0, 3), true));
  wait(1000);
  expect(fold()).toBeNull();
  expect(container.textContent).not.toContain("search field");

  rerender(view(events.slice(0, 4), true));
  expect(container.querySelector("[inert]")).not.toBeNull();
  wait(FOLD_MS);
  wait(3000);
  screen.getByText(answer);

  rerender(view(events, false));
  expect(container.querySelector("[inert]")).toBeNull();
  expect(fold()).not.toBeNull();
  screen.getByText(answer);
});

it("shows a remark once another tool call follows it, or the turn stops", () => {
  const events = script(
    tool("a", "started"),
    tool("a", "finished"),
    says("Now the tests."),
    tool("b", "started"),
  );
  const { rerender, container } = render(view(events.slice(0, 3), true));
  expect(container.textContent).not.toContain("Now the tests.");
  rerender(view(events, true));
  wait(3000);
  screen.getByText("Now the tests.");
  expect(fold()).toBeNull();

  const stopped = script(tool("a", "started"), says("Now the tests."), ["task.cancelled", {}]);
  render(view(stopped, false));
  expect(screen.getAllByText("Now the tests.")).toHaveLength(2);
});

it("folds a task's steps before its outcome, and keeps a pushed branch in view", () => {
  const events = script(
    ["step.started", { step: "implement" }],
    ["agent.message", { role: "author", text: "Editing the field." }],
    ["branch.pushed", { branch: "fix/field" }],
    ["task.completed", { summary: "Done." }],
  );
  const { rerender, container } = render(view(events.slice(0, 3), true));
  rerender(view(events, false));
  expect(container.querySelector("[inert]")!.textContent).toContain("Editing the field.");
  screen.getByText("fix/field");
  expect(container.textContent).not.toContain("Done.");
  wait(FOLD_MS);
  wait(3000);
  expect(container.textContent).toContain("Done.");
});

it.each(["opened later", "less motion"])("does not animate a finished turn: %s", (reason) => {
  const events = script(tool("a", "started"), tool("a", "finished"), completed("It is fixed."));
  if (reason === "less motion") {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(view(events.slice(0, 2), true)).rerender(view(events, false));
  } else render(view(events, false));
  expect(fold()).not.toBeNull();
  screen.getByText("It is fixed.");
  expect(document.querySelector("[inert]")).toBeNull();
});
