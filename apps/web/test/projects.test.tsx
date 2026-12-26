// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { CatalogResponse, Project, TaskDetailDto } from "@af/core/api-contract";
import { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { ComposerDock } from "../src/components/composer-dock";
import { ThreadSwitcher } from "../src/components/thread-switcher";
import { setupSuggestion } from "../src/components/project-setup";
import { ProjectDialog } from "../src/components/projects";
import { TaskComposer } from "../src/components/task-composer";
import { TaskDetails, TaskFacts, TaskSummary } from "../src/components/task-summary";
import { projectsKey } from "../src/hooks/use-projects";
import { draftKey, readDraft } from "../src/lib/drafts";
import { repoLabel } from "../src/lib/projects";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs", "data", "sdk", "tools"].map((repo) => ({ repo, tla: "DEV" }));
const id = crypto.randomUUID();
const base: Project = {
  id,
  version: 1,
  name: "Checkout",
  profile: "node",
  repositories: refs.slice(0, 2),
};
const inventory: Project = {
  ...base,
  id: crypto.randomUUID(),
  name: "Inventory",
  repositories: refs.slice(2, 4),
};
/** One that needs no code. */
const offsite: Project = {
  id: crypto.randomUUID(),
  version: 1,
  name: "Offsite",
  profile: "auto",
  repositories: [],
};
const catalog: CatalogResponse = {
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
const field = (name: string) =>
  screen.findByRole<HTMLInputElement | HTMLTextAreaElement>("textbox", { name });
const searchProjects = () =>
  screen.findByRole<HTMLInputElement>("combobox", { name: "Search projects" });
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
async function pick(user: ReturnType<typeof setup>["user"], name: string) {
  await user.click(await button("No project"));
  await user.click(await option(name));
}
const prompt = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const key = draftKey("", "me");
const save = (existing: Project[] = []) => {
  let items = existing;
  return {
    projects: vi.fn<AgentFactoryClient["projects"]>(async () => items),
    saveProject: vi.fn<AgentFactoryClient["saveProject"]>(async (input) => {
      const saved: Project = {
        profile: "auto",
        repositories: [],
        ...input,
        id: input.id ?? id,
        version: (input.version ?? 0) + 1,
      };
      items = [...items.filter((item) => item.id !== saved.id), saved];
      return saved;
    }),
  };
};
function Place() {
  const { pathname, search } = useLocation();
  return <output aria-label="Location">{pathname + search}</output>;
}
/** The new chat page, beside the sidebar. */
function setup(initial: Project[] = [], extra: Partial<AgentFactoryClient> = {}, route = "/") {
  const { projects, saveProject } = save(initial);
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    taskDetail({ id: "started", workflow: "conversation" }),
  );
  const view = renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<TaskComposer />} />
        <Route path="c/started" element={<h1>Chat opened</h1>} />
        <Route path="*" element={<Place />} />
      </Route>
    </Routes>,
    {
      path: "*",
      route,
      client: {
        async *streamTaskUpdates() {
          yield { kind: "sync" };
        },
        catalog: async () => catalog,
        listTasks: async () => ({ tasks: [] }),
        projects,
        saveProject,
        createConversation,
        ...extra,
      },
    },
  );
  return { user: userEvent.setup(), view, saveProject, projects, createConversation };
}
/** The project dialog on its own. */
function dialog(project?: Project, extra: Partial<AgentFactoryClient> = {}) {
  const { projects, saveProject } = save(project && [project]);
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    taskDetail({ id: "setup", workflow: "conversation" }),
  );
  const onClose = vi.fn();
  const onSaved = vi.fn();
  function Page() {
    return (
      <>
        <ProjectDialog
          {...(project && { project })}
          catalog={catalog}
          trigger={useRef(null)}
          onClose={onClose}
          onSaved={onSaved}
        />
        <Place />
      </>
    );
  }
  renderPage(<Page />, {
    path: "*",
    client: {
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
      projects,
      saveProject,
      createConversation,
      ...extra,
    },
  });
  return { user: userEvent.setup(), saveProject, createConversation, onClose, onSaved };
}

