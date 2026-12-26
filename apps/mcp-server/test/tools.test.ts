import { ApiError, type AgentFactoryClient } from "@af/client";
import type { EventDto } from "@af/core";
import { describe, expect, it, vi } from "vitest";
import { createTools, type Tool } from "../src/tools";
import { ev, escalation, makeTask, repoQuestion } from "./fixtures";

const ID = "aaaaaaaa-1111-4111-8111-111111111111";

type Fake = { [K in keyof AgentFactoryClient]: ReturnType<typeof vi.fn> };

function fakeClient(overrides: Partial<Record<keyof AgentFactoryClient, unknown>> = {}) {
  const fake: Fake = {
    plugins: vi.fn(),
    connectPlugin: vi.fn(),
    disconnectPlugin: vi.fn(),
    pluginActions: vi.fn(),
    decidePluginAction: vi.fn(),
    jiraBoard: vi.fn(),
    changeJira: vi.fn(),
    me: vi.fn(),
    memories: vi.fn(),
    changeMemories: vi.fn(),
    setMemoryEnabled: vi.fn(),
    clearMemories: vi.fn(),
    askMemory: vi.fn(),
    skills: vi.fn(),
    skill: vi.fn(),
    saveSkill: vi.fn(),
    deleteSkill: vi.fn(),
    skillDrafts: vi.fn(),
    decideSkillDraft: vi.fn(),
    catalog: vi.fn(() => Promise.resolve({ tlas: [] })),
    repositoryFiles: vi.fn(),
    reviews: vi.fn(),
    openReview: vi.fn(),
    reviewDetail: vi.fn(),
    reviewDiff: vi.fn(),
    reviewDiscussions: vi.fn(),
    askReview: vi.fn(),
    reviewTrace: vi.fn(),
    discussionAction: vi.fn(),
    fixReview: vi.fn(),
    projects: vi.fn(),
    saveProject: vi.fn(),
    deleteProject: vi.fn(),
    projectSuggestions: vi.fn(),
    dismissSuggestion: vi.fn(),
    startSuggestion: vi.fn(),
    environments: vi.fn(),
    saveEnvironment: vi.fn(),
    deleteEnvironment: vi.fn(),
    chatProjects: vi.fn(),
    saveChatProject: vi.fn(),
    deleteChatProject: vi.fn(),
    setChatRepositories: vi.fn(),
    createConversation: vi.fn(),
    createTask: vi.fn(() => Promise.resolve(makeTask({ status: "queued", phase: "resolve" }))),
    listTasks: vi.fn(() => Promise.resolve({ tasks: [makeTask()] })),
    getTask: vi.fn(() => Promise.resolve(makeTask())),
    listEvents: vi.fn(() => Promise.resolve({ events: [] as EventDto[] })),
    messageFiles: vi.fn(),
    uploadChatFile: vi.fn(),
    discardChatUpload: vi.fn(),
    taskChanges: vi.fn(),
    taskChangesSummary: vi.fn(),
    chatRequests: vi.fn(),
    taskRequests: vi.fn(),
    taskRequest: vi.fn(),
    taskSource: vi.fn(),
    draftAction: vi.fn(),
    publication: vi.fn(),
    reply: vi.fn(() => Promise.resolve(makeTask({ status: "queued" }))),
    actOnQueuedMessage: vi.fn(),
    sideChats: vi.fn(),
    documents: vi.fn(),
    chatShare: vi.fn(),
    shareChat: vi.fn(),
    stopSharingChat: vi.fn(),
    sharedChat: vi.fn(),
    document: vi.fn(),
    askSideChat: vi.fn(),
    sendMessage: vi.fn(() => Promise.resolve(makeTask({ status: "queued", turns: 2 }))),
    extendWorkspace: vi.fn(() => Promise.resolve(makeTask())),
    releaseWorkspace: vi.fn(() => Promise.resolve(makeTask())),
    cancel: vi.fn(() => Promise.resolve(makeTask({ status: "cancelled" }))),
    setArchived: vi.fn(),
    renameTask: vi.fn(),
    deleteTask: vi.fn(() => Promise.resolve()),
    listRunners: vi.fn(() =>
      Promise.resolve({
        max: 1,
        queued: 0,
        service: { cpus: 1, cpuPercent: null, memUsedMb: 1, memLimitMb: 2 },
        runners: [],
      }),
    ),
    runnerHistory: vi.fn(() => Promise.resolve({ runners: [], nextCursor: null })),
    getRunner: vi.fn(() => Promise.reject(new Error("not used"))),
    listSandboxes: vi.fn(() => Promise.resolve({ runtime: "podman", sandboxes: [] })),
    removeSandbox: vi.fn(() => Promise.resolve()),
    dictate: vi.fn(),
    githubStatus: vi.fn(),
    addGitHubRepo: vi.fn(),
    gitlabStatus: vi.fn(),
    setGitLabRepo: vi.fn(() => Promise.resolve()),
    streamTaskUpdates: vi.fn(async function* () {}),
    streamEvents: vi.fn(async function* () {}),
  };
  Object.assign(fake, overrides);
  return fake;
}

