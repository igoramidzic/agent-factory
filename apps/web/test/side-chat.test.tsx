// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient, type SideTurn } from "@af/client/browser";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const task = taskDetail({
  status: "running",
  finishedAt: null,
  sideChatAvailable: true,
  workflow: "conversation",
  chat: { execute: true, edit: true, images: false, intent: "ask", scopeVersion: 3 },
  model: "vertex:gemini-3-pro",
});
function open(client: Partial<AgentFactoryClient>) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(<TaskPage />, {
    path: "/tasks/:id",
    route: "/tasks/" + task.id,
    client: {
      getTask: async () => task,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      ...client,
    },
  });
}
const button = (name: string) => screen.getByRole("button", { name });
const input = () => screen.findByRole("textbox", { name: "Message side chat" });
const history = () => within(screen.getByRole("log", { name: "Side conversation" }));
const proposal: SideTurn = {
  id: crypto.randomUUID(),
  question: "Please do that",
  kind: "request",
  text: "Add one retry.",
  sent: false,
};

it("starts a fresh side chat from /btw without sending the command to the task", async () => {
  const user = userEvent.setup();
  const sideChats = vi.fn().mockResolvedValue({ chats: [], turns: [] });
  const sendMessage = vi.fn();
  open({ sideChats, sendMessage });
  const main = await screen.findByRole("textbox", { name: "Message the agents" });
  for (const query of ["/side", "/side-chat", "/side chat", "/sidechat", "/bt", "/BTW"]) {
    await user.clear(main);
    await user.type(main, query);
    const option = screen.getByRole("option");
    expect(option.textContent).toBe("side-chat Start side chat");
    expect(option.getAttribute("aria-selected")).toBe("true");
  }
  await user.keyboard("{Enter}");
  expect(await input()).toBe(document.activeElement);
  expect(sideChats).toHaveBeenCalledWith(task.id, expect.any(String));
  expect(main).toHaveProperty("value", "");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("answers separately, previews a handoff and sends only once confirmed without consuming the main draft", async () => {
  const user = userEvent.setup();
  const turns: SideTurn[] = [];
  let chatId = "";
  const askSideChat = vi.fn<AgentFactoryClient["askSideChat"]>(async (_, input) => {
    chatId = input.chatId;
    const turn: SideTurn = {
      ...proposal,
      id: input.id,
      question: input.question,
      ...(!input.after && { kind: "answer", text: "Use one retry." }),
    };
    turns.push(turn);
    return turn;
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => {
    turns[1] = { ...turns[1]!, sent: true };
    return task;
  });
  open({
    askSideChat,
    sendMessage,
    sideChats: async (_, selected) => ({
      chats: chatId ? [{ id: chatId, title: "What helps?" }] : [],
      turns: selected && selected !== chatId ? [] : [...turns],
    }),
  });
  const main = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(main, "Unsent draft");
  await user.click(button("Show panel"));
  screen.getByRole("heading", { name: "Tools" });
  const tools = within(screen.getByRole("list", { name: "Tools" }));
  expect(tools.getAllByRole("button").map((item) => item.textContent)).toEqual([
    "Changes",
    "Side chat",
  ]);
  await user.click(tools.getByRole("button", { name: "Side chat" }));
  expect(await input()).toBe(document.activeElement);
  screen.getByText("Gemini 3 Pro");
  expect(screen.queryByText(/read.only/i)).toBeNull();
  await user.type(await input(), "What helps?{Enter}");
  await history().findByText("Use one retry.");
  expect(sendMessage).not.toHaveBeenCalled();
  await user.type(await input(), "Please do that{Enter}");
  await history().findByText(proposal.text);
  expect(askSideChat).toHaveBeenLastCalledWith(task.id, {
    chatId,
    after: 1,
    id: turns[1]!.id,
    question: proposal.question,
  });
  await user.click(button("Keep here"));
  expect(screen.queryByRole("button", { name: "Send to main chat" })).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(button("Review request"));
  await user.click(button("Send to main chat"));
  await history().findByText("Sent to main chat");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledWith(task.id, {
    text: proposal.text,
    sideChatId: chatId,
    requestId: turns[1]!.id,
    turn: { intent: "ask" },
    scopeVersion: 3,
  });
  expect((main as HTMLTextAreaElement).value).toBe("Unsent draft");
  await user.click(button("New side chat"));
  await screen.findByText("Ask a question on the side");
  expect(history().queryByText(proposal.text)).toBeNull();
  expect(askSideChat).toHaveBeenCalledTimes(2);
});

it("starts with the main model, switches only this side chat and restores its last choice", async () => {
  const user = userEvent.setup();
  const main = "vertex:gemini-3-pro";
  const other = "anthropic:claude-sonnet-4-5";
  const models = { available: [other, main], default: other };
  const askSideChat = vi.fn<AgentFactoryClient["askSideChat"]>(async (_, question) => ({
    ...proposal,
    id: question.id,
    model: question.model,
    effort: question.effort,
  }));
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => task);
  open({
    getTask: async () => ({ ...task, effort: "high", chat: { ...task.chat!, models } }),
    sideChats: async () => ({ models, chats: [], turns: [] }),
    askSideChat,
    sendMessage,
  });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(button("Side chat"));
  await input();
  const side = () => button("Side chat model");
  expect(side().title).toBe(main);
  expect(side().textContent).toContain("High");
  expect(screen.queryByText(/read.only/i)).toBeNull();
  await user.click(side());
  await user.click(button("Choose a model"));
  await user.click(screen.getByRole("option", { name: "Claude Sonnet 4.5" }));
  await user.click(screen.getByRole("slider", { name: "Thinking" }));
  await user.keyboard("{Home}{Escape}");
  expect(side().title).toBe(other);
  expect(side().textContent).toContain("Light");
  expect(button("Task model").title).toBe(main);
  await user.type(await input(), proposal.question + "{Enter}");
  await history().findByText(proposal.text);
  expect(askSideChat).toHaveBeenCalledWith(
    task.id,
    expect.objectContaining({
      model: other,
      effort: "low",
    }),
  );
  await user.click(button("Send to main chat"));
  await history().findByText("Sent to main chat");
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "ask" });
  await user.click(button("New side chat"));
  await screen.findByText("Ask a question on the side");
  expect(side().title).toBe(main);
});

