// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { EventDto, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, Route, Routes, useNavigate } from "react-router";
import { expect, it, vi } from "vitest";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { TaskPage } from "../src/pages/task";
import { oldTaskEvents } from "./old-task";
import { renderPage } from "./render";
import { oldTask, taskDetail } from "./task-detail";

const running = taskDetail({ status: "running", finishedAt: null });

function openTask(task: TaskDetailDto, client: Partial<AgentFactoryClient> = {}) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(<TaskPage />, {
    path: "/c/:id",
    route: `/c/${task.id}`,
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

it.each(["Enter", "Send message"])("keeps focus after the first message via %s", async (send) => {
  const user = userEvent.setup();
  renderPage(
    <ComposerDock>
      <Routes>
        <Route path="/" element={<TaskComposer />} />
        <Route path="/c/:id" element={<TaskPage />} />
      </Routes>
    </ComposerDock>,
    {
      path: "*",
      client: {
        catalog: async () => ({
          tlas: [
            {
              key: "DEV",
              name: "Development",
              description: "",
              repos: [{ name: "api", slug: "team/api", description: "", aliases: [] }],
            },
          ],
          conversationsAvailable: true,
          chatWorkspace: true,
          workspaceEnvironments: true,
          projects: true,
        }),
        projects: async () => [
          {
            id: "alpha",
            name: "Launch",
            profile: "auto",
            version: 1,
            repositories: [{ tla: "DEV", repo: "api" }],
          },
        ],
        createConversation: async () => running,
        getTask: async () => running,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  await user.click(await screen.findByRole("button", { name: "No project" }));
  await user.click(await screen.findByRole("option", { name: "Launch" }));
  await user.type(await screen.findByRole("textbox", { name: "Message" }), "Hello");
  if (send === "Enter") await user.keyboard("{Enter}");
  else await user.click(screen.getByRole("button", { name: send }));
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await waitFor(() => expect(box).toHaveProperty("readOnly", false));
  await user.keyboard("Follow up");
  expect(box).toHaveProperty("value", "Follow up");
});

it.each([
  ["mcp", "MCP", "Started by an agent via MCP", "You via MCP"],
  ["automatic", "Automatic", "Merge request automation", "MR automation"],
] as const)("says where a chat came from (%s)", async (startSource, label, reason, author) => {
  openTask({ ...running, startSource });
  const badge = await screen.findByText(label);
  // So does its opening request.
  expect(screen.getByText(author)).toBeDefined();
  badge.focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain(reason);
});

it("says nothing of where a chat started by hand came from", async () => {
  openTask({ ...running, startSource: "manual" });
  expect(await screen.findByText("You")).toBeDefined();
  expect(screen.queryByText(/MCP|Automatic|automation/)).toBeNull();
});

it("replays history once, tails from its last event and stops listening on exit", async () => {
  const message = (seq: number, text: string): EventDto => ({
    taskId: running.id,
    seq,
    type: "agent.message",
    createdAt: running.createdAt,
    payload: { role: "author", messageId: "answer-" + seq, text },
  });
  const first = message(7, "Found the typo.");
  const streamEvents = vi.fn<AgentFactoryClient["streamEvents"]>(async function* () {
    yield first;
    yield message(8, "Fixed it.");
  });
  const page = openTask(running, { listEvents: async () => ({ events: [first] }), streamEvents });
  await screen.findByText("Fixed it.");
  expect(screen.getAllByText("Found the typo.")).toHaveLength(1);
  expect(streamEvents).toHaveBeenCalledWith(running.id, expect.objectContaining({ after: 7 }));
  const signal = streamEvents.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  page.unmount();
  expect(signal?.aborted).toBe(true);
});

it("shows an old report and the submission after it as one short update", async () => {
  const user = userEvent.setup();
  const lead = "I ported the first package. The worker still uses the original adapter.";
  const details = "The remaining packages still need tests.";
  const summary = "Added the workspace and the first package.";
  const event = (seq: number, type: EventDto["type"], payload: EventDto["payload"]): EventDto => ({
    taskId: running.id,
    createdAt: running.createdAt,
    seq,
    type,
    payload,
  });
  openTask(oldTask({ status: "cancelled" }), {
    listEvents: async () => ({
      events: [
        event(1, "agent.message", {
          role: "author",
          text: [lead, "**Remaining work**", details, "- Check compatibility.\n".repeat(15)].join(
            "\n\n",
          ),
        }),
        event(2, "task.log", { kind: "agent.timing", message: "Took 2m." }),
        event(3, "step.finished", { step: "implement", summary }),
        event(4, "task.cancelled", {}),
      ],
    }),
  });
  await user.click(await screen.findByRole("button", { name: /^Worked for/ }));
  expect(screen.getByText(lead)).toBeDefined();
  expect(screen.queryByText(details)).toBeNull();
  expect(screen.queryByText(summary)).toBeNull();
  const toggle = screen.getByRole("button", { name: "Show details", expanded: false });
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("Remaining work").tagName).toBe("STRONG");
  expect(screen.getByText(details)).toBeDefined();
  expect(screen.getByText(summary)).toBeDefined();
  expect(screen.getAllByText(lead)).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Hide details", expanded: true }));
  expect(screen.queryByText(details)).toBeNull();
});

it("keeps the last event and stream error visible if both arrive in one frame", async () => {
  openTask(running, {
    async *streamEvents() {
      yield {
        taskId: running.id,
        seq: 1,
        type: "agent.message",
        createdAt: running.createdAt,
        payload: { role: "author", messageId: "answer-1", text: "Reading the code." },
      };
      throw new ApiError(403, "forbidden", "Activity unavailable");
    },
  });
  await screen.findByText("Reading the code.");
  expect(screen.getByRole("alert").textContent).toContain("Activity unavailable");
  expect(screen.getByRole("button", { name: "Stop task" })).toBeDefined();
});

it("explains a missing task without exposing the API error", async () => {
  openTask(running, {
    getTask: async () => {
      throw new ApiError(404, "not_found", "internal message");
    },
  });
  expect(screen.getByText("Loading task…")).toBeDefined();
  expect((await screen.findByRole("alert")).textContent).toBe("This task doesn't exist.");
  expect(screen.getByRole("link", { name: "Tasks" }).getAttribute("href")).toBe("/");
});

it("cancels work and can restart it with the default instructions", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn().mockResolvedValue(taskDetail());
  const sendMessage = vi.fn().mockResolvedValue(running);
  openTask(running, { cancel, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  await user.type(box, "  {Enter}Change direction");
  expect(cancel).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Stop task" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
  await user.clear(box);
  await user.click(screen.getByRole("button", { name: "Stop task" }));
  await user.click(await screen.findByRole("button", { name: "Resume task" }));
  await screen.findByRole("button", { name: "Stop task" });
  expect(cancel).toHaveBeenCalledWith(running.id);
  expect(sendMessage).toHaveBeenCalledWith(running.id, {
    text: "Continue where you left off.",
    requestId: expect.any(String) as string,
  });
});

it("keeps a draft when another tab cancels, dismisses the stale conflict and clears it only after retry", async () => {
  const user = userEvent.setup();
  const getTask = vi.fn().mockResolvedValueOnce(running).mockResolvedValue(taskDetail());
  const sendMessage = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, "conflict", "Cancelled elsewhere"))
    .mockResolvedValue(running);
  openTask(running, { getTask, sendMessage });
  const field = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(field, "Add tests{Shift>}{Enter}{/Shift}too{Enter}");
  const retry = await screen.findByRole("button", { name: "Send and resume" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(field).toHaveProperty("value", "Add tests\ntoo");
  await user.click(retry);
  await waitFor(() => expect(field).toHaveProperty("value", ""));
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect(sendMessage).toHaveBeenLastCalledWith(running.id, {
    text: "Add tests\ntoo",
    requestId: expect.any(String) as string,
  });
});

it("keeps remote images and raw HTML inert in the agent's answer", async () => {
  const text = [
    "# Review",
    "",
    "![evidence](https://example.org/private.png)",
    "",
    '<img src="https://example.org/tracker.png">',
    "",
    "| Check | Result |",
    "| --- | --- |",
    "| Tests | Passed |",
    "",
    "> [Build log](https://example.org/build)",
  ].join("\n");
  openTask(running, {
    listEvents: async () => ({
      events: [
        {
          taskId: running.id,
          createdAt: running.createdAt,
          seq: 1,
          type: "agent.message",
          payload: { role: "author", messageId: "answer-1", text },
        },
      ],
    }),
  });
  const report = within(await screen.findByRole("list", { name: "Activity" }));
  await report.findByRole("heading", { level: 3, name: "Review" });
  expect(report.queryByRole("img", { hidden: true })).toBeNull();
  expect(report.getByRole("link", { name: "evidence" }).getAttribute("href")).toBe(
    "https://example.org/private.png",
  );
  expect(report.getByRole("link", { name: "Build log" }).getAttribute("rel")).toContain(
    "noreferrer",
  );
  expect(report.getByRole("cell", { name: "Passed" })).toBeDefined();
});

it("shows an old task's check failures and their output on demand without repeating its error", async () => {
  const user = userEvent.setup();
  const event = { taskId: running.id, createdAt: running.createdAt };
  const error = "Verification stopped";
  openTask(oldTask({ status: "failed", error }), {
    listEvents: async () => ({
      events: [
        { ...event, seq: 1, type: "step.started", payload: { step: "verify" } },
        {
          ...event,
          seq: 2,
          type: "verify.result",
          payload: {
            command: "pnpm lint",
            passed: false,
            failedOnBase: true,
            output: "Unused import",
          },
        },
        { ...event, seq: 3, type: "task.failed", payload: { error } },
      ],
    }),
  });
  const work = await screen.findByRole("button", { name: "Worked for 0s" });
  expect(screen.getAllByText(error)).toHaveLength(1);
  await user.click(work);
  await user.click(await screen.findByRole("button", { name: /1 check.*1 failed/ }));
  const check = screen.getByRole("button", { name: /pnpm lint.*fails on base too/ });
  expect(screen.queryByText("Unused import")).toBeNull();
  await user.click(check);
  expect(screen.getByText("Unused import")).toBeDefined();
  expect(screen.getAllByText(error)).toHaveLength(1);
});

it("copies the branch an old task published", async () => {
  const user = userEvent.setup();
  const result = {
    kind: "branch",
    branch: "docs/follow-up",
    commit: "1234567890abcdef",
    url: null,
  } as const;
  openTask(oldTask({ result }));
  await user.click(await screen.findByRole("button", { name: "Chat details" }));
  await user.click(await screen.findByRole("button", { name: "Copy branch" }));
  expect(await navigator.clipboard.readText()).toBe(result.branch);
});

it("replays compaction and updates the open context meter when the agent resumes", async () => {
  const user = userEvent.setup();
  const base = { taskId: running.id, createdAt: running.createdAt };
  const snapshot = (seq: number, compacting: boolean): EventDto => ({
    ...base,
    type: "task.log",
    seq,
    payload: {
      kind: "agent.context",
      role: "author",
      used: compacting ? 180000 : 24000,
      limit: 200000,
      instructions: 2000,
      messages: 4000,
      agent: 8000,
      tools: compacting ? 166000 : 10000,
      estimated: compacting,
      compacting,
    },
  });
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  openTask(running, {
    listEvents: async () => ({ events: [snapshot(1, true)] }),
    async *streamEvents() {
      await ready;
      yield snapshot(2, false);
    },
  });
  await screen.findByText("Automatically compacting.");
  expect(screen.queryByText("Thinking")).toBeNull();
  const meter = screen.getByRole("button", { name: /Author context window, 90% used/ });
  expect(meter.closest("form")).toBe(
    screen.getByRole("textbox", { name: "Message the agents" }).closest("form"),
  );
  expect(within(screen.getByRole("banner")).queryByText(/^\d+(s|m)/)).toBeNull();
  meter.focus();
  expect((await screen.findByRole("tooltip")).textContent).toContain("≈ 180,000 / 200,000 tokens");
  resume();
  await screen.findByRole("button", { name: /Author context window, 12% used/ });
  expect(screen.queryByText("Automatically compacting.")).toBeNull();
  expect(screen.getByText("Thinking")).toBeDefined();
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip.textContent).toBe(
    "Author context window" + "12% used (88% left)" + "24,000 / 200,000 tokens",
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  await user.click(meter);
  expect(await screen.findByRole("tooltip")).toBeDefined();
});

it("keeps showing the last context usage after the agent finishes", async () => {
  const base = { taskId: answered.id, createdAt: answered.createdAt };
  openTask(answered, {
    listEvents: async () => ({
      events: [
        {
          ...base,
          type: "task.log",
          seq: 1,
          payload: {
            kind: "agent.context",
            role: "author",
            used: 24000,
            limit: 200000,
            instructions: 2000,
            messages: 4000,
            agent: 8000,
            tools: 10000,
            estimated: false,
            compacting: false,
          },
        },
        { ...base, type: "task.completed", seq: 2, payload: { turn: 1, summary: "Done." } },
      ],
    }),
  });
  expect(
    await screen.findByRole("button", { name: /Author context window, 12% used/ }),
  ).toBeDefined();
});

it("replays and streams one reply, then accepts a follow-up, without reading any changes", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => running);
  const taskChanges = vi.fn();
  const delta = (seq: number, text: string): EventDto => ({
    seq,
    taskId: running.id,
    type: "agent.message",
    payload: { text, role: "author", messageId: "answer-1" },
    createdAt: running.createdAt,
  });
  openTask(running, {
    sendMessage,
    taskChanges,
    listEvents: async () => ({ events: [delta(1, "Hello ")] }),
    async *streamEvents() {
      yield delta(1, "Hello ");
      yield delta(2, "there");
    },
  });
  await screen.findByText("Hello there");
  await user.type(screen.getByRole("textbox", { name: "Message the agents" }), "Why?{Enter}");
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage.mock.calls[0]?.[1].requestId).toBeTruthy();
  expect(sendMessage.mock.calls[0]?.[1].text).toBe("Why?");
  expect(taskChanges).not.toHaveBeenCalled();
});

const answered = taskDetail({ status: "completed" });
const promptSuggestion = "Show me a retry example";
const completion: EventDto = {
  taskId: answered.id,
  seq: 2,
  createdAt: answered.createdAt,
  type: "task.completed",
  payload: { turn: 1, messageId: "answer-1", summary: "Retry on timeouts.", promptSuggestion },
};

it("offers the final reply's suggestion immediately and only sends the edited draft on Enter", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn().mockResolvedValue({ ...running, turns: 2 });
  let finish!: () => void;
  const final = new Promise<void>((resolve) => (finish = resolve));
  openTask(running, {
    sendMessage,
    async *streamEvents() {
      yield {
        ...completion,
        seq: 1,
        type: "agent.message",
        payload: { role: "author", messageId: "answer-1", text: "Retry" },
      };
      await final;
      yield completion;
    },
  });
  await screen.findByText("Retry");
  const box = screen.getByRole("textbox", { name: "Message the agents" });
  await user.click(box);
  expect(box).toHaveProperty("placeholder", "Ctrl ↵ to queue");
  finish();
  await screen.findByText("Retry on timeouts.");
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  expect(box).toHaveProperty("value", "");
  await user.keyboard("{Enter}");
  expect(fireEvent.keyDown(box, { key: "Tab", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(box, { key: "Tab", ctrlKey: true })).toBe(true);
  expect(box).toHaveProperty("value", "");
  await user.tab();
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", promptSuggestion);
  expect(sendMessage).not.toHaveBeenCalled();
  await user.keyboard(" in Python{Enter}");
  await waitFor(() => expect(box).toHaveProperty("value", ""));
  expect(box).toHaveProperty("placeholder", "Ctrl ↵ to queue");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    running.id,
    expect.objectContaining({
      text: promptSuggestion + " in Python",
    }),
  );
});

it("keeps a replayed suggestion optional and leaves modified Tab and drafts alone", async () => {
  const user = userEvent.setup();
  const replay = { listEvents: async () => ({ events: [completion] }) };
  const page = openTask(answered, replay);
  const box = await screen.findByPlaceholderText(promptSuggestion);
  expect(screen.queryByRole("button", { name: "Insert suggestion" })).toBeNull();
  await user.click(box);
  await user.tab({ shift: true });
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "");
  await user.type(box, "My own question");
  await user.tab();
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "My own question");
  await user.clear(box);
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.keyboard("{Escape}");
  expect(box).toHaveProperty("placeholder", "Send a message…");
  await user.tab();
  expect(document.activeElement).not.toBe(box);
  expect(box).toHaveProperty("value", "");

  page.unmount();
  openTask(answered, replay);
  await screen.findByText("Retry on timeouts.");
  expect(screen.queryByPlaceholderText(promptSuggestion)).toBeNull();
});

