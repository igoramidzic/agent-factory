// @vitest-environment jsdom
import type { EventDto } from "@af/core/api-contract";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import Diagram from "../src/components/diagram";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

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
      files: ["src/auth.ts:20-44"],
    },
    { id: "db", label: "PostgreSQL", kind: "database" },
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
    .map((element) => element.textContent.split(",")[0]);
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
  const saved = (version: number): EventDto[] =>
    [
      { phase: "started", summary: ref.name },
      { phase: "finished", durationMs: 9, isError: false, document: { ...ref, version } },
    ].map((payload) => ({
      seq: ++seq,
      taskId,
      type: "agent.tool",
      payload: { tool: "write_document", toolCallId: "w" + version, messageId: "m", ...payload },
      createdAt: at,
    }));
  const user = userEvent.setup();
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${taskId}`,
    client: {
      getTask: async () =>
        taskDetail({ id: taskId, title: "Chats", workflow: "conversation", status: "completed" }),
      listEvents: async () => ({ events: [...saved(1), ...saved(2)] }),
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
  await user.click(panel.getByRole("button", { name: "Version 2" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Version 1" }));
  expect(await panel.findByRole("button", { name: /^SQLite,/ })).toBeTruthy();
});
