// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import type { ChatProject, TaskDetailDto } from "@af/core/api-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { AppShell } from "../src/components/app-shell";
import { ProjectPicker } from "../src/components/chat-projects";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const first = { id: "alpha", name: "Launch" };
const second = { id: "beta", name: "Billing" };
const chat = (title: string, options: Partial<TaskDetailDto> = {}) =>
  taskDetail({ id: title, title, workflow: "conversation", status: "completed", ...options });

function page({
  initial = [first, second],
  chats = [],
  route = "/tasks",
  client = {},
}: {
  initial?: ChatProject[];
  chats?: TaskDetailDto[];
  route?: string;
  client?: Partial<AgentFactoryClient>;
} = {}) {
  let projects = initial;
  let tasks = chats;
  const send = vi.fn();
  function Composer() {
    const location = useLocation();
    return (
      <>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea aria-label="Prompt" />
          <ProjectPicker />
        </form>
        <p data-testid="location">{location.pathname + location.search}</p>
      </>
    );
  }
  const save = vi.fn(async (input: { id?: string; name: string }) => {
    const project = { id: input.id ?? "new", name: input.name };
    projects = [...projects.filter((p) => p.id !== project.id), project];
    return project;
  });
  const remove = vi.fn(async (id: string) => {
    projects = projects.filter((p) => p.id !== id);
    tasks = tasks.map((t) => (t.projectId === id ? { ...t, projectId: undefined } : t));
  });
  const move = vi.fn(async (id: string, { projectId }: { projectId: string | null }) => {
    tasks = tasks.map((t) => (t.id === id ? { ...t, projectId: projectId ?? undefined } : t));
    return tasks.find((t) => t.id === id)!;
  });
  const load = vi.fn(async () => ({ projects }));
  const view = renderPage(
    <Routes>
      <Route element={<AppShell />}>
        <Route path="tasks" element={<Composer />} />
        <Route path="tasks/:id" element={<h1>Chat</h1>} />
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
        catalog: async () => ({ tlas: [], chatWorkspace: true }),
        gitlabStatus: async () => {
          throw new ApiError(404, "not_found", "Unavailable");
        },
        listTasks: async () => ({ tasks }),
        chatProjects: load,
        saveChatProject: save,
        deleteChatProject: remove,
        moveChat: move,
        ...client,
      },
    },
  );
  return { user: userEvent.setup(), view, send, save, remove, move, load };
}

const button = (name: string) => screen.findByRole("button", { name });
const drawer = () => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
const location = () => screen.getByTestId("location").textContent;

it("groups chats independently of repository, folds projects and keeps unknown folders discoverable", async () => {
  const chats = [
    chat("Sketch", { projectId: first.id }),
    chat("API", { projectId: first.id, repoSlug: "team/api" }),
    chat("Web", { repoSlug: "team/ui" }),
    chat("Old", { projectId: "deleted" }),
    chat("Review", { reviewOnly: { project: 1, iid: 7 } }),
    chat("Team", { mine: false }),
    chat("Automation", { workflow: undefined }),
  ];
  const { user, view } = page({ chats });
  const list = within(await screen.findByRole("list", { name: "Launch" }));
  expect(list.getAllByRole("link").map((link) => link.title)).toEqual(["Sketch", "API"]);
  expect(screen.queryByRole("list", { name: "team/api" })).toBeNull();
  expect(
    within(screen.getByRole("list", { name: "No repository" })).getByRole("link", { name: /Old/ }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Move (Review|Team|Automation)/ })).toBeNull();
  await user.click(await button("Launch"));
  expect(screen.queryByRole("link", { name: /Sketch/ })).toBeNull();
  view.unmount();
  page({ chats });
  expect((await button("Launch")).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("link", { name: /Web/ })).toBeTruthy();
});

