// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { Toaster } from "../src/components/ui/sonner";
import { agentShape } from "../src/lib/agents";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;

function chat(id: string, overrides: Partial<TaskDto> = {}): TaskDto {
  return taskDetail({
    id,
    title: id,
    status: "completed",
    repoSlug: "team/docs",
    createdAt: at(1),
    updatedAt: at(1),
    finishedAt: at(1),
    ...overrides,
  });
}

function workspace(tasks: TaskDto[], client: Partial<AgentFactoryClient> = {}, route = "/") {
  return renderPage(
    <>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<h1>New chat page</h1>} />
          <Route path="c/:id" element={<h1>Open chat page</h1>} />
        </Route>
      </Routes>
      <Toaster />
    </>,
    {
      path: "*",
      route,
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        listTasks: async () => ({ tasks }),
        catalog: async () => ({ tlas: [] }),
        gitlabStatus: async () => {
          throw new ApiError(404, "not_found", "Unavailable");
        },
        ...client,
      },
    },
  );
}

const chats = () => screen.findByRole("navigation", { name: "Chats" });
const sidebar = () => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;

it("lists recent chats newest first with what each needs, and marks the open one", async () => {
  const user = userEvent.setup();
  workspace([
    chat("Old docs fix"),
    chat("Export entries", { repoSlug: "team/ledger", status: "running", updatedAt: at(5) }),
    chat("Pick a format", {
      repoSlug: "team/ledger",
      status: "awaiting_input",
      updatedAt: at(4),
      finishedAt: null,
    }),
    chat("How does auth work?", { repoSlug: null, workflow: "conversation", updatedAt: at(3) }),
  ]);
  const list = within(await chats());
  // One list, whatever the repository: the chat last worked in comes first.
  await list.findByRole("link", { name: "Export entries, Working" });
  expect(
    list.getAllByRole("link").map((link) => link.getAttribute("aria-label") ?? link.title),
  ).toEqual(["Export entries", "Pick a format", "How does auth work?", "Old docs fix"]);
  // Every chat has options, but one still at work cannot be archived or marked.
  await user.click(list.getByRole("button", { name: "Options for Export entries" }));
  const disabled = (name: string) =>
    screen.getByRole("menuitem", { name }).getAttribute("aria-disabled");
  expect(disabled("Rename")).toBeNull();
  expect(disabled("Mark as unread")).toBe("true");
  expect(disabled("Archive")).toBe("true");
  await user.keyboard("a");
  expect(screen.getByRole("menu")).toBeTruthy();
  await user.keyboard("{Escape}");
  list.getByRole("link", { name: "Pick a format, Needs your answer" });
  // One chat needs the person, which the way to a new chat says too.
  const main = within(screen.getByRole("navigation", { name: "Main" }));
  const home = main.getByRole("link", { name: /^New chat/ });
  expect(home.getAttribute("aria-label")).toContain("1 needs you");
  expect(home.getAttribute("aria-current")).toBe("page");

  const row = list.getByRole("link", { name: "Old docs fix, Done" });
  expect(row.getAttribute("aria-current")).toBeNull();
  await user.click(row);
  await screen.findByRole("heading", { name: "Open chat page" });
  expect(row.getAttribute("href")).toBe("/c/Old docs fix");
  expect(row.getAttribute("aria-current")).toBe("page");
  expect(home.getAttribute("aria-current")).toBeNull();
  await user.click(home);
  await screen.findByRole("heading", { name: "New chat page" });
});

