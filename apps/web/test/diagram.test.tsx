// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import Diagram from "../src/components/diagram";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const track = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/analytics", async (original) => ({ ...(await original()), track }));

const chat = {
  groups: [{ id: "api", label: "API service" }],
  parts: [
    { id: "web", label: "Web app", kind: "client" },
    {
      id: "auth",
      label: "Sign-in check",
      kind: "service",
      group: "api",
      note: "Finds the person by the token.",
      files: ["src/auth.ts:20-44", "src/unread.ts"],
    },
    { id: "db", label: "PostgreSQL", kind: "database", files: ["src/db.ts"] },
    { id: "queue", label: "Jobs", kind: "queue" },
  ],
  links: [
    { from: "web", to: "auth", label: "HTTPS" },
    { from: "auth", to: "db" },
    { from: "auth", to: "queue", async: true },
  ],
  flows: [
    {
      title: "Send a message",
      steps: [
        { from: "web", to: "auth", sends: "POST /messages", say: "The web app sends it." },
        { from: "auth", say: "The token is checked." },
        { from: "auth", to: "web", say: "The answer comes back." },
      ],
    },
    { title: "Queue a job", steps: [{ from: "auth", to: "queue", say: "The job is queued." }] },
  ],
};
const show = (value: unknown = chat) =>
  render(
    <Diagram
      title="How chats work"
      content={typeof value === "string" ? value : JSON.stringify(value)}
      fallback={<pre>The source</pre>}
    />,
  );
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const part = (name: string) => button(new RegExp(`^${name},`));
/** Only the click: jsdom's mouse events have no window, which d3 needs to start a drag. */
const select = (name: string) => fireEvent.click(part(name));
/** The parts that stand out. */
const lit = () =>
  screen
    .queryAllByRole("button", { pressed: true })
    .map((element) => (element.getAttribute("aria-label") ?? element.textContent).split(",")[0]);
const step = () =>
  within(screen.getByRole("list", { name: "Steps" }))
    .queryAllByRole("button")
    .find((element) => element.getAttribute("aria-current") === "step")?.textContent;
const travels = () => document.querySelector<HTMLElement>('[data-slot="diagram-travel"]');

afterEach(() => vi.useRealTimers());

it("starts with the whole picture and goes through a flow by button and arrow key", async () => {
  const user = userEvent.setup();
  show();
  expect(screen.getByRole("group", { name: "How chats work" })).toBeTruthy();
  expect(screen.getByText("API service")).toBeTruthy();
  expect(screen.getByText("Does not wait for an answer")).toBeTruthy();
  expect(lit()).toEqual([]);
  expect(step()).toBeUndefined();
  expect(button("Back").getAttribute("aria-disabled")).toBe("true");

  await user.click(button("Next"));
  expect(step()).toBe("1The web app sends it.POST /messages");
  expect(lit()).toEqual(["Web app", "Sign-in check"]);
  const ahead = travels()!.style.offsetPath;
  expect(screen.getByText("Step 1 of 3: The web app sends it.")).toBeTruthy();

  // Work inside one part moves nothing.
  await user.keyboard("{ArrowRight}");
  expect(lit()).toEqual(["Sign-in check"]);
  expect(travels()).toBeNull();

  // An answer comes back along the link of its question.
  await user.keyboard("{ArrowDown}");
  expect(step()).toContain("The answer comes back.");
  expect(travels()!.style.offsetPath).not.toBe(ahead);
  // At the end the focused button still passes the keys on.
  await user.click(button("Next"));
  expect(button("Next").getAttribute("aria-disabled")).toBe("true");
  await user.keyboard("{ArrowRight}");
  expect(screen.getByText("3 of 3")).toBeTruthy();

  await user.keyboard("{ArrowLeft}{ArrowUp}{ArrowUp}");
  expect(step()).toBeUndefined();
  expect(lit()).toEqual([]);

  await user.click(screen.getByRole("button", { name: /The token is checked/ }));
  expect(screen.getByText("2 of 3")).toBeTruthy();
});

it("plays to the end, stops there and starts over", () => {
  vi.useFakeTimers();
  show();
  fireEvent.click(button("Play"));
  const seen = [step()];
  // Playing is not read out: the next step would cut it off.
  expect(screen.queryByText(/^Step 1 of 3/)).toBeNull();
  for (let n = 0; n < 2; n++) {
    act(() => void vi.advanceTimersByTime(8000));
    seen.push(step());
  }
  expect(seen).toEqual([
    "1The web app sends it.POST /messages",
    "2The token is checked.",
    "3The answer comes back.",
  ]);
  act(() => void vi.advanceTimersByTime(8000));
  expect(button("Play")).toBeTruthy();
  expect(screen.getByText("3 of 3")).toBeTruthy();

  fireEvent.click(button("Play"));
  expect(screen.getByText("1 of 3")).toBeTruthy();
  fireEvent.click(button("Pause"));
  act(() => void vi.advanceTimersByTime(60_000));
  expect(screen.getByText("1 of 3")).toBeTruthy();
});

