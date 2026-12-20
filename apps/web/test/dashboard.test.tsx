// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskUpdate } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { toast } from "sonner";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { readNotifyPref } from "../src/lib/notify";
import { TasksPage } from "../src/pages/tasks";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function dashboard(client: Partial<AgentFactoryClient>, route = "/tasks", seesAllTasks = false) {
  return renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<TasksPage />} />
        <Route path="tasks/:id" element={<h1>Selected task</h1>} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
      session: { suggestionsAvailable: false, seesAllTasks },
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({ tlas: [] }),
        gitlabStatus: async () => {
          throw new ApiError(404, "not_found", "Unavailable");
        },
        ...client,
      },
    },
  );
}

it("opens new chat with the setup card already in place on a cold load", async () => {
  const catalog = deferred<Awaited<ReturnType<AgentFactoryClient["catalog"]>>>();
  dashboard({ catalog: () => catalog.promise, chatProjects: async () => ({ projects: [] }) });
  expect(screen.queryByRole("form", { name: "Start a task" })).toBeNull();
  catalog.resolve({ tlas: [], conversationsAvailable: true, chatWorkspace: true });
  const setup = await screen.findByRole("group", { name: "Chat setup" });
  expect(setup.closest("[inert]")).toBeNull();
});

it.each([
  ["awaiting_input", "warning"],
  ["completed", "success"],
  ["failed", "error"],
] as const)(
  "only toasts about other tasks when the open task becomes %s",
  async (status, method) => {
    const user = userEvent.setup();
    const show = vi.spyOn(toast, method);
    const current = taskDetail({ status: "running", title: "Current task" });
    const other = { ...current, id: "other", title: "Other task" };
    const update = deferred<void>();
    dashboard({
      listTasks: async () => ({ tasks: [current, other] }),
      async *streamTaskUpdates() {
        yield { kind: "sync" };
        await update.promise;
        yield { kind: "upsert", task: { ...current, status } };
        yield { kind: "upsert", task: { ...other, status } };
      },
    });
    await user.click(await screen.findByRole("link", { name: current.title }));
    await screen.findByText("Selected task");
    update.resolve();
    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ description: other.title }),
      ),
    );
    expect(show).toHaveBeenCalledOnce();
    if (status === "awaiting_input") expect(document.title).toContain("(2)");
  },
);

it("waits for sync, applies a live request for input and reconciles deleted tasks after reconnect", async () => {
  const warning = vi.spyOn(toast, "warning");
  const task = taskDetail({ status: "running", finishedAt: null });
  const listTasks = vi
    .fn<AgentFactoryClient["listTasks"]>()
    .mockResolvedValueOnce({ tasks: [task] })
    .mockResolvedValue({ tasks: [] });
  const ready = deferred<void>();
  const update = deferred<TaskUpdate>();
  const reconnect = deferred<void>();
  const closed = vi.fn();
  const page = dashboard({
    listTasks,
    async *streamTaskUpdates(signal) {
      signal?.addEventListener("abort", closed);
      await ready.promise;
      yield { kind: "sync" };
      yield await update.promise;
      await reconnect.promise;
      yield { kind: "sync" };
    },
  });
  expect(listTasks).not.toHaveBeenCalled();
  ready.resolve();
  await screen.findByRole("link", { name: task.title });
  expect(document.title).not.toContain("(1)");
  update.resolve({ kind: "upsert", task: { ...task, status: "awaiting_input" } });
  await screen.findByRole("heading", { name: /Needs your answer/ });
  expect(document.title).toContain("(1)");
  expect(warning).toHaveBeenCalledOnce();
  expect(listTasks).toHaveBeenCalledOnce();
  reconnect.resolve();
  await screen.findByText(/No tasks yet/);
  expect(document.title).not.toContain("(1)");
  expect(listTasks).toHaveBeenCalledTimes(2);
  page.unmount();
  expect(closed).toHaveBeenCalledOnce();
});

