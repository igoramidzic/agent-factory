// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { ChatFeedback, EventDto, Feedback, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RatedChat } from "../src/components/feedback";
import { Timeline } from "../src/components/timeline";
import { isCheckInDue, isQuiet, keepQuiet, QUIET_MS } from "../src/lib/check-in";
import { buildTimeline } from "../src/lib/timeline";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const track = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/analytics", async (original) => ({ ...(await original()), track }));

const started = "2026-12-26T12:00:00.000Z";
const finished = "2026-12-26T12:05:00.000Z";
const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  taskId: "task-id",
  seq,
  createdAt: started,
  type,
  payload,
});
const answered = (seq: number, turn: number, totalMs = 1000) => [
  event(seq, "user.message", { text: "Question " + turn }),
  event(seq + 1, "agent.message", { messageId: "m" + turn, text: "Answer " + turn }),
  event(seq + 2, "task.completed", {
    turn,
    messageId: "m" + turn,
    summary: "Answer " + turn,
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: {
      firstTokenMs: null,
      firstReadMs: null,
      firstAnswerMs: null,
      totalMs,
    },
  }),
];

/** Answers like the service does. `fail` refuses the next change. */
function service(...given: Feedback[]) {
  let feedback = given;
  let failure: Error | undefined;
  const chatFeedback = vi.fn(async (): Promise<ChatFeedback> => ({ feedback }));
  const saveFeedback = vi.fn<AgentFactoryClient["saveFeedback"]>(async (_, input) => {
    const error = failure;
    failure = undefined;
    if (error) throw error;
    const { seq, rating, reasons = [], details = "" } = input;
    feedback = feedback.filter((one) => one.seq !== seq);
    if (rating) feedback = [...feedback, { seq, rating, reasons, details }];
    return { feedback };
  });
  const fail = (message: string) => (failure = new ApiError(400, "invalid_request", message));
  return { client: { chatFeedback, saveFeedback }, saveFeedback, fail };
}

const show = (events: EventDto[], client: Partial<AgentFactoryClient>, live = false) =>
  renderPage(
    <RatedChat value="task-id">
      <Timeline items={buildTimeline(events)} live={live} />
    </RatedChat>,
    { client },
  );
const row = (text: string) => within(screen.getByText(text).closest("li")!);

it("rates a response in one step, and shows how it was rated", async () => {
  const { client, saveFeedback } = service();
  show([...answered(1, 1), ...answered(4, 2)], client);
  const user = userEvent.setup();
  await user.click(row("Answer 2").getByRole("button", { name: "Rate response" }));
  await user.click(await screen.findByRole("menuitem", { name: "Bad response" }));
  // Nothing more is needed: closing the dialog keeps the rating.
  await screen.findByRole("dialog", { name: "Share feedback" });
  expect(saveFeedback).toHaveBeenCalledExactlyOnceWith("task-id", { seq: 6, rating: "bad" });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  const rated = row("Answer 2").getByRole("button", { name: "Rated: Bad response" });
  expect(document.activeElement).toBe(rated);
  expect(rated.querySelector(".fill-current")).not.toBeNull();
  row("Answer 1").getByRole("button", { name: "Rate response" });
  expect(saveFeedback).toHaveBeenCalledOnce();
});

it("adds reasons and details to a rating, and opens them again to edit", async () => {
  const { client, saveFeedback } = service();
  show(answered(1, 1), client);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rate response" }));
  await user.click(await screen.findByRole("menuitem", { name: "Good response" }));
  let dialog = within(await screen.findByRole("dialog"));
  const submit = dialog.getByRole("button", { name: "Submit" });
  expect(submit).toHaveProperty("disabled", true);
  await user.click(dialog.getByRole("button", { name: "Solved my task" }));
  await user.click(dialog.getByRole("button", { name: "Fast and efficient" }));
  await user.click(dialog.getByRole("button", { name: "Solved my task" }));
  await user.type(dialog.getByRole("textbox", { name: "Details" }), "One try");
  await user.click(submit);
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const full = { seq: 3, rating: "good", reasons: ["speed"], details: "One try" };
  expect(saveFeedback).toHaveBeenLastCalledWith("task-id", full);

  // The same choice again changes nothing by itself.
  await user.click(screen.getByRole("button", { name: "Rated: Good response" }));
  await user.click(await screen.findByRole("menuitem", { name: "Good response" }));
  dialog = within(await screen.findByRole("dialog"));
  expect(saveFeedback).toHaveBeenCalledTimes(2);
  expect(dialog.getByRole("textbox")).toHaveProperty("value", "One try");
  const chosen = dialog.getByRole("button", { name: "Fast and efficient" });
  expect(chosen.getAttribute("aria-pressed")).toBe("true");
  await user.keyboard("{Escape}");

  await user.click(screen.getByRole("button", { name: "Rated: Good response" }));
  await user.click(await screen.findByRole("menuitem", { name: "Remove feedback" }));
  await screen.findByRole("button", { name: "Rate response" });
  expect(saveFeedback).toHaveBeenLastCalledWith("task-id", { seq: 3, rating: null });
});

