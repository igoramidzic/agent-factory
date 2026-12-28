// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { Project, TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { TaskComposer } from "../src/components/task-composer";
import { PAGE_SIZE } from "../src/lib/task-updates";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const first: Project = {
  id: "alpha",
  name: "Launch",
  profile: "auto",
  version: 1,
  repositories: [{ tla: "DEV", repo: "api" }],
};
const second = { ...first, id: "beta", name: "Billing" };
const chat = (title: string, options: Partial<TaskDetailDto> = {}) =>
  taskDetail({ id: title, title, workflow: "conversation", status: "completed", ...options });
/** A chat launched with its project's own repositories. */
const launched = (project: Project) => ({ projectId: project.id, environment: project });

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}
function page({
  initial = [first, second],
  chats = [],
  route = "/",
  client = {},
}: {
  initial?: Project[];
  chats?: TaskDetailDto[];
  route?: string;
  client?: Partial<AgentFactoryClient>;
} = {}) {
  const projects = vi.fn<AgentFactoryClient["projects"]>(async () => initial);
  const view = renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route
          index
          element={
            <>
              <TaskComposer />
              <Location />
            </>
          }
        />
        <Route path="*" element={<Location />} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        catalog: async () => ({
          tlas: [
            {
              key: "DEV",
              name: "Development",
              description: "",
              repos: [{ name: "api", slug: "team/api", aliases: [], description: "" }],
            },
          ],
          conversationsAvailable: true,
          chatWorkspace: true,
          chatGitLabDiscovery: false,
          workspaceEnvironments: true,
          projects: true,
        }),
        listTasks: async () => ({ tasks: chats }),
        projects,
        ...client,
      },
    },
  );
  return { user: userEvent.setup(), view, projects };
}

const button = (name: string) => screen.findByRole("button", { name });
const location = () => screen.getByTestId("location").textContent;
const titles = (list: string) =>
  within(screen.getByRole("list", { name: list }))
    .getAllByRole("link")
    .map((link) => link.title);

it("groups chats under their project, whatever they were launched with, and the rest under Other chats", async () => {
  const notes: Project = { ...first, id: "notes", name: "Notes", repositories: [] };
  const chats = [
    chat("Sketch", launched(first)),
    // In the project, but with a repository of its own.
    chat("API", { projectId: first.id, repoSlug: "team/ui" }),
    chat("Idea", { projectId: notes.id }),
    chat("Setup", { projectId: first.id, setupEnvironment: true, repoSlug: "team/api" }),
    chat("Orphan", { environment: { ...first, id: "gone" } }),
    chat("Web", { repoSlug: "team/ui" }),
  ];
  const initial = [{ ...first, version: 3, name: "Store" }, second, notes];
  const { user, view, projects } = page({ chats, initial });
  await screen.findByRole("list", { name: "Store" });
  expect(titles("Store")).toEqual(["Sketch", "API", "Setup"]);
  expect(titles("Notes")).toEqual(["Idea"]);
  expect(titles("Other chats")).toEqual(["Orphan", "Web"]);
  // A project without chats is listed too, and says so.
  const empty = (await button("Billing")).closest("li")!;
  expect(within(empty).getByText("No chats")).toBeTruthy();
  expect(within(empty).queryByRole("link")).toBeNull();
  await button("New chat in Billing");
  // The picker shares the list the sidebar loaded.
  expect(projects).toHaveBeenCalledTimes(1);
  await user.click(await button("No project"));
  await screen.findByRole("option", { name: "Store" });
  expect(projects).toHaveBeenCalledTimes(1);
  await user.keyboard("{Escape}");
  await user.click(await button("Store"));
  expect(screen.queryByRole("link", { name: /Sketch/ })).toBeNull();
  view.unmount();
  page({ chats, initial: [{ ...first, version: 4, name: "Renamed" }] });
  expect((await button("Renamed")).getAttribute("aria-expanded")).toBe("false");
  await user.click(await button("Renamed"));
  await screen.findByRole("link", { name: /Sketch/ });
});

