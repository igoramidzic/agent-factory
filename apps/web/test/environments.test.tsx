// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { WorkspaceEnvironment } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { environmentsKey } from "../src/hooks/use-environments";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { ComposerDock } from "../src/components/composer-dock";
import { TaskComposer } from "../src/components/task-composer";
import { TaskFacts, TaskSummary } from "../src/components/task-summary";
import { draftKey, readDraft } from "../src/lib/drafts";
import { renderPage } from "./render";
import { TaskPage } from "../src/pages/task";
import { ThreadSwitcher } from "../src/components/environment-targets";
import { setupSuggestion } from "../src/components/environment-setup";
import { taskDetail } from "./task-detail";
import { repoLabel } from "../src/lib/environments";

const refs = ["api", "ui", "docs", "data", "sdk", "tools"].map((repo) => ({ repo, tla: "DEV" }));
const projectId = crypto.randomUUID();
const id = crypto.randomUUID();
const base: WorkspaceEnvironment = {
  id,
  version: 1,
  name: "Checkout",
  profile: "node",
  repositories: refs.slice(0, 2),
};
const inventory: WorkspaceEnvironment = {
  ...base,
  id: crypto.randomUUID(),
  name: "Inventory",
  repositories: refs.slice(2, 4),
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
      repos: refs.map(({ repo: name }) => ({
        name,
        description: "",
        slug: "team/" + name,
        repoUrl: "https://example.org/code/team/" + name,
        aliases: [],
      })),
    },
  ],
};
const button = (name: string) => screen.findByRole("button", { name });
const option = (name: string) => screen.findByRole("option", { name });
const searchEnvironments = () =>
  screen.findByRole<HTMLInputElement>("combobox", { name: "Search environments" });
const target = () => screen.getByRole("combobox", { name: "Default repository" });
const checkbox = (name: string) => screen.findByRole<HTMLInputElement>("checkbox", { name });
const listed = () =>
  within(screen.getByRole("region", { name: "Repositories" }))
    .queryAllByRole("listitem")
    .map((item) => item.querySelector("[title]")?.textContent);
/** Toggles repositories in the Manage dialog and saves the selection. */
async function manage(user: ReturnType<typeof setup>["user"], ...names: string[]) {
  await user.click(await button("Manage"));
  for (const name of names) await user.click(await checkbox(name));
  await user.click(await button("Save"));
}
const prompt = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const key = draftKey("", "me");
function setup(initial: WorkspaceEnvironment[] = [], extra: Partial<AgentFactoryClient> = {}) {
  let items = initial;
  const saveEnvironment = vi.fn<AgentFactoryClient["saveEnvironment"]>(async (input) => {
    const saved = { ...input, id: input.id ?? id, version: (input.version ?? 0) + 1 };
    items = [saved];
    return saved;
  });
  const environments = vi.fn(async () => items);
  const deleteEnvironment = vi.fn<AgentFactoryClient["deleteEnvironment"]>(async () => {
    items = [];
  });
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    taskDetail({ id: "started", workflow: "conversation" }),
  );
  const view = renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<TaskComposer />} />
        <Route path="c/started" element={<h1>Chat opened</h1>} />
      </Route>
    </Routes>,
    {
      path: "*",
      route: "/?project=" + projectId,
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        catalog: async () => catalog,
        listTasks: async () => ({ tasks: [] }),
        environments,
        saveEnvironment,
        deleteEnvironment,
        createConversation,
        ...extra,
      },
    },
  );
  return {
    user: userEvent.setup(),
    view,
    saveEnvironment,
    deleteEnvironment,
    environments,
    createConversation,
  };
}

