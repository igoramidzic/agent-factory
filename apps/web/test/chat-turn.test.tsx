// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";
import { draftKey } from "../src/lib/drafts";

const chat = { intent: "edit", ref: "topic", execute: true, edit: true, images: true } as const;

function setup(
  overrides: Partial<TaskDetailDto> = {},
  queued: string[] = [],
  switched = false,
  delivered?: Promise<void>,
) {
  vi.stubGlobal("scrollTo", vi.fn());
  const task = taskDetail({
    turns: 3,
    workflow: "conversation",
    status: "completed",
    chat,
    ...overrides,
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async (_, { turn, queue }) => ({
    ...task,
    ...(!queue && turn?.model && { model: turn.model, effort: turn.effort }),
    status: "queued",
  }));
  const actOnQueuedMessage = vi.fn(async () => task);
  const uploadChatFile = vi.fn<AgentFactoryClient["uploadChatFile"]>(async () => ({
    id: crypto.randomUUID(),
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  }));
  const discardChatUpload = vi.fn<AgentFactoryClient["discardChatUpload"]>(async () => {});
  const cancel = vi.fn<AgentFactoryClient["cancel"]>(async () => ({
    ...task,
    status: "cancelled",
  }));
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    client: {
      getTask: async () => task,
      sendMessage,
      uploadChatFile,
      discardChatUpload,
      actOnQueuedMessage,
      cancel,
      listEvents: async () => ({
        events:
          task.status === "completed"
            ? [
                ...(switched
                  ? [
                      {
                        type: "user.message" as const,
                        seq: 1,
                        taskId: task.id,
                        createdAt: task.createdAt,
                        payload: {
                          text: "Thanks",
                          previousModel: "gpt-6.3-astra",
                          model: task.model,
                          previousEffort: "low",
                          effort: "high",
                        },
                      },
                    ]
                  : []),
                {
                  type: "task.completed",
                  seq: 2,
                  taskId: task.id,
                  createdAt: task.createdAt,
                  payload: { summary: "Add retry.", turn: 3 },
                },
              ]
            : queued.map((text, index) => ({
                type: "message.queued" as const,
                seq: index + 1,
                taskId: task.id,
                createdAt: task.createdAt,
                payload: { text },
              })),
      }),
      async *streamEvents() {
        if (!delivered) return;
        await delivered;
        yield {
          type: "user.message",
          seq: queued.length + 1,
          taskId: task.id,
          createdAt: task.createdAt,
          payload: { text: queued.join("\n\n"), queuedCount: queued.length },
        };
      },
    },
  });
  return {
    sendMessage,
    actOnQueuedMessage,
    uploadChatFile,
    discardChatUpload,
    cancel,
    user: userEvent.setup(),
    task,
  };
}
const button = (name: string) => screen.getByRole("button", { name });
const input = () => screen.getByRole("textbox", { name: "Message the agents" });

const models = { available: ["gpt-6.3-astra", "gpt-6.2-sol"], default: "gpt-6.2-sol" };
const withModels = {
  chat: { ...chat, models },
  model: models.available[0],
  effort: "high",
} as const;
const info = "About switching models";

it("previews only a real model change, lets the user undo it, and sends the final choice", async () => {
  const { user, sendMessage, task } = setup(withModels);
  const picker = await screen.findByRole("button", { name: "Task model" });
  expect(picker.textContent).toBe("GPT-6.3 AstraHigh");
  expect(screen.queryByLabelText(info)).toBeNull();
  await user.type(input(), "Thanks");
  const pick = async (name: string) => {
    await user.click(picker);
    await user.click(button("Choose a model"));
    await user.click(await screen.findByRole("option", { name }));
    await user.keyboard("{Escape}");
  };
  await pick("GPT-6.2 Sol");
  await screen.findByText("Switching from GPT-6.3 Astra to GPT-6.2 Sol with your next message.");
  await user.click(button(info));
  expect((await screen.findByRole("tooltip")).textContent).toContain("response quality");
  await user.keyboard("{Escape}");
  await pick("GPT-6.3 Astra");
  expect(screen.queryByLabelText(info)).toBeNull();
  expect(sendMessage).not.toHaveBeenCalled();
  await pick("GPT-6.2 Sol");
  sendMessage.mockRejectedValueOnce(new Error("Offline"));
  await user.click(button("Send"));
  await screen.findByText("Offline");
  expect(input()).toHaveProperty("value", "Thanks");
  expect(picker.textContent).toBe("GPT-6.2 SolHigh");
  await user.click(button("Send"));
  await waitFor(() => expect(input()).toHaveProperty("value", ""));
  expect(sendMessage.mock.calls[1]).toEqual(sendMessage.mock.calls[0]);
  expect(sendMessage).toHaveBeenCalledWith(task.id, {
    text: "Thanks",
    turn: { intent: "edit", model: "gpt-6.2-sol", effort: "high" },
    requestId: expect.any(String) as string,
  });
  expect(picker.textContent).toBe("GPT-6.2 SolHigh");
  expect(screen.queryByLabelText(info)).toBeNull();
  await user.click(picker);
  await screen.findByRole("slider", { name: "Thinking" });
});

