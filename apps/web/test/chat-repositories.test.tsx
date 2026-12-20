// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { expect, vi, it } from "vitest";
import { TaskComposer } from "../src/components/task-composer";
import { draftKey, readDraft } from "../src/lib/drafts";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs", "data", "sdk", "tools"].map((repo) => ({ repo, tla: "DEV" }));
const projectId = crypto.randomUUID();
const catalog = {
  chatWorkspace: true,
  conversationsAvailable: true,
  chatModes: true,
  executionAvailable: true,
  editingAvailable: true,
  tlas: [
    {
      key: "DEV",
      name: "Service",
      description: "",
      repos: refs.map(({ repo: name }) => ({
        name,
        slug: "team/" + name,
        description: "",
        aliases: [],
      })),
    },
  ],
};
const button = (name: string) => screen.getByRole("button", { name });
const missing = (name: string) => expect(screen.queryByRole("button", { name })).toBeNull();
const selection = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole("button", { name: "team/" + name }));
};

function setup(empty = false, extra: Partial<AgentFactoryClient> = {}) {
  const createTask = vi.fn();
  const createConversation = vi.fn<AgentFactoryClient["createConversation"]>(async () =>
    taskDetail({ id: "chat", workflow: "conversation" }),
  );
  const gitlabStatus = vi.fn(async () => {
    throw new ApiError(404, "not_found", "Unavailable");
  });
  const githubStatus = vi.fn();
  renderPage(
    <Routes>
      <Route path="/tasks" element={<TaskComposer />} />
      <Route path="/tasks/chat" element={<h1>Conversation opened</h1>} />
    </Routes>,
    {
      path: "*",
      route: "/tasks?project=" + projectId,
      client: {
        createTask,
        createConversation,
        gitlabStatus,
        githubStatus,
        chatProjects: async () => ({ projects: [{ id: projectId, name: "Checkout" }] }),
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({ ...catalog, tlas: empty ? [] : catalog.tlas }),
        ...extra,
      },
    },
  );
  return { createTask, createConversation, gitlabStatus, githubStatus, user: userEvent.setup() };
}

it("starts a general chat in the chosen project without guessing a repository or querying providers", async () => {
  const { createTask, createConversation, user, githubStatus, gitlabStatus } = setup(true);
  await screen.findByRole("button", { name: "Project, Checkout" });
  missing("Plan");
  missing("Edit");
  await user.click(button("Attach context"));
  missing("Source lines");
  await user.type(screen.getByLabelText(/Error or excerpt/), "No such file");
  await user.click(button("Attach to message"));
  await user.type(screen.getByRole("textbox", { name: "Message" }), "What does that mean?{Enter}");
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(createConversation).toHaveBeenCalledWith({
    projectId,
    requestId: expect.any(String) as string,
    prompt: "What does that mean?",
    turn: { intent: "ask", attachment: { kind: "excerpt", text: "No such file" } },
  });
  for (const action of [gitlabStatus, githubStatus, createTask])
    expect(action).not.toHaveBeenCalled();
});

it("keeps a primary edit target, saves four read-only sources and submits their exact refs", async () => {
  const { createConversation, user } = setup();
  await screen.findByRole("button", { name: "Ask" });
  await user.click(button("Add repositories"));
  await selection(user, "api");
  await user.click(button("Done"));
  await user.click(button("Edit"));
  await user.click(button("1 included repository"));
  missing("team/api");
  await user.click(await screen.findByRole("button", { name: "team/ui" }));
  for (const repo of ["docs", "data", "sdk"]) await selection(user, repo);
  missing("team/tools");
  expect(screen.getAllByText("Read-only")).toHaveLength(4);
  expect(readDraft(draftKey("", "me")).contextRepos?.map((r) => r.ref)).toEqual(refs.slice(1, 5));
  await user.click(button("Remove source team/data"));
  await selection(user, "tools");
  await user.click(button("Done"));
  expect(button("5 included repositories")).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Edit the API only{Enter}");
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId,
      ...refs[0],
      contextRepos: [refs[1], refs[2], refs[4], refs[5]],
      turn: { intent: "edit" },
    }),
  );
});

it("returns to Ask without promoting a read-only source when the primary is cleared", async () => {
  const { user, createConversation } = setup();
  await screen.findByRole("button", { name: "Ask" });
  await user.click(button("Add repositories"));
  await selection(user, "api");
  await selection(user, "ui");
  await user.click(button("Done"));
  await user.click(button("Edit"));
  await user.click(button("2 included repositories"));
  await user.click(button("Clear all repositories"));
  await user.click(button("Done"));
  missing("Edit");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "A general question{Enter}");
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(createConversation.mock.calls[0]![0]).toMatchObject({ turn: { intent: "ask" } });
  expect(createConversation.mock.calls[0]![0]).not.toHaveProperty("repo");
});

it("rechecks the primary and all new sources after GitLab disambiguates names", async () => {
  const key = draftKey("", "me");
  localStorage.setItem(
    key,
    JSON.stringify({
      text: "Compare API changes",
      conversation: true,
      repo: { slug: "team/api", ref: refs[0] },
      contextRepos: [{ slug: "extra/api" }, { slug: "another/api" }],
    }),
  );
  const additions: string[] = [];
  const setGitLabRepo = vi.fn(async (slug: string) => {
    additions.push(slug);
  });
  const { createConversation, user } = setup(false, {
    setGitLabRepo,
    catalog: async () => ({
      ...catalog,
      tlas: [
        {
          ...catalog.tlas[0]!,
          repos: ["team/api", ...additions].map((slug) => ({
            name: additions.length ? slug.replaceAll("/", "-") : "api",
            slug,
            description: "",
            aliases: [],
          })),
        },
      ],
    }),
  });
  await user.click(await screen.findByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(setGitLabRepo).toHaveBeenCalledTimes(2);
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({
      tla: "DEV",
      repo: "team-api",
      contextRepos: [
        { tla: "DEV", repo: "extra-api" },
        { tla: "DEV", repo: "another-api" },
      ],
    }),
  );
});

