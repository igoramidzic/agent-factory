// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { CatalogResponse, Project } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { ProjectsPage } from "../src/pages/projects";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs"].map((repo) => ({ repo, tla: "DEV" }));
const checkout: Project = {
  id: crypto.randomUUID(),
  version: 1,
  name: "Checkout",
  profile: "node",
  repositories: refs.slice(0, 2),
};
const docs: Project = {
  id: crypto.randomUUID(),
  version: 3,
  name: "Docs site",
  profile: "auto",
  repositories: [{ tla: "DEV", repo: "acme/docs" }],
};
const catalog = {
  conversationsAvailable: true,
  chatWorkspace: true,
  chatModes: true,
  workspaceEnvironments: true,
  projects: true,
  chatGitLabDiscovery: false,
  executionAvailable: true,
  editingAvailable: true,
  tlas: [
    {
      key: "DEV",
      name: "Development",
      description: "",
      repos: [...refs.map(({ repo }) => repo), "acme/docs"].map((name) => ({
        name,
        description: "",
        slug: "team/" + name,
        repoUrl: "https://example.org/code/team/" + name,
        aliases: [],
      })),
    },
  ],
} as unknown as CatalogResponse;

/** Where a link led, and the project a new chat would start in. */
function Where() {
  const { pathname, state } = useLocation() as { pathname: string; state: unknown };
  return <output aria-label="Location">{pathname + " " + JSON.stringify(state)}</output>;
}
const newChatIn = async (id: string) =>
  expect((await screen.findByRole("status", { name: "Location" })).textContent).toBe(
    `/ {"newChatProject":"${id}"}`,
  );