it("starts a chat from a folded project and keeps the unsent message", async () => {
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    chat("Started"),
  );
  const { user } = page({
    route: "/c/Old",
    chats: [chat("Old", launched(first)), chat("Invoice", launched(second))],
    initial: [{ ...first, name: "Store", version: 3 }, second],
    client: { createConversation },
  });
  const folder = await button("Store");
  await user.click(folder);
  await user.tab();
  expect(document.activeElement).toBe(await button("New chat in Store"));
  await user.keyboard("{Enter}");
  await button("Project, Store");
  expect(location()).toBe("/");
  expect(folder.getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: /^New chat/ }).hasAttribute("aria-current")).toBe(false);
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(document.activeElement).toBe(message);
  await user.type(message, "Check totals");

  await user.click(await button("New chat in Billing"));
  await button("Project, Billing");
  expect(folder.hasAttribute("aria-current")).toBe(false);
  expect((await button("Billing")).getAttribute("aria-current")).toBe("page");
  expect(message.value).toBe("Check totals");
  expect(document.activeElement).toBe(message);
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("New chat in Store"));
  await user.click(await button("Send message"));
  await waitFor(() => expect(location()).toBe("/c/Started"));
  expect(folder.hasAttribute("aria-current")).toBe(false);
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: "Check totals",
      projectId: first.id,
      tla: "DEV",
      repo: "api",
    }),
  );
});

it("starts a chat without a project from Other chats and keeps the unsent message", async () => {
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    chat("Started"),
  );
  const { user } = page({
    chats: [chat("Old", launched(first))],
    client: { createConversation },
  });
  await user.click(await button("New chat in Launch"));
  await button("Project, Launch");
  const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.type(message, "Look around");
  await user.click(await button("New chat without a project"));
  await button("No project");
  expect(message.value).toBe("Look around");
  expect(document.activeElement).toBe(message);
  await user.click(await button("Send message"));
  await waitFor(() => expect(createConversation).toHaveBeenCalledTimes(1));
  const sent = createConversation.mock.calls[0]![0];
  expect(sent).toMatchObject({ prompt: "Look around" });
  expect(sent).not.toHaveProperty("projectId");
  expect(sent).not.toHaveProperty("repo");
});

it("highlights the project chosen in the composer and restores it with the draft", async () => {
  // Without repositories or a message, the project is all there is to remember.
  const initial = [{ ...first, repositories: [] }];
  const { user, view } = page({ initial });
  const home = screen.getByRole("link", { name: /^New chat/ });
  expect(home.getAttribute("aria-current")).toBe("page");
  await user.click(await button("No project"));
  await user.click(await screen.findByRole("option", { name: "Launch" }));
  expect((await button("Launch")).getAttribute("aria-current")).toBe("page");
  expect(home.hasAttribute("aria-current")).toBe(false);
  view.unmount();
  page({ initial });
  await screen.findByRole("button", { name: "Launch", current: "page" });
});

it("keeps a long project short until the rest of its chats are asked for", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const many = Array.from({ length: 8 }, (_, n) =>
    chat(`Chat ${n}`, { ...launched(first), updatedAt: at(20 - n) }),
  );
  const { user, view } = page({ chats: many });
  const list = within(await screen.findByRole("list", { name: "Launch" }));
  expect(list.getAllByRole("link")).toHaveLength(5);
  await user.click(list.getByRole("button", { name: "Show 3 more" }));
  expect(list.getAllByRole("link")).toHaveLength(8);
  const less = list.getByRole("button", { name: "Show less" });
  expect(document.activeElement).toBe(less);
  await user.click(less);
  expect(list.getAllByRole("link")).toHaveLength(5);

  // An open chat past the limit stays listed when the others are put away.
  await user.click(list.getByRole("button", { name: "Show 3 more" }));
  await user.click(list.getByRole("link", { name: /^Chat 7/ }));
  await user.click(list.getByRole("button", { name: "Show less" }));
  expect(list.getAllByRole("link")).toHaveLength(6);
  expect(list.getByRole("link", { name: /^Chat 7/ }).getAttribute("aria-current")).toBe("page");
  expect(list.getByRole("button", { name: "Show 2 more" })).toBeDefined();
  view.unmount();

  // One more than fits is listed too: a button would take the same room.
  page({ chats: many.slice(0, 6) });
  const six = within(await screen.findByRole("list", { name: "Launch" }));
  expect(six.getAllByRole("link")).toHaveLength(6);
  expect(six.queryByRole("button", { name: /Show/ })).toBeNull();
});