it("permits a saved GitLab project without push access only as a secondary source", async () => {
  const { createConversation, user } = setup(false, {
    gitlabStatus: async () => ({
      url: "https://gitlab.example",
      hasToken: true,
      account: null,
      token: null,
      problem: null,
      warnings: [],
      repos: [],
      catalogPath: null,
      projects: ["team/ui", "team/data", "team/docs", "unknown/repo"].map((slug) => ({
        slug,
        description: "",
        url: "https://gitlab.example/" + slug,
        role: "reporter",
        canPush: false,
        archived: slug === "team/data",
        defaultBranch: slug === "team/docs" ? null : "main",
        state: "available" as const,
      })),
    }),
  });
  await user.click(await screen.findByRole("button", { name: "Add repositories" }));
  expect(await screen.findByRole("button", { name: /team\/ui.*pushing needs/ })).toHaveProperty(
    "disabled",
    true,
  );
  await selection(user, "api");
  for (const name of [/team\/data/, /team\/docs/, /unknown\/repo/])
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  await selection(user, "ui");
  await user.click(button("Done"));
  await user.type(
    screen.getByRole("textbox", { name: "Message" }),
    "Compare route handlers{Enter}",
  );
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(createConversation).toHaveBeenCalledWith(
    expect.objectContaining({ ...refs[0], contextRepos: [refs[1]] }),
  );
});

it("uses only the saved catalog when chat GitLab discovery is disabled", async () => {
  const { user, gitlabStatus } = setup(false, {
    catalog: async () => ({ ...catalog, chatGitLabDiscovery: false }),
  });
  await user.click(await screen.findByRole("button", { name: "Add repositories" }));
  await user.type(screen.getByRole("searchbox"), "team/api");
  await selection(user, "api");
  await user.click(button("Done"));
  expect(button("1 included repository")).toBeTruthy();
  expect(gitlabStatus).not.toHaveBeenCalled();
});

function existing(count = 0, running = false) {
  vi.stubGlobal("scrollTo", vi.fn());
  const repos = refs.map((ref) => ({ ...ref, slug: "team/" + ref.repo }));
  const chat = {
    intent: "ask" as const,
    execute: count > 0,
    edit: count > 0,
    images: false,
    repositories: repos.slice(0, count),
    scopeVersion: count,
  };
  let task = taskDetail({
    workflow: "conversation",
    status: running ? "running" : "completed",
    chat,
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => task);
  const save = vi.fn<AgentFactoryClient["setChatRepositories"]>(async (_, scope) => {
    task = {
      ...task,
      chat: {
        ...chat,
        edit: true,
        execute: true,
        scopeVersion: scope.version + 1,
        repositories: scope.repositories.map((r) => ({ ...r, slug: "team/" + r.repo })),
      },
    };
    return task;
  });
  renderPage(<TaskPage />, {
    path: "/tasks/:id",
    route: "/tasks/" + task.id,
    session: { gitlabAvailable: false },
    client: {
      getTask: async () => task,
      sendMessage,
      setChatRepositories: save,
      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
    },
  });
  return { sendMessage, save, id: task.id, user: userEvent.setup() };
}

it("attaches repositories to an existing chat only on save and keeps its unsent message", async () => {
  const { sendMessage, save, id, user } = existing();
  const field = await screen.findByRole("textbox", { name: "Message the agents" });
  await user.type(field, "Draft an API plan");
  await user.click(button("Add repositories"));
  await selection(user, "ui");
  await user.click(button("Cancel"));
  expect(save).not.toHaveBeenCalled();
  missing("Plan");
  await user.click(button("Add repositories"));
  await selection(user, "api");
  await selection(user, "docs");
  await user.click(button("Save repositories"));
  await screen.findByRole("button", { name: "2 included repositories" });
  expect(save).toHaveBeenCalledWith(id, { version: 0, repositories: [refs[0], refs[2]] });
  expect(field).toHaveProperty("value", "Draft an API plan");
  await user.click(button("Plan"));
  await user.click(button("Send"));
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(sendMessage).toHaveBeenCalledWith(
    id,
    expect.objectContaining({
      text: "Draft an API plan",
      scopeVersion: 1,
      turn: { intent: "plan" },
    }),
  );
});

it("keeps the primary fixed and surfaces a stale-tab conflict when removing a source", async () => {
  const { save, id, user } = existing(2);
  save.mockRejectedValueOnce(new ApiError(409, "conflict", "Repositories changed elsewhere."));
  await user.click(await screen.findByRole("button", { name: "2 included repositories" }));
  missing("Clear all repositories");
  missing("Clear repository");
  expect(button("Save repositories")).toHaveProperty("disabled", true);
  await user.click(button("Remove source team/ui"));
  await user.click(button("Save repositories"));
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Repositories changed elsewhere.",
  );
  expect(save).toHaveBeenCalledWith(id, { version: 2, repositories: [refs[0]] });
});

it("does not change repositories mid-turn", async () => {
  existing(1, true);
  expect(await screen.findByRole("button", { name: "1 included repository" })).toHaveProperty(
    "disabled",
    true,
  );
});
