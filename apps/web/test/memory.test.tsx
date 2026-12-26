// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { EventDto, MemoriesDto, MemoryDto } from "@af/core/api-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { toast, Toaster } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { threadEntries } from "../src/lib/thread";
import { buildTimeline } from "../src/lib/timeline";
import { SettingsPage } from "../src/pages/settings";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const TASK = "00000000-0000-4000-8000-000000000000";
const at = "2026-12-24T12:00:00.000Z";
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const memory = (n: number, text: string, more?: Partial<MemoryDto>): MemoryDto => ({
  id: id(n),
  text,
  createdAt: at,
  updatedAt: at,
  ...more,
});

afterEach(() => {
  act(() => void toast.dismiss());
  vi.unstubAllGlobals();
});

/** A service that holds the memories, as far as the page can tell. */
function service(memories: MemoryDto[], enabled = true) {
  let state: MemoriesDto = { enabled, memories };
  let next = 5;
  return {
    memories: vi.fn(async () => state),
    changeMemories: vi.fn<AgentFactoryClient["changeMemories"]>(
      async ({ remember = [], forget = [] }) => {
        let list = state.memories.filter((entry) => !forget.includes(entry.id));
        for (const { text, replaces = [] } of remember)
          list = replaces.length
            ? list.map((entry) => (entry.id === replaces[0] ? { ...entry, text } : entry))
            : [...list, memory(next++, text)];
        return (state = { ...state, memories: list });
      },
    ),
    setMemoryEnabled: vi.fn(async (on: boolean) => (state = { ...state, enabled: on })),
    clearMemories: vi.fn(async () => (state = { ...state, memories: [] })),
    askMemory: vi.fn<AgentFactoryClient["askMemory"]>(async () => {
      state = { ...state, memories: [...state.memories, memory(next++, "Likes tables")] };
      return { ...state, reply: "I’ll use tables.", update: { saved: [id(5)], forgotten: 0 } };
    }),
  };
}

function openSettings(client: Partial<AgentFactoryClient>) {
  renderPage(
    <>
      <Routes>
        <Route path="settings/memory" element={<SettingsPage />} />
        <Route path="c/:id" element={<p>The chat</p>} />
      </Routes>
      <Toaster />
    </>,
    { path: "*", route: "/settings/memory", client },
  );
  return userEvent.setup();
}
const rows = async () =>
  within(await screen.findByRole("list", { name: "Memories" }))
    .getAllByRole("listitem")
    .map((row) => row.querySelector("p")!.textContent);

it("adds, edits, deletes and restores memories by hand, newest first", async () => {
  const api = service([memory(1, "Uses npm", { taskId: TASK }), memory(2, "Likes tea")]);
  const user = openSettings(api);
  expect(await rows()).toEqual(["Likes tea", "Uses npm"]);
  screen.getByText("2 of 100");
  expect(screen.getByRole("link", { name: "From a chat" }).getAttribute("href")).toBe("/c/" + TASK);

  await user.click(screen.getByRole("button", { name: "Edit memory: Uses npm" }));
  const field = screen.getByRole("textbox", { name: "Edit memory" });
  await user.clear(field);
  await user.type(field, "Uses pnpm{Enter}");
  await screen.findByText("Uses pnpm");
  expect(api.changeMemories).toHaveBeenLastCalledWith({
    remember: [{ text: "Uses pnpm", replaces: [id(1)] }],
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Edit memory: Uses pnpm" }),
    ),
  );

  await user.click(screen.getByRole("button", { name: "Add" }));
  await user.type(screen.getByRole("textbox", { name: "New memory" }), "Works on Zephyr");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("3 of 100");
  expect(await rows()).toEqual(["Works on Zephyr", "Likes tea", "Uses pnpm"]);

  // Nothing typed, or typed and given up, changes nothing.
  await user.click(screen.getByRole("button", { name: "Edit memory: Likes tea" }));
  await user.keyboard(" a lot{Escape}");
  screen.getByText("Likes tea");
  expect(api.changeMemories).toHaveBeenCalledTimes(2);

  await user.click(screen.getByRole("button", { name: "Delete memory: Likes tea" }));
  await screen.findByText("2 of 100");
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await screen.findByText("3 of 100");
  screen.getByText("Likes tea");
});

it("says why a memory was not saved and keeps what was typed", async () => {
  const user = openSettings({
    ...service([]),
    changeMemories: async () => {
      throw new Error("This looks like a credential.");
    },
  });
  await screen.findByText(/Nothing saved yet/);
  await user.click(screen.getByRole("button", { name: "Add" }));
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "New memory" });
  await user.type(field, "password{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain("looks like a credential");
  expect(field.value).toBe("password");
});