it("shows the most pressing dot on a header only while its chats are folded away", async () => {
  const user = userEvent.setup();
  const environment = {
    id: "launch",
    version: 1,
    name: "Launch",
    profile: "auto" as const,
    repositories: [{ tla: "APP", repo: "menu" }],
  };
  workspace([
    chat("Busy", { environment, projectId: environment.id, status: "running", finishedAt: null }),
    chat("Unread", {
      environment,
      projectId: environment.id,
      finishedAt: "2099-01-01T00:00:00.000Z",
    }),
    chat("Working elsewhere", { status: "running", finishedAt: null }),
    chat("Question", { status: "awaiting_input", finishedAt: null }),
  ]);
  const list = within(await chats());
  const folder = await list.findByRole("button", { name: "Launch" });
  const dot = (header: HTMLElement) => header.querySelector("[data-slot=chat-dot]")?.className;
  expect(dot(folder)).toBeUndefined();
  await user.click(folder);
  expect(list.getByRole("button", { name: "Launch, New result" })).toBe(folder);
  expect(dot(folder)).toContain("bg-blue-500");

  const section = list.getByRole("button", { name: "By project" });
  await user.click(section);
  expect(dot(section)).toContain("bg-blue-500");

  const other = list.getByRole("button", { name: "Other chats" });
  await user.click(other);
  expect(dot(other)).toContain("bg-yellow-500");
  await user.click(other);
  expect(dot(other)).toBeUndefined();
});

it("marks each chat with a dot: fading for work, then unread, question or failure", async () => {
  // Finished after this first visit, so its result is news.
  const finishedAt = "2099-01-01T00:00:00.000Z";
  workspace([
    chat("Busy", { status: "running", finishedAt: null }),
    chat("Queued", { status: "queued", finishedAt: null }),
    chat("Unread", { finishedAt }),
    chat("Question", { status: "awaiting_input", finishedAt: null }),
    chat("Broken", { status: "failed", finishedAt }),
    chat("Broken before", { status: "failed" }),
    chat("Read"),
  ]);
  const list = within(await chats());
  await list.findByRole("link", { name: "Busy, Working" });
  const dot = (title: string) =>
    list.getByTitle(title).querySelector("[data-slot=chat-dot]")?.className;
  for (const title of ["Busy", "Queued"])
    expect(dot(title)).toMatch(/bg-muted-foreground.*animate-breathe/);
  for (const [title, color] of [
    ["Unread", "bg-blue-500"],
    ["Question", "bg-yellow-500"],
    ["Broken", "bg-negative"],
    ["Broken before", "bg-negative"],
  ] as const) {
    expect(dot(title)).toContain(color);
    expect(dot(title)).not.toContain("animate-breathe");
  }
  expect(dot("Read")).toBeUndefined();
});

it("archives a chat from its row and leaves its page", async () => {
  const user = userEvent.setup();
  const tasks = [chat("Fix login", { updatedAt: at(3) }), chat("Old docs fix")];
  const archived = new Set<string>();
  const setArchived = vi.fn(async (id: string, archive: boolean) => {
    if (archive) archived.add(id);
    else archived.delete(id);
    return taskDetail({
      id,
      title: id,
      status: "completed",
      updatedAt: at(4),
      ...(archive && { archivedAt: at(4) }),
    });
  });
  workspace(
    tasks,
    {
      setArchived,
      listTasks: async () => ({ tasks: tasks.filter((task) => !archived.has(task.id)) }),
    },
    "/c/Fix login",
  );
  const list = within(await chats());
  await user.click(await list.findByRole("button", { name: "Options for Fix login" }));
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  expect(setArchived).toHaveBeenCalledWith("Fix login", true);
  // The open chat was the one archived: the person lands on a new chat.
  await screen.findByRole("heading", { name: "New chat page" });
  await waitFor(() => expect(list.queryByRole("link", { name: /^Fix login/ })).toBeNull());

  // Undo brings the chat and its page back, and says so in the toast already on screen.
  const undo = await screen.findByRole("button", { name: "Undo" });
  const shown = undo.closest("[data-sonner-toast]");
  await user.click(undo);
  expect((await screen.findByText("Chat restored")).closest("[data-sonner-toast]")).toBe(shown);
  expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(1);
  expect(setArchived).toHaveBeenLastCalledWith("Fix login", false);
  await screen.findByRole("heading", { name: "Open chat page" });
  await list.findByRole("link", { name: /^Fix login/ });
});

it("archives with a letter while the menu is open, and not otherwise", async () => {
  const user = userEvent.setup();
  const setArchived = vi.fn(async (id: string) => taskDetail({ id, archivedAt: at(4) }));
  workspace([chat("Fix login")], { setArchived });
  const options = await screen.findByRole("button", { name: "Options for Fix login" });
  options.focus();
  await user.keyboard("a");
  expect(setArchived).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  await user.keyboard("a");
  expect(setArchived).toHaveBeenCalledExactlyOnceWith("Fix login", true);
  expect(screen.queryByRole("menu")).toBeNull();
});

