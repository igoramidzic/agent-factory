// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { WorkspaceEnvironment, TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { TaskComposer } from "../src/components/task-composer";
import { PAGE_SIZE } from "../src/lib/task-updates";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const first: WorkspaceEnvironment = {
  id: "alpha",
  name: "Launch",
  profile: "auto",
  version: 1,
  repositories: [{ tla: "DEV", repo: "api" }],
};
const second = { ...first, id: "beta", name: "Billing" };
const chat = (title: string, options: Partial<TaskDetailDto> = {}) =>
  taskDetail({ id: title, title, workflow: "conversation", status: "completed", ...options });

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
  initial?: WorkspaceEnvironment[];
  chats?: TaskDetailDto[];
  route?: string;
  client?: Partial<AgentFactoryClient>;
} = {}) {
  const environments = vi.fn(async () => initial);
  const projects = vi.fn(async () => ({ projects: [{ id: "legacy", name: "Private project" }] }));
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
        <Route path="c/:id" element={<Location />} />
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
        }),
        listTasks: async () => ({ tasks: chats }),
        environments,
        chatProjects: projects,
        ...client,
      },
    },
  );
  return { user: userEvent.setup(), view, environments, projects };
}

const button = (name: string) => screen.findByRole("button", { name });
const location = () => screen.getByTestId("location").textContent;

it("uses current names across versions while keeping setup, direct, legacy and general chats accessible", async () => {
  const chats = [
    chat("Sketch", { environment: first, projectId: "legacy" }),
    chat("API", { environment: { ...first, version: 2, name: "Checkout" }, repoSlug: "team/api" }),
    chat("Web", { repoSlug: "team/ui" }),
    chat("Old", { projectId: "legacy" }),
    chat("Setup", { setupEnvironment: true, repoSlug: "team/api" }),
    chat("General"),
  ];
  const initial = [{ ...first, version: 3, name: "Store" }, second];
  const { user, view, environments, projects } = page({ chats, initial });
  const group = within(await screen.findByRole("list", { name: "Store" }));
  expect(group.getAllByRole("link").map((link) => link.title)).toEqual(["Sketch", "API"]);
  // An environment without chats is listed too, and says so.
  const empty = (await button("Billing")).closest("li")!;
  expect(within(empty).getByText("No chats")).toBeTruthy();
  expect(within(empty).queryByRole("link")).toBeNull();
  await button("New chat in Billing");
  const other = within(screen.getByRole("list", { name: "Other chats" }));
  expect(other.getAllByRole("link").map((link) => link.title)).toEqual([
    "Web",
    "Old",
    "Setup",
    "General",
  ]);
  expect(chats[0]!.environment).toEqual(first);
  expect(projects).not.toHaveBeenCalled();
  expect(environments).toHaveBeenCalledTimes(1);
  await user.click(await button("Default environment"));
  await screen.findByRole("option", { name: "Store" });
  expect(environments).toHaveBeenCalledTimes(1);
  await user.keyboard("{Escape}");
  await user.click(await button("Store"));
  expect(screen.queryByRole("link", { name: /Sketch/ })).toBeNull();
  view.unmount();
  page({ chats, initial: [{ ...first, version: 4, name: "Renamed" }] });
  expect((await button("Renamed")).getAttribute("aria-expanded")).toBe("false");
  await user.click(await button("Renamed"));
  await screen.findByRole("link", { name: /Sketch/ });
});

it("starts a chat from a folded row with the current environment and keeps the unsent message", async () => {
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    chat("Started"),
  );
  const { user } = page({
    route: "/c/Old",
    chats: [chat("Old", { environment: first }), chat("Invoice", { environment: second })],
    initial: [{ ...first, name: "Store", version: 3 }, second],
    client: { createConversation },
  });
  const folder = await button("Store");
  await user.click(folder);
  await user.tab();
  expect(document.activeElement).toBe(await button("New chat in Store"));
  await user.keyboard("{Enter}");
  await button("Environment, Store");
  expect(location()).toBe("/");
  expect(folder.getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: /^New chat/ }).hasAttribute("aria-current")).toBe(false);
  expect(folder.getAttribute("aria-expanded")).toBe("false");
  const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(document.activeElement).toBe(message);
  await user.type(message, "Check totals");

  await user.click(await button("New chat in Billing"));
  await button("Environment, Billing");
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
      environment: { id: first.id, version: 3 },
      tla: "DEV",
      repo: "api",
    }),
  );
});

it("starts a chat without an environment from Other chats and keeps the unsent message", async () => {
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    chat("Started"),
  );
  const { user } = page({
    chats: [chat("Old", { environment: first })],
    client: { createConversation },
  });
  await user.click(await button("New chat in Launch"));
  await button("Environment, Launch");
  const message = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.type(message, "Look around");
  await user.click(await button("New chat without an environment"));
  await button("Default environment");
  expect(message.value).toBe("Look around");
  expect(document.activeElement).toBe(message);
  await user.click(await button("Send message"));
  await waitFor(() => expect(createConversation).toHaveBeenCalledTimes(1));
  const sent = createConversation.mock.calls[0]![0];
  expect(sent).toMatchObject({ prompt: "Look around" });
  expect(sent).not.toHaveProperty("environment");
  expect(sent).not.toHaveProperty("repo");
});

