// @vitest-environment jsdom
import { ApiError, type AgentFactoryClient } from "@af/client/browser";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, vi, it } from "vitest";
import { TaskPage } from "../src/pages/task";
import { renderPage } from "./render";
import { taskDetail } from "./task-detail";

const refs = ["api", "ui", "docs", "data", "sdk", "tools"].map((repo) => ({ repo, tla: "DEV" }));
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
  await user.click(await screen.findByRole("option", { name }));
};
function existing(
  count = 0,
  running = false,
  payload?: Record<string, unknown>,
  extra?: Partial<AgentFactoryClient>,
) {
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
  const setChatRepositories = vi.fn<AgentFactoryClient["setChatRepositories"]>(async (_, body) => ({
    ...task,
    ...body.repositories[0],
    repoSlug: "team/api",
    chat: {
      ...chat,
      repositories: [repos[0]!],
      scopeVersion: body.version + 1,
      execute: true,
      edit: true,
    },
  }));
  renderPage(<TaskPage />, {
    path: "/c/:id",
    route: "/c/" + task.id,
    session: { gitlabAvailable: false },
    client: {
      getTask: async () => task,
      sendMessage,
      setChatRepositories,
      listEvents: async () => ({
        events: payload
          ? [
              {
                type: "agent.tool",
                seq: 1,
                taskId: task.id,
                createdAt: task.createdAt,
                payload: {
                  role: "author",
                  messageId: "result",
                  tool: "search_repositories",
                  summary: "Find repositories",
                },
              },
              {
                type: "task.completed",
                seq: 2,
                taskId: task.id,
                createdAt: task.createdAt,
                payload: {
                  summary: "I found the API.",
                  turn: 1,
                  messageId: "result",
                  usage: { inputTokens: 20, outputTokens: 20, cachedInputTokens: 0 },
                  ...payload,
                },
              },
            ]
          : [],
      }),
      async *streamEvents() {
        yield* [];
      },
      catalog: async () => catalog,
      listTasks: async () => ({ tasks: [] }),
      ...extra,
    },
  });
  return { sendMessage, setChatRepositories, id: task.id, user: userEvent.setup() };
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

const suggestion = {
  workIn: { provider: "github", slug: "team/api", sha: "a".repeat(40) },
  continueRequest: "Update the endpoint.\nRun its tests.",
};

it("picks a working repository between turns and keeps the unsent follow-up", async () => {
  const { user, id, setChatRepositories, sendMessage } = existing();
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message the agents",
  });
  await user.type(field, "Update the endpoint");
  await user.click(await screen.findByRole("button", { name: "Choose repository" }));
  await selection(user, "DEV/api");
  expect(setChatRepositories).not.toHaveBeenCalled();
  await user.click(button("Work in team/api"));
  await screen.findByText("Working in team/api");
  expect(field.value).toBe("Update the endpoint");
  expect(setChatRepositories).toHaveBeenCalledWith(id, { version: 0, repositories: [refs[0]] });
  expect(sendMessage).not.toHaveBeenCalled();
  missing("Choose repository");
  await user.type(field, "{Enter}");
  await waitFor(() =>
    expect(sendMessage).toHaveBeenCalledWith(id, {
      text: "Update the endpoint",
      turn: { intent: "edit" },
      scopeVersion: 1,
      requestId: expect.any(String) as string,
    }),
  );
});

it("registers a proposed GitHub target only on approval and sends the original request in that chat", async () => {
  const addGitHubRepo = vi.fn(async () => refs[0]!);
  const { user, id, setChatRepositories, sendMessage } = existing(0, false, suggestion, {
    addGitHubRepo,
  });
  const action = await screen.findByRole("button", { name: "Work in team/api and continue" });
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the agents" });
  await user.type(field, "Separate question");
  expect(addGitHubRepo).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(action);
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(addGitHubRepo).toHaveBeenCalledWith("team/api");
  expect(setChatRepositories).toHaveBeenCalledWith(id, {
    version: 0,
    repositories: [refs[0]],
    expected: { ...suggestion.workIn, turn: 1 },
  });
  expect(sendMessage).toHaveBeenCalledWith(id, {
    text: suggestion.continueRequest,
    turn: { intent: "edit" },
    scopeVersion: 1,
    requestId: expect.any(String) as string,
  });
  expect(field.value).toBe("Separate question");
});

it("distinguishes hosted repositories with the same path", async () => {
  existing(0, false, {
    ...suggestion,
    citations: [
      {
        discovery: { provider: "gitlab", slug: "team/api" },
        sha: "b".repeat(40),
        path: "a.ts",
        startLine: 1,
        endLine: 1,
      },
    ],
  });
  await screen.findByRole("button", { name: "Work in team/api (github) and continue" });
  button("Work in team/api (gitlab)");
});

