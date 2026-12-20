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
  submitting = false,
}: {
  initial?: ChatProject[];
  chats?: TaskDetailDto[];
  route?: string;
  client?: Partial<AgentFactoryClient>;
  submitting?: boolean;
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
          <ProjectPicker disabled={submitting} />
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
        ...client,
      },
    },
  );
  return { user: userEvent.setup(), view, send, save, remove, load };
}

const button = (name: string) => screen.findByRole("button", { name });
const drawer = () => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
const location = () => screen.getByTestId("location").textContent;

it("groups chats independently of repository, folds projects and lists the rest as recents", async () => {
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
  const recents = within(screen.getByRole("list", { name: "Recents" }));
  const listed = recents.getAllByRole("link").map((link) => link.title);
  expect(listed).toEqual(expect.arrayContaining(["Web", "Old"]));
  expect(listed).not.toContain("Sketch");
  // An empty project says so.
  within(screen.getByRole("list", { name: "Billing" })).getByText("No chats");
  expect(screen.queryByRole("button", { name: /Move .* to project/ })).toBeNull();
  await user.click(await button("Launch"));
  expect(screen.queryByRole("link", { name: /Sketch/ })).toBeNull();
  view.unmount();
  page({ chats });
  expect((await button("Launch")).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("link", { name: /Web/ })).toBeTruthy();
});

it("keeps a long project short until the rest of its chats are asked for", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const many = Array.from({ length: 8 }, (_, n) =>
    chat(`Chat ${n}`, { projectId: first.id, updatedAt: at(20 - n) }),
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

it("folds projects one at a time, all at once or the whole section, re-sorts, and remembers", async () => {
  const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const chats = [
    chat("Started first", { createdAt: at(1), updatedAt: at(9) }),
    chat("Started last", { createdAt: at(5), updatedAt: at(5) }),
    chat("Pick one", {
      projectId: first.id,
      status: "awaiting_input",
      finishedAt: null,
      mine: true,
    }),
  ];
  const { user, view } = page({ chats });
  const titles = () =>
    within(screen.getByRole("list", { name: "Recents" }))
      .getAllByRole("link")
      .map((link) => link.title);
  await screen.findByRole("list", { name: "Launch" });
  expect(titles()).toEqual(["Started first", "Started last"]);

  // A folded project still says it needs an answer.
  await user.click(await button("Launch"));
  const folded = await screen.findByRole("button", { name: /^Launch/ });
  expect(folded.getAttribute("aria-expanded")).toBe("false");
  expect(folded.textContent).toMatch(/Launch.*1/);

  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Collapse all projects" }));
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("false");
  await user.click(await button("Sort and fold chats"));
  // The submenu opens from the keyboard, the way a pointer opens it by resting there.
  (await screen.findByRole("menuitem", { name: "Sort chats by" })).focus();
  await user.keyboard("{ArrowRight}");
  (await screen.findByRole("menuitemradio", { name: "Created" })).focus();
  await user.keyboard("{Enter}");
  expect(titles()).toEqual(["Started last", "Started first"]);

  const section = await button("Projects");
  await user.click(section);
  expect(section.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: /Billing/ })).toBeNull();

  view.unmount();
  page({ chats });
  expect((await button("Projects")).getAttribute("aria-expanded")).toBe("false");
  await screen.findByRole("list", { name: "Recents" });
  expect(titles()).toEqual(["Started last", "Started first"]);
  await user.click(await button("Projects"));
  await user.click(await button("Sort and fold chats"));
  await user.click(await screen.findByRole("menuitem", { name: "Expand all projects" }));
  expect(
    (await screen.findByRole("button", { name: /^Launch/ })).getAttribute("aria-expanded"),
  ).toBe("true");
  expect((await button("Billing")).getAttribute("aria-expanded")).toBe("true");
});

it("creates and renames a project in the drawer and starts a new chat in it", async () => {
  const { user, save } = page({ initial: [] });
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
  await user.click(screen.getByRole("link", { name: "New chat in Design" }));
  expect(drawer().dataset.state).toBe("closed");
  expect(location()).toBe("/tasks?project=new");
  await button("Project, Design");
});

it("keeps existing chats available and clears the selection after deleting their project", async () => {
  const { user, remove } = page({
    route: "/tasks?project=alpha",
    chats: [chat("Notes", { projectId: first.id })],
  });
  await within(await screen.findByRole("list", { name: "Launch" })).findByRole("link", {
    name: /Notes/,
  });
  await user.click(await button("Open sidebar"));
  await user.click(await button("Options for Launch"));
  await user.click(await screen.findByRole("menuitem", { name: "Delete project" }));
  const dialog = await screen.findByRole("dialog", { name: "Delete project?" });
  expect(dialog.textContent).toContain("will move to Recents");
  expect(remove).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Delete project" }));
  expect(remove).toHaveBeenCalledWith(first.id);
  await within(await screen.findByRole("list", { name: "Recents" })).findByRole("link", {
    name: /Notes/,
  });
  expect(screen.queryByRole("button", { name: "Launch" })).toBeNull();
  expect(location()).toBe("/tasks");
});

it("keeps project selection exclusive to new chats", async () => {
  const { user } = page({
    route: "/tasks/Fix",
    chats: [chat("Fix", { projectId: first.id }), chat("Other")],
  });
  const list = within(await screen.findByRole("list", { name: "Launch" }));
  const link = list.getByRole("link", { name: /Fix/ });
  expect(link.getAttribute("aria-current")).toBe("page");
  // The row's one control archives it: nothing on it picks a project.
  expect(list.getByRole("button").getAttribute("aria-label")).toBe("Archive Fix");
  expect(screen.queryByRole("button", { name: /^Project(?:,|$)/ })).toBeNull();
  await user.click(screen.getByRole("link", { name: "New chat in Billing" }));
  await button("Project, Billing");
  expect(list.getByRole("link", { name: /Fix/ })).toBeTruthy();
});

it("locks project selection while the first message is being sent", async () => {
  const { user } = page({ route: "/tasks?project=alpha", submitting: true });
  const picker = await button("Project, Launch");
  expect(picker.hasAttribute("disabled")).toBe(true);
  await user.click(picker);
  expect(screen.queryByRole("menuitemradio")).toBeNull();
  expect(location()).toBe("/tasks?project=alpha");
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