it("restores the same suggestion after erasing typed or Tab-inserted text", async () => {
  const user = userEvent.setup();
  openTask(answered, { listEvents: async () => ({ events: [completion] }) });
  const box = await screen.findByPlaceholderText(promptSuggestion);
  await user.type(box, "x{Backspace}");
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.tab();
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", promptSuggestion);
  await user.keyboard(" in Python");
  await user.clear(box);
  expect(box).toHaveProperty("placeholder", promptSuggestion);
  await user.tab();
  expect(box).toHaveProperty("value", promptSuggestion);
});

it("does not offer an earlier turn's suggestion while the next reply is pending", async () => {
  openTask(
    { ...answered, status: "running", turns: 2 },
    {
      listEvents: async () => ({ events: [completion] }),
    },
  );
  await screen.findByText("Retry on timeouts.");
  expect(screen.getByRole("textbox", { name: "Message the agents" })).toHaveProperty(
    "placeholder",
    "Ctrl ↵ to queue",
  );
});

it("distinguishes a file with the same name as a plugin when using the keyboard", async () => {
  const user = userEvent.setup();
  openTask(
    { ...answered, tla: "DEV", repo: "app" },
    {
      plugins: async () => ({ plugins: [{ id: "jira", configured: true, connected: true }] }),
      repositoryFiles: async () => ({ paths: ["Jira"], truncated: false }),
    },
  );
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "Read @");
  const plugins = await screen.findByRole("group", { name: "Plugins" });
  within(plugins).getByRole("option", { name: /Jira Search/ });
  within(screen.getByRole("group", { name: "Files" })).getByText("Type to search files");
  await user.keyboard("jira");
  await screen.findByRole("option", { name: "Jira" });
  await screen.findByRole("option", { name: /Jira Search/ });
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.getByTitle("Jira").textContent).toBe("Jira");
  expect(screen.queryByRole("link", { name: "Jira" })).toBeNull();
});