function toolsFor(fake: Fake): Record<string, Tool> {
  return Object.fromEntries(
    createTools(fake as unknown as AgentFactoryClient).map((t) => [t.name, t]),
  );
}

const textOf = (result: { content: { type: string; text?: string }[] }) =>
  result.content.map((c) => c.text ?? "").join("\n");

describe("tool set", () => {
  it("exposes the documented tools with descriptions that steer the caller", () => {
    const tools = toolsFor(fakeClient());
    expect(Object.keys(tools).sort()).toEqual([
      "cancel_task",
      "delete_task",
      "get_task",
      "get_task_events",
      "list_repos",
      "list_tasks",
      "reply_to_task",
      "send_message",
      "submit_task",
      "wait_for_task",
    ]);
    expect(tools["submit_task"]?.description).toMatch(/private coding chat/);
    expect(tools["submit_task"]?.description).toMatch(/reply_to_task/);
    expect(tools["reply_to_task"]?.description).toMatch(/never answer on the user's behalf/i);
  });
});

describe("send_message and pr", () => {
  it("send_message calls the client and reports like get_task", async () => {
    const fake = fakeClient();
    const tools = toolsFor(fake);
    const result = await tools["send_message"]?.call({ task_id: ID, text: "also add a test" });
    expect(fake["sendMessage"]).toHaveBeenCalledWith(ID, { text: "also add a test" });
    expect(result?.isError).toBeUndefined();
    expect(textOf(result as never)).toContain("Message sent");
    expect(textOf(result as never)).toContain("turns:    2");
    expect(result?.structuredContent).toHaveProperty("task");
    expect(tools["send_message"]?.description).toMatch(/same branch and pull request/);
    expect(tools["send_message"]?.description).toMatch(/reply_to_task/);
    expect(tools["send_message"]?.description).toMatch(/steers the work in progress/);
  });

  it("send_message returns API conflicts as tool errors", async () => {
    const fake = fakeClient({
      sendMessage: vi.fn(() =>
        Promise.reject(new ApiError(409, "conflict", "This task is waiting for an answer.")),
      ),
    });
    const result = await toolsFor(fake)["send_message"]?.call({ task_id: ID, text: "x" });
    expect(result?.isError).toBe(true);
    expect(textOf(result as never)).toContain("waiting for an answer");
  });

  it("send_message rejects empty text", async () => {
    const result = await toolsFor(fakeClient())["send_message"]?.call({ task_id: ID, text: "" });
    expect(result?.isError).toBe(true);
  });

  it("rejects submit_task without a repository", async () => {
    const fake = fakeClient();
    const result = await toolsFor(fake)["submit_task"]?.call({ prompt: "fix PAY/ledger" });
    expect(result?.isError).toBe(true);
    expect(fake["createTask"]).not.toHaveBeenCalled();
  });

  it("does not advertise automatic publication or reviewer options", () => {
    const tool = toolsFor(fakeClient())["submit_task"]!;
    expect(tool.shape).not.toHaveProperty("pr");
    expect(tool.shape).not.toHaveProperty("max_review_rounds");
  });
});

describe("handlers", () => {
  it("submit_task maps snake_case input to the API request", async () => {
    const fake = fakeClient();
    const result = await toolsFor(fake)["submit_task"]?.call({
      prompt: "add retry",
      repo: "ledger",
      tla: "PAY",
      base_branch: "develop",
    });
    expect(fake["createTask"]).toHaveBeenCalledWith({
      via: "mcp",
      prompt: "add retry",
      repo: "ledger",
      tla: "PAY",
      baseBranch: "develop",
    });
    expect(result?.isError).toBeUndefined();
    expect(textOf(result as never)).toContain(`Task submitted: ${ID}`);
    expect(result?.structuredContent).toHaveProperty("task");
  });

  it("list_tasks passes filters and prints full ids", async () => {
    const fake = fakeClient();
    const result = await toolsFor(fake)["list_tasks"]?.call({ status: "running,awaiting_input" });
    expect(fake["listTasks"]).toHaveBeenCalledWith({ status: "running,awaiting_input", limit: 20 });
    expect(textOf(result as never)).toContain(ID);
  });

  it("get_task shows the question to relay and the recent events", async () => {
    const events = Array.from({ length: 20 }, (_, i) =>
      ev(i + 1, "task.log", { message: `m${i + 1}` }),
    );
    const fake = fakeClient({
      getTask: vi.fn(() =>
        Promise.resolve(makeTask({ status: "awaiting_input", pendingInput: repoQuestion })),
      ),
      listEvents: vi.fn(() => Promise.resolve({ events })),
    });
    const result = await toolsFor(fake)["get_task"]?.call({ task_id: ID });
    const text = textOf(result as never);
    expect(text).toContain("1) PAY/ledger-api [PAY/ledger-api]");
    expect(text).toMatch(/do not answer for them/);
    expect(text).toContain("Last 15 event(s)");
    expect(text).toContain("[20] m20");
    expect(text).not.toContain("[5] m5");
    expect(result?.structuredContent).toMatchObject({ lastSeq: 20 });
  });

  it("get_task_events pages by sequence number", async () => {
    const fake = fakeClient({
      listEvents: vi.fn(() =>
        Promise.resolve({ events: [ev(8, "step.started", { step: "review" })] }),
      ),
    });
    const result = await toolsFor(fake)["get_task_events"]?.call({ task_id: ID, after_seq: 7 });
    expect(fake["listEvents"]).toHaveBeenCalledWith(ID, { after: 7, limit: 50 });
    expect(textOf(result as never)).toBe("[8] -> reviewing");
    expect(result?.structuredContent).toMatchObject({ lastSeq: 8 });
  });

  it("reply_to_task maps decisions and refuses an empty answer without calling the API", async () => {
    const fake = fakeClient();
    const tools = toolsFor(fake);
    const empty = await tools["reply_to_task"]?.call({ task_id: ID });
    expect(empty?.isError).toBe(true);
    expect(fake["reply"]).not.toHaveBeenCalled();

    await tools["reply_to_task"]?.call({
      task_id: ID,
      decisions: [{ finding_id: "R1-F1", decision: "fix", note: "yes" }],
      text: "careful",
    });
    expect(fake["reply"]).toHaveBeenCalledWith(ID, {
      text: "careful",
      decisions: [{ findingId: "R1-F1", decision: "fix", note: "yes" }],
    });
  });

  it("escalations tell the caller to ask the human", async () => {
    const fake = fakeClient({
      getTask: vi.fn(() =>
        Promise.resolve(makeTask({ status: "awaiting_input", pendingInput: escalation })),
      ),
    });
    const text = textOf((await toolsFor(fake)["get_task"]?.call({ task_id: ID })) as never);
    expect(text).toMatch(/Ask the user how to proceed/);
  });

  it("uses the same GitHub choices over stdio and preserves configured Git remotes", async () => {
    const project = { slug: "me/new", canPush: true, archived: false, defaultBranch: "main" };
    const fake = fakeClient({
      catalog: vi.fn().mockResolvedValue({
        githubAvailable: true,
        tlas: [
          {
            key: "DEV",
            name: "Team",
            repos: [
              {
                name: "known",
                scmProvider: "git",
                slug: "git@github.com:Me/Known.git",
                aliases: [],
              },
            ],
          },
        ],
      }),
      githubStatus: vi
        .fn()
        .mockResolvedValue({ projects: [project, { ...project, slug: "me/known" }] }),
      addGitHubRepo: vi.fn().mockResolvedValue({ tla: "github-2", repo: project.slug }),
    });
    const tools = toolsFor(fake);
    const result = await tools["list_repos"]!.call({});
    expect(result.structuredContent?.github).toEqual([{ slug: "me/new", repo: "github:me/new" }]);
    expect(fake.addGitHubRepo).not.toHaveBeenCalled();
    await tools["submit_task"]!.call({ repo: "github:me/new", prompt: "test" });
    expect(fake.addGitHubRepo).toHaveBeenCalledWith("me/new");
    expect(fake.createTask).toHaveBeenCalledWith({
      via: "mcp",
      tla: "github-2",
      repo: "me/new",
      prompt: "test",
    });
  });

  it("cancel_task and list_repos call through", async () => {
    const fake = fakeClient();
    const tools = toolsFor(fake);
    expect(textOf((await tools["cancel_task"]?.call({ task_id: ID })) as never)).toContain(
      "cancelled",
    );
    expect(textOf((await tools["list_repos"]?.call({})) as never)).toContain("No repositories");
  });
});

describe("errors", () => {
  it("maps ApiError to an isError result carrying the server's message", async () => {
    const fake = fakeClient({
      getTask: vi.fn(() => Promise.reject(new ApiError(404, "not_found", "No such task."))),
    });
    const result = await toolsFor(fake)["get_task"]?.call({ task_id: ID });
    expect(result?.isError).toBe(true);
    expect(textOf(result as never)).toContain("No such task.");
    expect(textOf(result as never)).toContain("404");
  });

  it("reports network failures and bad input as tool errors, not exceptions", async () => {
    const fake = fakeClient({
      listTasks: vi.fn(() =>
        Promise.reject(
          new ApiError(0, "network_error", "Cannot reach the Agent Factory API at http://x"),
        ),
      ),
    });
    const tools = toolsFor(fake);
    const down = await tools["list_tasks"]?.call({});
    expect(down?.isError).toBe(true);
    expect(textOf(down as never)).toContain("http://x");

    const bad = await tools["get_task"]?.call({});
    expect(bad?.isError).toBe(true);
    expect(textOf(bad as never)).toContain("task_id");
  });
});

describe("wait_for_task", () => {
  it("returns as soon as the task is awaiting input", async () => {
    const fake = fakeClient({
      getTask: vi.fn(() =>
        Promise.resolve(makeTask({ status: "awaiting_input", pendingInput: repoQuestion })),
      ),
    });
    const result = await toolsFor(fake)["wait_for_task"]?.call({ task_id: ID });
    expect(result?.structuredContent).toMatchObject({ timedOut: false });
    expect(textOf(result as never)).toContain("Waiting for your answer");
  });

  it("waits on the stream, then reports the terminal state", async () => {
    let calls = 0;
    const fake = fakeClient({
      getTask: vi.fn(() => {
        calls += 1;
        return Promise.resolve(makeTask({ status: calls < 2 ? "running" : "completed" }));
      }),
      streamEvents: vi.fn(async function* () {
        yield ev(1, "task.completed");
      }),
    });
    const result = await toolsFor(fake)["wait_for_task"]?.call({ task_id: ID, timeout_seconds: 5 });
    expect(result?.structuredContent).toMatchObject({ timedOut: false });
    expect(textOf(result as never)).toContain("status:   completed");
  });

  it("times out with a hint to call again when nothing happens", async () => {
    const fake = fakeClient({
      streamEvents: vi.fn((_id: string, opts: { signal?: AbortSignal }) => ({
        // Ends only when aborted, like the real stream.
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<EventDto>>((resolve) =>
              opts.signal?.addEventListener("abort", () =>
                resolve({ done: true, value: undefined }),
              ),
            ),
        }),
      })),
    });
    const result = await toolsFor(fake)["wait_for_task"]?.call({
      task_id: ID,
      timeout_seconds: 0.0015,
    });
    expect(result?.isError).toBeUndefined();
    expect(result?.structuredContent).toMatchObject({ timedOut: true });
    expect(textOf(result as never)).toMatch(/Timed out after 0[.]0015s.*still running/);
  });

  it("rejects timeouts above the maximum", async () => {
    const result = await toolsFor(fakeClient())["wait_for_task"]?.call({
      task_id: ID,
      timeout_seconds: 601,
    });
    expect(result?.isError).toBe(true);
  });
});