it("renames a chat in its row", async () => {
  const user = userEvent.setup();
  const row = chat("a", { title: "Fix login" });
  const renameTask = vi.fn(async (id: string, title: string) => taskDetail({ ...row, id, title }));
  workspace([row], { renameTask });
  const list = within(await chats());
  const start = async (name: string) => {
    await user.click(await list.findByRole("button", { name: `Options for ${name}` }));
    await user.keyboard("r");
    return list.getByRole<HTMLInputElement>("textbox", { name: `Rename ${name}` });
  };
  const box = await start("Fix login");
  // Past the moment the closing menu would hand the focus back.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.activeElement).toBe(box);
  expect(box.value.slice(box.selectionStart!, box.selectionEnd!)).toBe("Fix login");
  // The letters of the menu are only text here.
  await user.keyboard("  Repair  auth {Enter}");
  expect(renameTask).toHaveBeenCalledExactlyOnceWith("a", "Repair auth");
  await list.findByRole("link", { name: "Repair auth, Done" });
  expect(list.queryByRole("textbox")).toBeNull();

  // Escape, no change and nothing at all leave the title alone. Clicking away saves.
  await start("Repair auth");
  await user.keyboard("Nope{Escape}");
  await start("Repair auth");
  await user.keyboard("{Enter}");
  await user.clear(await start("Repair auth"));
  await user.keyboard("{Enter}");
  expect(renameTask).toHaveBeenCalledOnce();
  await start("Repair auth");
  await user.keyboard("Sign-in");
  await user.click(document.body);
  expect(renameTask).toHaveBeenLastCalledWith("a", "Sign-in");
  await list.findByRole("link", { name: "Sign-in, Done" });
});

it("puts the old title back when a rename fails", async () => {
  const user = userEvent.setup();
  let fail = (_: Error) => {};
  workspace([chat("Fix login")], {
    renameTask: () => new Promise((_, reject) => (fail = reject)),
  });
  const list = within(await chats());
  await user.click(await list.findByRole("button", { name: "Options for Fix login" }));
  await user.click(screen.getByRole("menuitem", { name: "Rename" }));
  await user.keyboard("Other{Enter}");
  await list.findByRole("link", { name: "Other, Done" });
  await waitFor(() => {
    fail(new ApiError(500, "internal", "Down"));
    expect(list.getByRole("link", { name: "Fix login, Done" })).toBeTruthy();
  });
});

it("marks an old chat unread and read again, even the open one", async () => {
  const user = userEvent.setup();
  workspace([chat("Fix login")], {}, "/c/Fix login");
  const list = within(await chats());
  const mark = async (item: string) => {
    await user.click(await list.findByRole("button", { name: "Options for Fix login" }));
    screen.getByRole("menuitem", { name: item });
    await user.keyboard("u");
  };
  await mark("Mark as unread");
  await list.findByRole("link", { name: "Fix login, New result" });
  await mark("Mark as read");
  await list.findByRole("link", { name: "Fix login, Done" });
  await mark("Mark as unread");
  await user.click(await list.findByRole("link", { name: "Fix login, New result" }));
  await list.findByRole("link", { name: "Fix login, Done" });
});

it("folds Other chats away and remembers it", async () => {
  const user = userEvent.setup();
  const view = workspace([chat("Old docs fix")]);
  const toggle = await screen.findByRole("button", { name: "Other chats" });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await user.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("link", { name: /^Old docs fix/ })).toBeNull();
  view.unmount();
  workspace([chat("Old docs fix")]);
  expect(
    (await screen.findByRole("button", { name: "Other chats" })).getAttribute("aria-expanded"),
  ).toBe("false");
});

it("says so when there are no chats, and nothing while they load or fail", async () => {
  const first = workspace([]);
  await screen.findByText("No chats");
  first.unmount();

  workspace([], {
    listTasks: async () => {
      throw new ApiError(500, "internal", "Down");
    },
  });
  await chats();
  await waitFor(() => expect(screen.queryByText("No chats")).toBeNull());
});

