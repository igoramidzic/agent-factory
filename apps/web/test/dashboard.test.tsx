// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskUpdate } from "@af/core/api-contract";
import { screen, waitFor } from "@testing-library/react";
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

function dashboard(client: Partial<AgentFactoryClient>, route = "/") {
  return renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<TasksPage />} />
        <Route path="c/:id" element={<h1>Selected task</h1>} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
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
  dashboard({ catalog: () => catalog.promise });
  expect(screen.queryByRole("form", { name: "Start a task" })).toBeNull();
  catalog.resolve({
    tlas: [],
    conversationsAvailable: true,
    chatWorkspace: true,
    workspaceEnvironments: true,
    projects: true,
  });
  const setup = await screen.findByRole("group", { name: "Chat setup" });
  expect(setup.closest("[inert]")).toBeNull();
});

it("offers what's new on the new chat page only", async () => {
  const { unmount } = dashboard({});
  screen.getByRole("button", { name: "What’s new" });
  unmount();
  dashboard({}, "/c/123");
  await screen.findByRole("heading", { name: "Selected task" });
  expect(screen.queryByRole("button", { name: "What’s new" })).toBeNull();
});

it.each([
  ["awaiting_input", "warning"],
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
    await user.click(await screen.findByRole("link", { name: /Current task/ }));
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

it("does not toast about a task that is done", async () => {
  const show = vi.spyOn(toast, "success");
  const task = taskDetail({ status: "running", title: "Quiet task", finishedAt: null });
  const update = deferred<void>();
  dashboard({
    listTasks: async () => ({ tasks: [task] }),
    async *streamTaskUpdates() {
      yield { kind: "sync" };
      await update.promise;
      const finishedAt = "2099-01-01T00:00:00.000Z";
      yield { kind: "upsert", task: { ...task, status: "completed", finishedAt } };
    },
  });
  await screen.findByRole("link", { name: "Quiet task, Working" });
  update.resolve();
  await screen.findByRole("link", { name: "Quiet task, New result" });
  expect(show).not.toHaveBeenCalled();
});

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
  await screen.findByRole("link", { name: /Update docs/ });
  expect(document.title).not.toContain("(1)");
  update.resolve({ kind: "upsert", task: { ...task, status: "awaiting_input" } });
  await waitFor(() => expect(warning).toHaveBeenCalledOnce());
  expect(document.title).toContain("(1)");
  expect(warning).toHaveBeenCalledOnce();
  expect(listTasks).toHaveBeenCalledOnce();
  reconnect.resolve();
  await waitFor(() => expect(screen.queryByRole("link", { name: /Update docs/ })).toBeNull());
  expect(document.title).not.toContain("(1)");
  expect(listTasks).toHaveBeenCalledTimes(2);
  page.unmount();
  expect(closed).toHaveBeenCalledOnce();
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
  await screen.findByRole("link", { name: /Update docs/ });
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

it("requests only the signed-in user's tasks even from an old team link", async () => {
  const foreign = taskDetail({ title: "Team project", mine: false, status: "running" });
  const listTasks = vi.fn<AgentFactoryClient["listTasks"]>().mockResolvedValue({
    tasks: [foreign],
    olderActive: [{ ...foreign, id: "older", title: "Older project" }],
  });
  dashboard({ listTasks }, "/?tasks=team");
  await waitFor(() => expect(listTasks).toHaveBeenCalledOnce());
  expect(listTasks).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ scope: "mine" }));
  expect(screen.queryByRole("link", { name: /Team tasks/ })).toBeNull();
  expect(screen.queryByText(/Team project|Older project/)).toBeNull();
});