it("creates a project, works in another of its repositories for this chat and sends to it", async () => {
  const { user, saveProject, createConversation } = setup();
  await user.click(await button("No project"));
  await screen.findByText("No projects yet.");
  await user.keyboard("{Escape}");
  await user.type(prompt(), "Update checkout");
  await user.click(await button("No project"));
  await user.click(
    within(screen.getByRole("dialog", { name: "Choose a project" })).getByRole("option", {
      name: "New project",
    }),
  );
  await user.type(await field("Name"), "Checkout");
  await user.type(await field("Instructions"), " Run pnpm test. ");
  // There is no toolchain to pick, or setup to suggest, without a repository.
  expect(screen.queryByRole("combobox", { name: "Project type" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Suggest a setup" })).toBeNull();
  await user.click(await button("Manage"));
  for (const name of ["api", "ui", "docs", "data", "sdk"]) {
    const item = await checkbox("team/" + name);
    await user.click(item);
    expect(item.checked).toBe(true);
  }
  expect((await checkbox("team/tools")).disabled).toBe(true);
  await user.click(await checkbox("team/docs"));
  expect((await checkbox("team/tools")).disabled).toBe(false);
  await user.click(await button("Save"));
  expect(listed()).toEqual(["DEV/api", "DEV/ui", "DEV/data", "DEV/sdk"]);
  await user.click(target());
  await user.click(await option("DEV/ui"));
  await user.click(screen.getByRole("combobox", { name: "Project type" }));
  await user.click(await option("Python"));
  await user.click(await button("Create project"));
  await button("Project, Checkout");
  expect(saveProject).toHaveBeenCalledWith({
    name: "Checkout",
    profile: "python",
    instructions: "Run pnpm test.",
    repositories: [refs[1], refs[0], refs[3], refs[4]],
  });
  expect(createConversation).not.toHaveBeenCalled();
  expect(prompt().value).toBe("Update checkout");

  await user.click(await button("Project, Checkout"));
  await user.click(await screen.findByRole("option", { name: /^Start in / }));
  await user.click(screen.getByRole("menuitemradio", { name: "DEV/data" }));
  expect(readDraft(key)).toMatchObject({ project: id, repo: { ref: refs[3] } });
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Update checkout",
    projectId: id,
    ...refs[3],
    contextRepos: [refs[1], refs[0], refs[4]],
    turn: { intent: "edit" },
    requestId: expect.any(String) as string,
  });
  expect(readDraft(key).project).toBeUndefined();
});

it("starts a chat in a project that has only a name", async () => {
  const { user, saveProject, createConversation } = setup(
    [],
    { catalog: async () => ({ ...catalog, autoSelectAvailable: true }) },
    "/?projects=new",
  );
  await user.type(await field("Name"), "Offsite{Enter}");
  await button("Project, Offsite");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saveProject).toHaveBeenCalledWith({ name: "Offsite", profile: "auto", repositories: [] });
  await user.type(prompt(), "Compare trains and flights{Enter}");
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Compare trains and flights",
    projectId: id,
    // It can still find a repository should it need one.
    turn: { intent: "ask", autoSelect: true },
    requestId: expect.any(String) as string,
  });
});