it("offers pinned primary and context files for follow-ups without queueing a selection", async () => {
  const user = userEvent.setup();
  const repositoryFiles = vi.fn<AgentFactoryClient["repositoryFiles"]>().mockResolvedValue({
    paths: ["src/handler.ts"],
    truncated: false,
  });
  const sendMessage = vi.fn();
  openTask(
    {
      ...running,
      repo: "app",
      tla: "DEV",
      chat: {
        execute: true,
        edit: true,
        images: false,
        scopeVersion: 3,
        repositories: [
          { tla: "DEV", repo: "app", slug: "team/app" },
          { tla: "DEV", repo: "lib", slug: "team/lib" },
        ],
      },
    },
    { repositoryFiles, sendMessage },
  );
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "Read @hand");
  await user.click(await screen.findByRole("option", { name: /DEV\/lib/ }));
  expect(repositoryFiles).toHaveBeenCalledWith({ taskId: running.id, version: 3, source: 1 });
  expect(repositoryFiles).toHaveBeenCalledWith({ taskId: running.id, version: 3, source: 0 });
  await user.keyboard("then @hand");
  await screen.findByRole("option", { name: /DEV\/lib/ });
  await user.keyboard("{Enter}too");
  const editor = screen.getByRole("textbox", { name: "Message the agents" });
  expect(within(editor).getByTitle("DEV/lib/src/handler.ts").textContent).toBe("handler.ts");
  expect(within(editor).getByTitle("src/handler.ts").textContent).toBe("handler.ts");
  expect(editor.textContent).toBe("Read handler.ts then handler.ts too");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("navigates slash commands in the message box and archives without sending a message", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  const sendMessage = vi.fn();
  openTask(task, { setArchived, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  const list = screen.getByRole("listbox", { name: "Slash commands" });
  expect(box.getAttribute("aria-controls")).toBe(list.id);
  const options = within(list).getAllByRole("option");
  expect(within(list).queryByRole("option", { name: /^tasks / })).toBeNull();
  expect(within(list).getByRole("option", { name: "new New chat" })).toBeDefined();
  expect(list.textContent).not.toContain("/");
  const selected = () => within(list).getByRole("option", { selected: true });
  expect(within(list).queryByRole("option", { selected: true })).toBeNull();
  expect(box.getAttribute("aria-activedescendant")).toBeNull();
  expect(screen.getByRole("button", { name: "Run" })).toHaveProperty("disabled", true);
  await user.keyboard("{Enter}");
  expect(box).toHaveProperty("value", "/");
  await user.keyboard("{ArrowDown}");
  expect(selected()).toBe(options[0]);
  await user.keyboard("{ArrowUp}");
  expect(selected()).toBe(options.at(-1));
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(selected()).toBe(options[1]);
  expect(box.getAttribute("aria-activedescendant")).toBe(selected().id);
  expect(document.activeElement).toBe(box);
  await user.keyboard("arc");
  expect(within(list).getAllByRole("option")).toHaveLength(1);
  expect(selected().textContent).toBe("archive Archive this chat");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(setArchived).toHaveBeenCalledExactlyOnceWith(task.id, true));
  expect(sendMessage).not.toHaveBeenCalled();
});

it("copies a chat link by clicking a command, then opens Changes from the keyboard", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  openTask(task);
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  await user.click(screen.getByRole("option", { name: /^copy-link / }));
  expect(await navigator.clipboard.readText()).toBe(location.origin + location.pathname);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(box).toHaveProperty("value", "");
  expect(document.activeElement).toBe(box);
  await user.keyboard("/changes{Enter}");
  await screen.findByRole("tab", { name: "Changes" });
  expect(box).toHaveProperty("value", "");
});