it.each(["Meta", "Control"])("submits from anywhere in the dialog with %s+Enter", async (key) => {
  const { client, saveFeedback } = service();
  show(answered(1, 1), client);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rate response" }));
  await user.click(await screen.findByRole("menuitem", { name: "Bad response" }));
  const dialog = within(await screen.findByRole("dialog"));
  const press = () => user.keyboard(`{${key}>}{Enter}{/${key}}`);
  // There is nothing to add to the rating yet.
  await press();
  expect(saveFeedback).toHaveBeenCalledOnce();
  await user.type(dialog.getByRole("textbox"), "Two{Enter}lines");
  await user.click(dialog.getByRole("button", { name: "Slow or inefficient" }));
  await press();
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveFeedback).toHaveBeenCalledTimes(2);
  expect(saveFeedback).toHaveBeenLastCalledWith("task-id", {
    seq: 3,
    rating: "bad",
    reasons: ["speed"],
    details: "Two\nlines",
  });
});

it("keeps what was written when saving it fails, and drops a rating that was not saved", async () => {
  const { client, fail } = service();
  show(answered(1, 1), client);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Rate response" }));
  fail("Not now.");
  await user.click(await screen.findByRole("menuitem", { name: "Good response" }));
  const dialog = within(await screen.findByRole("dialog"));
  await vi.waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Rated/, hidden: true })).toBeNull(),
  );
  await user.type(dialog.getByRole("textbox"), "Nice");
  fail("This looks like a credential.");
  await user.click(dialog.getByRole("button", { name: "Submit" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("This looks like a credential.");
  expect(dialog.getByRole("textbox")).toHaveProperty("value", "Nice");
  await user.click(dialog.getByRole("button", { name: "Submit" }));
  await screen.findByRole("button", { name: "Rated: Good response" });
});

it("shows earlier ratings, also of a response that was stopped, and none while it is written", async () => {
  const stopped = answered(1, 1).slice(0, 2);
  const { client } = service({ seq: 2, rating: "good", reasons: [], details: "" });
  const { unmount } = show(stopped, client);
  await screen.findByRole("button", { name: "Rated: Good response" });
  unmount();
  show(stopped, client, true);
  expect(screen.queryByRole("button", { name: /^Rate/ })).toBeNull();
});

it("offers no rating where there is no chat to rate, as in a demo", () => {
  renderPage(<Timeline items={buildTimeline(answered(1, 1))} />);
  screen.getAllByRole("button", { name: "Copy message" });
  expect(screen.queryByRole("button", { name: "Rate response" })).toBeNull();
});

const longChat = (overrides: Partial<TaskDetailDto> = {}) =>
  taskDetail({ status: "completed", turns: 5, finishedAt: finished, ...overrides });

it.each<[string, boolean, Partial<TaskDetailDto>, number?, number?]>([
  ["after five turns", true, {}],
  ["not after four short ones", false, { turns: 4 }],
  ["after two turns that took 20 minutes", true, { turns: 2 }, 10],
  ["not after one long turn", false, { turns: 1 }, 60],
  ["not an hour after the last answer", false, {}, 0, 61],
  ["not after a failure", false, { status: "failed" }],
  ["not when stopped", false, { status: "cancelled" }],
  ["not while it works", false, { status: "running", finishedAt: null }],
  ["not while a plan waits for an answer", false, { planReady: true }],
  ["not in a sub-agent's chat", false, { agent: { parentId: "p", name: "Scout", ordinal: 0 } }],
  ["not in a setup chat", false, { setupEnvironment: true }],
  ["not in a task from before chats", false, { workflow: undefined }],
])("asks how a chat is going %s", (_, due, task, minutes = 0, later = 1) => {
  const items = buildTimeline([
    ...answered(1, 1, minutes * 60_000),
    ...answered(4, 2, minutes * 60_000),
  ]);
  const now = Date.parse(finished) + later * 60_000;
  expect(isCheckInDue(longChat(task), items, now)).toBe(due);
});

it("keeps quiet for as long as it was told, for each person", () => {
  expect(isQuiet("me", 0)).toBe(false);
  keepQuiet("me", QUIET_MS.shown, 0);
  expect(isQuiet("me", QUIET_MS.shown - 1)).toBe(true);
  expect(isQuiet("me", QUIET_MS.shown)).toBe(false);
  expect(isQuiet("you", 0)).toBe(false);
});

beforeEach(() => {
  track.mockClear();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});
afterEach(() => vi.useRealTimers());

/** A chat that has just finished its fifth turn, some time after which it may ask. */
async function openChat(feedback = service(), overrides: Partial<TaskDetailDto> = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.parse(finished) + 60_000 });
  vi.stubGlobal("scrollTo", vi.fn());
  const chat = longChat(overrides);
  const events = answered(1, 5);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = renderPage(<TaskPage />, {
    queryClient,
    path: "/c/:id",
    route: `/c/${chat.id}`,
    client: {
      getTask: async () => chat,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        yield* [];
      },
      ...feedback.client,
    },
  });
  await screen.findByText("Answer 5");
  await act(() => vi.advanceTimersByTimeAsync(200));
  /** The chat goes on without the person, as after a sub-agent's report. */
  const goOn = () =>
    act(async () => {
      const next = { ...chat, status: "running", turns: 6, finishedAt: null };
      queryClient.setQueryData(["tasks", "detail", chat.id], next);
      await vi.advanceTimersByTimeAsync(100);
    });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  return { ...feedback, page, goOn, user };
}
const wait = () => act(() => vi.advanceTimersByTimeAsync(5000));
const question = () => screen.queryByRole("group", { name: "Session feedback" });