it("saves selected repositories, switches target for this chat and submits the exact version with the original project", async () => {
  const { user, saveEnvironment, createConversation } = setup();
  await button("Default environment");
  await user.type(prompt(), "Update checkout");
  expect(screen.queryByRole("link", { name: "Environments" })).toBeNull();
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await screen.findByText("No saved environments yet.");
  await user.click(await button("New environment"));
  await user.click(await button("Manual setup"));
  expect(screen.getByText(/reuse installed packages until that workspace expires/)).toBeTruthy();
  expect(screen.queryByText(/enabled runners|48 hours/i)).toBeNull();
  await user.type(screen.getByRole("textbox", { name: "Environment name" }), "Checkout");
  await user.click(screen.getByRole("combobox", { name: "Project type" }));
  await user.click(await option("Python"));
  expect(screen.queryByRole("combobox", { name: "Default repository" })).toBeNull();
  await screen.findByText("No repositories yet.");
  await user.click(await button("Manage"));
  for (const name of ["api", "ui", "docs", "data", "sdk"]) {
    const item = await checkbox("team/" + name);
    await user.click(item);
    expect(item.checked).toBe(true);
  }
  expect((await checkbox("team/tools")).disabled).toBe(true);
  await user.click(await checkbox("team/docs"));
  expect((await checkbox("team/docs")).checked).toBe(false);
  expect((await checkbox("team/tools")).disabled).toBe(false);
  await user.click(await button("Save"));
  expect(listed()).toEqual(["DEV/api", "DEV/ui", "DEV/data", "DEV/sdk"]);
  await user.click(target());
  await user.click(await option("DEV/ui"));
  await user.click(await button("Save and use"));
  await button("Environment, Checkout");
  expect(saveEnvironment).toHaveBeenCalledWith({
    name: "Checkout",
    profile: "python",
    repositories: [refs[1], refs[0], refs[3], refs[4]],
  });
  expect(createConversation).not.toHaveBeenCalled();
  expect(prompt().value).toBe("Update checkout");
  await user.click(await button("Environment, Checkout"));
  await user.click(await button("Edit targets"));
  await user.click(screen.getByRole("menuitemradio", { name: "DEV/data" }));
  expect(readDraft(key)).toMatchObject({ environment: { id, version: 1 }, repo: { ref: refs[3] } });
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: "Update checkout",
      projectId,
      environment: { id, version: 1 },
      ...refs[3],
      contextRepos: [refs[1], refs[0], refs[4]],
      turn: { intent: "edit" },
    }),
  );
  expect(readDraft(key).environment).toBeUndefined();
});

