// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient, type SideTurn } from "@af/client/browser";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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
    path: "/c/:id",
    route: "/c/" + task.id,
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
const tabs = () =>
  within(screen.getByRole("tablist", { name: "Open tools" }))
    .getAllByRole("tab")
    .map((tab) => [tab.textContent, tab.getAttribute("aria-selected")]);
// Side chats are started like any tool: from a new tab.
async function newSideChat(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button("New tab"));
  await user.click(
    within(screen.getByRole("list", { name: "Tools" })).getByRole("button", { name: "Side chat" }),
  );
}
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
  expect(tabs()).toEqual([["What helps?", "true"]]);
  // Each side chat opens in a tab of its own; the first stays open beside it.
  await newSideChat(user);
  await screen.findByText("Ask a question on the side");
  expect(history().queryByText(proposal.text)).toBeNull();
  expect(tabs()).toEqual([
    ["What helps?", "false"],
    ["New side chat", "true"],
  ]);
  await user.click(screen.getByRole("tab", { name: "What helps?" }));
  await history().findByText("Sent to main chat");
  expect(askSideChat).toHaveBeenCalledTimes(2);
});

it("keeps a request here after a reload, and still has it to review", async () => {
  const user = userEvent.setup();
  const chatId = crypto.randomUUID();
  const client = {
    sideChats: async () => ({
      chats: [{ id: chatId, title: "What helps?" }],
      turns: [proposal],
    }),
    listEvents: async () => ({
      events: [
        {
          taskId: task.id,
          seq: 1,
          type: "user.message" as const,
          payload: { text: "Hi", sideChatId: chatId },
          createdAt: task.createdAt,
        },
      ],
    }),
  };
  const page = open(client);
  await user.click(await screen.findByRole("button", { name: "From side chat" }));
  await user.click(await screen.findByRole("button", { name: "Keep here" }));
  page.unmount();

  open(client);
  await user.click(await screen.findByRole("button", { name: "From side chat" }));
  await user.click(await screen.findByRole("button", { name: "Review request" }));
  button("Send to main chat");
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
  await newSideChat(user);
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
  expect(tabs()).toEqual([["Original", "true"]]);
  await user.type(await input(), "Next question");
  // Another tool opens beside it, and the draft waits in its tab.
  await user.click(button("New tab"));
  await user.click(button("Changes"));
  expect(tabs()).toEqual([
    ["Original", "false"],
    ["Changes", "true"],
  ]);
  await user.click(screen.getByRole("tab", { name: "Original" }));
  expect(((await input()) as HTMLTextAreaElement).value).toBe("Next question");
  // A new tab lists earlier side chats; picking one opens it in that tab.
  await user.click(button("New tab"));
  const earlier = within(screen.getByRole("list", { name: "Side chats" }));
  await user.click(earlier.getByRole("button", { name: "More recent" }));
  await screen.findByText("Ask a question on the side");
  expect(tabs()).toEqual([
    ["Original", "false"],
    ["More recent", "true"],
    ["Changes", "false"],
  ]);
  expect(button("Side chat model").title).toBe(task.model);
  expect(((await input()) as HTMLTextAreaElement).value).toBe("");
  expect(history().queryByText(proposal.question)).toBeNull();
  // Picking a chat that is already open shows its tab instead of opening another.
  await user.click(button("New tab"));
  await user.click(
    within(screen.getByRole("list", { name: "Side chats" })).getByRole("button", {
      name: "Original",
    }),
  );
  expect(tabs()).toEqual([
    ["Original", "true"],
    ["More recent", "false"],
    ["Changes", "false"],
  ]);
  expect(((await input()) as HTMLTextAreaElement).value).toBe("Next question");
  await user.click(button("Close Original tab"));
  expect(tabs()).toEqual([
    ["More recent", "true"],
    ["Changes", "false"],
  ]);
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
  await screen.findByText("I’d ask the main chat:");
  expect(askSideChat.mock.calls[1]).toEqual(askSideChat.mock.calls[0]);
  await user.click(button("Send to main chat"));
  await screen.findByText("Main chat is busy.");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Sent to main chat")).toBeNull();
});

it("titles a new side chat's tab with its first question at once, then with its generated name", async () => {
  const user = userEvent.setup();
  let answer!: (turn: SideTurn) => void;
  let named = false;
  const askSideChat = vi.fn<AgentFactoryClient["askSideChat"]>(
    (_, input) =>
      new Promise((resolve) => {
        answer = (turn) => {
          named = true;
          resolve({ ...turn, id: input.id, question: input.question });
        };
      }),
  );
  const sideChats = vi.fn<AgentFactoryClient["sideChats"]>(async () => ({
    chats: named
      ? [{ id: askSideChat.mock.calls[0]![1].chatId, title: "Explain retry limits" }]
      : [],
    turns: [],
  }));
  open({ askSideChat, sideChats });
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(button("Side chat"));
  expect(tabs()).toEqual([["New side chat", "true"]]);
  await user.type(await input(), "how many times do paymnts retry?{Enter}");
  expect(tabs()).toEqual([["how many times do paymnts retry?, Working", "true"]]);
  answer({ ...proposal, kind: "answer", text: "Three times." });
  await waitFor(() => expect(tabs()).toEqual([["Explain retry limits", "true"]]));
});

