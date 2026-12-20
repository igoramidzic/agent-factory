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
const option = (name: string | RegExp) => screen.getByRole("option", { name });
const selection = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole("option", { name }));
};
const disabled = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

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
        listTasks: async () => ({ tasks: [] }),
        catalog: async () => ({ ...catalog, tlas: empty ? [] : catalog.tlas }),
        ...extra,
      },
    },
  );
  return { createTask, createConversation, gitlabStatus, githubStatus, user: userEvent.setup() };
}

it("honors a legacy project link without showing a project control, guessing a repository or querying providers", async () => {
  const { createTask, createConversation, user, githubStatus, gitlabStatus } = setup(true);
  await screen.findByRole("button", { name: "Add repositories" });
  expect(screen.queryByRole("button", { name: /^Project(?:,|$)/ })).toBeNull();
  missing("Plan");
  missing("Edit");
  missing("Ask");
  missing("Attach context");
  const form = screen.getByRole("form", { name: "Start a chat" });
  expect(form.querySelector("button")).toBe(button("Add repositories"));
  await user.type(screen.getByRole("textbox", { name: "Message" }), "What does that mean?{Enter}");
  await screen.findByRole("heading", { name: "Conversation opened" });
  expect(createConversation).toHaveBeenCalledWith({
    projectId,
    requestId: expect.any(String) as string,
    prompt: "What does that mean?",
    turn: { intent: "ask" },
  });
  for (const action of [gitlabStatus, githubStatus, createTask])
    expect(action).not.toHaveBeenCalled();
});

it("keeps a primary edit target, saves four read-only sources and submits their exact refs", async () => {
  const { createConversation, user } = setup();
  await screen.findByRole("button", { name: "Add repositories" });
  await user.click(button("Add repositories"));
  await selection(user, "api");
  await user.click(button("Done"));
  missing("Edit");
  await user.click(button("1 included repository"));
  // What is picked stays where it is, checked.
  const options = screen.getAllByRole("option");
  expect(options[0]!.textContent).toMatch(/^api.*Primary/);
  expect(options[0]!.getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("group", { name: "Selected" })).toBeNull();
  await user.click(await screen.findByRole("option", { name: "ui" }));
  // Picking keeps the order of the list.
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(
    options.map((o) => o.textContent),
  );
  for (const repo of ["docs", "data", "sdk"]) await selection(user, repo);
  // Five is the most: the rest can be seen but not added.
  expect(disabled(option("tools"))).toBe(true);
  expect(
    screen.getAllByRole("option").filter((o) => o.getAttribute("aria-checked") === "true"),
  ).toHaveLength(5);
  expect(readDraft(draftKey("", "me")).contextRepos?.map((r) => r.ref)).toEqual(refs.slice(1, 5));
  await user.click(option("data"));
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

it("clears repositories from the leading icon without opening the picker", async () => {
  const { user } = setup();
  await user.click(await screen.findByRole("button", { name: "Add repositories" }));
  await selection(user, "api");
  await user.click(button("Done"));
  await user.hover(button("1 included repository"));
  await user.click(button("Clear all repositories"));
  expect(button("Add repositories")).toBe(document.activeElement);
  missing("Done");
});

it("returns to general chat without promoting a read-only source when the primary is cleared", async () => {
  const { user, createConversation } = setup();
  await screen.findByRole("button", { name: "Add repositories" });
  await user.click(button("Add repositories"));
  await selection(user, "api");
  await selection(user, "ui");
  await user.click(button("Done"));
  missing("Edit");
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
  expect(disabled(await screen.findByRole("option", { name: /^ui.*pushing needs/ }))).toBe(true);
  await selection(user, "api");
  for (const name of [/^data/, /^docs/, /^repo/]) expect(disabled(option(name))).toBe(true);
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
  await user.type(screen.getByRole("combobox", { name: "Search repositories" }), "team/api");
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
  const task = taskDetail({
    workflow: "conversation",
    status: running ? "running" : "completed",
    chat,
  });
  const sendMessage = vi.fn<AgentFactoryClient["sendMessage"]>(async () => task);
  renderPage(<TaskPage />, {
    path: "/tasks/:id",
    route: "/tasks/" + task.id,
    session: { gitlabAvailable: false },
    client: {
      getTask: async () => task,
      sendMessage,

      listEvents: async () => ({ events: [] }),
      async *streamEvents() {
        yield* [];
      },
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
    },
  });
  return { sendMessage, id: task.id, user: userEvent.setup() };
}

it.each([0, 1, 2])(
  "hides setup after the first prompt and preserves %i selected repositories",
  async (count) => {
    const { sendMessage, id, user } = existing(count);
    const field = await screen.findByRole("textbox", { name: "Message the agents" });
    for (const name of [
      "Ask",
      "Edit",
      "Plan",
      "Add repositories",
      "1 included repository",
      "2 included repositories",
      "Project",
      "Attach context",
    ])
      missing(name);
    await user.type(field, "What changed?{Enter}");
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(id, {
        text: "What changed?",
        requestId: expect.any(String) as string,
        turn: { intent: count ? "edit" : "ask" },
        ...(count ? { scopeVersion: count } : {}),
      }),
    );
  },
);