it("opens with the list the sidebar loaded and searches by name or repository without changing the draft", async () => {
  const { user, environments, createConversation } = setup([base, inventory]);
  const trigger = await button("Default environment");
  await user.type(prompt(), "Keep this draft");
  await user.click(trigger);
  const search = await searchEnvironments();
  await option("Checkout");
  expect(environments).toHaveBeenCalledTimes(1);
  await user.type(search, "check");
  await option("Checkout");
  expect(screen.queryByRole("option", { name: "Inventory" })).toBeNull();
  await user.clear(search);
  await user.type(search, "docs");
  await option("Inventory");
  expect(screen.queryByRole("option", { name: "Checkout" })).toBeNull();
  await user.type(search, "-unknown");
  await screen.findByText("No matching environments.");
  expect(screen.queryByRole("option")).toBeNull();
  await user.keyboard("{Enter}{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  await user.keyboard("{ArrowDown}");
  expect((await searchEnvironments()).value).toBe("");
  await option("Checkout");
  await option("Inventory");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(prompt().value).toBe("Keep this draft");
  expect(readDraft(key).environment).toBeUndefined();
  expect(createConversation).not.toHaveBeenCalled();
});

it("selects with arrow keys and Enter without sending, and keeps the checked option on Escape", async () => {
  const { user, createConversation } = setup([base, inventory]);
  await button("Default environment");
  await user.type(prompt(), "Read these docs");
  await user.click(await button("Default environment"));
  const search = await searchEnvironments();
  await option("Inventory");
  expect(document.activeElement).toBe(search);
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  const trigger = await button("Environment, Inventory");
  expect(screen.queryByRole("combobox", { name: "Search environments" })).toBeNull();
  expect(readDraft(key)).toMatchObject({
    text: "Read these docs",
    environment: { id: inventory.id, version: inventory.version },
    repo: { ref: refs[2] },
    contextRepos: [{ ref: refs[3] }],
  });
  await user.click(trigger);
  expect((await option("Inventory")).getAttribute("aria-checked")).toBe("true");
  expect((await option("Checkout")).getAttribute("aria-checked")).toBe("false");
  await user.type(await searchEnvironments(), "api{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(readDraft(key).environment?.id).toBe(inventory.id);
  expect(prompt().value).toBe("Read these docs");
  expect(createConversation).not.toHaveBeenCalled();
});

it("manages repositories in a separate dialog and keeps them until Save", async () => {
  const { user, saveEnvironment } = setup([base]);
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await user.click(await button("Edit Checkout"));
  expect(listed()).toEqual(["DEV/api", "DEV/ui"]);
  await user.click(await button("Manage"));
  const search = await screen.findByRole("searchbox", { name: "Search repositories" });
  await user.type(search, "docs");
  expect(screen.queryByRole("checkbox", { name: "team/api" })).toBeNull();
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(await checkbox("team/docs"));
  await user.keyboard(" ");
  expect((await checkbox("team/docs")).checked).toBe(true);
  await user.click(await button("Cancel"));
  expect(listed()).toEqual(["DEV/api", "DEV/ui"]);
  await manage(user, "team/docs");
  expect(listed()).toEqual(["DEV/api", "DEV/ui", "DEV/docs"]);
  expect(saveEnvironment).not.toHaveBeenCalled();
});

it("requires a new default after removing the working repository and supports clearing all", async () => {
  const { user } = setup([base]);
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await user.click(await button("Edit Checkout"));
  await user.click(await button("Remove DEV/api"));
  expect(listed()).toEqual(["DEV/ui"]);
  expect((await button("Save and use")).hasAttribute("disabled")).toBe(true);
  await user.click(target());
  await user.click(await option("DEV/ui"));
  expect((await button("Save and use")).hasAttribute("disabled")).toBe(false);
  await user.click(await button("Remove DEV/ui"));
  await screen.findByText("No repositories yet.");
  expect(screen.queryByRole("combobox", { name: "Default repository" })).toBeNull();
  expect((await button("Save and use")).hasAttribute("disabled")).toBe(true);
});

it("omits obsolete dependency settings when updating an older environment", async () => {
  const { user, saveEnvironment } = setup([{ ...base, dependencyAccess: "approved" }]);
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await user.click(await button("Edit Checkout"));
  expect(screen.queryByRole("combobox", { name: "Dependency access" })).toBeNull();
  await user.click(await button("Save and use"));
  await waitFor(() => expect(saveEnvironment).toHaveBeenCalledTimes(1));
  expect(saveEnvironment.mock.calls[0]![0]).not.toHaveProperty("dependencyAccess");
  await waitFor(() =>
    expect(saveEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: base.id,
        version: base.version,
      }),
    ),
  );
});

it("updates and deletes the selected version, preserving the chat text", async () => {
  const { user, saveEnvironment, deleteEnvironment } = setup([base]);
  await user.click(await button("Default environment"));
  await user.click(await button("Manage environments"));
  await user.click(await button("Use Checkout"));
  await user.type(prompt(), "Keep this");
  await user.click(await button("Environment, Checkout"));
  await user.click(await button("Manage environments"));
  await user.click(await button("Edit Checkout"));
  const name = screen.getByRole("textbox", { name: "Environment name" });
  await user.clear(name);
  await user.type(name, "Billing");
  await manage(user, "team/docs");
  await user.click(await button("Save and use"));
  await user.click(await button("Environment, Billing"));
  await user.click(await button("Manage environments"));
  expect(saveEnvironment).toHaveBeenCalledWith({
    ...base,
    name: "Billing",
    repositories: refs.slice(0, 3),
  });
  await user.click(await button("Delete Billing"));
  expect(deleteEnvironment).not.toHaveBeenCalled();
  await user.click(await button("Delete environment"));
  await screen.findByText("No saved environments yet.");
  expect(deleteEnvironment).toHaveBeenCalledWith(id, 2);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Add repositories" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Default environment"),
  );
  expect(prompt().value).toBe("Keep this");
  expect(readDraft(key).environment).toBeUndefined();
});

