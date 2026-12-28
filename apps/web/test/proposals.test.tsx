// @vitest-environment jsdom
import { type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, PluginAction, ProposalOffer } from "@af/core/api-contract";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline";
import { buildTimeline } from "../src/lib/timeline";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const at = "2026-12-25T10:00:00Z";
const task = taskDetail({ status: "completed", workflow: "conversation", turns: 2 });
const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
  seq,
  type,
  payload,
  taskId: task.id,
  createdAt: at,
});
const sendReply: ProposalOffer = { label: "Send now", message: "Send the reply." };
const answered = (turn: number, extra: Record<string, unknown> = {}) =>
  event(turn * 10, "task.completed", {
    turn,
    messageId: "m" + turn,
    summary:
      "Sam is mistaken.\n\nI’d reply to [sam’s comment](<https://host.test/42#7>):\n\n> Because.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    ...extra,
  });
const draft = crypto.randomUUID();

afterEach(() => vi.unstubAllGlobals());
function open(events: EventDto[]) {
  vi.stubGlobal("scrollTo", vi.fn());
  let push = (_: EventDto) => {};
  const sendMessage = vi
    .fn<AgentFactoryClient["sendMessage"]>()
    .mockResolvedValue({ ...task, status: "queued" });
  // Anything else that this calls fails the test.
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events }),
      async *streamEvents() {
        while (true) yield await new Promise<EventDto>((resolve) => (push = resolve));
      },
      sendMessage,
    },
  });
  return {
    sendMessage,
    user: userEvent.setup(),
    arrive: (next: EventDto) => act(async () => push(next)),
  };
}

it("shows a proposal as part of the answer, and the button only says so in the chat", async () => {
  const { sendMessage, user, arrive } = open([
    answered(1),
    answered(2, { proposalOffer: sendReply }),
  ]);
  const group = await screen.findByRole("group", { name: "Send the reply." });
  // The text is in the answer. Next to it there are only the buttons.
  expect(group.textContent).toBe("Send nowNot now");
  const quote = screen.getAllByText("Because.").at(-1)!;
  expect(quote.closest("blockquote")).toBeTruthy();
  expect(group.contains(quote)).toBe(false);
  expect(quote.closest("section, [role=region]")).toBe(
    screen.getAllByText("Sam is mistaken.").at(-1)!.closest("section, [role=region]"),
  );
  expect(screen.getAllByRole("link", { name: "sam’s comment" }).at(-1)!.getAttribute("href")).toBe(
    "https://host.test/42#7",
  );

  const composer = screen.getByRole("textbox", { name: "Message the agents" });
  await user.type(composer, "Something else");
  await user.click(screen.getByRole("button", { name: "Send now" }));
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(task.id, {
      text: "Send the reply.",
      requestId: expect.any(String) as string,
    }),
  );
  // What is being typed is not a part of it.
  expect(composer.textContent || (composer as HTMLTextAreaElement).value).toBe("Something else");
  await arrive(event(21, "user.message", { text: "Send the reply." }));
  await screen.findByText("Send the reply.");
  expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  // Nothing of the answer is lost.
  screen.getAllByText("Because.");
});

it("sends the same as typing it does", async () => {
  const events = [answered(2, { proposalOffer: sendReply })];
  const clicked = open(events);
  await clicked.user.click(await screen.findByRole("button", { name: "Send now" }));
  await waitFor(() => expect(clicked.sendMessage).toHaveBeenCalledOnce());
  cleanup();
  const typed = open(events);
  await typed.user.type(
    await screen.findByRole("textbox", { name: "Message the agents" }),
    "Send the reply.{Enter}",
  );
  await waitFor(() => expect(typed.sendMessage).toHaveBeenCalledOnce());
  const sent = ({ sendMessage }: typeof typed) => ({
    ...sendMessage.mock.lastCall![1],
    requestId: null,
  });
  expect(sent(clicked)).toEqual(sent(typed));
});