it("closes all the way and back, and stays that way after a reload", async () => {
  const user = userEvent.setup();
  const page = workspace([chat("Pick a format", { status: "awaiting_input", finishedAt: null })]);
  await within(await chats()).findByRole("link", { name: /Pick a format/ });
  const expand = () => document.querySelector<HTMLElement>("[title='Expand sidebar']");
  expect(expand()).toBeNull();
  await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  // No strip of icons is left: the sidebar slides to nothing, and one button brings it back.
  expect(sidebar().className).toContain("lg:w-0");
  expect(sidebar().className).toContain("lg:invisible");
  expect(document.querySelector("[data-slot=sidebar-rail]")).toBeNull();
  expect(expand()!.getAttribute("aria-label")).toBe("Expand sidebar, 1 need you");

  page.unmount();
  workspace([]);
  await user.click(await screen.findByRole("button", { name: "Expand sidebar" }));
  expect(expand()).toBeNull();
  expect(sidebar().className).not.toContain("lg:w-0");
});

it("opens as a drawer on a narrow window, and closes on Escape, its button, or a chat", async () => {
  const user = userEvent.setup();
  workspace([chat("Old docs fix")]);
  const open = screen.getByRole("button", { name: "Open sidebar" });
  expect(open.getAttribute("aria-expanded")).toBe("false");
  expect(sidebar().dataset.state).toBe("closed");

  await user.click(open);
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(sidebar().dataset.state).toBe("open");
  await user.keyboard("{Escape}");
  expect(sidebar().dataset.state).toBe("closed");

  await user.click(open);
  await user.click(screen.getByRole("button", { name: "Close sidebar" }));
  expect(sidebar().dataset.state).toBe("closed");

  await user.click(open);
  await user.click(await within(await chats()).findByRole("link", { name: /Old docs fix/ }));
  await screen.findByRole("heading", { name: "Open chat page" });
  expect(sidebar().dataset.state).toBe("closed");
  expect(screen.getByRole("link", { name: "Start a new chat" }).getAttribute("href")).toBe("/");
});

it("counts the chats that need the person on the button that opens the drawer", async () => {
  workspace([chat("Pick a format", { status: "awaiting_input", finishedAt: null })]);
  await screen.findByRole("button", { name: "Open sidebar, 1 need you" });
});

const PARENT = "11111111-1111-4111-8111-111111111111";
/** A sub-agent of the chat `PARENT`, as the list sends it beside its chats. */
const agent = (title: string, ordinal: number, overrides: Partial<TaskDto> = {}) =>
  chat(title, {
    workflow: "conversation",
    repoSlug: null,
    agent: { parentId: PARENT, name: title, ordinal },
    createdAt: at(10 + ordinal),
    ...overrides,
  });
const reading = (path: string) => [
  {
    seq: 1,
    taskId: "t",
    type: "agent.tool" as const,
    createdAt: at(11),
    payload: { tool: "read_file", phase: "started", summary: "Read " + path },
  },
];
/** The sidebar with a chat that started three sub-agents, and another chat. */
function family(route = "/", agents?: TaskDto[], parent: Partial<TaskDto> = {}) {
  const tasks = [
    chat("Sign-in", {
      id: PARENT,
      status: "running",
      finishedAt: null,
      updatedAt: at(9),
      ...parent,
    }),
    chat("Old docs fix"),
  ];
  const listed = agents ?? [
    // They arrive in no particular order.
    agent("Login tests", 2, { status: "queued", finishedAt: null }),
    agent("Session map", 0),
    agent("Token audit", 1, {
      status: "running",
      finishedAt: null,
      activity: reading("src/auth/tokens.ts"),
    }),
  ];
  return workspace(tasks, { listTasks: async () => ({ tasks, agents: listed }) }, route);
}
const shape = (link: HTMLElement) =>
  link.querySelector("[data-slot=agent-shape]")?.getAttribute("data-shape");