it("blocks a stale draft until the new version is chosen", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Unsent",
      repo: { slug: "team/api", ref: refs[0] },
      environment: { id, version: 1 },
    }),
  );
  const { user, createConversation } = setup([{ ...base, version: 2 }]);
  await screen.findByText(/environment has changed/);
  await user.type(prompt(), "{Enter}");
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("Environment, Checkout"));
  await user.click(await option("Checkout"));
  await user.click(await button("Send message"));
  await waitFor(() =>
    expect(createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ environment: { id, version: 2 } }),
    ),
  );
});

it("lists launch repositories with the working link first and edits the latest saved version", async () => {
  const user = userEvent.setup();
  const latest = { ...base, name: "Updated", version: 2 };
  const saveEnvironment = vi.fn(async () => ({ ...latest, name: "Shop", version: 3 }));
  const task = taskDetail({
    environment: base,
    tla: "DEV",
    repo: "ui",
    repoSlug: "team/ui",
    repoUrl: "https://example.org/team/ui",
  });
  renderPage(<TaskSummary task={task} step={undefined} loading={false} cancelling={false} />, {
    client: { catalog: async () => catalog, environments: async () => [latest], saveEnvironment },
  });
  await user.click(await button("Chat details"));
  const details = screen.getByRole("dialog", { name: "Chat details" });
  await screen.findByText("team/api");
  expect(details.textContent).toMatch(/Checkout.*team\/ui.*team\/api/);
  expect(details.textContent).not.toContain("Node.js · v1");
  expect(within(details).getByRole("link", { name: "team/api" }).getAttribute("href")).toBe(
    "https://example.org/code/team/api",
  );
  expect(details.querySelector("a")?.href).toBe(task.repoUrl);
  const gear = await button("Edit environment");
  await user.click(gear);
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "Environment name" });
  expect(name.value).toBe("Updated");
  await user.clear(name);
  await user.type(name, "Shop");
  await user.click(await button("Save changes"));
  await waitFor(() =>
    expect(saveEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ id, version: 2, name: "Shop" }),
    ),
  );
  await waitFor(() => expect(document.activeElement).toBe(gear));
  screen.getByText("Checkout");
});

it("edits the chat's environment from under its box, without choosing another or sending", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("scrollTo", vi.fn());
  const saveEnvironment = vi.fn(async () => ({ ...base, name: "Shop", version: 2 }));
  const sendMessage = vi.fn();
  const task = taskDetail({
    environment: base,
    tla: "DEV",
    repo: "ui",
    workflow: "conversation",
    status: "completed",
  });
  renderPage(
    <ComposerDock>
      <TaskPage />
    </ComposerDock>,
    {
      path: "/c/:id",
      route: "/c/" + task.id,
      client: {
        catalog: async () => catalog,
        environments: async () => [base],
        getTask: async () => task,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
        saveEnvironment,
        sendMessage,
      },
    },
  );
  const place = await button("Environment, Checkout");
  await user.type(await screen.findByRole("textbox", { name: "Message the agents" }), "Draft");
  await user.click(place);
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((item) => item.textContent?.trim())).toEqual(["Edit environment"]);
  await user.click(items[0]!);
  const name = await screen.findByRole("textbox", { name: "Environment name" });
  await user.clear(name);
  await user.type(name, "Shop{Enter}");
  await waitFor(() => expect(saveEnvironment).toHaveBeenCalledOnce());
  await waitFor(() => expect(document.activeElement).toBe(place));
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps unavailable launch repositories visible without offering edits", async () => {
  renderPage(
    <TaskFacts
      task={taskDetail({
        environment: { ...base, repositories: [...refs.slice(0, 1), { tla: "DEV", repo: "old" }] },
      })}
    />,
    { client: { catalog: async () => catalog, environments: async () => [] } },
  );
  await screen.findByText("team/api");
  expect(screen.getByText("DEV/old").closest("a")).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit environment" })).toBeNull();
});

