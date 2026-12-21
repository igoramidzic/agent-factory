// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { readSeenResults } from "../src/lib/seen-results";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const finishedAt = "2099-01-02T00:00:00.000Z";

it.each(["in a tab behind another", "in a window without the focus"])(
  "keeps a result unread while its chat is only open %s, until someone looks",
  async (where) => {
    let visibility: DocumentVisibilityState = "visible";
    let focused = true;
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    const running = taskDetail({
      id: "chat",
      title: "Greeting",
      workflow: "conversation",
      status: "running",
      finishedAt: null,
      updatedAt: "2099-01-01T00:00:00.000Z",
    });
    const done = { ...running, status: "completed" as const, finishedAt, updatedAt: finishedAt };
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    renderPage(
      <Routes>
        <Route element={<AppShell />}>
          <Route path="c/:id" element={<TaskPage />} />
        </Route>
      </Routes>,
      {
        path: "*",
        route: "/c/chat",
        client: {
          async *streamTaskUpdates() {
            yield { kind: "sync" };
            await finished;
            yield { kind: "upsert", task: done };
          },
          listTasks: async () => ({ tasks: [running] }),
          getTask: async () => running,
          listEvents: async () => ({ events: [] }),
          async *streamEvents() {
            yield* [];
          },
          catalog: async () => ({ tlas: [] }),
        },
      },
    );
    const chats = within(await screen.findByRole("navigation", { name: "Chats" }));
    await chats.findByRole("link", { name: "Greeting, Working" });
    if (where.startsWith("in a tab")) visibility = "hidden";
    focused = false;
    finish();
    await waitFor(() =>
      expect(chats.queryByRole("link", { name: "Greeting, Working" })).toBeNull(),
    );
    // Every tab shares this record, so marking it here would clear the dot everywhere.
    expect(readSeenResults("me").seen).toEqual({});

    visibility = "visible";
    focused = true;
    fireEvent.focus(window);
    expect(readSeenResults("me").seen).toEqual({ chat: finishedAt });
  },
);