it("lists sub-agents under the chat that started them, each on one line with its shape", async () => {
  family();
  const list = within(await chats());
  await list.findByRole("link", { name: "Sign-in, Working" });
  // Its sub-agents follow it, oldest first, and are no chats of their own: each leads to the
  // chat that started it, which shows it alongside.
  expect(list.getAllByRole("link").map((link) => link.title)).toEqual([
    "Sign-in",
    "Session map",
    "Token audit",
    "Login tests",
    "Old docs fix",
  ]);
  const under = within(list.getByRole("list", { name: "Sub-agents of Sign-in" }));
  const rows = under.getAllByRole("link");
  expect(rows.map((link) => [link.getAttribute("href"), shape(link)])).toEqual([
    [`/c/${PARENT}?agent=Session%20map`, agentShape(PARENT, 0)],
    [`/c/${PARENT}?agent=Token%20audit`, agentShape(PARENT, 1)],
    [`/c/${PARENT}?agent=Login%20tests`, agentShape(PARENT, 2)],
  ]);
  // Only a screen reader is told its state. What it is doing is left to its chat.
  expect(under.queryByText("Reading tokens.ts")).toBeNull();
  under.getByRole("link", { name: "Session map, Done" });
  under.getByRole("link", { name: "Token audit, Working" });
  under.getByRole("link", { name: "Login tests, Waiting to start" });
  // Its shape fades while it works, and its result is news in its chat: no dot for either.
  for (const row of rows) expect(row.querySelector("[data-slot=chat-dot]")).toBeNull();
  expect(rows[1]!.querySelector("[class*=animate-ebb]")).not.toBeNull();
  expect(shape(list.getByRole("link", { name: "Sign-in, Working" }))).toBeUndefined();
  list.getByRole("button", { name: "Options for Token audit" });
});

it("offers no way to mark a sub-agent unread", async () => {
  const user = userEvent.setup();
  family();
  const list = within(await chats());
  await user.click(await list.findByRole("button", { name: "Options for Session map" }));
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "RenameR",
    "ArchiveA",
  ]);
});