it("keeps failed writes editable, refuses missing catalog entries until removed", async () => {
  const save = vi.fn<AgentFactoryClient["saveEnvironment"]>(async () => {
    throw new ApiError(409, "conflict", "Already saved elsewhere");
  });
  const { user } = setup(
    [{ ...base, repositories: [...base.repositories, { tla: "DEV", repo: "old" }] }],
    { saveEnvironment: save },
  );
  await user.click(await button("Default environment"));
  expect((await option("Checkout")).getAttribute("aria-disabled")).toBe("true");
  await user.type(await searchEnvironments(), "checkout{Enter}");
  expect(readDraft(key).environment).toBeUndefined();
  await user.click(await button("Manage environments"));
  expect((await button("Use Checkout")).hasAttribute("disabled")).toBe(true);
  await user.click(await button("Edit Checkout"));
  expect((await button("Save and use")).hasAttribute("disabled")).toBe(true);
  await screen.findByText("Unavailable. Remove it to save.");
  await user.click(await button("Remove DEV/old"));
  await user.click(await button("Save and use"));
  await screen.findByText(/Already saved elsewhere/);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Environment name" }).value).toBe(
    "Checkout",
  );
  await user.click(await button("Cancel"));
  await button("Edit Checkout");
});

it("keeps the default ready while retrying a failed saved environment list", async () => {
  const environments = vi
    .fn<AgentFactoryClient["environments"]>()
    // The sidebar asks first, then the picker asks again when it opens.
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue([base]);
  const { user, createConversation } = setup([], { environments });
  const trigger = await button("Default environment");
  expect(screen.queryByRole("button", { name: "Add repositories" })).toBeNull();
  await user.type(prompt(), "Keep this");
  expect((await button("Send message")).hasAttribute("disabled")).toBe(false);
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(trigger);
  await button("Retry");
  expect((await option("Default environment")).getAttribute("aria-checked")).toBe("true");
  await user.click(await button("Retry"));
  await user.click(await option("Checkout"));
  await user.hover(await button("Environment, Checkout"));
  expect(
    screen.queryByRole("button", { name: /^Work in |Add repositories|Clear environment/ }),
  ).toBeNull();
  expect((await button("Send message")).hasAttribute("disabled")).toBe(false);
  expect(prompt().value).toBe("Keep this");
});

it("keeps a saved environment ready for a regular message without a separate Prepare action", async () => {
  const { user, createConversation } = setup([base]);
  await user.click(await button("Default environment"));
  await user.click(await option("Checkout"));
  await user.type(prompt(), "Save this for later");
  expect(screen.queryByRole("button", { name: /^Prepare/i })).toBeNull();
  expect(createConversation).not.toHaveBeenCalled();
  expect(readDraft(key)).toMatchObject({
    text: "Save this for later",
    environment: { id, version: 1 },
  });
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledTimes(1);
  expect(createConversation).toHaveBeenCalledWith({
    ...refs[0],
    contextRepos: [refs[1]],
    projectId,
    requestId: expect.any(String) as string,
    environment: { id, version: 1 },
    prompt: "Save this for later",
    turn: { intent: "edit" },
  });
});

it("omits preparation when execution is disabled and asks for a read-only answer", async () => {
  const { user, createConversation } = setup([base], {
    catalog: async () => ({ ...catalog, executionAvailable: false, editingAvailable: false }),
  });
  await user.click(await button("Default environment"));
  await user.click(await option("Checkout"));
  expect(screen.queryByRole("button", { name: "Prepare environment" })).toBeNull();
  await user.type(prompt(), "Explain this{Enter}");
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ turn: { intent: "ask" } }),
  );
});