it("changes to another flow at its start", async () => {
  const user = userEvent.setup();
  show();
  await user.click(button("Next"));
  await user.click(button("Flow: Send a message"));
  // The menu keeps its arrow keys.
  await user.keyboard("{ArrowDown}");
  expect(screen.getByText("1 of 3")).toBeTruthy();
  await user.click(screen.getByRole("menuitemradio", { name: "Queue a job" }));
  expect(screen.getByText("1 step")).toBeTruthy();
  expect(step()).toBeUndefined();
  await user.click(button("Next"));
  expect(lit()).toEqual(["Sign-in check", "Jobs"]);
});

it("tells of a selected part, follows its links and returns to the step", async () => {
  const user = userEvent.setup();
  show();
  await user.click(button("Next"));
  select("Sign-in check");
  const details = within(screen.getByRole("region", { name: "Sign-in check" }));
  expect(details.getByText("Service in API service")).toBeTruthy();
  expect(details.getByText("Finds the person by the token.")).toBeTruthy();
  expect(details.getByText("src/auth.ts:20-44")).toBeTruthy();
  expect(lit()).toEqual(["Sign-in check"]);

  await user.click(details.getByRole("button", { name: "PostgreSQL" }));
  expect(screen.getByRole("region", { name: "PostgreSQL" })).toBeTruthy();
  expect(lit()).toEqual(["PostgreSQL"]);

  // Escape is spent here, so the panel around it stays open.
  const outside = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
  document.addEventListener("keydown", outside);
  part("PostgreSQL").focus();
  await user.keyboard("{Escape}");
  expect(outside).toHaveReturnedWith(true);
  expect(step()).toContain("The web app sends it.");
  await user.keyboard("{Escape}");
  expect(outside).toHaveLastReturnedWith(false);
  // A part is a button for the keyboard too.
  await user.keyboard("{Enter}");
  expect(lit()).toEqual(["PostgreSQL"]);
  document.removeEventListener("keydown", outside);
});

it("folds a group into one box and unfolds it again, also by key", async () => {
  const user = userEvent.setup();
  show();
  await user.click(button("Next"));
  const travelled = () => travels()?.style.offsetPath;
  const between = travelled();
  // The boxes that stay are never taken out of the page, which would end their movement.
  const taken: Node[] = [];
  const watch = new MutationObserver((changes) =>
    taken.push(...changes.flatMap(({ removedNodes }) => [...removedNodes])),
  );
  watch.observe(document.querySelector(".react-flow__nodes")!, { childList: true });
  const kept = ["Web app", "PostgreSQL", "Jobs"].map((name) => part(name).parentElement!);
  await user.click(button("API service"));
  expect(screen.queryByRole("button", { name: /^Sign-in check,/ })).toBeNull();
  const box = button("API service, 1 part");
  expect(box.getAttribute("aria-expanded")).toBe("false");
  // The focus goes along, to the button that takes it back.
  await waitFor(() => expect(document.activeElement).toBe(box));
  // The step goes on with the box in place of its part.
  expect(step()).toContain("The web app sends it.");
  expect(lit()).toEqual(["Web app", "API service"]);
  expect(travelled()).toBeTruthy();
  expect(travelled()).not.toBe(between);
  await user.click(button("Next"));
  expect(lit()).toEqual(["API service"]);
  expect(travels()).toBeNull();

  act(() => box.focus());
  await user.keyboard("{Enter}");
  expect(lit()).toEqual(["Sign-in check"]);
  await waitFor(() => expect(document.activeElement).toBe(button("API service")));
  expect(taken.length).toBeGreaterThan(0);
  expect(kept.filter((box) => taken.includes(box))).toEqual([]);
  watch.disconnect();

  // What a part leads to is shown, wherever it is.
  await user.click(button("Fold all groups"));
  select("PostgreSQL");
  const details = within(screen.getByRole("region", { name: "PostgreSQL" }));
  await user.click(details.getByRole("button", { name: "Sign-in check" }));
  expect(screen.getByRole("region", { name: "Sign-in check" })).toBeTruthy();
  expect(lit()).toEqual(["Sign-in check"]);
  // A part put away takes its details with it.
  await user.click(button("API service"));
  expect(screen.queryByRole("region", { name: "Sign-in check" })).toBeNull();
  await user.click(button("Unfold all groups"));
  expect(part("Sign-in check")).toBeTruthy();
});