it("makes the first project from the Projects link and opens a new chat in it", async () => {
  let saved: Project[] = [];
  const saveProject = vi.fn<AgentFactoryClient["saveProject"]>(async ({ name }) => {
    saved = [{ ...first, name, repositories: [] }];
    return saved[0]!;
  });
  const { user } = page({
    route: "/c/Old",
    chats: [chat("Old")],
    client: { projects: async () => saved, saveProject },
  });
  const add = await button("New project");
  const link = screen.getByRole("link", { name: "Projects" });
  expect(link.getAttribute("href")).toBe("/projects");
  // There is nothing to group by yet.
  expect(screen.queryByRole("button", { name: "By project" })).toBeNull();
  await user.click(add);
  await user.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(add);

  await user.click(add);
  await user.type(await screen.findByRole("textbox", { name: "Name" }), "Offsite{Enter}");
  await button("Project, Offsite");
  expect(location()).toBe("/");
  expect((await button("Offsite")).getAttribute("aria-current")).toBe("page");
  await button("By project");
  await user.click(link);
  expect(location()).toBe("/projects");
  expect(link.getAttribute("aria-current")).toBe("page");
  expect((await button("Offsite")).hasAttribute("aria-current")).toBe(false);
});

it("folds projects one at a time, all at once or the whole section, re-sorts, and remembers", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const chats = [
    chat("Started first", { createdAt: at(1), updatedAt: at(9) }),
    chat("Started last", { createdAt: at(5), updatedAt: at(5) }),
    chat("Another", launched(second)),
    chat("Underway", { ...launched(first), status: "running", finishedAt: null }),
  ];
  const { user, view } = page({ chats });
  await screen.findByRole("list", { name: "Launch" });
  expect(titles("Other chats")).toEqual(["Started first", "Started last"]);

  // A folded project still says that a chat in it is at work.
  await user.click(await button("Launch"));
  const folded = await screen.findByRole("button", { name: /^Launch/ });
  expect(folded.getAttribute("aria-expanded")).toBe("false");
  expect(folded.textContent).toBe("Launch, Working");

  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Collapse all projects" }));
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("false");
  await user.click(await button("Sort and fold chats"));
  // The submenu opens from the keyboard, the way a pointer opens it by resting there.
  (await screen.findByRole("menuitem", { name: "Sort chats by" })).focus();
  await user.keyboard("{ArrowRight}");
  (await screen.findByRole("menuitemradio", { name: "Created" })).focus();
  await user.keyboard("{Enter}");
  expect(titles("Other chats")).toEqual(["Started last", "Started first"]);

  const section = await button("By project");
  await user.click(section);
  expect(section.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: /Billing/ })).toBeNull();

  view.unmount();
  page({ chats });
  expect((await button("By project, Working")).getAttribute("aria-expanded")).toBe("false");
  await screen.findByRole("list", { name: "Other chats" });
  expect(titles("Other chats")).toEqual(["Started last", "Started first"]);
  await user.click(await button("By project, Working"));
  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Expand all projects" }));
  expect(
    (await screen.findByRole("button", { name: /^Launch/ })).getAttribute("aria-expanded"),
  ).toBe("true");
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("true");
});