it("highlights the environment chosen in the composer and restores it with the draft", async () => {
  const chats = [chat("Old", { environment: first })];
  const { user, view } = page({ chats });
  const home = screen.getByRole("link", { name: /^New chat/ });
  expect(home.getAttribute("aria-current")).toBe("page");
  await user.click(await button("Default environment"));
  await user.click(await screen.findByRole("option", { name: "Launch" }));
  expect((await button("Launch")).getAttribute("aria-current")).toBe("page");
  expect(home.hasAttribute("aria-current")).toBe(false);
  view.unmount();
  page({ chats });
  await screen.findByRole("button", { name: "Launch", current: "page" });
});

it("keeps a long environment short until the rest of its chats are asked for", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const many = Array.from({ length: 8 }, (_, n) =>
    chat(`Chat ${n}`, { environment: first, updatedAt: at(20 - n) }),
  );
  const { user, view } = page({ chats: many });
  const list = within(await screen.findByRole("list", { name: "Launch" }));
  expect(list.getAllByRole("link")).toHaveLength(5);
  await user.click(list.getByRole("button", { name: "Show 3 more" }));
  expect(list.getAllByRole("link")).toHaveLength(8);
  expect(list.queryByRole("button", { name: /Show/ })).toBeNull();
  view.unmount();

  // One more than fits is listed too: a button would take the same room.
  page({ chats: many.slice(0, 6) });
  const six = within(await screen.findByRole("list", { name: "Launch" }));
  expect(six.getAllByRole("link")).toHaveLength(6);
  expect(six.queryByRole("button", { name: /Show/ })).toBeNull();
});

it("sets up a new environment from the environments header", async () => {
  const { user } = page({ chats: [chat("Pick one", { environment: first })] });
  const add = await button("New environment");
  await user.click(add);
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(add);
});

it("folds environments one at a time, all at once or the whole section, re-sorts, and remembers", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const chats = [
    chat("Started first", { createdAt: at(1), updatedAt: at(9) }),
    chat("Started last", { createdAt: at(5), updatedAt: at(5) }),
    chat("Another", { environment: second }),
    chat("Pick one", {
      environment: first,
      status: "awaiting_input",
      finishedAt: null,
      mine: true,
    }),
  ];
  const { user, view } = page({ chats });
  const titles = () =>
    within(screen.getByRole("list", { name: "Other chats" }))
      .getAllByRole("link")
      .map((link) => link.title);
  await screen.findByRole("list", { name: "Launch" });
  expect(titles()).toEqual(["Started first", "Started last"]);

  // A folded environment still says it needs an answer.
  await user.click(await button("Launch"));
  const folded = await screen.findByRole("button", { name: /^Launch/ });
  expect(folded.getAttribute("aria-expanded")).toBe("false");
  expect(folded.textContent).toBe("Launch, Needs your answer");

  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Collapse all environments" }));
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("false");
  await user.click(await button("Sort and fold chats"));
  // The submenu opens from the keyboard, the way a pointer opens it by resting there.
  (await screen.findByRole("menuitem", { name: "Sort chats by" })).focus();
  await user.keyboard("{ArrowRight}");
  (await screen.findByRole("menuitemradio", { name: "Created" })).focus();
  await user.keyboard("{Enter}");
  expect(titles()).toEqual(["Started last", "Started first"]);

  const section = await button("By environment");
  await user.click(section);
  expect(section.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: /Billing/ })).toBeNull();

  view.unmount();
  page({ chats });
  expect((await button("By environment, Needs your answer")).getAttribute("aria-expanded")).toBe(
    "false",
  );
  await screen.findByRole("list", { name: "Other chats" });
  expect(titles()).toEqual(["Started last", "Started first"]);
  await user.click(await button("By environment, Needs your answer"));
  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Expand all environments" }));
  expect(
    (await screen.findByRole("button", { name: /^Launch/ })).getAttribute("aria-expanded"),
  ).toBe("true");
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("true");
});

it.each(["deleted", "offline"] as const)(
  "retains the newest snapshot name and history links if the environment is %s",
  async (state) => {
    const chats = [
      chat("Old", { environment: first }),
      chat("New", { environment: { ...first, version: 2, name: "Store" } }),
    ];
    const { user, environments } = page({
      chats,
      initial: [],
      client:
        state === "offline"
          ? {
              environments: async () => {
                throw Error("Offline");
              },
            }
          : {},
    });
    const list = within(await screen.findByRole("list", { name: "Store" }));
    if (state === "deleted") await waitFor(() => expect(environments).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "New chat in Store" })).toBeNull();
    const row = list.getByRole("link", { name: /Old/ });
    await user.click(row);
    expect(location()).toBe("/c/Old");
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(list.getByRole("button", { name: "Options for Old" })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: /^New chat/ }));
    expect(location()).toBe("/");
  },
);