it("sends with the shortcut", async () => {
  const { sendMessage, user } = open([answered(2, { proposalOffer: sendReply })]);
  await screen.findByRole("button", { name: "Send now" });
  await user.keyboard("{Control>}{Enter}{/Control}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
});

it("says no in the chat with Not now, and keeps the text", async () => {
  const { sendMessage, user } = open([answered(2, { proposalOffer: sendReply })]);
  const composer = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(composer, "Something else");
  await user.click(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(task.id, {
      text: "Don’t send the reply yet.",
      requestId: expect.any(String) as string,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("button", { name: "Send now" })).toBeNull());
  screen.getByText("Because.");
  expect(composer.textContent || (composer as HTMLTextAreaElement).value).toBe("Something else");
});

it("keeps the buttons when the no did not arrive", async () => {
  const { sendMessage, user } = open([answered(2, { proposalOffer: sendReply })]);
  sendMessage.mockRejectedValue(new Error("Down"));
  await user.click(await screen.findByRole("button", { name: "Not now" }));
  await screen.findByText("Down");
  screen.getByRole("button", { name: "Send now" });
  screen.getByRole("button", { name: "Not now" });
});

it("only puts the buttons away with the X", async () => {
  const { sendMessage, user } = open([answered(2, { proposalOffer: sendReply })]);
  await user.click(await screen.findByRole("button", { name: "Dismiss suggestion" }));
  expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  screen.getByText("Because.");
  expect(sendMessage).not.toHaveBeenCalled();

  // Nor does it come back with the page. The next answer proposes something new.
  cleanup();
  const again = open([answered(2, { proposalOffer: sendReply })]);
  await screen.findByText("Because.");
  expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  await again.arrive(event(21, "user.message", { text: "Word it differently" }));
  await again.arrive(answered(3, { turn: 2, proposalOffer: sendReply }));
  await screen.findByRole("button", { name: "Send now" });
});

it("dismisses it on the page when the browser stores nothing", async () => {
  const { user } = open([answered(2, { proposalOffer: sendReply })]);
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, clear() {} });
  await user.click(await screen.findByRole("button", { name: "Dismiss suggestion" }));
  expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
});

it.each([
  { when: "the chat went on", events: [answered(1, { proposalOffer: sendReply }), answered(2)] },
  {
    when: "another message was sent",
    events: [
      answered(2, { proposalOffer: sendReply }),
      event(21, "user.message", { text: "And why?" }),
    ],
  },
])("has no button once $when", async ({ events }) => {
  open(events);
  await screen.findAllByText("Because.");
  expect(screen.queryByRole("button", { name: /Send now|Not now/ })).toBeNull();
});

it("keeps older drafts readable, and what was said with their buttons", async () => {
  const id = crypto.randomUUID();
  const reply: PluginAction = {
    plugin: "github",
    id,
    site: "https://github.com",
    status: "completed",
    result: { url: "https://github.com/a/b/pull/42#8" },
    write: {
      action: "reply",
      repoId: crypto.randomUUID(),
      number: 42,
      thread: "7",
      to: { author: "sam", body: "Why?", url: null },
      body: "Because.",
    },
  };
  const skill = {
    id: draft,
    name: "tidy",
    description: "Tidy up.",
    instructions: "Three bullets.",
    status: "replaced" as const,
    revision: false,
  };
  const call = { role: "author", messageId: "m1", tool: "propose_skill", toolCallId: "1" };
  const items = buildTimeline([
    event(1, "agent.tool", { ...call, phase: "started", summary: "tidy" }),
    event(2, "agent.tool", {
      ...call,
      phase: "finished",
      summary: "tidy",
      durationMs: 1,
      isError: false,
      skillDraft: { id: draft, name: "tidy" },
    }),
    answered(1, { summary: "Here you go.", messageId: "m1", pluginActionIds: [id] }),
    event(11, "draft.confirmed", { pluginActionId: id, text: "Send the reply to sam." }),
  ]);
  renderPage(<Timeline items={items} />, {
    client: { pluginActions: async () => [reply], skillDrafts: async () => [skill] },
  });
  expect((await screen.findByText("Because.")).closest("blockquote")).toBeTruthy();
  expect(screen.getByRole("link", { name: "view it" }).getAttribute("href")).toBe(
    "https://github.com/a/b/pull/42#8",
  );
  await screen.findByText("Three bullets.");
  screen.getByText("Send the reply to sam.");
  expect(screen.queryByRole("button", { name: /Send|Save|Not now/ })).toBeNull();
});

it("names what the agent carried out among its steps", async () => {
  const call = (toolCallId: string, summary: string, isError = false) =>
    ["started", "finished"].map((phase, at) =>
      event(Number(toolCallId) * 2 + at, "agent.tool", {
        role: "author",
        messageId: "m1",
        tool: "carry_out",
        toolCallId,
        summary,
        phase,
        ...(phase === "finished" && { durationMs: 1, isError }),
      }),
    );
  const items = buildTimeline([
    ...call("1", "reply"),
    ...call("2", "jira", true),
    ...call("3", "skill"),
    answered(1, { messageId: "m1" }),
  ]);
  renderPage(<Timeline items={items} />);
  await userEvent.click(await screen.findByRole("button", { name: /Worked for/ }));
  await userEvent.click(
    await screen.findByRole("button", { name: /^Sent the reply, .* and saved the skill$/ }),
  );
  for (const label of ["Sent the reply", "Couldn’t change Jira", "Saved the skill"])
    await screen.findByText(label);
});
