// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Checklist } from "../src/components/checklist";
import { RevealGrew } from "../src/components/reveal";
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

it("says under the list what runs now, and moves nothing above it as calls come and go", () => {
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
    const above = () =>
      [...screen.getByRole("list", { name: "Activity" }).children].map((row) => row.textContent);
    const [first] = above();
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toEqual([
      "Reading b.ts",
    ]);
    expect(inOrder(card, screen.getByRole("status"))).toBe(true);
    // How long the turn has taken, since the message that began it.
    expect(screen.getByText("1m 04s")).toBeTruthy();

    // Between two calls it is thinking, and nothing was added above the list.
    view.unmount();
    const after = [...events, tool("2", "b.ts", "started"), tool("2", "b.ts", "finished")];
    const between = show(after);
    expect(screen.getByRole("status").textContent).toBe("Thinking");
    expect(above()[0]).toBe(first);
    expect(above()).toHaveLength(2);
    expect(screen.queryByText("Read 2 files")).toBeNull();

    // What it writes before its next calls stands above the list, after the work it follows.
    between.unmount();
    const text = "The bug is in b.ts.";
    show([
      ...after,
      event("agent.message", { role: "author", messageId, text, note: true }),
      tool("3", "c.ts", "started"),
    ]);
    expect(screen.getByRole("status").textContent).toBe("Reading c.ts");
    expect(
      inOrder(
        screen.getByText("Read 2 files"),
        screen.getByText(text),
        screen.getByRole("region", { name: "Checklist" }),
        screen.getByRole("status"),
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("grows a list that comes in line by line, and shows one that was there at once", () => {
  const delays = () =>
    within(screen.getByRole("region", { name: "Checklist" }))
      .getAllByRole("listitem")
      .map((row) => row.style.animationDelay);
  const page = (events: EventDto[]) => <Timeline items={buildTimeline(events)} live />;
  const first = asked("Fix the bug");
  const events = [first, list(0)];
  const { rerender, unmount } = render(page([first]));
  rerender(page(events));
  // The line that says what the agent will do comes before them.
  expect(delays()).toEqual(["440ms", "660ms", "880ms"]);
  // Checking off a step starts nothing again. A step added later is the next to come in.
  rerender(page([...events, list(1)]));
  expect(delays()).toEqual(["440ms", "660ms", "880ms"]);
  rerender(page([...events, list(1), list(1, [...steps, "Write it up"])]));
  expect(delays()).toEqual(["440ms", "660ms", "880ms", "220ms"]);
  unmount();
  show(events);
  expect(delays()).toEqual(["", "", ""]);
});

describe("a sentence said between two calls, which streams like an answer", () => {
  const card = () => screen.queryByRole("region", { name: "Checklist" });
  const page = (events: EventDto[]) => <Timeline items={buildTimeline(events)} live />;
  const note = (text: string) =>
    event("agent.message", { role: "author", messageId, text, note: true });
  /** The list came in while the chat was open. */
  function working() {
    const first = asked("Fix the bug");
    const events = [first, list(0), ...read("1", "a.ts")];
    const view = render(page([first]));
    view.rerender(page(events));
    return { events, view };
  }

  it("leaves the list where it is while several steps are open", () => {
    const { events, view } = working();
    const shown = card();
    const sentence = "I read a.ts and the bug is not in there. ".repeat(5);
    view.rerender(page([...events, said(sentence)]));
    expect(card()).toBe(shown);
    expect(screen.queryByRole("button", { name: /^Worked for/ })).toBeNull();
    view.rerender(page([...events, note(sentence), ...read("2", "b.ts")]));
    expect(card()).toBe(shown);
  });

  it("does not grow a list again that folded away for a long one", () => {
    const { events, view } = working();
    expect(rows()).toHaveLength(3);
    const long = "I read a.ts and the bug is not in there. ".repeat(20);
    view.rerender(page([...events, said(long)]));
    expect(card()).toBeNull();
    view.rerender(page([...events, note(long), ...read("2", "b.ts")]));
    expect(card()!.className).not.toContain("animate-");
    expect(card()!.innerHTML).not.toContain("animate-unfold");
    // Only a step that is new comes in.
    const more = list(1, [...steps, "Write it up"]);
    view.rerender(page([...events, note(long), ...read("2", "b.ts"), more]));
    expect(card()!.innerHTML.match(/animate-unfold/g)).toHaveLength(1);
  });
});

it("keeps the end of the chat in view while a list grows", async () => {
  const card = (arriving: boolean, grew: () => void) => (
    <RevealGrew value={grew}>
      <Checklist checklist={{ intro, steps, done: 0 }} state="working" arriving={arriving} />
    </RevealGrew>
  );
  const still = vi.fn();
  render(card(false, still));
  const grew = vi.fn();
  render(card(true, grew));
  await vi.waitFor(() => expect(grew.mock.calls.length).toBeGreaterThan(5));
  expect(still).not.toHaveBeenCalled();
});

it("says under the list which command is running too", () => {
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
  const running = screen.getByRole("status");
  expect(running.textContent).toBe("Preparing dependencies");
  expect(inOrder(screen.getByRole("region", { name: "Checklist" }), running)).toBe(true);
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