it("keeps groups by their launch names while projects can't be loaded", async () => {
  const { user } = page({
    chats: [
      chat("Old", { projectId: first.id }),
      chat("New", launched(first)),
      chat("Unnamed", { projectId: "notes" }),
    ],
    client: {
      projects: async () => {
        throw Error("Offline");
      },
    },
  });
  const list = within(await screen.findByRole("list", { name: "Launch" }));
  within(screen.getByRole("list", { name: "Project" })).getByRole("link", { name: /Unnamed/ });
  expect(screen.queryByRole("button", { name: "New chat in Launch" })).toBeNull();
  const row = list.getByRole("link", { name: /Old/ });
  await user.click(row);
  expect(location()).toBe("/c/Old");
  expect(row.getAttribute("aria-current")).toBe("page");
  expect(list.getByRole("button", { name: "Options for Old" })).toBeTruthy();
});

it("moves chats to Other chats once their project is gone", async () => {
  page({ initial: [second], chats: [chat("Old", launched(first))] });
  await button("Billing");
  expect(titles("Other chats")).toEqual(["Old"]);
  expect(screen.queryByRole("button", { name: "Launch" })).toBeNull();
});

it("retains loaded groups while retrying a failed history page from the same cursor", async () => {
  const tasks = Array.from({ length: PAGE_SIZE }, (_, i) => chat("Group " + i, launched(first)));
  const listTasks = vi
    .fn<AgentFactoryClient["listTasks"]>()
    .mockResolvedValueOnce({ tasks })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ tasks: [chat("Retry result", launched(second))] });
  const { user } = page({ client: { listTasks } });
  await user.click(await button("Load older chats"));
  const retry = await button("Retry older chats");
  screen.getByRole("link", { name: /Group 0,/ });
  await user.click(retry);
  await screen.findByRole("link", { name: /Retry result/ });
  expect(listTasks.mock.calls[2]?.[0]?.before).toBe(tasks.at(-1)!.createdAt);
  expect(listTasks.mock.calls[1]).toEqual(listTasks.mock.calls[2]);
  expect(screen.getAllByRole("link", { name: /Group 0,/ })).toHaveLength(1);
});

it("loads older groups outside folded sections without duplicating active results", async () => {
  const tasks = Array.from({ length: PAGE_SIZE }, (_, i) => chat("Chat " + i, launched(first)));
  const active = chat("Working", { status: "running", ...launched(second) });
  const listTasks = vi.fn<AgentFactoryClient["listTasks"]>(async (options) =>
    options?.before
      ? { tasks: [active, chat("Long ago", launched(second)), chat("Older chat")] }
      : { tasks, olderActive: [active] },
  );
  const { user } = page({ client: { listTasks } });
  const older = await button("Load older chats");
  expect(listTasks).toHaveBeenCalledTimes(1);
  await user.click(await button("Other chats"));
  await user.click(await button("By project"));
  await user.click(older);
  await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(2));
  await user.click(await button("By project, Working"));
  const billing = within(await screen.findByRole("list", { name: "Billing" }));
  await billing.findByRole("link", { name: /Long ago/ });
  expect(billing.getAllByRole("link", { name: /Working,/ })).toHaveLength(1);
  await user.click(await button("Other chats"));
  await screen.findByRole("link", { name: /Older chat/ });
  expect(screen.queryByRole("button", { name: "Load older chats" })).toBeNull();
});

it("keeps direct links visible beyond the first five project chats", async () => {
  const chats = Array.from({ length: 9 }, (_, i) => chat("Chat" + i, launched(first)));
  page({ chats, route: "/c/Chat8" });
  expect((await screen.findByRole("link", { name: /Chat8/ })).getAttribute("aria-current")).toBe(
    "page",
  );
});

it("asks a server without projects for none, and still lists every chat", async () => {
  const { projects } = page({
    chats: [chat("Past"), chat("Launched", launched(first))],
    client: { catalog: async () => ({ tlas: [] }) },
  });
  await screen.findByRole("link", { name: /Past/ });
  screen.getByRole("link", { name: /Launched/ });
  expect(projects).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Projects" })).toBeNull();
});