function setup(extra: Partial<AgentFactoryClient> = {}) {
  let items = [checkout, docs];
  const projects = vi.fn<AgentFactoryClient["projects"]>(async () => items);
  const saveProject = vi.fn<AgentFactoryClient["saveProject"]>(async (input) => {
    const saved: Project = {
      profile: "auto",
      repositories: [],
      ...input,
      id: input.id ?? crypto.randomUUID(),
      version: (input.version ?? 0) + 1,
    };
    items = [...items.filter((item) => item.id !== saved.id), saved];
    return saved;
  });
  const deleteProject = vi.fn<AgentFactoryClient["deleteProject"]>(async (id) => {
    items = items.filter((item) => item.id !== id);
  });
  const { unmount } = renderPage(
    <Routes>
      <Route path="projects" element={<ProjectsPage />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    {
      path: "*",
      route: "/projects",
      client: {
        catalog: async () => catalog,
        listTasks: async () => ({ tasks: [] }),
        projects,
        saveProject,
        deleteProject,
        ...extra,
      },
    },
  );
  return { user: userEvent.setup(), unmount, projects, saveProject, deleteProject };
}

const cards = () =>
  within(screen.getByRole("list", { name: "Projects" }))
    .getAllByRole("listitem")
    .map((card) => card.textContent);

it("lists projects by their latest chat or name, and searches by name or repository", async () => {
  const notes: Project = { ...docs, id: crypto.randomUUID(), name: "Notes", repositories: [] };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const { user } = setup({
    projects: async () => [checkout, docs, notes],
    listTasks: async () => ({
      tasks: [
        taskDetail({ id: "a", projectId: docs.id, createdAt: ago(300), updatedAt: ago(180) }),
        taskDetail({ id: "b", projectId: notes.id, createdAt: ago(200), updatedAt: ago(5) }),
        taskDetail({ id: "c", projectId: notes.id, createdAt: ago(100), updatedAt: ago(90) }),
      ],
    }),
  });
  await screen.findByText("· 5m ago");
  screen.getByRole("heading", { level: 1, name: "Projects" });
  expect(cards()).toEqual([
    "NotesNo repositories· 5m ago",
    "Docs siteacme/docs· 3h ago",
    // Nothing has happened in this one yet.
    "CheckoutDEV/api, DEV/ui",
  ]);
  await user.click(screen.getByRole("button", { name: "Sort projects" }));
  await user.click(await screen.findByRole("menuitemradio", { name: "Name" }));
  expect(cards().map((card) => card?.slice(0, 5))).toEqual(["Check", "Docs ", "Notes"]);
  const search = screen.getByRole("searchbox", { name: "Search projects" });
  await user.type(search, "ACME");
  expect(cards()).toEqual(["Docs siteacme/docs· 3h ago"]);
  await user.clear(search);
  await user.type(search, "nothing");
  screen.getByText("No matching projects.");
});

it("starts a chat in a project from its card or its menu", async () => {
  const first = setup();
  await first.user.click(await screen.findByRole("link", { name: "Docs site" }));
  await newChatIn(docs.id);
  first.unmount();
  const { user } = setup();
  await user.click(await screen.findByRole("button", { name: "Checkout options" }));
  await user.click(await screen.findByRole("menuitem", { name: "New chat" }));
  await newChatIn(checkout.id);
});

it("only edits or deletes a project that lost a repository", async () => {
  const broken = { ...checkout, repositories: [{ tla: "DEV", repo: "old" }] };
  const { user } = setup({ projects: async () => [broken] });
  await screen.findByText(/A repository is unavailable/);
  expect(screen.queryByRole("link", { name: "Checkout" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Checkout options" }));
  await screen.findByRole("menuitem", { name: "Edit" });
  expect(screen.queryByRole("menuitem", { name: "New chat" })).toBeNull();
});

it("explains projects until there is one, then opens a new chat in the first", async () => {
  const { user, saveProject } = setup({ projects: async () => [] });
  await screen.findByRole("heading", { level: 2, name: "Keep chats about the same work together" });
  expect(screen.queryByRole("list", { name: "Projects" })).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  const create = screen.getByRole("button", { name: "New project" });
  await user.click(create);
  const dialog = within(await screen.findByRole("dialog", { name: "New project" }));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(create));
  expect(saveProject).not.toHaveBeenCalled();

  await user.click(create);
  const save = await screen.findByRole("button", { name: "Create project" });
  expect(save.hasAttribute("disabled")).toBe(true);
  await user.keyboard("  Tools  {Enter}");
  await screen.findByRole("status", { name: "Location" });
  expect(saveProject).toHaveBeenCalledWith({ name: "Tools", profile: "auto", repositories: [] });
  await newChatIn(((await saveProject.mock.results[0]!.value) as Project).id);
});

it("edits a project from its menu and returns focus to the menu button", async () => {
  const saved = { ...checkout, instructions: "Run pnpm test." };
  const { user, saveProject, projects } = setup();
  projects.mockResolvedValueOnce([saved]);
  const menu = await screen.findByRole("button", { name: "Checkout options" });
  await user.click(menu);
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit project" }));
  const name = dialog.getByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.type(name, "Checkout v2");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // A save replaces the whole project, so it repeats what was not touched.
  expect(saveProject).toHaveBeenCalledWith({ ...saved, name: "Checkout v2" });
  await screen.findByText("Checkout v2");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Checkout v2 options" }),
    ),
  );
});

it("confirms before deleting, keeps the row after a failure and removes it on retry", async () => {
  const deleteProject = vi
    .fn<AgentFactoryClient["deleteProject"]>()
    .mockRejectedValueOnce(new Error("Server unavailable"))
    .mockResolvedValue(undefined);
  const { user, projects } = setup({ deleteProject });
  projects.mockResolvedValueOnce([checkout, docs]).mockResolvedValue([checkout]);
  await user.click(await screen.findByRole("button", { name: "Docs site options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Delete project?" }));
  dialog.getByText(/Its chats stay/);
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleteProject).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Docs site options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const again = within(await screen.findByRole("dialog", { name: "Delete project?" }));
  await user.click(again.getByRole("button", { name: "Delete project" }));
  await again.findByText("Server unavailable");
  screen.getByText("Docs site", { selector: "a" });
  await user.click(again.getByRole("button", { name: "Delete project" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleteProject).toHaveBeenLastCalledWith(docs.id, 3);
  expect(cards()).toEqual(["CheckoutDEV/api, DEV/ui"]);
});

it("retries a list that failed to load", async () => {
  const projects = vi
    .fn<AgentFactoryClient["projects"]>()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue([]);
  const { user } = setup({ projects });
  await screen.findByText("Offline");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText(/Keep chats about the same work together/);
});

it("says when projects are unavailable", async () => {
  const projects = vi.fn();
  setup({ catalog: async () => ({ ...catalog, projects: undefined }), projects });
  await screen.findByText("Projects are unavailable here.");
  expect(projects).not.toHaveBeenCalled();
});