it("uses distinct writable GitLab citations without replaying a question", async () => {
  const setGitLabRepo = vi.fn();
  const sha = "b".repeat(40);
  const discovery = { provider: "gitlab", slug: "team/api" };
  const citation = { discovery, sha, path: "a.ts", startLine: 1, endLine: 1 };
  const { user, setChatRepositories, id, sendMessage } = existing(
    0,
    false,
    {
      citations: [
        citation,
        { ...citation, path: "b.ts" },
        { ...citation, discovery: { ...discovery, slug: "team/ui", readOnly: true } },
      ],
    },
    { setGitLabRepo },
  );
  const option = await screen.findByRole("button", { name: "Work in team/api" });
  missing("Work in team/ui");
  expect(setGitLabRepo).not.toHaveBeenCalled();
  await user.click(option);
  await screen.findByText("Working in team/api");
  expect(setGitLabRepo).toHaveBeenCalledWith("team/api", true);
  expect(setChatRepositories).toHaveBeenCalledWith(id, {
    version: 0,
    repositories: [refs[0]],
    expected: { ...discovery, sha, turn: 1 },
  });
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps manual selection available after a stale proposal without sending anything", async () => {
  const setChatRepositories = vi.fn(async () => {
    throw new ApiError(409, "conflict", "Revision changed");
  });
  const workIn = { ...suggestion.workIn, ref: refs[0] };
  const { user, sendMessage } = existing(
    0,
    false,
    { ...suggestion, workIn },
    { setChatRepositories },
  );
  await user.click(await screen.findByRole("button", { name: "Work in team/api and continue" }));
  await screen.findByText("Revision changed");
  expect(setChatRepositories).toHaveBeenCalledTimes(1);
  expect(sendMessage).not.toHaveBeenCalled();
  await user.click(button("Choose repository"));
  await selection(user, "DEV/ui");
  button("Work in team/ui");
  expect(screen.queryByText("Revision changed")).toBeNull();
});

it("does not resend after another tab already attached a repository", async () => {
  const attached = taskDetail({
    workflow: "conversation",
    status: "completed",
    repo: "ui",
    repoSlug: "team/ui",
    chat: {
      repositories: [{ ...refs[1]!, slug: "team/ui" }],
      scopeVersion: 1,
      execute: true,
      edit: true,
      images: false,
    },
  });
  const getTask = vi
    .fn<AgentFactoryClient["getTask"]>()
    .mockResolvedValueOnce(
      taskDetail({
        workflow: "conversation",
        status: "completed",
        chat: { repositories: [], scopeVersion: 0, execute: false, edit: false, images: false },
      }),
    )
    .mockResolvedValue(attached);
  const setChatRepositories = vi.fn(async () => {
    throw new ApiError(409, "conflict", "Already attached");
  });
  const { user, sendMessage } = existing(
    0,
    false,
    { ...suggestion, workIn: { ...suggestion.workIn, ref: refs[0] } },
    { getTask, setChatRepositories },
  );
  await user.click(await screen.findByRole("button", { name: "Work in team/api and continue" }));
  await screen.findByText("Working in team/ui");
  expect(setChatRepositories).toHaveBeenCalledTimes(1);
  expect(sendMessage).not.toHaveBeenCalled();
  missing("Choose repository");
});

it("never offers suggestions from a different turn", async () => {
  existing(0, false, { ...suggestion, turn: 3 });
  await screen.findByRole("button", { name: "Choose repository" });
  missing("Work in team/api and continue");
});

it.each([
  [1, false],
  [0, true],
] as const)("does not bind a running or bound chat (%i, %s)", async (count, running) => {
  existing(count, running, suggestion);
  await screen.findByRole("textbox", { name: "Message the agents" });
  missing("Work in team/api and continue");
  missing("Choose repository");
});

it("opens buffered cross-repository citations before and after choosing a working repository", async () => {
  const taskSource = vi.fn(async (_id: string, _seq: number, index: number) => ({
    lines: [index ? "UI code" : "API code"],
  }));
  const { user, id } = existing(
    0,
    false,
    {
      citations: ["api", "ui"].map((name, i) => ({
        repository: "DEV/" + name,
        discovery: { provider: "git", slug: "team/" + name, ref: refs[i] },
        sha: "a".repeat(40),
        path: "src/index.ts",
        startLine: 1,
        endLine: 1,
      })),
    },
    { taskSource },
  );
  const work = await screen.findByRole("button", { name: /^Worked for/ });
  await user.click(work);
  button("Used 1 tool");
  await user.click(button("DEV/api · src/index.ts"));
  await screen.findByText("API code");
  expect(taskSource).toHaveBeenCalledWith(id, 2, 0);
  await user.keyboard("{Escape}");
  await user.click(button("Work in team/api"));
  await screen.findByText("Working in team/api");
  await user.click(button("DEV/ui · src/index.ts"));
  await screen.findByText("UI code");
  expect(taskSource).toHaveBeenCalledWith(id, 2, 1);
  expect(screen.getAllByText("I found the API.")).toHaveLength(1);
});

