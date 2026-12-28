// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import { planReplies, planRequest, type EventDto, type TaskDetailDto } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { knownPlans, planChoice, waitingPlan } from "../src/lib/plans";
import { buildTimeline } from "../src/lib/timeline";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const track = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/analytics", async (original) => ({ ...(await original()), track }));

const TASK = "00000000-0000-4000-8000-000000000000";
const at = "2026-12-26T12:00:00.000Z";
const chat = { intent: "edit", ref: "main", execute: true, edit: true, images: true } as const;
const first = { title: "Reject empty emails", text: "## Steps\n\n1. Check the address" };
const second = { title: "Trim and reject", text: "## Steps\n\n1. Trim the address" };

let seq = 0;
beforeEach(() => {
  seq = 0;
});
afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: TASK,
  type,
  payload,
  createdAt: at,
});
const proposed = (plan: typeof first, turn = 1) =>
  event("task.completed", {
    messageId: "m" + turn,
    turn,
    plan,
    summary: "The plan is ready for you to review.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  });
const said = (text: string, more = {}) => event("user.message", { text, ...more });

/** Wide enough for the panel to leave the chat in view. */
const widen = () =>
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));

/** A chat in plan mode, which stands where its events left it. */
function openChat(
  events: EventDto[],
  overrides: Partial<TaskDetailDto> = {},
  streamEvents: AgentFactoryClient["streamEvents"] = async function* () {},
) {
  vi.stubGlobal("scrollTo", vi.fn());
  const task = taskDetail({
    id: TASK,
    title: "Emails",
    prompt: "Reject empty emails",
    status: "completed",
    chat: { ...chat, planning: true },
    planReady: true,
    ...overrides,
  });
  const current = { task };
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async (_, { turn }) => {
    const { planReady: _ready, ...rest } = current.task;
    const planning = turn?.approvesPlan
      ? undefined
      : (turn?.planning ?? current.task.chat?.planning);
    current.task = {
      ...rest,
      status: "queued",
      turns: rest.turns + 1,
      chat: { ...chat, ...(planning && { planning }) },
    };
    return current.task;
  });
  const actOnQueuedMessage = vi.fn(async () => current.task);
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${TASK}`,
    client: {
      getTask: async () => current.task,
      listEvents: async () => ({ events }),
      streamEvents,
      sendMessage,
      actOnQueuedMessage,
    },
  });
  return { user: userEvent.setup(), sendMessage, actOnQueuedMessage, current };
}
const panel = () => within(screen.getByRole("region", { name: "Side panel" }));
const card = () => screen.findByRole("group", { name: "The agent proposed a plan" });
const box = () => screen.findByRole("textbox", { name: "Message the agents" });
const button = (name: string) => screen.getByRole("button", { name });
const sentTurn = (sendMessage: ReturnType<typeof openChat>["sendMessage"]) =>
  sendMessage.mock.calls.at(-1)![1];

it("tells the plans of a chat apart by the turns they ended", () => {
  const events = [
    proposed(first),
    said("Trim it too"),
    proposed(second, 2),
    said(planReplies.approve, { approvesPlan: 3 }),
  ];
  const plans = knownPlans(buildTimeline(events));
  expect(plans).toEqual([
    { ...first, seq: 1, turn: 1, approved: false },
    { ...second, seq: 3, turn: 2, approved: true },
  ]);
  expect(waitingPlan({ planReady: true, turns: 2 }, plans)?.seq).toBe(3);
  // The chat is ahead of its events, or nothing waits.
  expect(waitingPlan({ planReady: true, turns: 3 }, plans)).toBeUndefined();
  expect(waitingPlan({ turns: 2 }, plans)).toBeUndefined();
  expect(waitingPlan(undefined, plans)).toBeUndefined();
});

it("knows a message for plan mode, and says of the mode only what changes", () => {
  expect(planRequest("/plan the  export\nand more")).toBe("the  export\nand more");
  expect(planRequest(" /PLAN ")).toBe("");
  for (const text of ["/planning", "make a /plan", "/plan-b", "plan"])
    expect(planRequest(text)).toBeUndefined();

  const none = { text: "" };
  expect(planChoice({}, [], none)).toEqual({
    planning: false,
    on: false,
    kept: false,
    change: undefined,
  });
  expect(planChoice({ planning: true }, [], none).change).toBeUndefined();
  expect(planChoice({}, [], { text: "/plan it" })).toMatchObject({ on: false, change: true });
  expect(planChoice({ planning: true }, [], { text: "", planning: false }).change).toBe(false);
  // Behind a message that switches it, the next one has to say what it wants.
  const waiting = [{ planning: true }, {}];
  expect(planChoice({}, waiting, none)).toEqual({
    planning: true,
    on: true,
    kept: true,
    change: true,
  });
  expect(planChoice({}, waiting, { text: "", planning: false }).change).toBe(false);
});

it("opens the plan beside the chat as it comes in, once, and lets it be opened again", async () => {
  widen();
  let deliver = () => {};
  const ready = new Promise<void>((resolve) => (deliver = resolve));
  const { user, current } = openChat(
    [],
    { status: "running", planReady: undefined },
    async function* () {
      await ready;
      yield proposed(first);
    },
  );
  await box();
  expect(screen.queryByRole("region", { name: "Side panel" })).toBeNull();
  await act(async () => {
    current.task = { ...current.task, status: "completed", planReady: true };
    deliver();
  });
  await card();
  expect((await panel().findByRole("tab", { name: "Plan" })).ariaSelected).toBe("true");
  const page = within(panel().getByRole("article", { name: first.title }));
  expect(page.getByRole("heading", { name: first.title, level: 1 })).toBeDefined();
  expect(page.getByRole("heading", { name: "Steps" })).toBeDefined();
  expect(page.getByText("Ready for review")).toBeDefined();

  // Closed, it stays closed until it is asked for.
  await user.click(panel().getByRole("button", { name: "Close Plan tab" }));
  await waitFor(() => expect(screen.queryByRole("article", { name: first.title })).toBeNull());
  await user.click(button("Open plan"));
  await panel().findByRole("article", { name: first.title });
  await user.click(panel().getByRole("button", { name: "New tab" }));
  await user.click(panel().getByRole("button", { name: "Plan" }));
  await panel().findByRole("article", { name: first.title });
});

it("offers no plan in the panel before there is one", async () => {
  widen();
  const events = [event("task.completed", { summary: "Hello.", turn: 1 })];
  const { user } = openChat(events, { planReady: undefined, chat });
  await screen.findByText("Hello.");
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  expect(panel().queryByRole("button", { name: "Plan" })).toBeNull();
});

it("leaves a plan for the person to open where the panel would cover the chat", async () => {
  openChat([proposed(first)]);
  await card();
  expect(screen.queryByRole("article", { name: first.title })).toBeNull();
});

it("puts a card in place of the box, which goes ahead with the plan", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  const group = within(await card());
  expect(group.getByText(first.title)).toBeDefined();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("status", { name: "" }).textContent).toContain("Needs your input");
  await user.click(group.getByRole("button", { name: "Accept" }));
  expect(sentTurn(sendMessage)).toMatchObject({
    text: planReplies.approve,
    turn: { intent: "edit", approvesPlan: 1 },
  });
  expect(sentTurn(sendMessage).turn).not.toHaveProperty("planning");
  // The mode ends with it, and the box is back.
  await box();
  expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
});

it("accepts with the keyboard, also after a look at what to change, but not while typing", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  await card();
  const accept = "{Meta>}{Enter}{/Meta}";
  await user.keyboard("{Escape}");
  const feedback = await screen.findByRole("textbox", { name: "Plan feedback" });
  await waitFor(() => expect(document.activeElement).toBe(feedback));
  await user.keyboard(accept);
  expect(sendMessage).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(button("Revise…"));
  await user.keyboard(accept);
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sentTurn(sendMessage).turn).toMatchObject({ approvesPlan: 1 });
});

it("turns a plan down and stays in plan mode", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  await card();
  await user.click(button("Reject"));
  expect(sentTurn(sendMessage)).toMatchObject({ text: planReplies.reject });
  expect(sentTurn(sendMessage).turn ?? {}).not.toHaveProperty("approvesPlan");
  await box();
  expect(button("Plan").ariaPressed).toBe("true");
});

it("records that a plan was turned down only once that got through", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  const recorded = () => track.mock.calls.filter(([name]) => name === "Plan Rejected");
  await card();
  sendMessage.mockRejectedValueOnce(new Error("The service is away."));
  await user.click(button("Reject"));
  await screen.findByText(/The service is away/);
  expect(recorded()).toEqual([]);
  await user.click(button("Reject"));
  await box();
  expect(recorded()).toEqual([["Plan Rejected", { chat_id: TASK }]]);
});

it("asks what should change, and keeps those words when the person goes back", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  await card();
  await user.keyboard("{Escape}");
  const feedback = () => screen.getByRole("textbox", { name: "Plan feedback" });
  await waitFor(() => expect(document.activeElement).toBe(feedback()));
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect((button("Revise") as HTMLButtonElement).disabled).toBe(true);
  await user.type(feedback(), "Trim it too");
  await user.click(button("Back"));
  expect(document.activeElement).toBe(button("Revise…"));
  await user.click(button("Revise…"));
  expect((feedback() as HTMLTextAreaElement).value).toBe("Trim it too");
  await user.click(button("Revise"));
  expect(sentTurn(sendMessage).text).toBe("Trim it too");
  expect(sentTurn(sendMessage).turn ?? {}).not.toHaveProperty("approvesPlan");
  // What was sent is gone from the box that comes back.
  expect(((await box()) as HTMLTextAreaElement).value).toBe("");
});

it("says why an answer to a plan did not get through, and lets it be given again", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  await card();
  sendMessage.mockRejectedValueOnce(new Error("The service is away."));
  await user.click(button("Accept"));
  await screen.findByText(/The service is away/);
  await user.click(button("Accept"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  // The same request, so that it can only count once.
  const [one, two] = sendMessage.mock.calls.map(([, body]) => body.requestId);
  expect(two).toBe(one);
});

it("brings the box back when plan mode is turned off instead of deciding", async () => {
  const { user, sendMessage } = openChat([proposed(first)]);
  await card();
  await user.click(button("Plan"));
  await user.type(await box(), "What does it do now?{Enter}");
  expect(sentTurn(sendMessage)).toMatchObject({
    text: "What does it do now?",
    turn: { planning: false },
  });
});

it("reads an earlier plan from the conversation, and the latest again", async () => {
  widen();
  const { user } = openChat([proposed(first), said("Trim it too"), proposed(second, 2)], {
    turns: 2,
  });
  await screen.findByRole("article", { name: second.title });
  await user.click(button(`Proposed plan “${first.title}”`));
  const earlier = within(await panel().findByRole("article", { name: first.title }));
  expect(earlier.getByText("Earlier plan")).toBeDefined();
  await user.click(earlier.getByRole("button", { name: "Show latest" }));
  await panel().findByRole("article", { name: second.title });
});

it("still shows a plan that was accepted", async () => {
  widen();
  const { user } = openChat(
    [
      proposed(first),
      said(planReplies.approve, { approvesPlan: 1 }),
      event("task.completed", { summary: "Done.", turn: 2 }),
    ],
    { turns: 2, planReady: undefined, chat },
  );
  await box();
  // It opened by itself only while it waited.
  expect(screen.queryByRole("article", { name: first.title })).toBeNull();
  await user.click(button(`Proposed plan “${first.title}”`));
  expect(within(await panel().findByRole("article")).getByText("Accepted")).toBeDefined();
});

it("turns plan mode on with /plan, alone or with what to plan", async () => {
  const answered = [event("task.completed", { summary: "Hello.", turn: 1 })];
  const { user, sendMessage } = openChat(answered, { planReady: undefined, chat });
  await user.type(await box(), "/plan{Enter}");
  // Choosing it starts a message with it, which can also be all there is.
  expect((await box()).textContent).toBe("/plan ");
  await user.keyboard("{Enter}");
  expect(sendMessage).not.toHaveBeenCalled();
  expect(button("Plan").ariaPressed).toBe("true");
  expect(((await box()) as HTMLTextAreaElement).value).toBe("");
  await user.click(button("Plan"));
  expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();

  await user.type(await box(), "/plan reject empty emails");
  const typed = await box();
  expect(typed.textContent).toBe("/plan reject empty emails");
  expect(typed.querySelector("[data-chip=command]")).not.toBeNull();
  // The mode is only on once this is sent.
  expect(screen.queryByRole("button", { name: "Plan" })).toBeNull();
  await user.keyboard("{Enter}");
  expect(sentTurn(sendMessage)).toMatchObject({
    text: "/plan reject empty emails",
    turn: { planning: true },
  });
});

it("lets a message that switches the mode wait for the next turn", async () => {
  const waiting = [
    event("message.queued", { text: "Plan the rest", planning: true }),
    event("message.queued", { text: "And be brief" }),
  ];
  openChat(waiting, { status: "running", planReady: undefined, chat });
  const row = async (text: string) =>
    within((await screen.findByText(text)).closest<HTMLElement>("li")!);
  expect((await row("Plan the rest")).queryByRole("button", { name: /steer/i })).toBeNull();
  expect((await row("And be brief")).getByRole("button", { name: /steer/i })).toBeDefined();
});