it("preserves an explicit legacy link and draft, but new chats never inherit a hidden project", async () => {
  localStorage.setItem("agent-factory.last-project::me", "legacy");
  const { user, projects } = page({
    route: "/?project=legacy&ref=main",
    chats: [chat("Past", { projectId: "legacy" })],
  });
  await button("Default environment");
  await screen.findByRole("link", { name: /Past/ });
  expect(projects).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /project/i })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
  expect(location()).toBe("/?project=legacy&ref=main");
  const prompt = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.type(prompt, "Keep this draft");
  expect(screen.queryByRole("link", { name: "Environments" })).toBeNull();
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await screen.findByRole("dialog", { name: "Environments" });
  expect(location()).toContain("project=legacy");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("link", { name: /^New chat/ }));
  expect(location()).toBe("/");
  expect(prompt.value).toBe("Keep this draft");
  await user.click(screen.getByRole("link", { name: /Past/ }));
  expect(location()).toBe("/c/Past");
  for (const name of [/^New chat/, "Start a new chat", "Boxes"])
    expect(screen.getByRole("link", { name }).getAttribute("href")).toBe("/");
  expect(projects).not.toHaveBeenCalled();
});

it("updates group names after a rename and falls back to the launch name after deletion", async () => {
  const launch = chat("First request", { environment: first });
  let saved = [first];
  const { user } = page({
    chats: [launch],
    client: {
      environments: async () => saved,
      saveEnvironment: async (request) => {
        const renamed = { ...first, ...request, version: 2 };
        saved = [renamed];
        return renamed;
      },
      deleteEnvironment: async () => {
        saved = [];
      },
    },
  });
  const manage = async () => {
    await user.click(screen.getByRole("button", { name: /^(Environment,|Default environment$)/ }));
    await user.click(await button("Manage environments"));
  };
  await screen.findByRole("list", { name: first.name });
  await manage();
  await user.click(await button("Edit Launch"));
  const input = screen.getByRole("textbox", { name: "Environment name" });
  await user.clear(input);
  await user.type(input, "Cart");
  await user.click(await button("Save and use"));
  const current = await screen.findByRole("list", { name: "Cart" });
  within(current).getByRole("link", { name: /First request/ });
  await manage();
  await user.click(await button("Delete Cart"));
  await user.click(await button("Delete environment"));
  await screen.findByText("No saved environments yet.");
  await user.keyboard("{Escape}");
  const restored = await screen.findByRole("list", { name: first.name });
  within(restored).getByRole("link", { name: /First request/ });
  expect(launch.environment).toEqual({ ...first, version: 1, name: "Launch" });
});

it("retains loaded groups while retrying a failed history page from the same cursor", async () => {
  const tasks = Array.from({ length: PAGE_SIZE }, (_, i) =>
    chat("Group " + i, { environment: first }),
  );
  const listTasks = vi
    .fn<AgentFactoryClient["listTasks"]>()
    .mockResolvedValueOnce({ tasks })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ tasks: [chat("Retry result", { environment: second })] });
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
  const tasks = Array.from({ length: PAGE_SIZE }, (_, i) =>
    chat("Chat " + i, { environment: first }),
  );
  const active = chat("Working", { status: "running", environment: second });
  const listTasks = vi.fn<AgentFactoryClient["listTasks"]>(async (options) =>
    options?.before
      ? { tasks: [active, chat("Long ago", { environment: second }), chat("Older legacy")] }
      : { tasks, olderActive: [active] },
  );
  const { user } = page({ client: { listTasks } });
  const older = await button("Load older chats");
  expect(listTasks).toHaveBeenCalledTimes(1);
  await user.click(await button("Other chats"));
  await user.click(await button("By environment"));
  await user.click(older);
  await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(2));
  await user.click(await button("By environment, Working"));
  const billing = within(await screen.findByRole("list", { name: "Billing" }));
  await billing.findByRole("link", { name: /Long ago/ });
  expect(billing.getAllByRole("link", { name: /Working,/ })).toHaveLength(1);
  await user.click(await button("Other chats"));
  await screen.findByRole("link", { name: /Older legacy/ });
  expect(screen.queryByRole("button", { name: "Load older chats" })).toBeNull();
});

it("keeps direct links visible beyond the first five environment chats", async () => {
  const chats = Array.from({ length: 9 }, (_, i) => chat("Chat" + i, { environment: first }));
  page({ chats, route: "/c/Chat8" });
  expect((await screen.findByRole("link", { name: /Chat8/ })).getAttribute("aria-current")).toBe(
    "page",
  );
});

it("skips both lists on older servers without losing project chat history", async () => {
  const { environments, projects } = page({
    chats: [chat("Legacy", { projectId: "legacy" })],
    client: { catalog: async () => ({ tlas: [] }) },
  });
  await screen.findByRole("link", { name: /Legacy/ });
  expect(projects).not.toHaveBeenCalled();
  expect(environments).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /project/i })).toBeNull();
  expect(screen.queryByRole("link", { name: "Environments" })).toBeNull();
});