it("opens with the list the sidebar loaded and searches by name or repository without changing the draft", async () => {
  const { user, projects, createConversation } = setup([base, inventory]);
  const trigger = await button("No project");
  await user.type(prompt(), "Keep this draft");
  await user.click(trigger);
  const search = await searchProjects();
  await option("Checkout");
  expect(projects).toHaveBeenCalledTimes(1);
  await user.type(search, "check");
  await option("Checkout");
  expect(screen.queryByRole("option", { name: "Inventory" })).toBeNull();
  await user.clear(search);
  await user.type(search, "docs");
  await option("Inventory");
  expect(screen.queryByRole("option", { name: "Checkout" })).toBeNull();
  await user.type(search, "-unknown");
  await screen.findByText("No matching projects.");
  expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual([
    "New project",
    "Manage projects",
  ]);
  await user.keyboard("{Enter}{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  await user.keyboard("{ArrowDown}");
  expect((await searchProjects()).value).toBe("");
  await option("Checkout");
  await option("Inventory");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(prompt().value).toBe("Keep this draft");
  expect(readDraft(key).project).toBeUndefined();
  expect(createConversation).not.toHaveBeenCalled();
});

it("selects with arrow keys and Enter without sending, and keeps the checked option on Escape", async () => {
  const { user, createConversation } = setup([base, inventory]);
  await button("No project");
  await user.type(prompt(), "Read these docs");
  await user.click(await button("No project"));
  const search = await searchProjects();
  await option("Inventory");
  expect(document.activeElement).toBe(search);
  const highlighted = () => screen.queryByRole("option", { selected: true });
  expect(highlighted()).toBeNull();
  await user.keyboard("{ArrowDown}");
  expect(highlighted()).toBe(await option("No project"));
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  const trigger = await button("Project, Inventory");
  expect(screen.queryByRole("combobox", { name: "Search projects" })).toBeNull();
  expect(readDraft(key)).toMatchObject({
    text: "Read these docs",
    project: inventory.id,
    repo: { ref: refs[2] },
    contextRepos: [{ ref: refs[3] }],
  });
  await user.click(trigger);
  expect((await option("Inventory")).getAttribute("aria-checked")).toBe("true");
  expect((await option("Checkout")).getAttribute("aria-checked")).toBe("false");
  await user.type(await searchProjects(), "api{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(readDraft(key).project).toBe(inventory.id);
  expect(prompt().value).toBe("Read these docs");
  expect(createConversation).not.toHaveBeenCalled();
});

it("manages repositories in a separate dialog and keeps them until Save", async () => {
  const { user, saveProject } = dialog(base);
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
  expect(saveProject).not.toHaveBeenCalled();
});

it("names a new project after the first repository picked, unless it has a name", async () => {
  const { user } = dialog();
  const name = await field("Name");
  await manage(user, "team/ui", "team/api");
  expect(name.value).toBe("ui");
  await user.clear(name);
  await user.click(await button("Remove DEV/ui"));
  expect(name.value).toBe("");
  await user.type(name, "Website");
  await manage(user, "team/docs");
  expect(name.value).toBe("Website");
});

it("keeps the name of a saved project empty while it is being changed", async () => {
  const { user } = dialog(base);
  const name = await field("Name");
  await user.clear(name);
  await manage(user, "team/docs");
  expect(name.value).toBe("");
});

it("says when fields are out of sight below, and scrolls to them", async () => {
  let see: (visible: boolean) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        see = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  const scrollBy = vi.fn();
  Element.prototype.scrollBy = scrollBy;
  const { user } = dialog(base);
  await field("Name");
  expect(screen.queryByRole("button", { name: "More below" })).toBeNull();
  act(() => see(false));
  await user.click(await button("More below"));
  expect(scrollBy).toHaveBeenCalledTimes(1);
  act(() => see(true));
  expect(screen.queryByRole("button", { name: "More below" })).toBeNull();
  vi.unstubAllGlobals();
});

it("asks for a new default after removing the working repository, and allows none at all", async () => {
  const { user, saveProject } = dialog(base);
  const submit = await button("Save changes");
  await user.click(await button("Remove DEV/api"));
  expect(listed()).toEqual(["DEV/ui"]);
  expect(submit.hasAttribute("disabled")).toBe(true);
  await user.click(target());
  await user.click(await option("DEV/ui"));
  expect(submit.hasAttribute("disabled")).toBe(false);
  await user.click(await button("Remove DEV/ui"));
  await screen.findByText(/A chat can still find one/);
  expect(screen.queryByRole("combobox", { name: "Default repository" })).toBeNull();
  await user.click(submit);
  await waitFor(() => expect(saveProject).toHaveBeenCalledWith({ ...base, repositories: [] }));
});

it("opens an older draft with what its project holds now", async () => {
  // Saved when projects were environments, and this one had another repository.
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Unsent",
      repo: { slug: "team/tools", ref: refs[5] },
      environment: { id, version: 1 },
    }),
  );
  const { user, createConversation } = setup([{ ...base, version: 2 }]);
  await button("Project, Checkout");
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: "Unsent",
      projectId: id,
      ...refs[0],
      contextRepos: [refs[1]],
    }),
  );
});

