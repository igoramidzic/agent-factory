// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline";
import { threadEntries } from "../src/lib/thread";
import { buildTimeline } from "../src/lib/timeline";
import { renderPage } from "./render";

const start = Date.parse("2026-12-25T10:00:00Z");
const messageId = "answer-1";
let seq = 0;
beforeEach(() => {
  seq = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
/** Each event is a second after the one before it. */
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: "chat",
  type,
  payload,
  createdAt: new Date(start + seq * 1000).toISOString(),
});
const steps = ["Find the bug", "Fix it", "Run the tests"];
const intro = "I'll fix the bug.";
const list = (done: number, written = steps) =>
  event("agent.checklist", { role: "author", messageId, intro, steps: written, done });
const tool = (toolCallId: string, path: string, phase: "started" | "finished") =>
  event("agent.tool", {
    role: "author",
    messageId,
    tool: "read_file",
    toolCallId,
    summary: path,
    phase,
  });
const read = (id: string, path: string) => [tool(id, path, "started"), tool(id, path, "finished")];
const asked = (text: string, steer = false) => event("user.message", { text, steer });
const said = (text: string) => event("agent.message", { role: "author", messageId, text });
const completed = (summary: string) =>
  event("task.completed", {
    messageId,
    turn: 1,
    summary,
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 61000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  });

const show = (events: EventDto[], live = true) =>
  renderPage(<Timeline items={buildTimeline(events)} live={live} />);
const rows = () =>
  within(screen.getByRole("region", { name: "Checklist" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
/** Whether each of these stands below the one before it. */
const inOrder = (...elements: HTMLElement[]) =>
  elements
    .slice(1)
    .every(
      (element, index) =>
        elements[index]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    );

it("keeps all work above the list, and only says that the agent is thinking under it", () => {
  vi.useFakeTimers({ now: start + 65_000, toFake: ["Date"] });
  try {
    // The message that opens a chat is no event of its own.
    const events = [event("task.created", {}), list(0), ...read("1", "a.ts"), list(1)];
    const view = show([...events, tool("2", "b.ts", "started")]);
    const card = screen.getByRole("region", { name: "Checklist" });
    expect(card.textContent).toContain(intro);
    expect(rows()).toEqual([
      "Done: Find the bug",
      "In progress: Fix it",
      "Not started: Run the tests",
    ]);
    expect(within(card).getByText("Fix it").closest("li")!.getAttribute("aria-current")).toBe(
      "step",
    );
    // What runs now is part of the work above, in one line with what came before it.
    const [running, thinking, ...others] = screen.getAllByRole("status");
    expect(running!.textContent).toBe("Reading b.ts");
    expect(thinking!.textContent).toBe("Thinking");
    expect(others).toEqual([]);
    expect(inOrder(running!, card, thinking!)).toBe(true);
    // How long the turn has taken, since the message that began it.
    expect(screen.getByText("1m 04s")).toBeTruthy();

    // Nothing runs between two calls. The line under the list stays as it was.
    view.unmount();
    show([...events, tool("2", "b.ts", "started"), tool("2", "b.ts", "finished")]);
    expect(screen.getByRole("status").textContent).toBe("Thinking");
    expect(
      inOrder(
        screen.getByText("Read 2 files"),
        screen.getByRole("region", { name: "Checklist" }),
        screen.getByRole("status"),
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a command that is still running above the list too", () => {
  const id = {
    executionId: crypto.randomUUID(),
    toolCallId: "2",
    turn: 1,
    messageId,
    revision: { provider: "git", sha: "a".repeat(40), ref: "main" },
  };
  const operation = { command: "pnpm test", cwd: ".", timeoutSeconds: 90 };
  show([
    asked("Fix the bug"),
    ...read("1", "a.ts"),
    list(0),
    event("execution", { ...id, phase: "requested", operation, requestedMs: 5 }),
    event("execution", { ...id, phase: "setup" }),
  ]);
  const [running, thinking] = screen.getAllByRole("status");
  expect(running!.textContent).toBe("Preparing dependencies");
  expect(thinking!.textContent).toBe("Thinking");
  expect(
    inOrder(
      screen.getByText("Read a.ts"),
      running!,
      screen.getByRole("region", { name: "Checklist" }),
      thinking!,
    ),
  ).toBe(true);
});

it("changes in place when a message sent along the way changes the work", () => {
  show([
    asked("Fix the bug"),
    list(0),
    ...read("1", "a.ts"),
    asked("Add a test too", true),
    list(1, ["Find the bug", "Fix it", "Add a test", "Run the tests"]),
  ]);
  expect(rows()).toHaveLength(4);
  expect(rows()[2]).toBe("Not started: Add a test");
  expect(
    inOrder(screen.getByText("Add a test too"), screen.getByRole("region", { name: "Checklist" })),
  ).toBe(true);
});

it("folds with the work once the answer is there, and leaves the answer whole", async () => {
  const answer = "Fixed in a.ts.";
  // The last step is checked off after the answer was written, before the turn ends.
  show(
    [asked("Fix the bug"), list(0), ...read("1", "a.ts"), list(2), said(answer), list(3)].concat(
      completed(answer),
    ),
    false,
  );
  expect(screen.queryByRole("region", { name: "Checklist" })).toBeNull();
  expect(screen.getAllByText(answer)).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "Worked for 1m 01s" }));
  expect(rows()).toEqual(steps.map((step) => "Done: " + step));
  // The answer was not taken for something said along the way.
  expect(screen.getAllByText(answer)).toHaveLength(1);
});

it("keeps a list folded away when it is all a turn did besides its answer", () => {
  const events = [asked("Think it over"), list(0), said("Done."), completed("Done.")];
  expect(threadEntries(buildTimeline(events)).entries.map(({ kind }) => kind)).toEqual([
    "user",
    "chatWork",
    "message",
  ]);
});

it("shows how far a stopped turn came, and starts the next one without it", () => {
  const stopped = [
    asked("Fix the bug"),
    list(0),
    ...read("1", "a.ts"),
    list(1),
    event("task.cancelled", {}),
  ];
  const view = show(stopped, false);
  expect(rows()).toEqual([
    "Done: Find the bug",
    "Not finished: Fix it",
    "Not finished: Run the tests",
  ]);
  expect(
    inOrder(screen.getByRole("region", { name: "Checklist" }), screen.getByText("cancelled")),
  ).toBe(true);
  view.unmount();
  const next = threadEntries(buildTimeline([...stopped, asked("Go on")]), true);
  expect(next.checklist).toBeUndefined();
  expect(next.entries.filter(({ kind }) => kind === "checklist")).toHaveLength(1);
});

it("says that the agent is at work before a follow-up has anything to show", () => {
  const first = [asked("Fix the bug"), list(0), said("Done."), completed("Done.")];
  show([...first, asked("Go on")]);
  expect(screen.getByRole("status").textContent).toBe("Thinking");
  expect(screen.queryByRole("region", { name: "Checklist" })).toBeNull();
});

it("holds still while the chat is compacted", () => {
  show([asked("Fix the bug"), list(1)], false);
  expect(rows()[1]).toBe("In progress: Fix it");
  expect(screen.queryByRole("status")).toBeNull();
});

it("leaves out a list it cannot read", () => {
  const broken = event("agent.checklist", { messageId, steps: "all of them", done: 0 });
  expect(buildTimeline([broken])).toEqual([]);
});