it("opens the referenced thread from replay and keeps side drafts separate when switching tools and chats", async () => {
  const user = userEvent.setup();
  const chats = [
    { id: crypto.randomUUID(), title: "More recent" },
    { id: crypto.randomUUID(), title: "Original" },
  ];
  const chatId = chats[1]!.id;
  const sideChats = vi.fn<AgentFactoryClient["sideChats"]>(async (_, selected) => ({
    chats,
    models: { available: ["vertex:gemini-3-pro", "other"], default: "vertex:gemini-3-pro" },
    turns: selected === chatId ? [{ ...proposal, model: "other", effort: "low", sent: true }] : [],
  }));
  open({
    sideChats,
    listEvents: async () => ({
      events: [
        {
          taskId: task.id,
          seq: 3,
          type: "user.message",
          payload: { text: proposal.text, sideChatId: chatId },
          createdAt: task.createdAt,
        },
      ],
    }),
  });
  await user.click(await screen.findByRole("button", { name: "From side chat" }));
  await screen.findByText("Sent to main chat");
  expect(sideChats).toHaveBeenCalledWith(task.id, chatId);
  expect(button("Side chat model").title).toBe("other");
  await user.type(await input(), "Next question");
  await user.click(button("Close Side chat tab"));
  await user.click(button("Changes"));
  await user.click(button("New tab"));
  await user.click(await screen.findByRole("menuitem", { name: /^Side chat/ }));
  expect(((await input()) as HTMLTextAreaElement).value).toBe("Next question");
  await user.click(button("Side chat history"));
  await user.click(await screen.findByRole("menuitem", { name: "More recent" }));
  await screen.findByText("Ask a question on the side");
  expect(button("Side chat model").title).toBe(task.model);
  expect(((await input()) as HTMLTextAreaElement).value).toBe("");
  expect(history().queryByText(proposal.question)).toBeNull();
});

it("recovers history and failed questions and never automatically resends a failed handoff", async () => {
  const user = userEvent.setup();
  const failed = new ApiError(409, "conflict", "Main chat is busy.");
  const sendMessage = vi.fn().mockRejectedValue(failed);
  const askSideChat = vi
    .fn<AgentFactoryClient["askSideChat"]>()
    .mockRejectedValueOnce(new Error("Model unavailable"))
    .mockResolvedValue(proposal);
  const sideChats = vi
    .fn<AgentFactoryClient["sideChats"]>()
    .mockRejectedValueOnce(new Error("Could not load"))
    .mockImplementation(async () => ({
      chats: [],
      turns: askSideChat.mock.calls.length > 1 ? [proposal] : [],
    }));
  open({ sendMessage, askSideChat, sideChats });
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Start side chat" }));
  await screen.findByText("Could not load");
  await user.click(button("Retry"));
  await user.type(await input(), proposal.question + "{Enter}");
  await screen.findByText("Model unavailable");
  expect(((await input()) as HTMLTextAreaElement).value).toBe(proposal.question);
  await user.click(button("Ask side chat"));
  await screen.findByText("Send this request to the main chat?");
  expect(askSideChat.mock.calls[1]).toEqual(askSideChat.mock.calls[0]);
  await user.click(button("Send to main chat"));
  await screen.findByText("Main chat is busy.");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Sent to main chat")).toBeNull();
});

it("does not offer or load side chats when viewing someone else's task", async () => {
  const sideChats = vi.fn();
  const user = userEvent.setup();
  open({ getTask: async () => ({ ...task, mine: false }), sideChats });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  screen.getByRole("button", { name: "Changes" });
  expect(screen.queryByRole("button", { name: "Side chat" })).toBeNull();
  expect(sideChats).not.toHaveBeenCalled();
});
