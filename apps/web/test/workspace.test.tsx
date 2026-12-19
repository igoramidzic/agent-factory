// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { TaskDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it } from "vitest";
import { AppShell } from "../src/components/app-shell";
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

function workspace(tasks: TaskDto[], client: Partial<AgentFactoryClient> = {}, route = "/tasks") {
  return renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<h1>New chat page</h1>} />
        <Route path="tasks/:id" element={<h1>Open chat page</h1>} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
      session: { suggestionsAvailable: false },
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

it("lists chats by repository with what each needs, and marks the open one", async () => {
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
  // The repository last worked in comes first, and the newest chat first inside it.
  await list.findByRole("link", { name: "Export entries, Working" });
  expect(
    list.getAllByRole("link").map((link) => link.getAttribute("aria-label") ?? link.title),
  ).toEqual(["Export entries", "Pick a format", "How does auth work?", "Old docs fix"]);
  expect(list.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "team/ledger",
    "No repository",
    "team/docs",
  ]);
  list.getByRole("link", { name: "Pick a format, Needs your answer" });
  // One chat needs the person: the list and the way to a new chat both say so.
  expect(within(await chats()).getByRole("heading").textContent).toMatch(/Chats.*1/);
  const main = within(screen.getByRole("navigation", { name: "Main" }));
  const home = main.getByRole("link", { name: /^New chat/ });
  expect(home.getAttribute("aria-label")).toContain("1 needs you");
  expect(home.getAttribute("aria-current")).toBe("page");

  const row = list.getByRole("link", { name: "Old docs fix, Done" });
  expect(row.getAttribute("aria-current")).toBeNull();
  await user.click(row);
  await screen.findByRole("heading", { name: "Open chat page" });
  expect(row.getAttribute("href")).toBe("/tasks/Old docs fix");
  expect(row.getAttribute("aria-current")).toBe("page");
  expect(home.getAttribute("aria-current")).toBeNull();
  await user.click(home);
  await screen.findByRole("heading", { name: "New chat page" });
});

it("says so when there are no chats yet, and nothing while they load or fail", async () => {
  const first = workspace([]);
  await screen.findByText(/No chats yet/);
  first.unmount();

  workspace([], {
    listTasks: async () => {
      throw new ApiError(500, "internal", "Down");
    },
  });
  await chats();
  await waitFor(() => expect(screen.queryByText(/No chats yet/)).toBeNull());
});

it("folds a repository away, still saying what in it needs an answer, and remembers that", async () => {
  const user = userEvent.setup();
  const tasks = [
    chat("Pick a format", { status: "awaiting_input", finishedAt: null }),
    chat("Other work", { repoSlug: "team/ledger" }),
  ];
  const page = workspace(tasks);
  const list = within(await chats());
  const docs = await list.findByRole("button", { name: /docs/ });
  expect(docs.getAttribute("aria-expanded")).toBe("true");
  await user.click(docs);
  expect(docs.getAttribute("aria-expanded")).toBe("false");
  expect(list.queryByRole("link", { name: /Pick a format/ })).toBeNull();
  expect(docs.textContent).toMatch(/docs.*1/);
  list.getByRole("link", { name: /Other work/ });

  page.unmount();
  workspace(tasks);
  const again = within(await chats());
  expect((await again.findByRole("button", { name: /docs/ })).getAttribute("aria-expanded")).toBe(
    "false",
  );
  await user.click(again.getByRole("button", { name: /docs/ }));
  await again.findByRole("link", { name: /Pick a format/ });
});

it("keeps a long repository short until the rest of its chats are asked for", async () => {
  const user = userEvent.setup();
  const many = Array.from({ length: 9 }, (_, n) => chat(`Chat ${n}`, { updatedAt: at(20 - n) }));
  const page = workspace(many);
  const list = within(await chats());
  await list.findByRole("link", { name: /Chat 0/ });
  expect(list.getAllByRole("link")).toHaveLength(6);
  await user.click(list.getByRole("button", { name: "Show 3 more" }));
  expect(list.getAllByRole("link")).toHaveLength(9);
  expect(list.queryByRole("button", { name: /Show/ })).toBeNull();
  page.unmount();

  // One more than fits is listed too: a button would take the same room.
  workspace(many.slice(0, 7));
  const seven = within(await chats());
  await seven.findByRole("link", { name: /Chat 0/ });
  expect(seven.getAllByRole("link")).toHaveLength(7);
  expect(seven.queryByRole("button", { name: /Show/ })).toBeNull();
});

it("narrows to a strip of icons and back, and stays that way after a reload", async () => {
  const user = userEvent.setup();
  const page = workspace([chat("Pick a format", { status: "awaiting_input", finishedAt: null })]);
  await within(await chats()).findByRole("link", { name: /Pick a format/ });
  expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  // The wide one stays for the drawer on a narrow window, out of sight beside the strip.
  expect(sidebar().className).toContain("lg:hidden");
  const rail = within(document.querySelector<HTMLElement>("[data-slot=sidebar-rail]")!);
  expect(rail.getByRole("link", { name: "New chat" }).getAttribute("href")).toBe("/tasks");
  expect(rail.getByRole("link", { name: "New chat" }).textContent).toContain("1");
  await user.click(rail.getByRole("button", { name: "Search" }));
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");

  page.unmount();
  workspace([]);
  await user.click(await screen.findByRole("button", { name: "Expand sidebar" }));
  expect(screen.queryByRole("button", { name: "Expand sidebar" })).toBeNull();
  expect(sidebar().className).not.toContain("lg:hidden");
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
  expect(screen.getByRole("link", { name: "Start a new chat" }).getAttribute("href")).toBe(
    "/tasks",
  );
});

it("counts the chats that need the person on the button that opens the drawer", async () => {
  workspace([chat("Pick a format", { status: "awaiting_input", finishedAt: null })]);
  await screen.findByRole("button", { name: "Open sidebar, 1 need you" });
});