it("shows the saved switch above the message and explains it on keyboard focus", async () => {
  const { user } = setup({ ...withModels, model: models.default }, [], true);
  const notice = await screen.findByText("Model changed from GPT-6.3 Astra to GPT-6.2 Sol.");
  expect(notice.closest("li")?.textContent).toContain("Thanks");
  expect(screen.getByText("Thinking changed from Light to High")).toBeTruthy();
  button(info).focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain("summarized");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
});

it("keeps thinking independent even with one model", async () => {
  const { user, sendMessage } = setup({
    ...withModels,
    chat: { ...chat, models: { available: ["only"], default: "only" } },
    model: "only",
  });
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await screen.findByRole("slider", { name: "Thinking" });
  await user.keyboard("{Home}{Escape}");
  expect(button("Task model").textContent).toBe("OnlyLight");
  expect(screen.queryByLabelText(info)).toBeNull();
  await user.type(input(), "Go on{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "edit", effort: "low" });
});

it("sends changed settings to a reply already in progress, and queues them only when asked", async () => {
  const { user, sendMessage } = setup({ ...withModels, status: "running" });
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  await user.click(button("Choose a model"));
  await user.click(await screen.findByRole("option", { name: "GPT-6.2 Sol" }));
  await user.keyboard("{Escape}");
  expect(button("Stop task")).toBeTruthy();
  await user.type(input(), "Next");
  expect(button("Send")).toBeTruthy();
  sendMessage.mockRejectedValueOnce(new Error("Offline"));
  await user.keyboard("{Enter}");
  await screen.findByText("Offline");
  const sent = { text: "Next", turn: { model: "gpt-6.2-sol", effort: "high" } };
  expect(sendMessage.mock.calls[0]?.[1]).toMatchObject(sent);
  expect(sendMessage.mock.calls[0]?.[1]).not.toHaveProperty("queue");
  await user.click(input());
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[1]).toMatchObject({ ...sent, queue: true });
});

it("keeps a draft with an unavailable model until its author chooses a replacement", async () => {
  localStorage.setItem(
    draftKey("", "me", "task-id"),
    JSON.stringify({ text: "Finish the draft", model: "removed", effort: "low" }),
  );
  const { user, sendMessage } = setup(withModels);
  await screen.findByText(/This model is unavailable/);
  expect(button("Send")).toHaveProperty("disabled", true);
  await user.click(button("Task model"));
  await user.click(button("Choose a model"));
  await user.click(await screen.findByRole("option", { name: "GPT-6.2 Sol" }));
  await user.keyboard("{Escape}");
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({
    text: "Finish the draft",
    turn: { model: "gpt-6.2-sol", effort: "low" },
  });
});

it("sends plain follow-ups without requiring a mode or attachment", async () => {
  const { user, sendMessage } = setup();
  await screen.findByText("Add retry.");
  expect(screen.queryByText("Branch · topic")).toBeNull();
  await user.type(input(), "Check failure");
  for (const name of ["Ask", "Edit", "Attach context"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "edit" });
});
it("keeps read-only conversations read-only", async () => {
  const { user, sendMessage } = setup({ chat: { ...chat, edit: false, execute: false } });
  await screen.findByText("Add retry.");
  await user.type(input(), "How does this work?{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toEqual({ intent: "ask" });
});
it("steers in the mode of the running turn, stops and resumes", async () => {
  const { user, cancel, sendMessage } = setup({
    status: "running",
    chat: { ...chat, intent: "ask" },
  });
  await screen.findByRole("textbox", { name: "Message the agents" });
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  await user.type(input(), "Skip the third option{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]?.turn).toEqual({ intent: "ask" });
  await user.click(await screen.findByRole("button", { name: "Stop task" }));
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  await user.click(await screen.findByRole("button", { name: "Resume task" }));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[1]?.turn).toEqual({ intent: "edit" });
});

it("offers to stop as soon as a message is sent, and stops once it has arrived", async () => {
  const { user, sendMessage, cancel, task } = setup();
  let arrive!: () => void;
  sendMessage.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (arrive = resolve));
    return { ...task, status: "queued" };
  });
  await user.type(await screen.findByRole("textbox", { name: "Message the agents" }), "Go{Enter}");
  const stop = await screen.findByRole("button", { name: "Stop task" });
  expect(document.querySelector("form .animate-spin")).toBeNull();
  await user.click(stop);
  expect(button("Stop task")).toHaveProperty("disabled", true);
  expect(cancel).not.toHaveBeenCalled();
  arrive();
  await screen.findByRole("button", { name: "Resume task" });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("offers to send again when a message does not arrive, and stops nothing", async () => {
  const { user, sendMessage, cancel } = setup();
  let fail!: (error: Error) => void;
  sendMessage.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await user.type(await screen.findByRole("textbox", { name: "Message the agents" }), "Go{Enter}");
  await user.click(await screen.findByRole("button", { name: "Stop task" }));
  fail(new Error("Offline"));
  await screen.findByText("Offline");
  expect(input()).toHaveProperty("value", "Go");
  expect(button("Send")).toHaveProperty("disabled", false);
  expect(cancel).not.toHaveBeenCalled();
});