it("stops when the project changed or went away while the message was written", async () => {
  const { user, projects, createConversation } = setup([base]);
  await pick(user, "Checkout");
  await user.type(prompt(), "Keep this");
  projects.mockResolvedValue([{ ...base, version: 2, repositories: refs.slice(2, 4) }]);
  await user.click(await button("Send message"));
  await screen.findByText("This project's repositories changed. Check them, then send again.");
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ ...refs[2], contextRepos: [refs[3]] }),
  );
});

it("blocks a deleted project until another is chosen", async () => {
  const { user, projects, createConversation } = setup([offsite]);
  await pick(user, "Offsite");
  await user.type(prompt(), "Keep this");
  projects.mockResolvedValue([]);
  await user.click(await button("Send message"));
  expect(
    (await screen.findAllByText("This project no longer exists. Choose another project.")).length,
  ).toBeGreaterThan(0);
  const send = await button("Send message");
  expect(send.hasAttribute("disabled")).toBe(true);
  await user.click(await button("Project, Choose a project"));
  await user.click(await option("No project"));
  expect(prompt().value).toBe("Keep this");
  expect(send.hasAttribute("disabled")).toBe(false);
  expect(createConversation).not.toHaveBeenCalled();
});

it("lists launch repositories with the working link first and edits the latest version of the project", async () => {
  const user = userEvent.setup();
  const latest = { ...base, name: "Updated", version: 2 };
  const { projects, saveProject } = save([latest]);
  const task = taskDetail({
    projectId: id,
    environment: base,
    tla: "DEV",
    repo: "ui",
    repoSlug: "team/ui",
    repoUrl: "https://example.org/team/ui",
  });
  renderPage(<TaskSummary task={task} step={undefined} loading={false} cancelling={false} />, {
    client: { catalog: async () => catalog, projects, saveProject },
  });
  await user.click(await button("Chat details"));
  const details = screen.getByRole("dialog", { name: "Chat details" });
  await screen.findByText("team/api");
  expect(details.textContent).toMatch(/Updated.*team\/ui.*team\/api/);
  expect(details.textContent).not.toContain("Node.js · v1");
  expect(within(details).getByRole("link", { name: "team/api" }).getAttribute("href")).toBe(
    "https://example.org/code/team/api",
  );
  expect(details.querySelector("a")?.href).toBe(task.repoUrl);
  const gear = await button("Edit project");
  await user.click(gear);
  const name = await field("Name");
  expect(name.value).toBe("Updated");
  await user.clear(name);
  await user.type(name, "Shop");
  await user.click(await button("Save changes"));
  await waitFor(() =>
    expect(saveProject).toHaveBeenCalledWith(
      expect.objectContaining({ id, version: 2, name: "Shop" }),
    ),
  );
  await waitFor(() => expect(document.activeElement).toBe(gear));
  screen.getByText("Shop");
});

it("edits the chat's project from under its box, without choosing another or sending", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("scrollTo", vi.fn());
  // Its repository is the chat's own, so only the list can tell the project's name.
  const { projects, saveProject } = save([base]);
  const sendMessage = vi.fn();
  const task = taskDetail({
    projectId: id,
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
        projects,
        getTask: async () => task,
        listEvents: async () => ({ events: [] }),
        async *streamEvents() {
          yield* [];
        },
        saveProject,
        sendMessage,
      },
    },
  );
  const place = await button("Project, Checkout");
  await user.type(await screen.findByRole("textbox", { name: "Message the agents" }), "Draft");
  await user.click(place);
  const items = await screen.findAllByRole("menuitem");
  expect(items.map((item) => item.textContent?.trim())).toEqual(["Edit project"]);
  await user.click(items[0]!);
  const name = await field("Name");
  await user.clear(name);
  await user.type(name, "Shop{Enter}");
  await waitFor(() => expect(saveProject).toHaveBeenCalledOnce());
  await waitFor(() => expect(document.activeElement).toBe(place));
  expect(place.textContent).toBe("Shop");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("names the project of a chat that has no repository", async () => {
  renderPage(<TaskDetails task={taskDetail({ projectId: offsite.id })} />, {
    client: { catalog: async () => catalog, projects: async () => [offsite] },
  });
  screen.getByRole("heading", { name: "Project" });
  await screen.findByText("Offsite");
  await button("Edit project");
});