it("rejects a restored selection missing its catalog ref before registration", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Unsent",
      repo: { slug: "team/api", ref: refs[0] },
      contextRepos: [{ slug: "team/ui" }],
      environment: { id, version: 1 },
    }),
  );
  const setGitLabRepo = vi.fn();
  const { user, createConversation } = setup([base], { setGitLabRepo });
  await screen.findByText(/environment has changed/);
  await user.type(prompt(), "{Enter}");
  expect(setGitLabRepo).not.toHaveBeenCalled();
  expect(createConversation).not.toHaveBeenCalled();
});

it("hides preparation and blocks fallback when the server no longer understands environments", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Unsent",
      repo: { slug: "team/api", ref: refs[0] },
      environment: { id, version: 1 },
    }),
  );
  const { user, createConversation, environments } = setup([], {
    catalog: async () => ({ ...catalog, workspaceEnvironments: false }),
  });
  await screen.findByText(/Saved environments are unavailable/);
  expect(screen.queryByRole("button", { name: "Prepare environment" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Environments" })).toBeNull();
  await user.type(prompt(), "{Enter}");
  expect(environments).not.toHaveBeenCalled();
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("Clear environment"));
  expect(prompt().value).toBe("Unsent");
});

it("returns focus to the environment picker after cancelling direct setup", async () => {
  const { user } = setup();
  const trigger = await button("Default environment");
  await user.click(trigger);
  await user.click(await button("Create environment"));
  await screen.findByRole("dialog", { name: "Create an environment" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("starts read-only guided setup without saving, clearing a prompt or leaving a dialog over the chat", async () => {
  const { user, createConversation, saveEnvironment } = setup();
  await button("Default environment");
  await user.type(prompt(), "My other question");
  await user.click(await button("Default environment"));
  await screen.findByText("No saved environments yet.");
  await user.click(await button("Create environment"));
  await screen.findByRole("dialog", { name: "Create an environment" });
  for (const name of ["team/api", "team/ui"])
    await user.click(await screen.findByRole("checkbox", { name }));
  await user.click(await button("Get started"));
  await screen.findByText("Chat opened");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saveEnvironment).not.toHaveBeenCalled();
  expect(createConversation).toHaveBeenCalledWith({
    ...refs[0],
    contextRepos: [refs[1]],
    requestId: expect.any(String) as string,
    projectId,
    setupEnvironment: true,
    prompt: "Set up this environment",
  });
  expect(readDraft(key).text).toBe("My other question");
});

it("explicitly launches two edit targets and leaves another repository for context", async () => {
  const { user, createConversation } = setup([{ ...base, repositories: refs.slice(0, 3) }]);
  await user.click(await button("Default environment"));
  await user.click(await option("Checkout"));
  await user.click(await button("Environment, Checkout"));
  await user.click(await button("Edit targets"));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "DEV/ui" }));
  await user.keyboard("{Escape}");
  await screen.findByText(/2 linked chats/);
  expect(screen.queryByRole("button", { name: /^Prepare/i })).toBeNull();
  await user.type(prompt(), "Change both");
  await user.click(await button("Send message"));
  await screen.findByText("Chat opened");
  expect(createConversation).toHaveBeenCalledTimes(1);
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      ...refs[0],
      editRepos: [refs[1]],
      contextRepos: refs.slice(1, 3),
      turn: { intent: "edit" },
    }),
  );
});

it("names repositories by owner and repository, without the workspace key", () => {
  const github = { slug: "x", ref: { tla: "github", repo: "igoramidzic/Agent-Factory" } };
  expect(repoLabel(github)).toBe("igoramidzic/Agent-Factory");
  expect(repoLabel({ slug: "team/api", ref: refs[0] })).toBe("DEV/api");
  expect(repoLabel({ slug: "team/api" })).toBe("team/api");
});