it("queues with Command Enter and keeps regular sends for steering", async () => {
  const { user, sendMessage } = setup({ status: "running" });
  await screen.findByRole("button", { name: "Stop task" });
  expect(screen.queryByRole("button", { name: "Queue" })).toBeNull();
  await user.type(input(), "One{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(input()).toHaveProperty("value", ""));
  expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({
    text: "One",
    queue: true,
    turn: { intent: "edit" },
  });
  await user.type(input(), "Two{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(input()).toHaveProperty("value", ""));
  expect(sendMessage.mock.calls[1]?.[1]).toMatchObject({ text: "Two", queue: true });
  await user.type(input(), "Now{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3));
  expect(sendMessage.mock.calls[2]?.[1]).not.toHaveProperty("queue");
});

it("steers with a message that mentions Jira like with any other", async () => {
  const { user, sendMessage } = setup({ status: "running" });
  await screen.findByRole("button", { name: "Stop task" });
  await user.type(input(), "Check @Jira DEV-1 too{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ text: "Check @Jira DEV-1 too" });
  expect(sendMessage.mock.calls[0]?.[1]).not.toHaveProperty("queue");
});

it("keeps the draft and retry key if queueing fails", async () => {
  const { user, sendMessage } = setup({ status: "running" });
  sendMessage.mockRejectedValueOnce(new Error("Offline"));
  await screen.findByRole("button", { name: "Stop task" });
  await user.type(input(), "Save this{Meta>}{Enter}{/Meta}");
  await screen.findByText("Offline");
  expect(input()).toHaveProperty("value", "Save this");
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]).toEqual(sendMessage.mock.calls[0]);
});

it("steers or removes individual queued messages without sending the draft", async () => {
  const { user, task, actOnQueuedMessage, sendMessage } = setup({ status: "running" }, [
    "Later",
    "Soon",
  ]);
  await screen.findByRole("list", { name: "Queued messages" });
  await user.type(input(), "Keep my draft");
  expect(button("Steer with Soon")).toHaveProperty("disabled", false);
  await user.click(button("Steer with Soon"));
  await waitFor(() =>
    expect(actOnQueuedMessage).toHaveBeenCalledWith(task.id, { seq: 2, action: "steer" }),
  );
  await user.click(button("Remove from queue: Later"));
  await waitFor(() =>
    expect(actOnQueuedMessage).toHaveBeenCalledWith(task.id, { seq: 1, action: "remove" }),
  );
  expect(input()).toHaveProperty("value", "Keep my draft");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps the recommended slider in chat and lets a pinned model return to Default", async () => {
  const { user, sendMessage } = setup({
    chat: { ...chat, models: { available: ["a", "b", "c"], default: "b" } },
    model: "b",
    effort: "medium",
  });
  await user.click(await screen.findByRole("button", { name: "Task model" }));
  const slider = screen.getByRole("slider", { name: "Model and thinking" });
  expect(slider.getAttribute("aria-valuetext")).toBe("B, Medium");
  await user.keyboard("{End}");
  expect(screen.getByLabelText(info)).toBeTruthy();
  await user.click(button("Reset to default"));
  expect(screen.queryByLabelText(info)).toBeNull();
  await user.click(button("Choose a model"));
  await user.click(screen.getByRole("option", { name: "B" }));
  expect(screen.getByRole("slider", { name: "Thinking" })).toBeTruthy();
  await user.click(button("Choose a model"));
  await user.click(screen.getByRole("option", { name: /Default/ }));
  const recommended = screen.getByRole("slider", { name: "Model and thinking" });
  recommended.focus();
  await user.keyboard("{End}{Escape}");
  await user.type(input(), "Next{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].turn).toMatchObject({ model: "c", effort: "high" });
  await waitFor(() => expect(input()).toHaveProperty("value", ""));
  await user.click(button("Task model"));
  await screen.findByRole("slider", { name: "Model and thinking" });
});

it("edits the selected queue row without changing the composer draft", async () => {
  const { user, task, actOnQueuedMessage, sendMessage } = setup({ status: "running" }, [
    "First",
    "Middle",
    "Last",
  ]);
  await screen.findByRole("list", { name: "Queued messages" });
  await user.type(input(), "Unsent draft");
  async function edit() {
    await user.click(button("Message options: Middle"));
    await user.click(await screen.findByRole("menuitem", { name: "Edit message" }));
    await screen.findByText("Editing queued message");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("list", { name: "Queued messages" }).textContent).not.toContain(
      "Middle",
    );
    expect(document.activeElement).toBe(input());
    return input();
  }
  const original = await edit();
  expect(original).toHaveProperty("value", "Middle");
  await user.clear(original);
  expect(button("Save")).toHaveProperty("disabled", true);
  await user.keyboard("{Escape}");
  expect(input()).toHaveProperty("value", "Unsent draft");
  expect(actOnQueuedMessage).not.toHaveBeenCalled();
  const field = await edit();
  await user.clear(field);
  await user.type(field, "New middle");
  actOnQueuedMessage.mockRejectedValueOnce(new Error("Offline"));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(button("Save")).toHaveProperty("disabled", false));
  expect(field).toHaveProperty("value", "New middle");
  await user.keyboard("{Meta>}{Enter}{/Meta}");
  await waitFor(() => expect(input()).toHaveProperty("value", "Unsent draft"));
  expect(actOnQueuedMessage).toHaveBeenCalledTimes(2);
  expect(actOnQueuedMessage).toHaveBeenLastCalledWith(task.id, {
    action: "edit",
    seq: 2,
    text: "New middle",
  });
  expect(input()).toHaveProperty("value", "Unsent draft");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps unsaved text available when delivery wins the race with an edit", async () => {
  let deliver!: () => void;
  const delivery = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  const { user, actOnQueuedMessage } = setup({ status: "running" }, ["Pending"], false, delivery);
  await user.click(await screen.findByRole("button", { name: "Message options: Pending" }));
  await user.click(await screen.findByRole("menuitem", { name: "Edit message" }));
  await screen.findByText("Editing queued message");
  const field = input();
  await user.clear(field);
  await user.type(field, "Changed");
  deliver();
  await screen.findByText(/has left the queue/);
  expect(field).toHaveProperty("value", "Changed");
  expect(button("Save")).toHaveProperty("disabled", true);
  expect(actOnQueuedMessage).not.toHaveBeenCalled();
});

it("sends files without a message, also to resume", async () => {
  const { user, sendMessage } = setup({ status: "cancelled" });
  const file = new File(["Request"], "issue.txt");
  await screen.findByRole("button", { name: "Resume task" });
  await user.upload(screen.getByLabelText("Choose files"), file);
  await screen.findByRole("button", { name: "Remove issue.txt" });
  await user.click(button("Send and resume"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage.mock.calls[0]![1]).toMatchObject({
    text: "",
    turn: { attachment: { kind: "uploads" } },
  });
});

it("can prepare attachments during work without steering or queueing a partial message", async () => {
  const { user, sendMessage, uploadChatFile, discardChatUpload } = setup({
    status: "running",
    finishedAt: null,
  });
  const file = new File(["Request"], "issue.txt");
  await user.upload(await screen.findByLabelText("Choose files"), file);
  await screen.findByText(/Wait for the current reply/);
  await screen.findByRole("button", { name: "Remove issue.txt" });
  expect(uploadChatFile.mock.calls[0]![0]).toEqual({
    kind: "text",
    name: file.name,
    text: "Request",
  });
  await user.type(input(), "Please check{Enter}{Control>}{Enter}{/Control}");
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(button("Remove issue.txt"));
  expect(discardChatUpload).toHaveBeenCalledOnce();
  await user.keyboard("{Control>}{Enter}{/Control}");
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage.mock.calls[0]![1]).toMatchObject({
    text: "Please check",
    turn: { intent: "edit" },
  });
});