it("shows a deleted project's repositories, and someone else's project by its launch name", async () => {
  const launched = {
    environment: { ...base, repositories: [refs[0]!, { tla: "DEV", repo: "old" }] },
  };
  const client = { catalog: async () => catalog, projects: vi.fn() };
  const own = renderPage(<TaskFacts task={taskDetail(launched)} />, { client });
  await screen.findByText("team/api");
  expect(screen.getByText("DEV/old").closest("a")).toBeNull();
  expect(screen.queryByText("Checkout")).toBeNull();
  own.unmount();
  renderPage(<TaskFacts task={taskDetail({ ...launched, mine: false })} />, { client });
  screen.getByText("Checkout");
  await screen.findByText("team/api");
  expect(screen.queryByRole("button", { name: "Edit project" })).toBeNull();
  expect(client.projects).not.toHaveBeenCalled();
});

it("keeps a refused save editable, and saves once missing repositories are removed", async () => {
  const saveProject = vi.fn<AgentFactoryClient["saveProject"]>(async () => {
    throw new ApiError(409, "conflict", "Already saved elsewhere");
  });
  const { user, onClose } = dialog(
    { ...base, repositories: [...base.repositories, { tla: "DEV", repo: "old" }] },
    { saveProject },
  );
  expect((await button("Save changes")).hasAttribute("disabled")).toBe(true);
  await screen.findByText("Unavailable. Remove it to save.");
  await user.click(await button("Remove DEV/old"));
  await user.click(await button("Save changes"));
  await screen.findByText(/Already saved elsewhere/);
  expect((await field("Name")).value).toBe("Checkout");
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps a project with an unavailable repository from starting a chat", async () => {
  const broken = { ...base, repositories: [{ tla: "DEV", repo: "old" }] };
  const { user } = setup([broken]);
  await user.click(await button("No project"));
  expect((await option("Checkout")).getAttribute("aria-disabled")).toBe("true");
  await user.type(await searchProjects(), "checkout{Enter}");
  expect(readDraft(key).project).toBeUndefined();
  expect(screen.queryByRole("button", { name: "New chat in Checkout" })).toBeNull();
});

it("says so when the project of a draft lost a repository", async () => {
  localStorage.setItem(key, JSON.stringify({ text: "Unsent", repo: null, project: id }));
  const { user, createConversation } = setup([
    { ...base, repositories: [{ tla: "DEV", repo: "old" }] },
  ]);
  await screen.findByText(/A repository in this project is unavailable/);
  await user.type(prompt(), "{Enter}");
  expect(createConversation).not.toHaveBeenCalled();
});

it("keeps a chat without a project ready while retrying a failed list", async () => {
  const projects = vi
    .fn<AgentFactoryClient["projects"]>()
    // The sidebar asks first, then the picker asks again when it opens.
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue([base]);
  const { user, createConversation } = setup([], { projects });
  const trigger = await button("No project");
  expect(screen.queryByRole("button", { name: "Add repositories" })).toBeNull();
  await user.type(prompt(), "Keep this");
  expect((await button("Send message")).hasAttribute("disabled")).toBe(false);
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(trigger);
  await button("Retry");
  expect((await option("No project")).getAttribute("aria-checked")).toBe("true");
  await user.click(await button("Retry"));
  await user.click(await option("Checkout"));
  await user.hover(await button("Project, Checkout"));
  expect(
    screen.queryByRole("button", { name: /^Work in |Add repositories|Clear project/ }),
  ).toBeNull();
  expect((await button("Send message")).hasAttribute("disabled")).toBe(false);
  expect(prompt().value).toBe("Keep this");
});