it("keeps side questions available without offering to forward them to a read-only task", async () => {
  const user = userEvent.setup();
  const chatId = crypto.randomUUID();
  open({
    getTask: async () =>
      taskDetail({ historyOnly: true, sideChatAvailable: true, status: "completed" }),
    sideChats: async () => ({
      chats: [{ id: chatId, title: "Previous question" }],
      turns: [
        proposal,
        { ...proposal, kind: "answer", id: crypto.randomUUID(), text: "An answer" },
      ],
    }),
    listEvents: async () => ({
      events: [
        {
          taskId: task.id,
          seq: 1,
          type: "user.message",
          payload: { text: proposal.text, sideChatId: chatId },
          createdAt: task.createdAt,
        },
      ],
    }),
  });
  await user.click(await screen.findByRole("button", { name: "From side chat" }));
  await input();
  expect(history().getByText(proposal.text)).toBeTruthy();
  expect(history().getByText("An answer")).toBeTruthy();
  expect(history().queryByRole("button", { name: /main chat|Review request/ })).toBeNull();
});

function answering() {
  const turns: SideTurn[] = [];
  let chats: { id: string; title: string }[] = [];
  const waiting: ((turn: Partial<SideTurn> | Error) => void)[] = [];
  const askSideChat = vi.fn<AgentFactoryClient["askSideChat"]>(
    (_, input) =>
      new Promise((resolve, reject) =>
        waiting.push((turn) => {
          if (turn instanceof Error) return reject(turn);
          const saved = { ...proposal, id: input.id, question: input.question, ...turn };
          turns.push(saved);
          chats = [{ id: input.chatId, title: turns[0]!.question }];
          resolve(saved);
        }),
      ),
  );
  return {
    client: { askSideChat, sideChats: async () => ({ chats, turns: [...turns] }) },
    reply: (turn: Partial<SideTurn> | Error) => waiting.shift()!(turn),
  };
}
const answer = { kind: "answer", text: "Use one retry." } as const;
const dot = (element: HTMLElement) =>
  element.querySelector("[data-slot=chat-dot]")?.className ?? "none";

it("marks the panel button and the tab until an answer that came out of sight is looked at", async () => {
  const user = userEvent.setup();
  let focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  const { client, reply } = answering();
  open(client);
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(button("Side chat"));
  await user.type(await input(), "What helps?{Enter}");
  await screen.findByRole("tab", { name: "What helps?, Working" });

  // Hidden while it works, then answered.
  await user.click(button("Hide panel"));
  expect(dot(button("Show panel, side chat: Working"))).toContain("animate-breathe");
  reply(answer);
  const show = await screen.findByRole("button", { name: "Show panel, side chat: New result" });
  expect(dot(show)).toContain("bg-blue-500");
  await user.click(show);
  await history().findByText(answer.text);
  await screen.findByRole("tab", { name: "What helps?" });
  expect(dot(button("Show panel"))).toBe("none");

  // Behind another tab, a request to confirm is a question.
  await user.type(await input(), "Do that{Enter}");
  await user.click(button("New tab"));
  reply({});
  const tab = await screen.findByRole("tab", { name: "What helps?, Needs your answer" });
  expect(dot(tab)).toContain("bg-yellow-500");
  await user.click(tab);
  await screen.findByRole("tab", { name: "What helps?" });

  // On screen, but in a window nobody is in.
  await user.click(button("Keep here"));
  await user.type(await input(), "And then?{Enter}");
  focused = false;
  reply(answer);
  await screen.findByRole("tab", { name: "What helps?, New result" });
  focused = true;
  fireEvent.focus(window);
  await screen.findByRole("tab", { name: "What helps?" });
});

it("says a side question failed out of sight, and does not mark one answered on screen", async () => {
  const user = userEvent.setup();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { client, reply } = answering();
  open(client);
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(button("Side chat"));
  await user.type(await input(), "What helps?{Enter}");
  reply(answer);
  await history().findByText(answer.text);
  expect(localStorage.getItem("agent-factory.side-news::me")).toBeNull();

  await user.type(await input(), "And now?{Enter}");
  await user.click(button("Hide panel"));
  reply(new Error("Model unavailable"));
  const show = await screen.findByRole("button", { name: "Show panel, side chat: Failed" });
  expect(dot(show)).toContain("bg-negative");
  await user.click(show);
  await screen.findByText("Model unavailable");
  await screen.findByRole("tab", { name: "What helps?" });
});

it("still has the dot when an answer came after leaving the task", async () => {
  const user = userEvent.setup();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { client, reply } = answering();
  const page = open(client);
  await user.click(await screen.findByRole("button", { name: "Show panel" }));
  await user.click(button("Side chat"));
  await user.type(await input(), "What helps?{Enter}");
  await user.click(button("Hide panel"));
  page.unmount();
  reply(answer);
  await waitFor(() =>
    expect(localStorage.getItem("agent-factory.side-news::me")).toContain("new-result"),
  );
  open(client);
  await screen.findByRole("button", { name: "Show panel, side chat: New result" });
});