it("creates and renames a project in the drawer, opens its chat and leaves all chats on deletion", async () => {
  const { user, save, remove, move } = page({ initial: [], chats: [chat("Notes")] });
  await user.click(await button("Open sidebar"));
  await user.click(await button("New project"));
  await screen.findByRole("dialog", { name: "New project" });
  await user.keyboard("{Escape}");
  expect(drawer().dataset.state).toBe("open");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(await button("New project"));
  await user.type(screen.getByLabelText("Project name"), "  Plans  {Enter}");
  await button("Plans");
  expect(save).toHaveBeenCalledWith({ name: "Plans" });
  await user.click(await button("Options for Plans"));
  await user.click(await screen.findByRole("menuitem", { name: "Rename project" }));
  const input = await screen.findByLabelText("Project name");
  await user.clear(input);
  await user.type(input, "Design");
  await user.click(await button("Save name"));
  await button("Design");
  expect(save).toHaveBeenLastCalledWith({ id: "new", name: "Design" });
  await user.click(await button("Move Notes to project"));
  await user.click(await screen.findByRole("menuitemradio", { name: "Design" }));
  expect(move).toHaveBeenCalledWith("Notes", { projectId: "new" });
  await within(await screen.findByRole("list", { name: "Design" })).findByRole("link", {
    name: /Notes/,
  });
  await user.click(screen.getByRole("link", { name: "New chat in Design" }));
  expect(drawer().dataset.state).toBe("closed");
  expect(location()).toBe("/tasks?project=new");
  await button("Project, Design");
  await user.click(await button("Open sidebar"));
  await user.click(await button("Options for Design"));
  await user.click(await screen.findByRole("menuitem", { name: "Delete project" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete project?" });
  expect(dialog.textContent).toContain("will stay in Chats");
  expect(remove).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Delete project" }));
  expect(remove).toHaveBeenCalledWith("new");
  await within(await screen.findByRole("list", { name: "No repository" })).findByRole("link", {
    name: /Notes/,
  });
  expect(screen.queryByRole("button", { name: "Design" })).toBeNull();
  expect(location()).toBe("/tasks");
});

it("moves an existing chat between projects and back to its repository", async () => {
  const { user, move } = page({
    chats: [chat("Fix", { projectId: first.id, repoSlug: "team/docs" })],
  });
  await user.click(await button("Move Fix to project"));
  expect(
    (await screen.findByRole("menuitemradio", { name: "Launch" })).getAttribute("aria-checked"),
  ).toBe("true");
  await user.click(screen.getByRole("menuitemradio", { name: "Billing" }));
  expect(move).toHaveBeenCalledWith("Fix", { projectId: second.id });
  await within(await screen.findByRole("list", { name: "Billing" })).findByRole("link", {
    name: /Fix/,
  });
  await user.click(await button("Move Fix to project"));
  await user.click(await screen.findByRole("menuitemradio", { name: "No project" }));
  expect(move).toHaveBeenLastCalledWith("Fix", { projectId: null });
  await within(await screen.findByRole("list", { name: "team/docs" })).findByRole("link", {
    name: /Fix/,
  });
});

it("keeps other URL options and unsent text when picking and creating projects", async () => {
  const { user, send } = page({ route: "/tasks?ref=main&project=alpha" });
  const prompt = screen.getByLabelText("Prompt");
  await user.type(prompt, "Investigate");
  await user.click(await button("Project, Launch"));
  await user.click(await screen.findByRole("menuitemradio", { name: "Billing" }));
  expect(location()).toBe("/tasks?ref=main&project=beta");
  await user.click(await button("Project, Billing"));
  await user.click(await screen.findByRole("menuitem", { name: "New project" }));
  await user.type(await screen.findByLabelText("Project name"), "Next{Enter}");
  await user.click(await button("Project, Next"));
  await user.click(await screen.findByRole("menuitemradio", { name: "No project" }));
  expect(location()).toBe("/tasks?ref=main");
  expect((await button("Project")).textContent).toBe("Project");
  expect(screen.getByDisplayValue("Investigate")).toBe(prompt);
  expect(send).not.toHaveBeenCalled();
});

it("shows load recovery and preserves input after a rejected project name", async () => {
  let unavailable = true;
  const load = async () => {
    if (unavailable) throw new Error("busy");
    return { projects: [first] };
  };
  const { user } = page({
    client: {
      chatProjects: load,
      saveChatProject: async () => {
        throw new Error("Name taken");
      },
    },
  });
  const retry = await button("Retry projects");
  unavailable = false;
  await user.click(retry);
  await button("Launch");
  await user.click(await button("New project"));
  await user.type(await screen.findByLabelText("Project name"), "Launch{Enter}");
  expect((await screen.findByRole("alert")).textContent).toContain("Name taken");
  expect(screen.getByDisplayValue("Launch")).toBeTruthy();
  await user.click(await button("Cancel"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("skips all project reads and controls on older servers", async () => {
  const { load } = page({
    chats: [chat("Legacy")],
    client: { catalog: async () => ({ tlas: [] }) },
  });
  await screen.findByRole("link", { name: /Legacy/ });
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Project(?:,|$)/ })).toBeNull();
});