it("finds commands by alternate names and skips unavailable side chats", async () => {
  const user = userEvent.setup();
  openTask(running);
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  for (const [query, name] of [
    ["diff", "changes"],
    ["url", "copy-link"],
    ["cancel", "stop"],
    ["home", "new"],
    ["s", "stop"],
  ]) {
    await user.clear(box);
    await user.type(box, "/" + query);
    expect(screen.getByRole("option", { selected: true }).textContent?.split(" ")[0]).toBe(name);
  }
  await user.clear(box);
  await user.type(box, "/hide");
  expect(screen.getByRole("option", { name: /^archive / }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.clear(box);
  await user.type(box, "/btw");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("runs the highlighted command from the footer and keeps the message box focused", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn();
  openTask(running, { sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(screen.getByRole("option", { selected: true }).textContent).toMatch(/^copy-link /);
  await user.click(screen.getByRole("button", { name: "Run" }));
  expect(await navigator.clipboard.readText()).toBe(location.origin + location.pathname);
  expect(document.activeElement).toBe(box);
  expect(box).toHaveProperty("value", "");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps unavailable commands out of the queue and lets a running task stop", async () => {
  const user = userEvent.setup();
  const cancel = vi.fn().mockResolvedValue(taskDetail());
  const setArchived = vi.fn();
  const sendMessage = vi.fn();
  openTask(running, { cancel, setArchived, sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/archive");
  expect(screen.getByRole("option", { name: /^archive / }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.keyboard("{Enter}{Control>}{Enter}{/Control}");
  expect(setArchived).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  await user.clear(box);
  await user.keyboard("/stop{Enter}");
  await screen.findByRole("button", { name: "Resume task" });
  expect(cancel).toHaveBeenCalledExactlyOnceWith(running.id);
  expect(sendMessage).not.toHaveBeenCalled();
});

it("leaves dismissed commands, paths and multiline input available as normal text", async () => {
  const user = userEvent.setup();
  const sendMessage = vi.fn().mockResolvedValue(running);
  openTask(running, { sendMessage });
  const box = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(box, "/stop{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(box).toHaveProperty("value", "/stop");
  await user.keyboard("{Shift>}{Enter}{/Shift}check /tasks");
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.clear(box);
  await user.keyboard("/changes/src{Control>}{Enter}{/Control}");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    running.id,
    expect.objectContaining({ text: "/changes/src", queue: true }),
  );
});

/** Opens a chat beside the chat list, to see where the page goes. */
function openTaskWithList(
  task: TaskDetailDto,
  client: Partial<AgentFactoryClient> = {},
  route = `/c/${task.id}`,
) {
  vi.stubGlobal("scrollTo", vi.fn());
  return renderPage(
    <Routes>
      <Route path="/c/:id" element={<TaskPage />} />
      <Route path="/" element={<BackPage name="All chats" />} />
      <Route path="/previous" element={<Link to={`/c/${task.id}`}>Open chat</Link>} />
    </Routes>,
    {
      path: "*",
      route,
      client: {
        getTask: async () => task,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
        ...client,
      },
    },
  );
}

function BackPage({ name }: { name: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      {name}
    </button>
  );
}

it("archives a stopped chat from its menu, copies its ID and leaves its page", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  openTaskWithList(task, { setArchived });
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Copy chat ID" }));
  expect(await navigator.clipboard.readText()).toBe(task.id);

  await user.click(screen.getByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await waitFor(() => expect(setArchived).toHaveBeenCalledWith(task.id, true));
  expect(await screen.findByText("All chats")).toBeDefined();
});

it("renames a chat over its conversation, by double click or from its menu", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ title: "Fix login", status: "completed" });
  const renameTask = vi.fn(async (_: string, title: string) => ({ ...task, title }));
  openTask(task, { renameTask });
  await user.dblClick(
    within(await screen.findByRole("heading", { level: 1 })).getByText("Fix login"),
  );
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Rename Fix login" }));
  await user.keyboard("Repair auth{Enter}");
  expect(renameTask).toHaveBeenLastCalledWith(task.id, "Repair auth");
  await screen.findByRole("heading", { level: 1, name: "Repair auth" });

  await user.click(screen.getByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const box = await screen.findByRole("textbox", { name: "Rename Repair auth" });
  // Past the moment the closing menu would hand the focus back.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(box);
  await user.keyboard("Nope{Escape}");
  await screen.findByRole("heading", { level: 1, name: "Repair auth" });

  renameTask.mockRejectedValueOnce(new Error("Down"));
  await user.dblClick(screen.getByText("Repair auth"));
  await user.keyboard("Other{Enter}");
  await screen.findByRole("heading", { level: 1, name: "Repair auth" });
  expect(renameTask).toHaveBeenCalledTimes(2);
});

it("keeps an archived chat out of the history, so Back skips it", async () => {
  const user = userEvent.setup();
  const task = taskDetail({ status: "completed" });
  const setArchived = vi.fn().mockResolvedValue({ ...task, archivedAt: task.createdAt });
  openTaskWithList(task, { setArchived }, "/previous");
  await user.click(screen.getByRole("link", { name: "Open chat" }));
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
  await user.click(await screen.findByRole("button", { name: "All chats" }));
  expect(await screen.findByRole("link", { name: "Open chat" })).toBeDefined();
});

it("leaves an archived chat for the list and keeps a working one out of the archive", async () => {
  const user = userEvent.setup();
  const archived = taskDetail({ status: "completed", archivedAt: "2026-12-20T10:00:00.000Z" });
  const view = openTaskWithList(archived);
  expect(await screen.findByText("All chats")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
  view.unmount();

  openTask(running);
  await user.click(await screen.findByRole("button", { name: "Chat options" }));
  const item = await screen.findByRole("menuitem", { name: "Archive" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
});

it("keeps an open panel in place while the task loads, so nothing shifts when it arrives", async () => {
  sessionStorage.setItem(`agent-factory.changes-panel:${running.id}`, "open");
  try {
    openTask(running, { getTask: () => new Promise<never>(() => undefined) });
    expect(screen.getByText("Loading task…")).toBeDefined();
    expect(screen.getByRole("region", { name: "Side panel" })).toBeDefined();
  } finally {
    sessionStorage.removeItem(`agent-factory.changes-panel:${running.id}`);
  }
});

/** The padding that makes room for the chat's details, on whatever holds the chat box. */
const detailsRoom = () =>
  screen
    .getByRole("textbox", { name: "Message the agents" })
    .closest('[class*="@container"][class*="transition-[--rail]"]')
    ?.classList.contains("[--rail:1]") ?? false;

it.each([
  { name: "makes room for open details", expected: true },
  { name: "stays centred while the details are hidden", hidden: true, expected: false },
  { name: "stays centred for a listed chat with no details", bare: true, expected: false },
  { name: "stays centred on a narrow screen", narrow: true, expected: false },
])("$name from the moment a chat starts loading", async ({ hidden, bare, narrow, expected }) => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: !narrow,
    addEventListener() {},
    removeEventListener() {},
  }));
  if (hidden) localStorage.setItem("agent-factory.chat-details", "hidden");
  const chat = taskDetail(bare ? {} : { tla: "DEV", repo: "api", repoSlug: "team/api" });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (bare)
    queryClient.setQueryData(["tasks", "all"], {
      pages: [{ tasks: [chat] }],
      pageParams: [undefined],
    });
  let arrive = (_: TaskDetailDto) => {};
  vi.stubGlobal("scrollTo", vi.fn());
  renderPage(
    <ComposerDock>
      <TaskPage />
    </ComposerDock>,
    {
      path: "/c/:id",
      route: `/c/${chat.id}`,
      queryClient,
      client: {
        getTask: () => new Promise((resolve) => (arrive = resolve)),
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  expect(screen.getByText("Loading task…")).toBeDefined();
  expect(detailsRoom()).toBe(expected);
  arrive(chat);
  await waitFor(() => expect(screen.queryByText("Loading task…")).toBeNull());
  expect(detailsRoom()).toBe(expected);
});

it("shows what a task from before chats did, only to read, with a way to a new chat", async () => {
  const user = userEvent.setup();
  openTask(oldTask({ id: "old", title: "Clear the search field with Escape" }), {
    listEvents: async () => ({ events: oldTaskEvents }),
    taskChanges: async () => ({ baseBranch: "main", baseSha: null, branch: null, files: [] }),
  });
  const activity = within(await screen.findByRole("list", { name: "Activity" }));
  await activity.findByText(/^Pressing Escape clears the search field/);
  await user.click(activity.getByRole("button", { name: "Worked for 2m 32s" }));
  await user.click(activity.getByRole("button", { name: "2 checks passed" }));
  expect(activity.getByRole("button", { name: /pnpm test/ })).toBeDefined();

  expect(screen.getByText("This task is read-only.")).toBeDefined();
  expect(screen.getByRole("link", { name: "Start a new chat" }).getAttribute("href")).toBe("/");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /stop|cancel|resume|send/i })).toBeNull();
});