it("keeps a result new until it is marked as seen, and moves a task that asks a question", async () => {
  const user = userEvent.setup();
  const animate = vi.fn(() => ({}) as Animation);
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  try {
    const fresh = taskDetail({
      id: "fresh",
      title: "Fresh result",
      status: "completed",
      finishedAt: "2999-01-01T00:00:00.000Z",
    });
    const going = taskDetail({ id: "going", title: "Going", status: "running", finishedAt: null });
    const update = deferred<TaskUpdate>();
    dashboard({
      listTasks: async () => ({ tasks: [fresh, going] }),
      async *streamTaskUpdates() {
        yield { kind: "sync" };
        yield await update.promise;
      },
    });
    const results = await screen.findByRole("region", { name: /New results/ });
    expect(within(results).getByRole("link", { name: "Fresh result" })).toBeTruthy();
    expect(animate).not.toHaveBeenCalled();

    update.resolve({ kind: "upsert", task: { ...going, status: "awaiting_input" } });
    const answer = await screen.findByRole("region", { name: /Needs your answer/ });
    expect(within(answer).getByRole("link", { name: "Going" })).toBeTruthy();
    // The row lights up where it lands.
    await waitFor(() => expect(animate).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: "Mark all as seen" }));
    expect(screen.queryByRole("region", { name: /New results/ })).toBeNull();
    const earlier = screen.getByRole("region", { name: "Earlier" });
    expect(within(earlier).getByRole("link", { name: "Fresh result" })).toBeTruthy();
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

it("searches past a full page with no matches and uses the last task as the cursor", async () => {
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly visible: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.visible([{ isIntersecting: true }]);
      }
      disconnect = disconnect;
    },
  );
  const tasks = Array.from({ length: 50 }, (_, i) =>
    taskDetail({ id: String(i), createdAt: new Date((50 - i) * 1000).toISOString() }),
  );
  const url = "https://gitlab.example/team/repo/-/merge_requests/new";
  const older = taskDetail({
    title: "Historical export",
    result: {
      kind: "branch",
      branch: "feature/export",
      commit: "abc",
      url,
    },
  });
  const listTasks = vi
    .fn<AgentFactoryClient["listTasks"]>()
    .mockResolvedValueOnce({ tasks })
    .mockResolvedValue({ tasks: [older] });
  dashboard({ listTasks }, "/tasks?q=historical");
  await screen.findByRole("link", { name: older.title });
  expect(screen.getByRole("link", { name: "feature/export" }).getAttribute("href")).toBe(url);
  expect(listTasks).toHaveBeenLastCalledWith({
    scope: "mine",
    limit: 50,
    includeActivity: true,
    before: tasks.at(-1)!.createdAt,
  });
  expect(disconnect).toHaveBeenCalled();
});

it("requests browser notification permission only when enabled and delivers a background update once", async () => {
  const user = userEvent.setup();
  const sent = vi.fn();
  const permission = vi.fn().mockResolvedValue("granted");
  class Notification {
    static permission = "default";
    static requestPermission = permission;
    constructor(title: string, options: NotificationOptions) {
      sent(title, options);
    }
  }
  vi.stubGlobal("Notification", Notification);
  const task = taskDetail({ status: "running", finishedAt: null });
  const update = deferred<TaskUpdate>();
  dashboard({
    listTasks: async () => ({ tasks: [task] }),
    async *streamTaskUpdates() {
      yield { kind: "sync" };
      const event = await update.promise;
      yield event;
      yield event;
    },
  });
  await screen.findByRole("link", { name: task.title });
  const menu = async () => {
    await user.click(screen.getByRole("button", { name: "Account" }));
    const item = screen.getByRole("menuitem", { name: /Notifications/ });
    item.focus();
    await user.keyboard("{ArrowRight}");
  };
  await menu();
  expect(permission).not.toHaveBeenCalled();
  (await screen.findByRole("menuitem", { name: "Turn on" })).focus();
  await user.keyboard("{Enter}");
  expect(permission).toHaveBeenCalledOnce();
  await waitFor(() => expect(readNotifyPref()).toBe(true));
  Notification.permission = "granted";
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  update.resolve({ kind: "upsert", task: { ...task, status: "completed" } });
  await waitFor(() =>
    expect(sent).toHaveBeenCalledExactlyOnceWith("A task is done", {
      body: task.title,
      tag: "agent-factory.task.task-id",
    }),
  );
  focus.mockRestore();
  await menu();
  (await screen.findByRole("menuitem", { name: "Turn off" })).focus();
  await user.keyboard("{Enter}");
  expect(readNotifyPref()).toBe(false);
});

it("switches between personal and team work from the header", async () => {
  const user = userEvent.setup();
  dashboard(
    {
      listTasks: async (options) => ({
        tasks:
          options?.scope === "others"
            ? [taskDetail({ title: "Team project", mine: false, status: "running" })]
            : [],
      }),
    },
    "/tasks",
    true,
  );
  const nav = within(screen.getByRole("navigation", { name: "Main" }));
  const team = await nav.findByRole("link", { name: /Team tasks.*1 working/ });
  await user.click(team);
  expect(team.getAttribute("aria-current")).toBe("page");
  await screen.findByText("Team project");
  await user.click(nav.getByRole("link", { name: "New chat" }));
  await screen.findByText(/No tasks yet/);
  expect(screen.queryByText("Team project")).toBeNull();
});