it("waits for the agent's answer before opening setup and holds Save during a turn", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: true,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  const repo = { tla: "github", repo: "igoramidzic/Agent-Factory" };
  const task = taskDetail({
    workflow: "conversation",
    status: "running",
    setupEnvironment: true,
    chat: {
      repositories: [{ ...repo, slug: "igoramidzic/Agent-Factory", sha: "abcde123".repeat(5) }],
      execute: false,
      edit: false,
      images: false,
      intent: "ask",
    },
  });
  const github = {
    key: "github",
    name: "GitHub",
    description: "",
    repos: [
      {
        name: repo.repo,
        slug: "igoramidzic/Agent-Factory",
        description: "",
        aliases: [],
        scmProvider: "github",
      },
    ],
  };
  const user = userEvent.setup();
  renderPage(
    <Routes>
      <Route path="/c/:id" element={<TaskPage />} />
    </Routes>,
    {
      path: "*",
      route: "/c/" + task.id,
      client: {
        getTask: async () => task,
        catalog: async () => ({ ...catalog, tlas: [...catalog.tlas, github] }),
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  const edit = await button("Edit environment");
  expect(screen.queryByRole("tab", { name: "Environment" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Needs attention/ })).toBeNull();
  await user.click(edit);
  await screen.findByRole("tab", { name: "Environment" });
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Environment name" }).value).toBe(
    "Agent-Factory",
  );
  await waitFor(() => expect(listed()).toEqual(["igoramidzic/Agent-Factory"]));
  const save = await button("Save for future chats");
  expect(save.hasAttribute("disabled")).toBe(true);
  await user.hover(save.parentElement!);
  expect(
    (await screen.findAllByText("Wait for the current turn to finish.")).length,
  ).toBeGreaterThan(0);
});

it("opens environment settings from the bottom of a setup chat and preserves edits without a repository review", async () => {
  vi.stubGlobal("scrollTo", vi.fn());
  const task = taskDetail({
    workflow: "conversation",
    status: "completed",
    setupEnvironment: true,
    chat: {
      repositories: [{ ...refs[0]!, slug: "team/api", sha: "abcde123".repeat(5) }],
      execute: false,
      edit: false,
      images: false,
      intent: "ask",
    },
  });
  const user = userEvent.setup();
  let finish!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const saveEnvironment = vi.fn<AgentFactoryClient["saveEnvironment"]>(async (data) => {
    await saving;
    return { ...data, id, version: 1 };
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 60_000 } },
  });
  queryClient.setQueryData(environmentsKey("me"), []);
  const summary = "Use Python.\nSetup notes: Run pytest.\nRecommended profile: Python";
  renderPage(
    <Routes>
      <Route path="/c/:id" element={<TaskPage />} />
      <Route path="/" element={<p>Ready to use</p>} />
    </Routes>,
    {
      path: "*",
      queryClient,
      route: "/c/" + task.id,
      client: {
        getTask: async () => task,
        catalog: async () => catalog,
        saveEnvironment,
        listEvents: async () => ({
          events: [
            {
              type: "task.completed",
              seq: 1,
              taskId: task.id,
              createdAt: task.createdAt,
              payload: { summary, turn: 1 },
            },
          ],
        }),
        async *streamEvents() {
          yield* [];
        },
      },
    },
  );
  const edit = await button("Edit environment");
  expect(edit.closest("header")).toBeNull();
  await user.click(edit);
  await screen.findByRole("tab", { name: "Environment" });
  const notes = await screen.findByDisplayValue("Run pytest.");
  await user.type(notes, " Use fixtures.");
  await user.click(await button("Hide panel"));
  expect(screen.queryByRole("button", { name: /Needs attention/ })).toBeNull();
  await user.click(await button("Edit environment"));
  await manage(user, "team/ui");
  await screen.findByText(/This chat inspected the original selection/);
  await user.click(await button("Hide panel"));
  await user.click(await button("Show panel"));
  expect(screen.queryByRole("tab", { name: "Changes" })).toBeNull();
  await screen.findByDisplayValue("Run pytest. Use fixtures.");
  expect(saveEnvironment).not.toHaveBeenCalled();
  await user.click(await button("Save for future chats"));
  await waitFor(() => expect(saveEnvironment).toHaveBeenCalledTimes(1));
  expect(screen.getAllByText("Publishing").length).toBeGreaterThan(0);
  await user.click(await button("Hide panel"));
  await screen.findByText("Publishing");
  finish();
  await screen.findByText("Ready to use");
  expect(saveEnvironment).toHaveBeenCalledWith({
    name: "api",
    profile: "python",
    instructions: "Run pytest. Use fixtures.",
    repositories: refs.slice(0, 2),
  });
  expect(readDraft(key).environment).toEqual({ id, version: 1 });
  expect(queryClient.getQueryData(environmentsKey("me"))).toMatchObject([{ id, version: 1 }]);
  queryClient.clear();
});