it("starts a large diagram with its groups folded", () => {
  const large = (count: number, groups = 2) => ({
    groups: Array.from({ length: groups }, (_, n) => ({ id: "g" + n, label: "Group " + n })),
    parts: Array.from({ length: count }, (_, n) => ({
      id: "p" + n,
      label: "Part " + n,
      kind: "module",
      group: "g" + (n % groups),
    })),
  });
  const { unmount } = show(large(21));
  expect(button("Group 0, 11 parts")).toBeTruthy();
  expect(button("Group 1, 10 parts")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Part/ })).toBeNull();
  unmount();
  const other = show(large(20));
  expect(screen.getAllByRole("button", { name: /^Part/ })).toHaveLength(20);
  other.unmount();
  // One box alone would say nothing.
  show(large(21, 1));
  expect(screen.getAllByRole("button", { name: /^Part/ })).toHaveLength(21);
});

it("follows the steps where the whole diagram would be too small to read", async () => {
  // jsdom has no layout, so the panel's size is given.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(200);
  const user = userEvent.setup();
  const { unmount } = show();
  const place = () => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const zoom = () => Number(/scale\(([\d.]+)\)/.exec(place())![1]);
  // Movement takes time in a browser. Without it, the view is there at once.
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const whole = place();
  const small = zoom();
  await user.click(button("Next"));
  await waitFor(() => expect(zoom()).toBeGreaterThan(small));
  await user.click(button("Show everything"));
  await waitFor(() => expect(place()).toBe(whole));
  unmount();

  // Where all of it can be read, it stays in place.
  height.mockReturnValue(1200);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1200);
  show();
  const still = place();
  expect(zoom()).toBe(1);
  await user.click(button("Next"));
  expect(place()).toBe(still);
});