it("folds a chat's sub-agents away under it, says what they need, and remembers it", async () => {
  const user = userEvent.setup();
  const agents = [
    agent("Session map", 0),
    agent("Token audit", 1, { status: "awaiting_input", finishedAt: null }),
  ];
  const view = family("/", agents, { status: "completed", finishedAt: at(1) });
  const list = within(await chats());
  const toggle = await list.findByRole("button", {
    name: "Sign-in: 1 of 2 sub-agents working",
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  // Open, each row speaks for itself.
  list.getByRole("link", { name: "Sign-in, Done" });
  list.getByRole("link", { name: "Token audit, Needs your answer" });

  await user.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(list.queryByRole("link", { name: /^(Session map|Token audit)/ })).toBeNull();
  const parent = list.getByRole("link", { name: "Sign-in, Needs your answer" });
  expect(parent.querySelector("[data-slot=chat-dot]")?.className).toContain("bg-yellow-500");

  view.unmount();
  family("/", agents, { status: "completed", finishedAt: at(1) });
  const again = within(await chats());
  expect(
    (await again.findByRole("button", { name: "Sign-in: 1 of 2 sub-agents working" })).getAttribute(
      "aria-expanded",
    ),
  ).toBe("false");
  await user.click(again.getByRole("button", { name: "Sign-in: 1 of 2 sub-agents working" }));
  again.getByRole("link", { name: "Sign-in, Done" });
  again.getByRole("link", { name: "Session map, Done" });
});

it("marks the open sub-agent, or its chat while it is folded away under it", async () => {
  const user = userEvent.setup();
  family("/c/Token audit");
  const list = within(await chats());
  const open = await list.findByRole("link", { name: "Token audit, Working" });
  expect(open.getAttribute("aria-current")).toBe("page");
  const parent = list.getByRole("link", { name: "Sign-in, Working" });
  expect(parent.getAttribute("aria-current")).toBeNull();

  await user.click(list.getByRole("button", { name: "Sign-in: 2 of 3 sub-agents working" }));
  expect(parent.getAttribute("aria-current")).toBe("true");
  expect(list.queryByRole("link", { name: /^Token audit/ })).toBeNull();
});

it("marks the sub-agent shown beside the open chat, along with that chat", async () => {
  family(`/c/${PARENT}?agent=Token%20audit`);
  const list = within(await chats());
  const shown = await list.findByRole("link", { name: "Token audit, Working" });
  expect(shown.getAttribute("aria-current")).toBe("true");
  expect(list.getByRole("link", { name: "Sign-in, Working" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(
    list.getByRole("link", { name: "Session map, Done" }).getAttribute("aria-current"),
  ).toBeNull();
});

it("keeps a sub-agent listed as a chat while the one that started it is not loaded", async () => {
  const tasks = [chat("Old docs fix")];
  const orphan = agent("Token audit", 1, { status: "running", finishedAt: null });
  workspace(tasks, { listTasks: async () => ({ tasks, agents: [orphan] }) });
  const list = within(await chats());
  const row = await list.findByRole("link", { name: "Token audit, Working" });
  expect(shape(row)).toBe(agentShape(PARENT, 1));
  expect(list.queryByRole("list", { name: /^Sub-agents of/ })).toBeNull();
  expect(list.getAllByRole("link").map((link) => link.title)).toEqual([
    "Token audit",
    "Old docs fix",
  ]);
});

it("lists every chat of a project once one past the limit holds the open sub-agent", async () => {
  const environment = {
    id: "launch",
    version: 1,
    name: "Launch",
    profile: "auto" as const,
    repositories: [{ tla: "APP", repo: "menu" }],
  };
  const tasks = [
    ...Array.from({ length: 7 }, (_, index) =>
      chat("Chat " + index, { environment, projectId: environment.id, updatedAt: at(20 - index) }),
    ),
    // The oldest, so it falls behind "Show more".
    chat("Sign-in", { id: PARENT, environment, projectId: environment.id, updatedAt: at(2) }),
  ];
  const agents = [agent("Token audit", 0, { environment, projectId: environment.id })];
  const first = workspace(tasks, { listTasks: async () => ({ tasks, agents }) });
  const closed = within(await chats());
  // Sub-agents are not counted among what is left to show.
  await closed.findByRole("button", { name: "Show 3 more" });
  expect(closed.queryByRole("link", { name: /^Token audit/ })).toBeNull();
  first.unmount();

  workspace(tasks, { listTasks: async () => ({ tasks, agents }) }, "/c/Token audit");
  const list = within(await chats());
  const open = await list.findByRole("link", { name: "Token audit, Done" });
  expect(open.getAttribute("aria-current")).toBe("page");
  expect(list.queryByRole("button", { name: /^Show \d+ more/ })).toBeNull();
});

it("stays quiet about sub-agents: no count, no toast, and no unread mark of their own", async () => {
  const tasks = [chat("Sign-in", { id: PARENT, status: "running", finishedAt: null })];
  const working = agent("Token audit", 0, { status: "running", finishedAt: null });
  const asking = agent("Login tests", 1, { status: "awaiting_input", finishedAt: null });
  let fail!: () => void;
  const failing = new Promise<void>((resolve) => (fail = resolve));
  workspace(tasks, {
    async *streamTaskUpdates() {
      yield { kind: "sync" };
      await failing;
      yield {
        kind: "upsert",
        task: {
          ...working,
          status: "failed",
          updatedAt: "2099-01-01T00:00:00.000Z",
          finishedAt: "2099-01-01T00:00:00.000Z",
          pendingInput: null,
        },
      };
    },
    listTasks: async () => ({ tasks, agents: [working, asking] }),
  });
  const list = within(await chats());
  await list.findByRole("link", { name: "Token audit, Working" });
  // One of them waits on an answer, which its chat will ask for if it needs to.
  screen.getByRole("button", { name: "Open sidebar" });
  expect(document.title).not.toMatch(/^\(\d+\)/);

  fail();
  // It failed after this visit began, and still is neither news nor a notice.
  const failed = await list.findByRole("link", { name: "Token audit, Failed" });
  expect(failed.querySelector("[data-slot=chat-dot]")?.className).toContain("bg-negative");
  expect(screen.queryByText("A task failed")).toBeNull();
  expect(screen.getByRole("link", { name: "New chat" })).toBeDefined();
  // It never became a chat of the list.
  expect(list.getAllByRole("link").map((link) => link.title)).toEqual([
    "Sign-in",
    "Token audit",
    "Login tests",
  ]);
});
