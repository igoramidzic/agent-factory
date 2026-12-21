// @vitest-environment jsdom
import type { AgentFactoryClient } from "@af/client/browser";
import type { CatalogResponse, WorkspaceEnvironment } from "@af/core/api-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { SettingsPage } from "../src/pages/settings";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs"].map((repo) => ({ repo, tla: "DEV" }));
const checkout: WorkspaceEnvironment = {
  id: crypto.randomUUID(),
  version: 1,
  name: "Checkout",
  profile: "node",
  repositories: refs.slice(0, 2),
};
const docs: WorkspaceEnvironment = {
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

function Where() {
  const location = useLocation();
  return <output aria-label="Location">{location.pathname + location.search}</output>;
}

function setup(extra: Partial<AgentFactoryClient> = {}) {
  let items = [checkout, docs];
  const environments = vi.fn(async () => items);
  const saveEnvironment = vi.fn<AgentFactoryClient["saveEnvironment"]>(async (input) => {
    const saved = { ...input, id: input.id!, version: input.version! + 1 };
    items = items.map((item) => (item.id === saved.id ? saved : item));
    return saved;
  });
  const deleteEnvironment = vi.fn<AgentFactoryClient["deleteEnvironment"]>(async (id) => {
    items = items.filter((item) => item.id !== id);
  });
  renderPage(
    <Routes>
      <Route path="settings/environments" element={<SettingsPage />} />
      <Route path="c/:id" element={<Where />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    {
      path: "*",
      route: "/settings/environments",
      client: {
        catalog: async () => catalog,
        listTasks: async () => ({ tasks: [] }),
        environments,
        saveEnvironment,
        deleteEnvironment,
        ...extra,
      },
    },
  );
  return { user: userEvent.setup(), environments, saveEnvironment, deleteEnvironment };
}

const rows = () =>
  within(screen.getByRole("list", { name: "Environments" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

it("lists saved environments with their repositories and searches by name or repository", async () => {
  const { user } = setup();
  screen.getByRole("heading", { level: 1, name: "Environments" });
  await screen.findByText("Checkout");
  expect(rows()).toEqual(["CheckoutDEV/api, DEV/uiPrivate", "Docs siteacme/docsPrivate"]);
  const search = screen.getByRole("searchbox", { name: "Search environments" });
  await user.type(search, "ACME");
  expect(rows()).toEqual(["Docs siteacme/docsPrivate"]);
  await user.clear(search);
  await user.type(search, "nothing");
  screen.getByText("No matching environments.");
});

it("creates an environment in place and only opens its setup chat once started", async () => {
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    taskDetail({ id: "setup", workflow: "conversation" }),
  );
  const { user } = setup({ createConversation });
  const create = await screen.findByRole("button", { name: "Create environment" });
  await user.click(create);
  const dialog = within(await screen.findByRole("dialog", { name: "Create an environment" }));
  // Opening the dialog stays on settings, behind it.
  screen.getByRole("heading", { level: 1, name: "Environments", hidden: true });
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(create));
  expect(createConversation).not.toHaveBeenCalled();

  await user.click(create);
  await screen.findByRole("dialog", { name: "Create an environment" });
  await user.click(await screen.findByRole("checkbox", { name: "team/api" }));
  await user.click(screen.getByRole("button", { name: "Get started" }));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/c/setup"),
  );
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ ...refs[0], setupEnvironment: true }),
  );
});

it("saves a manual setup from settings without leaving the page", async () => {
  const { user, environments } = setup();
  const created: WorkspaceEnvironment = { ...docs, id: crypto.randomUUID(), name: "Tools" };
  const saveEnvironment = vi.fn<AgentFactoryClient["saveEnvironment"]>(async () => created);
  environments.mockResolvedValue([checkout, docs, created]);
  cleanup();
  setup({ saveEnvironment, environments });
  await user.click(await screen.findByRole("button", { name: "Create environment" }));
  await user.click(await screen.findByRole("checkbox", { name: "team/api" }));
  await user.click(screen.getByRole("button", { name: "Manual setup" }));
  await user.type(screen.getByRole("textbox", { name: "Environment name" }), "Tools");
  await user.click(screen.getByRole("button", { name: "Save environment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveEnvironment).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Tools", repositories: [refs[0]] }),
  );
  screen.getByRole("heading", { level: 1, name: "Environments" });
  await screen.findByText("Tools");
});

it("edits an environment from its menu and returns focus to the menu button", async () => {
  const { user, saveEnvironment } = setup();
  const menu = await screen.findByRole("button", { name: "Checkout options" });
  await user.click(menu);
  await user.click(await screen.findByRole("menuitem", { name: "Edit" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit environment" }));
  const name = dialog.getByRole("textbox", { name: "Environment name" });
  await user.clear(name);
  await user.type(name, "Checkout v2");
  await user.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveEnvironment).toHaveBeenCalledWith(
    expect.objectContaining({ id: checkout.id, version: 1, name: "Checkout v2", profile: "node" }),
  );
  await screen.findByText("Checkout v2");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Checkout v2 options" }),
    ),
  );
});

it("confirms before deleting, keeps the row after a failure and removes it on retry", async () => {
  const deleteEnvironment = vi
    .fn<AgentFactoryClient["deleteEnvironment"]>()
    .mockRejectedValueOnce(new Error("Server unavailable"))
    .mockResolvedValue(undefined);
  const { user, environments } = setup({ deleteEnvironment });
  environments.mockResolvedValueOnce([checkout, docs]).mockResolvedValue([checkout]);
  await user.click(await screen.findByRole("button", { name: "Docs site options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Delete environment?" }));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleteEnvironment).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Docs site options" }));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const again = within(await screen.findByRole("dialog", { name: "Delete environment?" }));
  await user.click(again.getByRole("button", { name: "Delete environment" }));
  await again.findByText("Server unavailable");
  expect(screen.getByText("Docs site", { selector: "span" })).toBeTruthy();
  await user.click(again.getByRole("button", { name: "Delete environment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(deleteEnvironment).toHaveBeenLastCalledWith(docs.id, 3);
  expect(rows()).toEqual(["CheckoutDEV/api, DEV/uiPrivate"]);
});

it("handles an empty list, a failed list and a server without saved environments", async () => {
  const environments = vi
    .fn<AgentFactoryClient["environments"]>()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue([]);
  const { user } = setup({ environments });
  await screen.findByText("Offline");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No saved environments yet.");
});

it("says when saved environments are unavailable", async () => {
  const environments = vi.fn();
  setup({ catalog: async () => ({ ...catalog, workspaceEnvironments: false }), environments });
  await screen.findByText("Saved environments are unavailable here.");
  expect(environments).not.toHaveBeenCalled();
});