it("asks once an answer has settled, takes a rating and then offers to say more", async () => {
  const { user, saveFeedback, page } = await openChat();
  expect(question()).toBeNull();
  await wait();
  const strip = within(question()!);
  strip.getByText("How is Boxes doing so far this session?");
  await user.click(strip.getByRole("button", { name: "Fine" }));
  expect(saveFeedback).toHaveBeenCalledExactlyOnceWith("task-id", { seq: null, rating: "fine" });
  await strip.findByText("Thanks!");
  await user.click(strip.getByRole("button", { name: "Tell us more" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("button", { name: "Submit" })).toHaveProperty("disabled", true);
  await user.click(dialog.getByRole("button", { name: "Speed" }));
  await user.click(dialog.getByRole("button", { name: "Submit" }));
  await vi.waitFor(() => expect(question()).toBeNull());
  expect(saveFeedback).toHaveBeenLastCalledWith("task-id", {
    seq: null,
    rating: "fine",
    reasons: ["speed"],
    details: "",
  });
  // Closing it after an answer does not count as sending the question away.
  expect(track.mock.calls).toEqual([["Feedback Requested", { chat_id: "task-id" }]]);
  // Not again for a week, in any chat.
  page.unmount();
  await openChat();
  await wait();
  expect(question()).toBeNull();
  expect(isQuiet("me", Date.now() + QUIET_MS.answered - 60_000)).toBe(true);
});

it("goes when it is dismissed, and stays away for longer", async () => {
  const { user, saveFeedback } = await openChat();
  await wait();
  await user.click(screen.getByRole("button", { name: "Dismiss session feedback" }));
  expect(question()).toBeNull();
  await wait();
  expect(question()).toBeNull();
  expect(saveFeedback).not.toHaveBeenCalled();
  expect(isQuiet("me", Date.now() + QUIET_MS.dismissed - 60_000)).toBe(true);
  expect(track.mock.calls).toEqual([
    ["Feedback Requested", { chat_id: "task-id" }],
    ["Feedback Request Dismissed", { chat_id: "task-id" }],
  ]);
});

it("goes when the chat goes on, but not while the person is writing more", async () => {
  const { user, saveFeedback, goOn, page } = await openChat();
  await wait();
  await user.click(within(question()!).getByRole("button", { name: "Fine" }));
  await user.click(await screen.findByRole("button", { name: "Tell us more" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.type(dialog.getByRole("textbox"), "A long story");
  await goOn();
  expect(screen.getByRole("button", { name: "Stop task", hidden: true })).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "Submit" }));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveFeedback).toHaveBeenLastCalledWith(
    "task-id",
    expect.objectContaining({ details: "A long story" }),
  );
  expect(question()).toBeNull();

  page.unmount();
  localStorage.clear();
  const next = await openChat();
  await wait();
  expect(question()).not.toBeNull();
  await next.goOn();
  expect(question()).toBeNull();
});

it("does not ask someone who is writing, or who has rated a response", async () => {
  const { user, page } = await openChat();
  await user.type(screen.getByRole("textbox", { name: "Message the agents" }), "And");
  await wait();
  expect(question()).toBeNull();
  await user.clear(screen.getByRole("textbox", { name: "Message the agents" }));
  await wait();
  expect(question()).not.toBeNull();
  page.unmount();
  localStorage.clear();
  await openChat(service({ seq: 3, rating: "good", reasons: [], details: "" }));
  await wait();
  expect(question()).toBeNull();
});