it("attaches a uniquely named GitHub repository before sending a follow-up once", async () => {
  const slug = "team/kualia-oss";
  const ref = { tla: "github", repo: slug };
  const addGitHubRepo = vi.fn(async () => ref);
  const { user, id, setChatRepositories, sendMessage } = existing(0, false, undefined, {
    catalog: async () => ({ ...catalog, githubAvailable: true }),
    githubStatus: async () => ({
      login: "dev",
      projects: [{ slug, defaultBranch: "main", archived: false, canPush: true, description: "" }],
    }),
    addGitHubRepo,
  });
  const text = "Add a unit test to kualia-oss, where ever you think is best.";
  await user.type(
    await screen.findByRole("textbox", { name: "Message the agents" }),
    text + "{Enter}",
  );
  await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  expect(addGitHubRepo).toHaveBeenCalledWith(slug);
  expect(setChatRepositories).toHaveBeenCalledWith(id, { version: 0, repositories: [ref] });
  expect(sendMessage).toHaveBeenCalledWith(
    id,
    expect.objectContaining({ text, scopeVersion: 1, turn: { intent: "edit" } }),
  );
});

it.each(["Add tests to api and ui", "What is in api?", "Add tests to api-v2"])(
  "leaves discovery open for %s",
  async (text) => {
    const { user, setChatRepositories, sendMessage } = existing();
    await user.type(
      await screen.findByRole("textbox", { name: "Message the agents" }),
      text + "{Enter}",
    );
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ text, turn: { intent: "ask" } }),
      ),
    );
    expect(setChatRepositories).not.toHaveBeenCalled();
  },
);

it.each(["duplicate", "read-only", "unavailable", "saved read-only"])(
  "keeps confirmation for a %s GitHub match",
  async (reason) => {
    const project = {
      slug: "team/api",
      defaultBranch: "main",
      archived: false,
      canPush: true,
      description: "",
    };
    const addGitHubRepo = vi.fn(async () => refs[0]!);
    const { user, setChatRepositories, sendMessage } = existing(0, false, undefined, {
      catalog: async () => ({
        ...catalog,
        tlas:
          reason === "saved read-only"
            ? catalog.tlas.map((tla) => ({
                ...tla,
                repos: tla.repos.map((repo) => ({ ...repo, scmProvider: "github" })),
              }))
            : [],
        githubAvailable: true,
      }),
      githubStatus: async () => {
        if (reason === "unavailable") throw Error("offline");
        return {
          login: "dev",
          projects:
            reason === "duplicate"
              ? [project, { ...project, slug: "other/api" }]
              : [{ ...project, canPush: false }],
        };
      },
      addGitHubRepo,
    });
    await user.type(
      await screen.findByRole("textbox", { name: "Message the agents" }),
      "Add tests to api{Enter}",
    );
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ turn: { intent: "ask" } }),
      ),
    );
    expect(addGitHubRepo).not.toHaveBeenCalled();
    expect(setChatRepositories).not.toHaveBeenCalled();
  },
);

it.each([1, 50])(
  "uses a unique GitLab match only on a complete page (%i results)",
  async (count) => {
    const gitlabStatus = vi.fn<AgentFactoryClient["gitlabStatus"]>(async () => ({
      url: "https://gitlab.example",
      hasToken: true,
      account: null,
      token: null,
      problem: null,
      warnings: [],
      repos: [],
      catalogPath: null,
      projects: Array.from({ length: count }, (_, i) => ({
        slug: i ? "team/api-" + i : "team/api",
        description: "",
        defaultBranch: "main",
        role: "developer",
        canPush: true,
        archived: false,
        state: "catalog" as const,
        url: "https://gitlab.example/team/api",
      })),
    }));
    const { user, setChatRepositories, sendMessage } = existing(0, false, undefined, {
      catalog: async () => ({ ...catalog, chatGitLabDiscovery: true }),
      gitlabStatus,
    });
    await user.type(
      await screen.findByRole("textbox", { name: "Message the agents" }),
      "Fix the bug in API.{Enter}",
    );
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(gitlabStatus).toHaveBeenCalledWith({ search: "api" });
    expect(setChatRepositories).toHaveBeenCalledTimes(count === 1 ? 1 : 0);
  },
);