it("tells the agent what to change, with what was said before", async () => {
  const api = service([]);
  const user = openSettings(api);
  const box = await screen.findByRole("textbox", { name: "Tell the agent what to remember" });
  await user.type(box, "Use tables for comparisons{Enter}");
  await screen.findByText("I’ll use tables.");
  expect(await rows()).toEqual(["Likes tables"]);
  expect((box as HTMLTextAreaElement).value).toBe("");
  api.askMemory.mockRejectedValueOnce(new Error("Could not update memory. Try again."));
  await user.type(box, "Forget that{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain("Could not update memory");
  expect(api.askMemory).toHaveBeenLastCalledWith({
    message: "Forget that",
    turns: [{ message: "Use tables for comparisons", reply: "I’ll use tables." }],
  });
  // It is still there to send again.
  expect((box as HTMLTextAreaElement).value).toBe("Forget that");
});

it("turns memory off and deletes everything only once confirmed", async () => {
  const api = service([memory(1, "Uses npm")]);
  const user = openSettings(api);
  const toggle = await screen.findByRole("switch", { name: "Use memory in chats" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  expect(api.setMemoryEnabled).toHaveBeenCalledWith(false);
  screen.getByText("Uses npm");

  await user.click(screen.getByRole("button", { name: "Delete all memories" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.clearMemories).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Delete all memories" }));
  await user.click(screen.getByRole("button", { name: "Delete all" }));
  await screen.findByText(/Nothing saved yet/);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers another try when the memories cannot be read", async () => {
  const api = service([memory(1, "Uses npm")]);
  api.memories.mockRejectedValueOnce(new Error("Service unavailable"));
  const user = openSettings(api);
  expect((await screen.findByRole("alert")).textContent).toBe("Service unavailable");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Uses npm");
});

let seq = 0;
const event = (type: EventDto["type"], payload: Record<string, unknown>): EventDto => ({
  seq: ++seq,
  taskId: TASK,
  type,
  payload,
  createdAt: at,
});
const start = (call: string, tool = "update_memory", messageId = "m") =>
  event("agent.tool", { tool, toolCallId: call, messageId, phase: "started", summary: "Go" });
const finish = (call: string, result: object, tool = "update_memory") =>
  event("agent.tool", {
    tool,
    toolCallId: call,
    messageId: "m",
    phase: "finished",
    durationMs: 9,
    isError: false,
    ...result,
  });
const saved = (call: string, ...ids: number[]) => [
  start(call),
  finish(call, { memory: { saved: ids.map(id), forgotten: 0 } }),
];
const completed = () =>
  event("task.completed", {
    messageId: "m",
    turn: 1,
    summary: "Use pnpm install.",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 },
    timing: { totalMs: 4000, firstTokenMs: null, firstReadMs: null, firstAnswerMs: null },
  });
const asked = () => event("user.message", { text: "I always use pnpm" });
const kinds = (events: EventDto[], live: boolean) =>
  threadEntries(buildTimeline(events), live).entries.map(({ kind }) => kind);

it("keeps one notice per reply in view, between its work and its answer", () => {
  const read = [start("r", "read_file"), finish("r", {}, "read_file")];
  const events = [asked(), ...saved("a", 1), ...read, start("b")];
  const working = threadEntries(buildTimeline(events), true);
  expect(working.entries.filter(({ kind }) => kind === "memory")).toHaveLength(1);

  const done = [
    ...events,
    finish("b", { memory: { saved: [id(1), id(2)], forgotten: 1 } }),
    completed(),
  ];
  const { entries } = threadEntries(buildTimeline(done), false);
  expect(entries.map(({ kind }) => kind)).toEqual(["user", "chatWork", "memory", "message"]);
  expect(entries[2]).toMatchObject({ update: { saved: [id(1), id(2)], forgotten: 1 } });
});

it("says nothing of a change that failed or was cut short", () => {
  const failed = [asked(), start("a"), finish("a", { isError: true, error: "Not saved" })];
  expect(kinds(failed, true)).not.toContain("memory");
  const cancelled = [asked(), start("a"), event("task.cancelled", {})];
  expect(kinds([...cancelled, asked()], true)).not.toContain("memory");
  expect(kinds(cancelled, false)).not.toContain("memory");
});

function openChat(events: EventDto[], api: Partial<AgentFactoryClient>) {
  vi.stubGlobal("scrollTo", vi.fn());
  let push = (_: EventDto) => {};
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + TASK,
    client: {
      getTask: async () =>
        taskDetail({
          id: TASK,
          workflow: "conversation",
          status: "running",
        }),
      listTasks: async () => ({ tasks: [] }),
      listEvents: async (_id, { after = 0 } = {}) => ({
        events: events.filter((entry) => entry.seq > after),
        nextAfter: events.at(-1)!.seq,
      }),
      streamEvents: async function* () {
        while (true) yield await new Promise<EventDto>((resolve) => (push = resolve));
      },
      ...api,
    },
  });
  return { user: userEvent.setup(), push: (entry: EventDto) => act(async () => push(entry)) };
}

it("shows that memory is being updated, then what was saved", async () => {
  const api = service([memory(1, "Prefers pnpm")]);
  const { user, push } = openChat([asked(), start("a")], api);
  expect((await screen.findByText("Updating memory")).getAttribute("role")).toBe("status");
  expect(screen.queryByText("Thinking")).toBeNull();
  await push(finish("a", { memory: { saved: [id(1), id(2)], forgotten: 1 } }));
  // The texts are read only once someone looks.
  await user.click(await screen.findByRole("button", { name: "Memory updated" }));
  await screen.findByText("Prefers pnpm");
  expect(api.memories).toHaveBeenCalledOnce();
  screen.getByText("1 memory from this reply is no longer saved.");
  screen.getByText("Forgot 1 memory.");
  expect(screen.getByRole("link", { name: "Manage memories" }).getAttribute("href")).toBe(
    "/settings/memory",
  );
});
