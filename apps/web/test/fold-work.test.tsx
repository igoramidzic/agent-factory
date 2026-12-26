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

const note = (text: string): [EventDto["type"], EventDto["payload"]] => [
  "agent.message",
  { role: "author", messageId: id, text, note: true },
];
const exec = (
  toolCallId: string,
  command: string,
  step: Record<string, unknown>,
): [EventDto["type"], EventDto["payload"]] => [
  "execution",
  {
    executionId: "00000000-0000-4000-8000-00000000000" + toolCallId,
    toolCallId,
    turn: 1,
    messageId: id,
    revision: { provider: "git", sha: "a".repeat(40), ref: "main" },
    operation: { command, cwd: ".", timeoutSeconds: 30 },
    ...step,
  },
];
const asked = { phase: "requested", requestedMs: 5, headSha: "a".repeat(40) };
const ran = (exitCode: number) => ({
  phase: "completed",
  result: {
    durationMs: 900,
    exitCode,
    stdout: "",
    stderr: "",
    warm: true,
    truncated: false,
    timing: {},
    actualSha: "a".repeat(40),
  },
});
const restarted: [EventDto["type"], EventDto["payload"]] = [
  "task.status",
  { status: "running", messageId: id },
];
const working = script(
  says("I will read the file, "),
  says("then run its tests."),
  note("I will read the file, then run its tests."),
  tool("a", "started"),
  tool("a", "finished"),
  exec("1", "pnpm test a", asked),
  exec("1", "pnpm test a", ran(0)),
  restarted,
  exec("2", "pnpm lint", asked),
  exec("2", "pnpm lint", ran(0)),
  restarted,
  note("The tests pass, so I am formatting the file."),
  exec("3", "pnpm format", asked),
);

it("keeps what the agent said between collapsed lines of work, across restarts", () => {
  render(view(working, true));
  // Said once, not once as streamed text and again as the note.
  expect(screen.getAllByText("I will read the file, then run its tests.")).toHaveLength(1);
  // Three steps are one line. Their rows are a click away.
  const run = screen.getByRole("button", { name: "Read a.ts and ran 2 commands", expanded: false });
  expect(screen.queryByText("pnpm lint")).toBeNull();
  fireEvent.click(run);
  screen.getByText("pnpm lint");
  screen.getByText("The tests pass, so I am formatting the file.");
  // The command still running stays in view, and nothing claims to be thinking.
  expect(screen.getAllByRole("status").map((status) => status.textContent)).toEqual([
    "Requesting a box",
  ]);
});

it("folds commands that exited with an error like any others", () => {
  const events = script(
    exec("1", "grep -n vitest vite.config.ts", asked),
    exec("1", "grep -n vitest vite.config.ts", ran(1)),
    exec("2", "rg vitest", asked),
    exec("2", "rg vitest", { ...ran(127), result: { ...ran(127).result, failure: "start" } }),
  );
  const { container } = render(view(events, true));
  expect(screen.queryByText("rg vitest")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ran 2 commands" }));
  // How each ended is still there to read.
  screen.getByRole("button", { name: /^Exit 1.*grep/ });
  screen.getByRole("button", { name: /^Could not start.*rg vitest/ });
  expect(container.querySelector(".text-negative")).toBeNull();
  screen.getByText("Thinking");
});

it("keeps a command that the box failed in view and counts others in the line above it", () => {
  const broke = {
    phase: "failed",
    result: { ...ran(0).result, exitCode: null, durationMs: null, failure: "infrastructure" },
  };
  const events = script(
    exec("1", "pnpm test a", asked),
    exec("1", "pnpm test a", broke),
    exec("2", "pnpm test b", asked),
    exec("2", "pnpm test b", broke),
  );
  const { container } = render(view(events, true));
  screen.getByRole("button", { name: /^Ran a command\s*1 failed$/ });
  screen.getByRole("button", { name: /^Box failed.*pnpm test b/ });
  expect(container.querySelectorAll(".text-negative")).toHaveLength(2);
});

it("lists a finished turn's notes and work in the order they happened", () => {
  const events = script(
    ...working.map((event): [EventDto["type"], EventDto["payload"]] => [event.type, event.payload]),
    exec("3", "pnpm format", ran(0)),
    completed("Added the test."),
  );
  const { container } = render(view(events, false));
  fireEvent.click(screen.getByRole("button", { name: /^Worked for/ }));
  const text = container.textContent;
  const order = [
    "I will read the file, then run its tests.",
    "Read a.ts and ran 2 commands",
    "The tests pass, so I am formatting the file.",
    "Ran a command",
    "Added the test.",
  ].map((part) => text.indexOf(part));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order.every((at) => at >= 0)).toBe(true);
});