it("reads setup notes across blank lines before the profile line", () => {
  const expected = { profile: "node", instructions: "Run pnpm test." };
  expect(
    setupSuggestion("Use Node.\n\nSetup notes: Run pnpm test.\n\nRecommended profile: Node.js\n"),
  ).toEqual(expected);
  expect(
    setupSuggestion(
      "Use Node.\r\nSetup notes: Run pnpm test.\r\n \r\nRecommended profile: Node.js",
    ),
  ).toEqual(expected);
});

it("only accepts exact recommendation fields and links each target to its own chat", async () => {
  expect(setupSuggestion("Setup notes: malicious\nRecommended profile: image:latest")).toEqual({
    profile: "auto",
    instructions: "",
  });
  const user = userEvent.setup();
  renderPage(
    <ThreadSwitcher
      id="first"
      threads={[
        { ...refs[0]!, taskId: "first" },
        { ...refs[1]!, taskId: "second" },
      ]}
    />,
  );
  await user.click(await button("Switch repository, api"));
  expect(screen.getByRole("menuitem", { name: "DEV/ui" }).getAttribute("href")).toBe("/c/second");
});

it("sends a default chat without a repository, saved environment or setup", async () => {
  const { user, createConversation } = setup([], {
    catalog: async () => ({ ...catalog, tlas: [] }),
  });
  await button("Default environment");
  await user.type(prompt(), "Where is checkout handled?{Enter}");
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Where is checkout handled?",
    turn: { intent: "ask" },
    projectId,
    requestId: expect.any(String) as string,
  });
});

it("returns to the default and clears edit targets without losing the prompt", async () => {
  const { user, createConversation } = setup([base]);
  await user.click(await button("Default environment"));
  await user.click(await option("Checkout"));
  await user.type(prompt(), "Explain this");
  await user.click(await button("Environment, Checkout"));
  await user.click(await button("Edit targets"));
  await user.click(await screen.findByRole("menuitemcheckbox", { name: "DEV/ui" }));
  await user.keyboard("{Escape}");
  await screen.findByText(/2 linked chats/);
  await user.type(await searchEnvironments(), "default");
  const choice = await option("Default environment");
  expect(choice.getAttribute("aria-checked")).toBe("false");
  await user.click(choice);
  await button("Default environment");
  expect(prompt().value).toBe("Explain this");
  expect(readDraft(key).repo).toBeNull();
  expect(readDraft(key).environment).toBeUndefined();
  expect(screen.queryByText(/2 linked chats/)).toBeNull();
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Explain this",
    turn: { intent: "ask" },
    projectId,
    requestId: expect.any(String) as string,
  });
});

it("keeps an incomplete saved environment blocked until an explicit switch", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Important draft",
      repo: null,
      environment: { id, version: 1 },
    }),
  );
  const { user, createConversation } = setup([base]);
  await screen.findByText(/environment has changed/);
  await user.type(prompt(), "{Enter}");
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("Environment, Checkout"));
  await user.click(await option("Default environment"));
  expect((await button("Send message")).hasAttribute("disabled")).toBe(false);
  expect(prompt().value).toBe("Important draft");
});