it("keeps the view it was left with while a file is read over it", async () => {
  const measured: (() => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(changed: ResizeObserverCallback) {
        measured.push(() => changed([], this));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600);
  const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(500);
  const resize = (size: [width: number, height: number]) => {
    width.mockReturnValue(size[0]);
    height.mockReturnValue(size[1]);
    act(() => measured.forEach((changed) => changed()));
  };
  const user = userEvent.setup();
  show();
  const place = () => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const whole = place();
  await user.click(button("Zoom in"));
  await waitFor(() => expect(place()).not.toBe(whole));
  const zoomed = place();
  resize([0, 0]);
  resize([600, 500]);
  expect(place()).toBe(zoomed);
  // In another space it is shown anew.
  resize([500, 500]);
  expect(place()).not.toBe(zoomed);
});

it("records what someone does in it, and not what it does by itself", async () => {
  vi.useFakeTimers();
  track.mockClear();
  show();
  const did = (...all: string[]) => all.map((action) => ["Diagram Used", { action }]);
  fireEvent.click(button("Play"));
  act(() => void vi.advanceTimersByTime(8000));
  fireEvent.click(button("Pause"));
  fireEvent.click(button("Next"));
  fireEvent.click(button("Zoom in"));
  expect(track.mock.calls).toEqual(did("play"));
  fireEvent.click(button("API service"));
  fireEvent.click(button("API service, 1 part"));
  fireEvent.click(button("Fold all groups"));
  expect(track.mock.calls).toEqual(did("play", "fold", "unfold", "fold"));
  // The link to a part in a folded group unfolds it along the way.
  select("PostgreSQL");
  fireEvent.click(button("Sign-in check"));
  expect(button("API service")).toBeTruthy();
  expect(track).toHaveBeenCalledTimes(4);
});

it("draws a diagram without flows, and starts over with another version", () => {
  const { rerender } = show({ parts: chat.parts.slice(2) });
  expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  select("Jobs");
  expect(screen.getByRole("region", { name: "Jobs" })).toBeTruthy();
  rerender(<Diagram title="How chats work" content={JSON.stringify(chat)} />);
  expect(screen.queryByRole("region", { name: "Jobs" })).toBeNull();
  expect(screen.getByText("3 steps")).toBeTruthy();
});

it("says why a diagram cannot be drawn and shows its text", () => {
  show({ ...chat, links: [{ from: "web", to: "redis" }] });
  expect(screen.getByRole("alert").textContent).toBe(
    'This diagram cannot be drawn. links[0].to: No part has the id "redis".',
  );
  expect(screen.getByText("The source")).toBeTruthy();
});

it("opens beside the chat with its versions and its source", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const ref = { id: "00000000-0000-4000-8000-000000000001", name: "chat.diagram", title: "Chats" };
  const at = "2026-12-26T12:00:00.000Z";
  const taskId = "00000000-0000-4000-8000-000000000000";
  const versions = [
    JSON.stringify(chat).replace("PostgreSQL", "SQLite"),
    JSON.stringify(chat, null, 2),
  ];
  let seq = 0;
  const source = (file: string, path: string, startLine: number, endLine: number) => ({
    file,
    citation: { path, startLine, endLine, sha: "c1b3c83f".repeat(5) },
  });
  const saved = (version: number, sources?: object[]): EventDto[] =>
    [
      { phase: "started", summary: ref.name },
      { phase: "finished", durationMs: 9, isError: false, document: { ...ref, version }, sources },
    ].map((payload) => ({
      seq: ++seq,
      taskId,
      type: "agent.tool",
      payload: { tool: "write_document", toolCallId: "w" + version, messageId: "m", ...payload },
      createdAt: at,
    }));
  const user = userEvent.setup();
  const taskSource = vi.fn(async (_id: string, at: number, index: number) => ({
    lines: [`event ${at}, source ${index}`, "Second", "Third"],
  }));
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${taskId}`,
    client: {
      getTask: async () =>
        taskDetail({ id: taskId, title: "Chats", workflow: "conversation", status: "completed" }),
      taskSource,
      listEvents: async () => ({
        events: [
          ...saved(1, [
            source("src/db.ts", "src/db.ts", 1, 3),
            source("src/auth.ts:20-44", "src/auth.ts", 2, 3),
          ]),
          // Only one of the files was read again for it.
          ...saved(2, [source("src/db.ts", "src/db.ts", 1, 1)]),
        ],
      }),
      async *streamEvents() {
        yield* [];
      },
      document: async (_, _id, version = 2) => ({
        ...ref,
        version,
        content: versions[version - 1]!,
        versions: versions.map((_, index) => ({ version: index + 1, createdAt: at })),
      }),
    },
  });
  await user.click(await screen.findByRole("button", { name: /chat\.diagram/ }));
  const panel = within(screen.getByRole("region", { name: "Side panel" }));
  expect(await panel.findByRole("button", { name: /^PostgreSQL,/ })).toBeTruthy();

  // A part's file opens at its lines, from the last save that read it.
  await user.click(panel.getByRole("button", { name: "Next" }));
  fireEvent.click(panel.getByRole("button", { name: /^Sign-in check,/ }));
  expect(panel.getByText("src/unread.ts").tagName).toBe("LI");
  await user.click(panel.getByRole("button", { name: "src/auth.ts:20-44" }));
  expect(track).toHaveBeenLastCalledWith("Diagram Used", { action: "open_code" });
  expect((await panel.findByText(/Second/)).tagName).toBe("MARK");
  expect(panel.getByText("event 2, source 1")).toBeTruthy();
  expect(panel.getByRole("tab", { name: "src/auth.ts", selected: true })).toBeTruthy();
  expect(panel.queryByRole("region", { name: "Sign-in check" })).toBeNull();
  // Behind it, the diagram is as it was left.
  await user.click(panel.getByRole("tab", { name: "Chats" }));
  expect(panel.getByRole("region", { name: "Sign-in check" })).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Close details" }));
  expect(panel.getByText("1 of 3")).toBeTruthy();
  // One that names no lines opens from its start, with nothing marked.
  fireEvent.click(panel.getByRole("button", { name: /^PostgreSQL,/ }));
  await user.click(panel.getByRole("button", { name: "src/db.ts" }));
  expect((await panel.findByText(/event 4, source 0/)).tagName).toBe("SPAN");
  await user.click(panel.getByRole("button", { name: "Close src/db.ts tab" }));

  await user.click(panel.getByRole("button", { name: "Version 2" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Version 1" }));
  expect(await panel.findByRole("button", { name: /^SQLite,/ })).toBeTruthy();
  // An earlier version opens what it was drawn from.
  fireEvent.click(panel.getByRole("button", { name: /^SQLite,/ }));
  await user.click(panel.getByRole("button", { name: "src/db.ts" }));
  await waitFor(() => expect(taskSource).toHaveBeenLastCalledWith(taskId, 2, 0));
});