it("asks for a read-only answer when commands and edits are disabled", async () => {
  const { user, createConversation } = setup([base], {
    catalog: async () => ({ ...catalog, executionAvailable: false, editingAvailable: false }),
  });
  await pick(user, "Checkout");
  await user.type(prompt(), "Explain this{Enter}");
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ turn: { intent: "ask" } }),
  );
});

it("blocks sending when the server has no projects, and lets go of the one in the draft", async () => {
  localStorage.setItem(key, JSON.stringify({ text: "Unsent", repo: null, project: id }));
  const { user, createConversation, projects } = setup([], {
    catalog: async () => ({ ...catalog, projects: undefined }),
  });
  await screen.findByText(/Projects are unavailable/);
  await user.type(prompt(), "{Enter}");
  expect(projects).not.toHaveBeenCalled();
  expect(createConversation).not.toHaveBeenCalled();
  await user.click(await button("Clear project"));
  expect(prompt().value).toBe("Unsent");
  expect(readDraft(key).project).toBeUndefined();
});

it("returns focus to the picker after cancelling, and leads to every project", async () => {
  const { user } = setup();
  const trigger = await button("No project");
  await user.click(trigger);
  const popover = () => within(screen.getByRole("dialog", { name: "Choose a project" }));
  await user.click(popover().getByRole("option", { name: "New project" }));
  await screen.findByRole("dialog", { name: "New project" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(trigger);
  await user.click(popover().getByRole("option", { name: "Manage projects" }));
  expect((await screen.findByRole("status", { name: "Location" })).textContent).toBe("/projects");
});

it("saves the project before a chat suggests its setup, and never makes it twice", async () => {
  const createConversation = vi
    .fn<AgentFactoryClient["createConversation"]>()
    .mockRejectedValueOnce(new Error("Try later"))
    .mockResolvedValue(taskDetail({ id: "setup", workflow: "conversation" }));
  const { user, saveProject, onClose, onSaved } = dialog(undefined, { createConversation });
  await user.type(await field("Name"), "Checkout");
  await manage(user, "team/api", "team/ui");
  await user.click(await button("Suggest a setup"));
  await screen.findByText(/Try later/);
  expect(onClose).not.toHaveBeenCalled();
  await user.click(await button("Suggest a setup"));
  await waitFor(() =>
    expect(screen.getByRole("status", { name: "Location", hidden: true }).textContent).toBe(
      "/c/setup",
    ),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  // The chat opens, not a new one in the project.
  expect(onSaved).not.toHaveBeenCalled();
  const values = { name: "Checkout", profile: "auto", repositories: refs.slice(0, 2) };
  expect(saveProject.mock.calls).toEqual([[values], [{ ...values, id, version: 1 }]]);
  expect(createConversation).toHaveBeenLastCalledWith({
    ...refs[0],
    contextRepos: [refs[1]],
    requestId: expect.any(String) as string,
    projectId: id,
    setupEnvironment: true,
    prompt: "Set up this project",
  });
});

it("starts in another repository of the project and sends one chat for all of them", async () => {
  const { user, createConversation } = setup([{ ...base, repositories: refs.slice(0, 3) }]);
  await pick(user, "Checkout");
  await user.click(await button("Project, Checkout"));
  await user.click(await option("Start in DEV/api"));
  await screen.findByText("The assistant can move to the others and change them too.");
  expect(screen.queryByText("Also edit")).toBeNull();
  await user.click(await screen.findByRole("menuitemradio", { name: "DEV/ui" }));
  await user.keyboard("{Escape}");
  await user.type(prompt(), "Change both");
  await user.click(await button("Send message"));
  await screen.findByText("Chat opened");
  const [sent] = createConversation.mock.calls[0]!;
  expect(sent).toMatchObject({
    projectId: id,
    ...refs[1],
    contextRepos: [refs[0], refs[2]],
    turn: { intent: "edit" },
  });
  expect(sent).not.toHaveProperty("editRepos");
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
  const edit = await button("Edit project");
  expect(screen.queryByRole("tab", { name: "Project" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Needs attention/ })).toBeNull();
  await user.click(edit);
  await screen.findByRole("tab", { name: "Project" });
  expect((await field("Name")).value).toBe("Agent-Factory");
  await waitFor(() => expect(listed()).toEqual(["igoramidzic/Agent-Factory"]));
  const save = await button("Save project");
  expect(save.hasAttribute("disabled")).toBe(true);
  await user.hover(save.parentElement!);
  expect(
    (await screen.findAllByText("Wait for the current turn to finish.")).length,
  ).toBeGreaterThan(0);
});

/** A finished setup chat that read the first repository. */
function setupChat(options: Partial<TaskDetailDto>, summary: string, existing: Project[]) {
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
    ...options,
  });
  const { projects, saveProject } = save(existing);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 60_000 } },
  });
  function Ready() {
    return <p>Ready for {(useLocation().state as { newChatProject: string }).newChatProject}</p>;
  }
  renderPage(
    <Routes>
      <Route path="/c/:id" element={<TaskPage />} />
      <Route path="/" element={<Ready />} />
    </Routes>,
    {
      path: "*",
      queryClient,
      route: "/c/" + task.id,
      client: {
        getTask: async () => task,
        catalog: async () => catalog,
        projects,
        saveProject,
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
  return { user: userEvent.setup(), saveProject, queryClient };
}

it("adds a setup chat's suggestions to its project, keeping edits while the panel is closed", async () => {
  const project: Project = {
    ...base,
    repositories: refs.slice(0, 1),
    instructions: "Keep old clients working.",
  };
  const { user, saveProject, queryClient } = setupChat(
    { projectId: id },
    "Use Python.\nSetup notes: Run pytest.\nRecommended profile: Python",
    [project],
  );
  let finish!: () => void;
  const saving = new Promise<void>((resolve) => {
    finish = resolve;
  });
  saveProject.mockImplementation(async (data) => {
    await saving;
    return { ...project, ...data, id, version: 2 };
  });
  const edit = await button("Edit project");
  expect(edit.closest("header")).toBeNull();
  await user.click(edit);
  await screen.findByRole("tab", { name: "Project" });
  const panel = () => within(screen.getByRole("region", { name: "Project settings" }));
  const instructions = await panel().findByRole<HTMLTextAreaElement>("textbox", {
    name: "Instructions",
  });
  // The project's own come first, and stay.
  expect(instructions.value).toBe("Keep old clients working.\n\nRun pytest.");
  expect(panel().getByRole("combobox", { name: "Project type" }).textContent).toBe("Python");
  await user.type(instructions, " Use fixtures.");
  await user.click(await button("Hide panel"));
  await user.click(await button("Edit project"));
  await manage(user, "team/ui");
  await screen.findByText(/did not inspect every repository/);
  await user.click(await button("Hide panel"));
  await user.click(await button("Show panel"));
  const written = "Keep old clients working.\n\nRun pytest. Use fixtures.";
  expect((await panel().findByRole("textbox", { name: "Instructions" })).textContent).toBe(written);
  expect(saveProject).not.toHaveBeenCalled();
  await user.click(await button("Save project"));
  await waitFor(() => expect(saveProject).toHaveBeenCalledTimes(1));
  expect(screen.getAllByText("Publishing").length).toBeGreaterThan(0);
  await user.click(await button("Hide panel"));
  await screen.findByText("Publishing");
  finish();
  await screen.findByText("Ready for " + id);
  const saved = {
    id,
    version: 1,
    name: "Checkout",
    profile: "python",
    instructions: written,
    repositories: refs.slice(0, 2),
  };
  expect(saveProject).toHaveBeenCalledWith(saved);
  await waitFor(() => expect(queryClient.getQueryData(projectsKey("me"))).toBeDefined());
  queryClient.clear();
});

it("keeps the default repository when the page redraws while repositories are managed", async () => {
  const project: Project = { ...base, repositories: refs.slice(0, 1) };
  const { user, saveProject, queryClient } = setupChat(
    { projectId: id },
    "Recommended profile: Python",
    [project],
  );
  await user.click(await button("Edit project"));
  await user.click(await button("Manage"));
  await user.click(await checkbox("team/ui"));
  act(() => void queryClient.setQueryData(["catalog"], { ...catalog, subagents: 3 }));
  await user.click(await button("Save"));
  expect(target().textContent).toBe("DEV/api");
  await user.click(await button("Save project"));
  await screen.findByText("Ready for " + id);
  expect(saveProject).toHaveBeenCalledWith(
    expect.objectContaining({ repositories: refs.slice(0, 2) }),
  );
  queryClient.clear();
});

it("makes a project from a setup chat that has none, and returns to its suggestions", async () => {
  const { user, saveProject, queryClient } = setupChat(
    {},
    "Setup notes: Run pytest.\nRecommended profile: Python",
    [base],
  );
  await user.click(await button("Edit project"));
  expect((await field("Name")).value).toBe("api");
  const instructions = await field("Instructions");
  await user.clear(instructions);
  await user.type(instructions, "Nothing");
  await user.click(await button("Use latest suggestions"));
  expect(instructions.value).toBe("Run pytest.");
  await user.click(await button("Save project"));
  await screen.findByText(/Ready for/);
  expect(saveProject).toHaveBeenCalledWith({
    name: "api",
    profile: "python",
    instructions: "Run pytest.",
    repositories: refs.slice(0, 1),
  });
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
  expect(
    setupSuggestion("Setup notes: malicious\nRecommended profile: image:latest"),
  ).toBeUndefined();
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

it("sends a chat without a repository or project", async () => {
  const { user, createConversation } = setup([], {
    catalog: async () => ({ ...catalog, tlas: [] }),
  });
  await button("No project");
  await user.type(prompt(), "Where is checkout handled?{Enter}");
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Where is checkout handled?",
    turn: { intent: "ask" },
    requestId: expect.any(String) as string,
  });
});

it("leaves the project without losing the prompt", async () => {
  const { user, createConversation } = setup([base]);
  await pick(user, "Checkout");
  await user.type(prompt(), "Explain this");
  await user.click(await button("Project, Checkout"));
  await user.type(await searchProjects(), "no pro");
  const choice = await option("No project");
  expect(choice.getAttribute("aria-checked")).toBe("false");
  await user.click(choice);
  await button("No project");
  expect(prompt().value).toBe("Explain this");
  expect(readDraft(key).repo).toBeNull();
  expect(readDraft(key).project).toBeUndefined();
  await user.click(await button("Send message"));
  await screen.findByRole("heading", { name: "Chat opened" });
  expect(createConversation).toHaveBeenCalledWith({
    prompt: "Explain this",
    turn: { intent: "ask" },
    requestId: expect.any(String) as string,
  });
});

it("reaches the actions below the projects with the arrow keys", async () => {
  const { user } = setup([base, inventory]);
  const highlighted = () => screen.queryByRole("option", { selected: true })?.textContent;
  await pick(user, "Checkout");
  const trigger = await button("Project, Checkout");
  await user.click(trigger);
  await option("Inventory");
  await user.keyboard("{ArrowDown>4/}");
  expect(highlighted()).toMatch(/^Start in /);
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu");
  await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
  await user.keyboard("{Escape}");
  const search = await searchProjects();
  await waitFor(() => expect(document.activeElement).toBe(search));
  // A search that finds nothing leaves the actions alone, so Enter does not open one.
  await user.keyboard("zzz{Enter}");
  expect(highlighted()).toBeUndefined();
  await user.clear(search);
  await user.keyboard("{ArrowUp}");
  expect(highlighted()).toBe("Manage projects");
  await user.keyboard("{ArrowUp}");
  expect(highlighted()).toBe("New project");
  await user.keyboard("{Enter}");
  await screen.findByRole("dialog", { name: "New project" });
});
